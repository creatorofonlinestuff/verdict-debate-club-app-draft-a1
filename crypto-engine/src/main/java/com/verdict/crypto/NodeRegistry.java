package com.verdict.crypto;

import java.math.BigInteger;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Registry of the available chain nodes.
 *
 * <p>Nodes {@code 1..4} are the named stages of the state machine
 * (permutation, keystream XOR, Galois diffusion, modular affine). Nodes
 * {@code 16..} are generated lambda nodes. Every node derives its parameters
 * from the {@link NodeContext} stream, so the same node behaves differently at
 * each chain position while remaining perfectly reversible.</p>
 */
public final class NodeRegistry {

    private static final int MODULAR_PRIME = 251;

    private final List<TransformNode> nodes;
    private final Map<Integer, TransformNode> nodesById;

    public NodeRegistry() {
        List<TransformNode> built = new ArrayList<>();
        built.add(TransformNode.of(1, "permutation", NodeRegistry::permute, NodeRegistry::unpermute));
        built.add(TransformNode.of(2, "keystream-xor", NodeRegistry::xorKeystream, NodeRegistry::xorKeystream));
        built.add(TransformNode.of(3, "galois-diffusion", NodeRegistry::galoisForward, NodeRegistry::galoisInverse));
        built.add(TransformNode.of(4, "modular-affine", NodeRegistry::modularForward, NodeRegistry::modularInverse));

        built.add(TransformNode.of(16, "lambda-rotate-xor", NodeRegistry::rotateXor, NodeRegistry::inverseRotateXor));
        built.add(TransformNode.of(17, "lambda-add-xor", NodeRegistry::addXor, NodeRegistry::inverseAddXor));
        built.add(TransformNode.of(18, "lambda-nibble-xor", NodeRegistry::nibbleXor, NodeRegistry::inverseNibbleXor));

        this.nodes = List.copyOf(built);
        Map<Integer, TransformNode> byId = new HashMap<>();
        for (TransformNode node : this.nodes) {
            if (byId.put(node.idByte(), node) != null) {
                throw new IllegalStateException("Duplicate transform node id: " + node.idByte());
            }
        }
        this.nodesById = Map.copyOf(byId);
    }

    public int size() {
        return nodes.size();
    }

    public TransformNode byIndex(int index) {
        return nodes.get(Math.floorMod(index, nodes.size()));
    }

    public TransformNode byId(int idByte) {
        TransformNode node = nodesById.get(idByte);
        if (node == null) {
            throw new CryptoException("Unknown transform node: " + idByte);
        }
        return node;
    }

    private static int[] shuffledIndices(int length, Drbg random) {
        int[] order = new int[length];
        for (int i = 0; i < length; i++) {
            order[i] = i;
        }
        for (int i = length - 1; i > 0; i--) {
            int j = random.nextInt(i + 1);
            int swap = order[i];
            order[i] = order[j];
            order[j] = swap;
        }
        return order;
    }

    private static byte[] permute(byte[] input, NodeContext context) {
        int[] order = shuffledIndices(input.length, context.random());
        byte[] output = new byte[input.length];
        for (int i = 0; i < input.length; i++) {
            output[i] = input[order[i]];
        }
        return output;
    }

    private static byte[] unpermute(byte[] input, NodeContext context) {
        int[] order = shuffledIndices(input.length, context.random());
        byte[] output = new byte[input.length];
        for (int i = 0; i < input.length; i++) {
            output[order[i]] = input[i];
        }
        return output;
    }

    private static byte[] xorKeystream(byte[] input, NodeContext context) {
        byte[] key = context.random().nextBytes(input.length);
        byte[] output = input.clone();
        for (int i = 0; i < output.length; i++) {
            output[i] ^= key[i];
        }
        return output;
    }

    private static byte[] galoisForward(byte[] input, NodeContext context) {
        Drbg random = context.random();
        int multiplier = (random.nextInt(127) << 1) | 1;
        int constant = random.nextInt(256);
        byte[] substituted = new byte[input.length];
        for (int i = 0; i < input.length; i++) {
            substituted[i] = (byte) (GaloisField.multiply(input[i] & 0xFF, multiplier) ^ constant);
        }
        return GaloisField.mixColumns(substituted);
    }

    private static byte[] galoisInverse(byte[] input, NodeContext context) {
        Drbg random = context.random();
        int multiplier = (random.nextInt(127) << 1) | 1;
        int constant = random.nextInt(256);
        int inverseMultiplier = GaloisField.inverse(multiplier);
        byte[] mixed = GaloisField.inverseMixColumns(input);
        byte[] restored = new byte[mixed.length];
        for (int i = 0; i < mixed.length; i++) {
            restored[i] = (byte) GaloisField.multiply((mixed[i] & 0xFF) ^ constant, inverseMultiplier);
        }
        return restored;
    }

    private static byte[] modularForward(byte[] input, NodeContext context) {
        Drbg random = context.random();
        BigInteger modulus = BigInteger.valueOf(MODULAR_PRIME);
        BigInteger coefficient = BigInteger.valueOf(random.nextInt(MODULAR_PRIME - 1) + 1);
        BigInteger offset = BigInteger.valueOf(random.nextInt(MODULAR_PRIME));
        byte[] output = input.clone();
        for (int i = 0; i < output.length; i++) {
            int value = output[i] & 0xFF;
            if (value < MODULAR_PRIME) {
                output[i] = (byte) ModularArithmetic
                    .affine(BigInteger.valueOf(value), coefficient, offset, modulus)
                    .intValue();
            }
        }
        return output;
    }

    private static byte[] modularInverse(byte[] input, NodeContext context) {
        Drbg random = context.random();
        BigInteger modulus = BigInteger.valueOf(MODULAR_PRIME);
        BigInteger coefficient = BigInteger.valueOf(random.nextInt(MODULAR_PRIME - 1) + 1);
        BigInteger offset = BigInteger.valueOf(random.nextInt(MODULAR_PRIME));
        byte[] output = input.clone();
        for (int i = 0; i < output.length; i++) {
            int value = output[i] & 0xFF;
            if (value < MODULAR_PRIME) {
                output[i] = (byte) ModularArithmetic
                    .inverseAffine(BigInteger.valueOf(value), coefficient, offset, modulus)
                    .intValue();
            }
        }
        return output;
    }

    private static byte[] rotateXor(byte[] input, NodeContext context) {
        Drbg random = context.random();
        int shift = random.nextInt(7) + 1;
        byte[] key = random.nextBytes(input.length);
        byte[] output = new byte[input.length];
        for (int i = 0; i < input.length; i++) {
            output[i] = (byte) rotateLeft8((input[i] ^ key[i]) & 0xFF, shift);
        }
        return output;
    }

    private static byte[] inverseRotateXor(byte[] input, NodeContext context) {
        Drbg random = context.random();
        int shift = random.nextInt(7) + 1;
        byte[] key = random.nextBytes(input.length);
        byte[] output = new byte[input.length];
        for (int i = 0; i < input.length; i++) {
            output[i] = (byte) (rotateRight8(input[i] & 0xFF, shift) ^ (key[i] & 0xFF));
        }
        return output;
    }

    private static byte[] addXor(byte[] input, NodeContext context) {
        byte[] key = context.random().nextBytes(input.length);
        byte[] output = new byte[input.length];
        for (int i = 0; i < input.length; i++) {
            output[i] = (byte) ((input[i] + key[i]) & 0xFF);
        }
        return output;
    }

    private static byte[] inverseAddXor(byte[] input, NodeContext context) {
        byte[] key = context.random().nextBytes(input.length);
        byte[] output = new byte[input.length];
        for (int i = 0; i < input.length; i++) {
            output[i] = (byte) ((input[i] - key[i]) & 0xFF);
        }
        return output;
    }

    private static byte[] nibbleXor(byte[] input, NodeContext context) {
        byte[] key = context.random().nextBytes(input.length);
        byte[] output = new byte[input.length];
        for (int i = 0; i < input.length; i++) {
            output[i] = (byte) (swapNibbles(input[i] & 0xFF) ^ (key[i] & 0xFF));
        }
        return output;
    }

    private static byte[] inverseNibbleXor(byte[] input, NodeContext context) {
        byte[] key = context.random().nextBytes(input.length);
        byte[] output = new byte[input.length];
        for (int i = 0; i < input.length; i++) {
            output[i] = (byte) swapNibbles((input[i] ^ key[i]) & 0xFF);
        }
        return output;
    }

    private static int swapNibbles(int value) {
        return ((value & 0x0F) << 4) | ((value >>> 4) & 0x0F);
    }

    private static int rotateLeft8(int value, int distance) {
        int element = value & 0xFF;
        return ((element << distance) | (element >>> (8 - distance))) & 0xFF;
    }

    private static int rotateRight8(int value, int distance) {
        int element = value & 0xFF;
        return ((element >>> distance) | (element << (8 - distance))) & 0xFF;
    }
}
