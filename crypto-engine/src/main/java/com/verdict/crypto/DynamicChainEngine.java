package com.verdict.crypto;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/**
 * Executes the polymorphic transformation chain.
 *
 * <p>The chain is a bounded random walk over the node registry: a depth is
 * chosen with a geometric early-exit rule, every step routes to a different
 * node, and the executed path is recorded. Execution is iterative, so the
 * depth is limited by policy rather than by the call stack. The result is
 * padded to a block boundary with high-entropy filler.</p>
 */
public final class DynamicChainEngine {

    public static final int DEFAULT_MAX_DEPTH = 64;
    public static final int ABSOLUTE_MAX_DEPTH = 4096;
    public static final int DEFAULT_EARLY_EXIT_PERCENT = 18;

    private final NodeRegistry registry;
    private final int maxDepth;
    private final int earlyExitPercent;

    public DynamicChainEngine(NodeRegistry registry) {
        this(registry, DEFAULT_MAX_DEPTH, DEFAULT_EARLY_EXIT_PERCENT);
    }

    public DynamicChainEngine(NodeRegistry registry, int maxDepth, int earlyExitPercent) {
        this.registry = Objects.requireNonNull(registry, "registry");
        if (maxDepth < 1 || maxDepth > ABSOLUTE_MAX_DEPTH) {
            throw new IllegalArgumentException("maxDepth must be between 1 and " + ABSOLUTE_MAX_DEPTH);
        }
        if (earlyExitPercent < 0 || earlyExitPercent > 100) {
            throw new IllegalArgumentException("earlyExitPercent must be between 0 and 100");
        }
        this.maxDepth = maxDepth;
        this.earlyExitPercent = earlyExitPercent;
    }

    public ChainResult forward(byte[] payload, byte[] chainSeed, int blockSize) {
        if (payload == null) {
            throw new IllegalArgumentException("payload is required");
        }
        Drbg root = Drbg.fromSeed(requireSeed(chainSeed));
        Drbg selector = root.fork("chain-selector");
        int depth = chooseDepth(selector);
        int current = selector.nextInt(registry.size());
        List<Integer> path = new ArrayList<>(depth);
        byte[] data = Chaffing.pad(payload, blockSize, root.fork("chaffing"));

        for (int step = 0; step < depth; step++) {
            TransformNode node = registry.byIndex(current);
            data = node.forward(data, new NodeContext(root.fork(node.id() + "#" + step), step));
            path.add(node.idByte());
            if (registry.size() > 1) {
                current = (current + 1 + selector.nextInt(registry.size() - 1)) % registry.size();
            }
        }

        return new ChainResult(data, path, payload.length);
    }

    public byte[] reverse(byte[] padded, byte[] chainSeed, List<Integer> path, int originalLength, int blockSize) {
        if (padded == null || path == null) {
            throw new IllegalArgumentException("padded data and path are required");
        }
        if (path.isEmpty() || path.size() > ABSOLUTE_MAX_DEPTH) {
            throw new CryptoException("Invalid chain path");
        }
        if (blockSize < 1 || padded.length % blockSize != 0) {
            throw new CryptoException("Invalid padded payload length");
        }

        Drbg root = Drbg.fromSeed(requireSeed(chainSeed));
        byte[] data = padded.clone();
        for (int step = path.size() - 1; step >= 0; step--) {
            TransformNode node = registry.byId(path.get(step));
            data = node.inverse(data, new NodeContext(root.fork(node.id() + "#" + step), step));
        }
        return Chaffing.strip(data, originalLength);
    }

    private int chooseDepth(Drbg selector) {
        int depth = 1;
        while (depth < maxDepth && selector.nextInt(100) >= earlyExitPercent) {
            depth++;
        }
        return depth;
    }

    private static byte[] requireSeed(byte[] chainSeed) {
        if (chainSeed == null || chainSeed.length < 16) {
            throw new IllegalArgumentException("chainSeed must be at least 16 bytes");
        }
        return chainSeed;
    }
}
