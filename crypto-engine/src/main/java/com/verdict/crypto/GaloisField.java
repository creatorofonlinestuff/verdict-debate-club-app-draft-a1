package com.verdict.crypto;

/**
 * Arithmetic over the Galois field {@code GF(2^8)} using the AES irreducible
 * polynomial {@code x^8 + x^4 + x^3 + x + 1} ({@code 0x11B}).
 *
 * <p>Provides the field operations, the AES S-box and its inverse, and an MDS
 * column-mixing diffusion layer. All operations are byte-oriented and
 * reversible.</p>
 */
public final class GaloisField {

    public static final int POLYNOMIAL = 0x11B;
    private static final int ORDER = 256;

    private static final int[] S_BOX = new int[ORDER];
    private static final int[] INVERSE_S_BOX = new int[ORDER];

    private static final int[][] MDS = {
        {2, 3, 1, 1},
        {1, 2, 3, 1},
        {1, 1, 2, 3},
        {3, 1, 1, 2}
    };

    private static final int[][] INVERSE_MDS = {
        {14, 11, 13, 9},
        {9, 14, 11, 13},
        {13, 9, 14, 11},
        {11, 13, 9, 14}
    };

    static {
        for (int i = 0; i < ORDER; i++) {
            int inverse = i == 0 ? 0 : power(i, 254);
            int substituted = inverse
                ^ rotateLeft8(inverse, 1)
                ^ rotateLeft8(inverse, 2)
                ^ rotateLeft8(inverse, 3)
                ^ rotateLeft8(inverse, 4)
                ^ 0x63;
            S_BOX[i] = substituted & 0xFF;
            INVERSE_S_BOX[substituted & 0xFF] = i;
        }
    }

    private GaloisField() {
    }

    /**
     * Russian-peasant multiplication reduced by the AES polynomial. Works for
     * every pair of field elements without relying on a generator table.
     */
    public static int multiply(int a, int b) {
        int multiplicand = a & 0xFF;
        int multiplier = b & 0xFF;
        int product = 0;
        while (multiplier != 0) {
            if ((multiplier & 1) != 0) {
                product ^= multiplicand;
            }
            boolean overflow = (multiplicand & 0x80) != 0;
            multiplicand = (multiplicand << 1) & 0xFF;
            if (overflow) {
                multiplicand ^= POLYNOMIAL & 0xFF;
            }
            multiplier >>>= 1;
        }
        return product;
    }

    public static int inverse(int value) {
        int element = value & 0xFF;
        if (element == 0) {
            throw new IllegalArgumentException("Zero has no multiplicative inverse in GF(2^8)");
        }
        return power(element, 254);
    }

    public static int divide(int dividend, int divisor) {
        return multiply(dividend, inverse(divisor));
    }

    public static int power(int base, int exponent) {
        if (exponent < 0) {
            return power(inverse(base), -exponent);
        }
        int result = 1;
        int factor = base & 0xFF;
        int remaining = exponent;
        while (remaining > 0) {
            if ((remaining & 1) == 1) {
                result = multiply(result, factor);
            }
            factor = multiply(factor, factor);
            remaining >>= 1;
        }
        return result;
    }

    public static byte[] subBytes(byte[] input) {
        return substitute(input, S_BOX);
    }

    public static byte[] inverseSubBytes(byte[] input) {
        return substitute(input, INVERSE_S_BOX);
    }

    public static byte[] mixColumns(byte[] input) {
        return applyMatrix(input, MDS);
    }

    public static byte[] inverseMixColumns(byte[] input) {
        return applyMatrix(input, INVERSE_MDS);
    }

    private static byte[] substitute(byte[] input, int[] box) {
        if (input == null) {
            throw new IllegalArgumentException("input is required");
        }
        byte[] output = new byte[input.length];
        for (int i = 0; i < input.length; i++) {
            output[i] = (byte) box[input[i] & 0xFF];
        }
        return output;
    }

    private static byte[] applyMatrix(byte[] input, int[][] matrix) {
        if (input == null) {
            throw new IllegalArgumentException("input is required");
        }
        byte[] output = input.clone();
        for (int offset = 0; offset + 4 <= input.length; offset += 4) {
            for (int row = 0; row < 4; row++) {
                int value = 0;
                for (int column = 0; column < 4; column++) {
                    value ^= multiply(matrix[row][column], input[offset + column] & 0xFF);
                }
                output[offset + row] = (byte) value;
            }
        }
        return output;
    }

    private static int rotateLeft8(int value, int distance) {
        int element = value & 0xFF;
        return ((element << distance) | (element >>> (8 - distance))) & 0xFF;
    }
}
