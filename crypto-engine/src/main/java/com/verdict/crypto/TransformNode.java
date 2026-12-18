package com.verdict.crypto;

import java.util.function.BiFunction;

/**
 * One reversible link of the dynamic chain.
 *
 * <p>Every node is a bijection over byte arrays: {@link #inverse} must undo
 * exactly what {@link #forward} did when both receive an equivalent
 * {@link NodeContext}. Implementations derive their parameters from the
 * context stream, so no secret parameters need to travel in the metadata
 * header.</p>
 */
public interface TransformNode {

    String id();

    int idByte();

    byte[] forward(byte[] input, NodeContext context);

    byte[] inverse(byte[] input, NodeContext context);

    /**
     * Builds a node from lambda expressions, which is how the engine generates
     * parameterized nodes at runtime.
     */
    static TransformNode of(int idByte,
                            String id,
                            BiFunction<byte[], NodeContext, byte[]> forwardFn,
                            BiFunction<byte[], NodeContext, byte[]> inverseFn) {
        if (idByte <= 0 || idByte > 0xFF) {
            throw new IllegalArgumentException("idByte must fit in an unsigned byte and be non-zero");
        }
        if (id == null || id.isBlank()) {
            throw new IllegalArgumentException("id is required");
        }
        if (forwardFn == null || inverseFn == null) {
            throw new IllegalArgumentException("forward and inverse functions are required");
        }
        return new TransformNode() {
            @Override
            public String id() {
                return id;
            }

            @Override
            public int idByte() {
                return idByte;
            }

            @Override
            public byte[] forward(byte[] input, NodeContext context) {
                return forwardFn.apply(input, context);
            }

            @Override
            public byte[] inverse(byte[] input, NodeContext context) {
                return inverseFn.apply(input, context);
            }
        };
    }
}
