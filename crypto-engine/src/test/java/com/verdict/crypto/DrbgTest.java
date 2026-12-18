package com.verdict.crypto;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import org.junit.jupiter.api.Test;

class DrbgTest {

    @Test
    void sameSeedProducesSameStream() {
        Drbg first = Drbg.fromSeed("seed".getBytes(StandardCharsets.UTF_8));
        Drbg second = Drbg.fromSeed("seed".getBytes(StandardCharsets.UTF_8));
        assertArrayEquals(first.nextBytes(64), second.nextBytes(64));
    }

    @Test
    void differentSeedsDiverge() {
        byte[] first = Drbg.fromSeed("a".getBytes(StandardCharsets.UTF_8)).nextBytes(64);
        byte[] second = Drbg.fromSeed("b".getBytes(StandardCharsets.UTF_8)).nextBytes(64);
        assertFalse(Arrays.equals(first, second));
    }

    @Test
    void forksAreOrderIndependentAndLabelSeparated() {
        Drbg root = Drbg.fromSeed("root".getBytes(StandardCharsets.UTF_8));
        byte[] first = root.fork("alpha").nextBytes(32);
        byte[] second = root.fork("beta").nextBytes(32);

        Drbg otherOrder = Drbg.fromSeed("root".getBytes(StandardCharsets.UTF_8));
        byte[] secondAgain = otherOrder.fork("beta").nextBytes(32);
        byte[] firstAgain = otherOrder.fork("alpha").nextBytes(32);

        assertArrayEquals(first, firstAgain);
        assertArrayEquals(second, secondAgain);
        assertFalse(Arrays.equals(first, second));
    }

    @Test
    void nextIntStaysWithinBoundsAndCoversTheRange() {
        Drbg random = Drbg.fromSeed("range".getBytes(StandardCharsets.UTF_8));
        boolean[] seen = new boolean[7];
        for (int i = 0; i < 500; i++) {
            int value = random.nextInt(7);
            assertTrue(value >= 0 && value < 7);
            seen[value] = true;
        }
        for (boolean value : seen) {
            assertTrue(value);
        }
    }

    @Test
    void nextIntRejectsNonPositiveBounds() {
        Drbg random = Drbg.fromSeed("invalid".getBytes(StandardCharsets.UTF_8));
        assertThrows(IllegalArgumentException.class, () -> random.nextInt(0));
        assertThrows(IllegalArgumentException.class, () -> random.nextInt(-5));
    }
}
