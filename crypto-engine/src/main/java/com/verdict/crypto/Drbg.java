package com.verdict.crypto;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Deterministic HMAC-SHA-256 counter-mode DRBG used for chain selection,
 * node parameter generation and chaffing.
 *
 * <p>The generator is seeded from {@link SecureRandom} when fresh entropy is
 * required, or from an explicit seed when the same stream must be reproduced
 * during decryption. {@link #fork(String)} creates independent labelled
 * sub-streams without consuming this generator's output, which keeps forward
 * and inverse chain execution in sync regardless of call order.</p>
 */
public final class Drbg {

    private static final String MAC_ALGORITHM = "HmacSHA256";
    private static final int OUTPUT_LENGTH = 32;
    private static final byte[] DOMAIN = "VerdictCrypt/DRBG/v1".getBytes(StandardCharsets.US_ASCII);

    private final byte[] rootKey;
    private final byte[] block = new byte[OUTPUT_LENGTH];
    private long counter;
    private int blockPosition = OUTPUT_LENGTH;

    private Drbg(byte[] rootKey) {
        this.rootKey = rootKey;
    }

    public static Drbg fromSeed(byte[] seed) {
        if (seed == null) {
            throw new IllegalArgumentException("seed is required");
        }
        MessageDigest digest = sha256();
        digest.update(DOMAIN);
        return new Drbg(digest.digest(seed));
    }

    public static Drbg fromSecureRandom(SecureRandom random, int seedLength) {
        if (random == null) {
            throw new IllegalArgumentException("random is required");
        }
        if (seedLength < 16) {
            throw new IllegalArgumentException("seedLength must be at least 16 bytes");
        }
        byte[] seed = new byte[seedLength];
        random.nextBytes(seed);
        try {
            return fromSeed(seed);
        } finally {
            Arrays.fill(seed, (byte) 0);
        }
    }

    /**
     * Creates an independent sub-stream. Forking never advances this
     * generator, so the same label always yields the same stream.
     */
    public Drbg fork(String label) {
        if (label == null) {
            throw new IllegalArgumentException("label is required");
        }
        try {
            Mac mac = Mac.getInstance(MAC_ALGORITHM);
            mac.init(new SecretKeySpec(rootKey, MAC_ALGORITHM));
            mac.update("fork:".getBytes(StandardCharsets.UTF_8));
            mac.update(label.getBytes(StandardCharsets.UTF_8));
            return new Drbg(mac.doFinal());
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HMAC-SHA-256 is unavailable", e);
        }
    }

    public synchronized void nextBytes(byte[] output) {
        if (output == null) {
            throw new IllegalArgumentException("output is required");
        }
        int offset = 0;
        while (offset < output.length) {
            if (blockPosition == OUTPUT_LENGTH) {
                refill();
            }
            int length = Math.min(output.length - offset, OUTPUT_LENGTH - blockPosition);
            System.arraycopy(block, blockPosition, output, offset, length);
            blockPosition += length;
            offset += length;
        }
    }

    public byte[] nextBytes(int length) {
        if (length < 0) {
            throw new IllegalArgumentException("length must not be negative");
        }
        byte[] output = new byte[length];
        nextBytes(output);
        return output;
    }

    /**
     * Uniform value in {@code [0, bound)} using rejection sampling to avoid
     * modulo bias.
     */
    public synchronized int nextInt(int bound) {
        if (bound <= 0) {
            throw new IllegalArgumentException("bound must be positive");
        }
        if (bound == 1) {
            return 0;
        }
        int bits = 32 - Integer.numberOfLeadingZeros(bound - 1);
        int mask = (1 << bits) - 1;
        int candidate;
        do {
            candidate = nextIntRaw() & mask;
        } while (candidate >= bound);
        return candidate;
    }

    public synchronized long nextLong() {
        return ((long) nextIntRaw() << 32) ^ (nextIntRaw() & 0xFFFFFFFFL);
    }

    private int nextIntRaw() {
        byte[] bytes = new byte[Integer.BYTES];
        nextBytes(bytes);
        return ByteBuffer.wrap(bytes).getInt();
    }

    private void refill() {
        try {
            Mac mac = Mac.getInstance(MAC_ALGORITHM);
            mac.init(new SecretKeySpec(rootKey, MAC_ALGORITHM));
            mac.update(ByteBuffer.allocate(Long.BYTES).putLong(++counter).array());
            byte[] next = mac.doFinal();
            System.arraycopy(next, 0, block, 0, OUTPUT_LENGTH);
            Arrays.fill(next, (byte) 0);
            blockPosition = 0;
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HMAC-SHA-256 is unavailable", e);
        }
    }

    private static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("SHA-256 is unavailable", e);
        }
    }
}
