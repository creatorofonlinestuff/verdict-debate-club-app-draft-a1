package com.verdict.crypto;

import java.math.BigInteger;

/**
 * Number-theory layer: modular exponentiation, coprime multiplication and
 * affine maps over prime moduli, backed by {@link BigInteger}.
 */
public final class ModularArithmetic {

    private ModularArithmetic() {
    }

    public static BigInteger modExp(BigInteger base, BigInteger exponent, BigInteger modulus) {
        requireModulus(modulus);
        if (base == null || exponent == null) {
            throw new IllegalArgumentException("base and exponent are required");
        }
        if (exponent.signum() < 0) {
            throw new IllegalArgumentException("exponent must not be negative");
        }
        return base.mod(modulus).modPow(exponent, modulus);
    }

    public static BigInteger modInverse(BigInteger value, BigInteger modulus) {
        requireModulus(modulus);
        if (value == null) {
            throw new IllegalArgumentException("value is required");
        }
        try {
            return value.mod(modulus).modInverse(modulus);
        } catch (ArithmeticException e) {
            throw new IllegalArgumentException("value is not coprime to the modulus", e);
        }
    }

    public static BigInteger coprimeMultiply(BigInteger value, BigInteger multiplier, BigInteger modulus) {
        requireModulus(modulus);
        if (value == null || multiplier == null) {
            throw new IllegalArgumentException("value and multiplier are required");
        }
        if (!multiplier.gcd(modulus).equals(BigInteger.ONE)) {
            throw new IllegalArgumentException("multiplier must be coprime to the modulus");
        }
        return value.multiply(multiplier).mod(modulus);
    }

    public static BigInteger affine(BigInteger value, BigInteger coefficient, BigInteger offset, BigInteger modulus) {
        requireModulus(modulus);
        if (value == null || coefficient == null || offset == null) {
            throw new IllegalArgumentException("value, coefficient and offset are required");
        }
        if (!coefficient.gcd(modulus).equals(BigInteger.ONE)) {
            throw new IllegalArgumentException("coefficient must be coprime to the modulus");
        }
        return coefficient.multiply(value).add(offset).mod(modulus);
    }

    public static BigInteger inverseAffine(BigInteger value, BigInteger coefficient, BigInteger offset, BigInteger modulus) {
        if (value == null || offset == null) {
            throw new IllegalArgumentException("value and offset are required");
        }
        BigInteger inverse = modInverse(coefficient, modulus);
        return inverse.multiply(value.subtract(offset)).mod(modulus);
    }

    private static BigInteger requireModulus(BigInteger modulus) {
        if (modulus == null || modulus.compareTo(BigInteger.TWO) < 0) {
            throw new IllegalArgumentException("modulus must be at least 2");
        }
        return modulus;
    }
}
