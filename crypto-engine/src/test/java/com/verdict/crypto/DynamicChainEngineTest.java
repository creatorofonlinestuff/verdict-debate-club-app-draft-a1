package com.verdict.crypto;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

class DynamicChainEngineTest {

    private static final int BLOCK_SIZE = 16;
    private final DynamicChainEngine engine = new DynamicChainEngine(new NodeRegistry(), 48, 20);

    @Test
    void forwardAndReverseRoundTripForManyLengths() {
        byte[] seed = "chain-seed-0123456789abcdef0123456789".getBytes(StandardCharsets.UTF_8);
        for (int length : new int[]{0, 1, 15, 16, 17, 255, 1024, 4096}) {
            byte[] payload = new byte[length];
            for (int i = 0; i < length; i++) {
                payload[i] = (byte) (i * 37 + 11);
            }
            ChainResult result = engine.forward(payload, seed, BLOCK_SIZE);
            assertArrayEquals(
                payload,
                engine.reverse(result.data(), seed, result.path(), result.originalLength(), BLOCK_SIZE),
                "length=" + length);
        }
    }

    @Test
    void forwardAndReverseRoundTripAcrossManySeeds() {
        int[] lengths = {0, 1, 5, 15, 16, 17, 33, 48, 100};
        for (int seedIndex = 0; seedIndex < 40; seedIndex++) {
            byte[] seed = ("verdict-stress-seed-" + seedIndex).getBytes(StandardCharsets.UTF_8);
            for (int length : lengths) {
                byte[] payload = new byte[length];
                for (int i = 0; i < length; i++) {
                    payload[i] = (byte) (seedIndex * 31 + i * 7);
                }
                ChainResult result = engine.forward(payload, seed, BLOCK_SIZE);
                assertArrayEquals(
                    payload,
                    engine.reverse(result.data(), seed, result.path(), result.originalLength(), BLOCK_SIZE),
                    "seed=" + seedIndex + " length=" + length);
            }
        }
    }

    @Test
    void chaffingAlignsToBlockBoundaryAndPreservesLength() {
        byte[] payload = "the quick brown fox".getBytes(StandardCharsets.UTF_8);
        ChainResult result = engine.forward(payload, "verdict-chain-seed".getBytes(StandardCharsets.UTF_8), 32);
        assertEquals(0, result.data().length % 32);
        assertTrue(result.data().length >= payload.length);
        assertEquals(payload.length, result.originalLength());
    }

    @Test
    void chainDepthIsBoundedAndNonEmpty() {
        for (int i = 0; i < 50; i++) {
            byte[] seed = ("verdict-chain-depth-" + i).getBytes(StandardCharsets.UTF_8);
            ChainResult result = engine.forward(new byte[64], seed, BLOCK_SIZE);
            assertFalse(result.path().isEmpty());
            assertTrue(result.path().size() <= 48);
        }
    }

    @Test
    void differentSeedsProduceDifferentPaths() {
        Set<String> paths = new HashSet<>();
        for (int i = 0; i < 12; i++) {
            ChainResult result = engine.forward(new byte[32], ("verdict-chain-path-" + i).getBytes(StandardCharsets.UTF_8), BLOCK_SIZE);
            paths.add(result.path().toString());
        }
        assertTrue(paths.size() > 1);
    }

    @Test
    void reversingWithTheWrongSeedDoesNotRestoreThePayload() {
        byte[] payload = "authenticated payload".getBytes(StandardCharsets.UTF_8);
        ChainResult result = engine.forward(payload, "verdict-right-seed".getBytes(StandardCharsets.UTF_8), BLOCK_SIZE);
        byte[] wrong = engine.reverse(
            result.data(),
            "verdict-wrong-seed".getBytes(StandardCharsets.UTF_8),
            result.path(),
            result.originalLength(),
            BLOCK_SIZE);
        assertFalse(Arrays.equals(payload, wrong));
    }

    @Test
    void reverseRejectsInvalidMetadata() {
        byte[] seed = "verdict-chain-seed".getBytes(StandardCharsets.UTF_8);
        assertThrows(CryptoException.class, () -> engine.reverse(new byte[16], seed, List.of(), 4, BLOCK_SIZE));
        assertThrows(CryptoException.class, () -> engine.reverse(new byte[15], seed, List.of(1), 4, BLOCK_SIZE));
        assertThrows(CryptoException.class, () -> engine.reverse(new byte[16], seed, List.of(1), 17, BLOCK_SIZE));
        assertThrows(CryptoException.class, () -> engine.reverse(new byte[16], seed, List.of(99), 4, BLOCK_SIZE));
    }
}
