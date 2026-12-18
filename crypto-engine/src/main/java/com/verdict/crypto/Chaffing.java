package com.verdict.crypto;

import java.util.Arrays;

/**
 * Fixed-boundary padding with high-entropy filler. The real payload length is
 * stored in the authenticated metadata header, so filler is stripped without
 * relying on a guessable padding scheme.
 */
public final class Chaffing {

    private Chaffing() {
    }

    public static byte[] pad(byte[] data, int blockSize, Drbg filler) {
        if (data == null || filler == null) {
            throw new IllegalArgumentException("data and filler are required");
        }
        if (blockSize < 1) {
            throw new IllegalArgumentException("blockSize must be positive");
        }
        int remainder = data.length % blockSize;
        int padding = remainder == 0 ? 0 : blockSize - remainder;
        if (padding == 0) {
            return data.clone();
        }
        byte[] padded = Arrays.copyOf(data, data.length + padding);
        byte[] chaff = new byte[padding];
        filler.nextBytes(chaff);
        System.arraycopy(chaff, 0, padded, data.length, padding);
        return padded;
    }

    public static byte[] strip(byte[] padded, int originalLength) {
        if (padded == null) {
            throw new IllegalArgumentException("padded data is required");
        }
        if (originalLength < 0 || originalLength > padded.length) {
            throw new CryptoException("Invalid payload length");
        }
        return Arrays.copyOf(padded, originalLength);
    }
}
