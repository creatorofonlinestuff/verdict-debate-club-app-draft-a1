package com.verdict.crypto;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/**
 * Authenticated metadata needed to reconstruct the chain: the seed, the
 * executed node path and the real payload length. The header travels inside
 * the AES-GCM plaintext, so it is both encrypted and authenticated.
 */
public record EnvelopeHeader(int blockSize, int originalLength, byte[] chainSeed, List<Integer> path) {

    public static final int FORMAT_VERSION = 1;
    public static final int CHAIN_SEED_LENGTH = 32;
    public static final int MAX_PATH_LENGTH = 4096;
    public static final int MAX_BLOCK_SIZE = 1024;

    public EnvelopeHeader {
        if (blockSize < 1 || blockSize > MAX_BLOCK_SIZE) {
            throw new IllegalArgumentException("blockSize must be between 1 and " + MAX_BLOCK_SIZE);
        }
        if (originalLength < 0) {
            throw new IllegalArgumentException("originalLength must not be negative");
        }
        Objects.requireNonNull(chainSeed, "chainSeed");
        if (chainSeed.length != CHAIN_SEED_LENGTH) {
            throw new IllegalArgumentException("chainSeed must be exactly " + CHAIN_SEED_LENGTH + " bytes");
        }
        chainSeed = chainSeed.clone();
        Objects.requireNonNull(path, "path");
        if (path.isEmpty() || path.size() > MAX_PATH_LENGTH) {
            throw new IllegalArgumentException("path must contain between 1 and " + MAX_PATH_LENGTH + " nodes");
        }
        for (Integer id : path) {
            if (id == null || id < 1 || id > 0xFF) {
                throw new IllegalArgumentException("path entries must be non-zero unsigned bytes");
            }
        }
        path = List.copyOf(path);
    }

    @Override
    public byte[] chainSeed() {
        return chainSeed.clone();
    }

    public byte[] encode() {
        try {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (DataOutputStream out = new DataOutputStream(bytes)) {
                out.writeByte(FORMAT_VERSION);
                out.writeInt(blockSize);
                out.writeInt(originalLength);
                out.writeByte(chainSeed.length);
                out.write(chainSeed);
                out.writeShort(path.size());
                for (int id : path) {
                    out.writeByte(id);
                }
            }
            return bytes.toByteArray();
        } catch (IOException e) {
            throw new CryptoException("Could not encode the metadata header", e);
        }
    }

    public static EnvelopeHeader decode(byte[] encoded) {
        if (encoded == null) {
            throw new IllegalArgumentException("encoded header is required");
        }
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(encoded))) {
            int version = in.readUnsignedByte();
            if (version != FORMAT_VERSION) {
                throw new CryptoException("Unsupported header version: " + version);
            }
            int blockSize = in.readInt();
            int originalLength = in.readInt();
            int seedLength = in.readUnsignedByte();
            if (seedLength != CHAIN_SEED_LENGTH) {
                throw new CryptoException("Invalid chain seed length");
            }
            byte[] seed = in.readNBytes(seedLength);
            if (seed.length != seedLength) {
                throw new CryptoException("Truncated chain seed");
            }
            int pathLength = in.readUnsignedShort();
            List<Integer> path = new ArrayList<>(pathLength);
            for (int i = 0; i < pathLength; i++) {
                path.add(in.readUnsignedByte());
            }
            if (in.available() != 0) {
                throw new CryptoException("Unexpected trailing header bytes");
            }
            return new EnvelopeHeader(blockSize, originalLength, seed, path);
        } catch (IOException e) {
            throw new CryptoException("Could not decode the metadata header", e);
        } catch (IllegalArgumentException e) {
            throw new CryptoException("Invalid metadata header", e);
        }
    }
}
