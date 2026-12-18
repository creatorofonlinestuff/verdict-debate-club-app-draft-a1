package com.verdict.crypto;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.util.List;
import org.junit.jupiter.api.Test;

class EnvelopeHeaderTest {

    @Test
    void encodesAndDecodesAllFields() {
        byte[] seed = new byte[32];
        for (int i = 0; i < seed.length; i++) {
            seed[i] = (byte) i;
        }
        EnvelopeHeader header = new EnvelopeHeader(16, 1234, seed, List.of(1, 16, 4));
        EnvelopeHeader decoded = EnvelopeHeader.decode(header.encode());
        assertEquals(16, decoded.blockSize());
        assertEquals(1234, decoded.originalLength());
        assertArrayEquals(seed, decoded.chainSeed());
        assertEquals(List.of(1, 16, 4), decoded.path());
    }

    @Test
    void rejectsMalformedHeaders() {
        byte[] seed = new byte[32];
        assertThrows(IllegalArgumentException.class, () -> new EnvelopeHeader(0, 10, seed, List.of(1)));
        assertThrows(IllegalArgumentException.class, () -> new EnvelopeHeader(16, -1, seed, List.of(1)));
        assertThrows(IllegalArgumentException.class, () -> new EnvelopeHeader(16, 10, new byte[3], List.of(1)));
        assertThrows(IllegalArgumentException.class, () -> new EnvelopeHeader(16, 10, seed, List.of()));
        assertThrows(CryptoException.class, () -> EnvelopeHeader.decode(new byte[]{1, 2, 3}));
    }
}
