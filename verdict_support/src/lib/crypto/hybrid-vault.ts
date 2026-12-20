// Sealed motion vaults: a post-quantum hybrid KEM (X25519 + ML-KEM-768)
// derives a 256-bit key via HKDF-SHA3, and the motion is encrypted with
// XChaCha20-Poly1305. An attacker must break both KEMs to read a sealed motion,
// and the label is authenticated as associated data.

import { x25519 } from '@noble/curves/ed25519.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha3_256 } from '@noble/hashes/sha3.js';
import { concat, fromHex, fromUtf8, randomBytes, toHex, utf8 } from './bytes';

export type VaultKeypair = { x25519Secret: string; x25519Public: string; mlKemSecret: string; mlKemPublic: string };
export type VaultPublicKey = { x25519Public: string; mlKemPublic: string };
export type VaultSecretKey = { x25519Secret: string; mlKemSecret: string };

export type SealedVault = {
  version: 1;
  label: string;
  ephemeralX25519: string;
  mlKemCiphertext: string;
  nonce: string;
  ciphertext: string;
  createdAt: string;
};

export type SealedRoundVault = { round: number; createdAt: string; vaults: Record<string, SealedVault> };

const INFO = utf8('verdict-motion-vault-v1');

export function generateVaultKeypair(): VaultKeypair {
  const xSecret = randomBytes(32);
  const kem = ml_kem768.keygen();
  return {
    x25519Secret: toHex(xSecret),
    x25519Public: toHex(x25519.getPublicKey(xSecret)),
    mlKemSecret: toHex(kem.secretKey),
    mlKemPublic: toHex(kem.publicKey),
  };
}

export const publicKeyOf = (keypair: VaultKeypair): VaultPublicKey => ({ x25519Public: keypair.x25519Public, mlKemPublic: keypair.mlKemPublic });
export const secretKeyOf = (keypair: VaultKeypair): VaultSecretKey => ({ x25519Secret: keypair.x25519Secret, mlKemSecret: keypair.mlKemSecret });

function deriveKey(dh: Uint8Array, kemShared: Uint8Array, ephemeralPublic: Uint8Array, kemCiphertext: Uint8Array): Uint8Array {
  const salt = sha3_256(concat(ephemeralPublic, kemCiphertext));
  return hkdf(sha3_256, concat(dh, kemShared), salt, INFO, 32);
}

const aad = (label: string): Uint8Array => utf8(`v1:${label}`);

export function sealMotion(motion: string, recipient: VaultPublicKey, options: { label?: string; createdAt?: string } = {}): SealedVault {
  const label = String(options.label ?? '').slice(0, 120);
  const ephemeralSecret = randomBytes(32);
  const ephemeralPublic = x25519.getPublicKey(ephemeralSecret);
  const dh = x25519.getSharedSecret(ephemeralSecret, fromHex(recipient.x25519Public));
  const kem = ml_kem768.encapsulate(fromHex(recipient.mlKemPublic));
  const key = deriveKey(dh, kem.sharedSecret, ephemeralPublic, kem.cipherText);
  const nonce = randomBytes(24);
  const ciphertext = xchacha20poly1305(key, nonce, aad(label)).encrypt(utf8(motion));
  return {
    version: 1,
    label,
    ephemeralX25519: toHex(ephemeralPublic),
    mlKemCiphertext: toHex(kem.cipherText),
    nonce: toHex(nonce),
    ciphertext: toHex(ciphertext),
    createdAt: options.createdAt ?? new Date().toISOString(),
  };
}

export function openMotion(vault: SealedVault, recipient: VaultSecretKey): string {
  if (!vault || vault.version !== 1) throw new Error('Unsupported vault version.');
  const ephemeralPublic = fromHex(vault.ephemeralX25519);
  const kemCiphertext = fromHex(vault.mlKemCiphertext);
  const dh = x25519.getSharedSecret(fromHex(recipient.x25519Secret), ephemeralPublic);
  const kemShared = ml_kem768.decapsulate(kemCiphertext, fromHex(recipient.mlKemSecret));
  const key = deriveKey(dh, kemShared, ephemeralPublic, kemCiphertext);
  return fromUtf8(xchacha20poly1305(key, fromHex(vault.nonce), aad(vault.label)).decrypt(fromHex(vault.ciphertext)));
}

/** Seal every motion of a round; nothing is readable until the round starts. */
export function sealRoundMotions(round: number, motions: { id: string; text: string }[], recipient: VaultPublicKey, now?: Date): SealedRoundVault {
  const createdAt = (now ?? new Date()).toISOString();
  const vaults: Record<string, SealedVault> = {};
  for (const motion of motions.slice(0, 100)) {
    if (!motion?.id) continue;
    vaults[motion.id] = sealMotion(String(motion.text ?? ''), recipient, { label: `round-${round}:${motion.id}`, createdAt });
  }
  return { round, createdAt, vaults };
}

export function openRoundMotion(vault: SealedRoundVault, motionId: string, recipient: VaultSecretKey): string {
  const sealed = vault.vaults[motionId];
  if (!sealed) throw new Error('No sealed motion with that id in this round.');
  return openMotion(sealed, recipient);
}

/** A vault is released only from its round onward. */
export function isVaultReleased(vault: SealedRoundVault, currentRound: number): boolean {
  return Number(currentRound) >= Number(vault.round);
}
