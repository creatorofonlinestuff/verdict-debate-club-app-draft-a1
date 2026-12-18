package com.verdict.crypto;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.HashSet;
import java.util.Set;
import org.junit.jupiter.api.Test;

class GaloisFieldTest {

    @Test
    void multiplicationMatchesKnownAesVector() {
        assertEquals(0xC1, GaloisField.multiply(0x57, 0x83));
    }

    @Test
    void everyNonZeroElementHasAnInverse() {
        for (int value = 1; value < 256; value++) {
            int inverse = GaloisField.inverse(value);
            assertEquals(1, GaloisField.multiply(value, inverse), "value=" + value);
        }
    }

    @Test
    void multiplicationIsCommutativeAndDistributive() {
        for (int a = 0; a < 256; a += 7) {
            for (int b = 0; b < 256; b += 11) {
                assertEquals(GaloisField.multiply(a, b), GaloisField.multiply(b, a));
                for (int c = 0; c < 256; c += 13) {
                    int left = GaloisField.multiply(a, b ^ c);
                    int right = GaloisField.multiply(a, b) ^ GaloisField.multiply(a, c);
                    assertEquals(left, right);
                }
            }
        }
    }

    @Test
    void zeroHasNoInverse() {
        assertThrows(IllegalArgumentException.class, () -> GaloisField.inverse(0));
    }

    @Test
    void sBoxIsABijectionAndRoundTrips() {
        byte[] input = new byte[256];
        for (int i = 0; i < 256; i++) {
            input[i] = (byte) i;
        }
        byte[] substituted = GaloisField.subBytes(input);
        Set<Integer> seen = new HashSet<>();
        for (byte value : substituted) {
            assertTrue(seen.add(value & 0xFF));
        }
        assertEquals(256, seen.size());
        assertEquals(0x63, substituted[0] & 0xFF);
        assertEquals(0xED, substituted[0x53] & 0xFF);
        assertArrayEquals(input, GaloisField.inverseSubBytes(substituted));
    }

    @Test
    void mixColumnsRoundTripsForAlignedAndPartialBlocks() {
        for (int length : new int[]{0, 1, 3, 4, 8, 15, 16, 19, 64}) {
            byte[] input = new byte[length];
            for (int i = 0; i < length; i++) {
                input[i] = (byte) (i * 31 + 7);
            }
            assertArrayEquals(
                input,
                GaloisField.inverseMixColumns(GaloisField.mixColumns(input)),
                "length=" + length);
        }
    }
}
