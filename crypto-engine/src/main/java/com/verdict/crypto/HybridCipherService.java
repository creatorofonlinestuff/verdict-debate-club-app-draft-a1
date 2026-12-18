package com.verdict.crypto;

import java.nio.ByteBuffer;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Objects;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Public entry point of Verdict Crypt.
 *
 * <p>The layered transformation chain is only an inner obfuscation stage. The
 * security boundary is AES-256-GCM: the chaffed chain output and the metadata
 * header are encrypted and authenticated together, keyed by PBKDF2-HMAC-SHA256
 * from the caller's passphrase. Tampering or a wrong passphrase fails the GCM
 * tag check before any chain reconstruction happens.</p>
 *
 * <p>Envelope layout:
 * {@code magic | version | salt | nonce | AES-GCM(headerLength | header | chainedPayload)}.</p>
 */
public final class HybridCipherService {

    private static final byte[] MAGIC = {'V', 'C', 'E', '1'};
    private static final byte ENVELOPE_VERSION = 1;
    private static final int SALT_LENGTH = 16;
    private static final int NONCE_LENGTH = 12;
    private static final int KEY_BITS = 256;
    private static final int TAG_BITS = 128;
    private static final int CHAIN_SEED_LENGTH = 32;
    private static final int BLOCK_SIZE = 16;
    private static final int DEFAULT_ITERATIONS = 600_000;
    private static final int MIN_ITERATIONS = 10_000;
    private static final int MAX_HEADER_LENGTH = 64 * 1024;
    private static final String CIPHER_TRANSFORMATION = "AES/GCM/NoPadding";
    private static final String KEY_DERIVATION = "PBKDF2WithHmacSHA256";

    private final SecureRandom random;
    private final DynamicChainEngine chainEngine;
    private final int iterations;

    public HybridCipherService() {
        this(new SecureRandom(), DEFAULT_ITERATIONS, DynamicChainEngine.DEFAULT_MAX_DEPTH);
    }

    /**
     * @param iterations    PBKDF2 work factor; production callers should keep
     *                      the default, tests may lower it
     * @param maxChainDepth upper bound for the random-walk depth
     */
    public HybridCipherService(SecureRandom random, int iterations, int maxChainDepth) {
        this.random = Objects.requireNonNull(random, "random");
        if (iterations < MIN_ITERATIONS) {
            throw new IllegalArgumentException("iterations must be at least " + MIN_ITERATIONS);
        }
        this.iterations = iterations;
        this.chainEngine = new DynamicChainEngine(
            new NodeRegistry(), maxChainDepth, DynamicChainEngine.DEFAULT_EARLY_EXIT_PERCENT);
    }

    public byte[] encrypt(byte[] plaintext, char[] passphrase) {
        if (plaintext == null) {
            throw new IllegalArgumentException("plaintext is required");
        }
        requirePassphrase(passphrase);

        byte[] salt = new byte[SALT_LENGTH];
        byte[] nonce = new byte[NONCE_LENGTH];
        byte[] chainSeed = new byte[CHAIN_SEED_LENGTH];
        random.nextBytes(salt);
        random.nextBytes(nonce);
        random.nextBytes(chainSeed);

        ChainResult chained = chainEngine.forward(plaintext, chainSeed, BLOCK_SIZE);
        EnvelopeHeader header = new EnvelopeHeader(BLOCK_SIZE, chained.originalLength(), chainSeed, chained.path());
        byte[] headerBytes = header.encode();
        byte[] payload = ByteBuffer.allocate(Integer.BYTES + headerBytes.length + chained.data().length)
            .putInt(headerBytes.length)
            .put(headerBytes)
            .put(chained.data())
            .array();

        SecretKey key = deriveKey(passphrase, salt);
        byte[] ciphertext;
        try {
            Cipher cipher = Cipher.getInstance(CIPHER_TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, nonce));
            cipher.updateAAD(additionalData(salt, nonce));
            ciphertext = cipher.doFinal(payload);
        } catch (GeneralSecurityException e) {
            throw new CryptoException("Encryption failed", e);
        }

        return ByteBuffer.allocate(MAGIC.length + 1 + SALT_LENGTH + NONCE_LENGTH + ciphertext.length)
            .put(MAGIC)
            .put(ENVELOPE_VERSION)
            .put(salt)
            .put(nonce)
            .put(ciphertext)
            .array();
    }

    public byte[] decrypt(byte[] envelope, char[] passphrase) {
        if (envelope == null) {
            throw new IllegalArgumentException("envelope is required");
        }
        requirePassphrase(passphrase);
        int minimumLength = MAGIC.length + 1 + SALT_LENGTH + NONCE_LENGTH + TAG_BITS / 8;
        if (envelope.length < minimumLength) {
            throw new CryptoException("Envelope is too short");
        }

        ByteBuffer buffer = ByteBuffer.wrap(envelope);
        byte[] magic = new byte[MAGIC.length];
        buffer.get(magic);
        if (!Arrays.equals(magic, MAGIC)) {
            throw new CryptoException("Not a Verdict Crypt envelope");
        }
        byte version = buffer.get();
        if (version != ENVELOPE_VERSION) {
            throw new CryptoException("Unsupported envelope version: " + version);
        }
        byte[] salt = new byte[SALT_LENGTH];
        byte[] nonce = new byte[NONCE_LENGTH];
        buffer.get(salt);
        buffer.get(nonce);
        byte[] ciphertext = new byte[buffer.remaining()];
        buffer.get(ciphertext);

        SecretKey key = deriveKey(passphrase, salt);
        byte[] payload;
        try {
            Cipher cipher = Cipher.getInstance(CIPHER_TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, nonce));
            cipher.updateAAD(additionalData(salt, nonce));
            payload = cipher.doFinal(ciphertext);
        } catch (AEADBadTagException e) {
            throw new CryptoException("Authentication failed: wrong passphrase or tampered envelope", e);
        } catch (GeneralSecurityException e) {
            throw new CryptoException("Decryption failed", e);
        }

        if (payload.length < Integer.BYTES) {
            throw new CryptoException("Malformed payload");
        }
        ByteBuffer payloadBuffer = ByteBuffer.wrap(payload);
        int headerLength = payloadBuffer.getInt();
        if (headerLength <= 0 || headerLength > MAX_HEADER_LENGTH || headerLength > payloadBuffer.remaining()) {
            throw new CryptoException("Invalid metadata header length");
        }
        byte[] headerBytes = new byte[headerLength];
        payloadBuffer.get(headerBytes);
        byte[] chainedData = new byte[payloadBuffer.remaining()];
        payloadBuffer.get(chainedData);

        EnvelopeHeader header = EnvelopeHeader.decode(headerBytes);
        return chainEngine.reverse(
            chainedData, header.chainSeed(), header.path(), header.originalLength(), header.blockSize());
    }

    private SecretKey deriveKey(char[] passphrase, byte[] salt) {
        PBEKeySpec spec = new PBEKeySpec(passphrase, salt, iterations, KEY_BITS);
        byte[] encoded = null;
        try {
            SecretKeyFactory factory = SecretKeyFactory.getInstance(KEY_DERIVATION);
            encoded = factory.generateSecret(spec).getEncoded();
            return new SecretKeySpec(encoded, "AES");
        } catch (GeneralSecurityException e) {
            throw new CryptoException("Key derivation failed", e);
        } finally {
            spec.clearPassword();
            if (encoded != null) {
                Arrays.fill(encoded, (byte) 0);
            }
        }
    }

    private static byte[] additionalData(byte[] salt, byte[] nonce) {
        return ByteBuffer.allocate(MAGIC.length + 1 + SALT_LENGTH + NONCE_LENGTH)
            .put(MAGIC)
            .put(ENVELOPE_VERSION)
            .put(salt)
            .put(nonce)
            .array();
    }

    private static void requirePassphrase(char[] passphrase) {
        if (passphrase == null || passphrase.length == 0) {
            throw new IllegalArgumentException("passphrase is required");
        }
    }
}
