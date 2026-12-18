package com.verdict.crypto;

/**
 * Unchecked failure raised by the Verdict Crypt engine.
 */
public final class CryptoException extends RuntimeException {

    public CryptoException(String message) {
        super(message);
    }

    public CryptoException(String message, Throwable cause) {
        super(message, cause);
    }
}
