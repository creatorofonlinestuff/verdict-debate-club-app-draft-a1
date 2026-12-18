package com.verdict.crypto;

/**
 * Per-step execution context handed to a {@link TransformNode}.
 *
 * @param random deterministic stream unique to this node and chain position
 * @param step   zero-based position of the node inside the chain
 */
public record NodeContext(Drbg random, int step) {

    public NodeContext {
        if (random == null) {
            throw new IllegalArgumentException("random is required");
        }
        if (step < 0) {
            throw new IllegalArgumentException("step must not be negative");
        }
    }
}
