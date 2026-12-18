package com.verdict.crypto;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.math.BigInteger;
import org.junit.jupiter.api.Test;

class ModularArithmeticTest {

    private static final BigInteger PRIME = BigInteger.valueOf(257);

    @Test
    void modularExponentiationMatchesKnownValue() {
        assertEquals(
            BigInteger.valueOf(24),
            ModularArithmetic.modExp(BigInteger.TWO, BigInteger.TEN, BigInteger.valueOf(1000)));
    }

    @Test
    void fermatLittleTheoremHoldsForPrimeModulus() {
        BigInteger base = BigInteger.valueOf(3);
        assertEquals(BigInteger.ONE, ModularArithmetic.modExp(base, PRIME.subtract(BigInteger.ONE), PRIME));
    }

    @Test
    void affineTransformRoundTrips() {
        BigInteger coefficient = BigInteger.valueOf(91);
        BigInteger offset = BigInteger.valueOf(17);
        for (int value = 0; value < 257; value++) {
            BigInteger input = BigInteger.valueOf(value);
            BigInteger transformed = ModularArithmetic.affine(input, coefficient, offset, PRIME);
            assertEquals(input, ModularArithmetic.inverseAffine(transformed, coefficient, offset, PRIME));
        }
    }

    @Test
    void coprimeMultiplicationRoundTrips() {
        BigInteger multiplier = BigInteger.valueOf(45);
        BigInteger inverse = ModularArithmetic.modInverse(multiplier, PRIME);
        BigInteger value = BigInteger.valueOf(123);
        BigInteger product = ModularArithmetic.coprimeMultiply(value, multiplier, PRIME);
        assertEquals(value, ModularArithmetic.coprimeMultiply(product, inverse, PRIME));
    }

    @Test
    void rejectsNonCoprimeMultiplier() {
        assertThrows(
            IllegalArgumentException.class,
            () -> ModularArithmetic.coprimeMultiply(BigInteger.ONE, BigInteger.valueOf(4), BigInteger.valueOf(8)));
    }

    @Test
    void rejectsInvalidModulusAndNegativeExponent() {
        assertThrows(
            IllegalArgumentException.class,
            () -> ModularArithmetic.modExp(BigInteger.ONE, BigInteger.ONE, BigInteger.ONE));
        assertThrows(
            IllegalArgumentException.class,
            () -> ModularArithmetic.modExp(BigInteger.TWO, BigInteger.valueOf(-1), PRIME));
    }
}
