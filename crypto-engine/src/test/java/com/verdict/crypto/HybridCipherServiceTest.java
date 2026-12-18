package com.verdict.crypto;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Arrays;
import org.junit.jupiter.api.Test;

class HybridCipherServiceTest {

    private final HybridCipherService service = new HybridCipherService(new SecureRandom(), 20_000, 32);
    private final char[] passphrase = "correct horse battery staple".toCharArray();

    @Test
    void roundTripsText() {
        byte[] plaintext = "Verdict keeps private notes private.".getBytes(StandardCharsets.UTF_8);
        byte[] envelope = service.encrypt(plaintext, passphrase);
        assertArrayEquals(plaintext, service.decrypt(envelope, passphrase));
    }

    @Test
    void roundTripsEmptyAndBinaryPayloads() {
        assertArrayEquals(new byte[0], service.decrypt(service.encrypt(new byte[0], passphrase), passphrase));

        byte[] binary = new byte[2048];
        new SecureRandom().nextBytes(binary);
        assertArrayEquals(binary, service.decrypt(service.encrypt(binary, passphrase), passphrase));
    }

    @Test
    void encryptionIsNonDeterministic() {
        byte[] plaintext = "same input".getBytes(StandardCharsets.UTF_8);
        byte[] first = service.encrypt(plaintext, passphrase);
        byte[] second = service.encrypt(plaintext, passphrase);
        assertFalse(Arrays.equals(first, second));
    }

    @Test
    void rejectsWrongPassphrase() {
        byte[] envelope = service.encrypt("secret".getBytes(StandardCharsets.UTF_8), passphrase);
        assertThrows(CryptoException.class, () -> service.decrypt(envelope, "wrong passphrase".toCharArray()));
    }

    @Test
    void rejectsTamperedEnvelope() {
        byte[] envelope = service.encrypt("secret".getBytes(StandardCharsets.UTF_8), passphrase);
        envelope[envelope.length - 1] ^= 0x01;
        assertThrows(CryptoException.class, () -> service.decrypt(envelope, passphrase));
    }

    @Test
    void rejectsMalformedEnvelope() {
        assertThrows(CryptoException.class, () -> service.decrypt(new byte[]{1, 2, 3}, passphrase));

        byte[] envelope = service.encrypt(new byte[4], passphrase);
        envelope[0] = 'X';
        assertThrows(CryptoException.class, () -> service.decrypt(envelope, passphrase));
    }

    @Test
    void rejectsEmptyPassphrase() {
        assertThrows(IllegalArgumentException.class, () -> service.encrypt(new byte[1], new char[0]));
        assertThrows(IllegalArgumentException.class, () -> service.decrypt(new byte[1], null));
    }
}
