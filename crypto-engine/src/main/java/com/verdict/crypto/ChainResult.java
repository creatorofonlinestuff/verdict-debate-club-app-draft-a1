package com.verdict.crypto;

import java.util.List;

/**
 * Output of one forward chain execution.
 *
 * @param data           chaffed payload, aligned to the block size
 * @param path           ordered node ids that were executed
 * @param originalLength real payload length before chaffing
 */
public record ChainResult(byte[] data, List<Integer> path, int originalLength) {

    public ChainResult {
        if (data == null || path == null) {
            throw new IllegalArgumentException("data and path are required");
        }
        if (originalLength < 0 || originalLength > data.length) {
            throw new IllegalArgumentException("originalLength must fit inside the chaffed payload");
        }
        data = data.clone();
        path = List.copyOf(path);
    }

    @Override
    public byte[] data() {
        return data.clone();
    }
}
