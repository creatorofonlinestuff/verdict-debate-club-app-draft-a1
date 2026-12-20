# Verdict Crypto Spec

## Judge ballots: LSAG ring signatures over Ristretto255

Each judge holds a Ristretto255 key `(x, P = xG)`. A ballot is signed as one member of the ring
`R = {P_1 … P_n}` of the panel:

- Key image `I = x · Hp(P_k)`, where `Hp(P) = h(P)·G` and `h` is SHA3-256 reduced mod the
  Ristretto order `l = 2^252 + 27742317777372353535851937790883648493`.
- For each ring member: `L_i = s_i·G + c_i·P_i`, `R_i = s_i·Hp(P_i) + c_i·I`,
  `c_{i+1} = H(m ‖ L_i ‖ R_i ‖ i)`.
- The signer closes the ring with `s_k = α − c_k·x (mod l)`.
- Verification recomputes the challenge chain and checks it closes at `c_0`.

The signature proves that *some* ring member signed. `I` is deterministic per judge: two ballots with
the same `I` are a double vote, detected without revealing which judge cast either.

Implementation: `verdict_support/src/lib/crypto/lsag.ts`.

## Sealed motion vaults: X25519 + ML-KEM-768 → HKDF-SHA3 → XChaCha20-Poly1305

For recipient `(X25519_pk, ML-KEM-768_pk)`:

1. Generate an ephemeral X25519 keypair; compute `dh = X25519(sk_e, X25519_pk)`.
2. `(kem_ct, kem_ss) = ML-KEM-768.Encapsulate(ML-KEM-768_pk)`.
3. `K = HKDF-SHA3-256(dh ‖ kem_ss, salt = SHA3-256(eph_pk ‖ kem_ct), info = "verdict-motion-vault-v1", 32)`.
4. `ct = XChaCha20-Poly1305(K, nonce, aad = "v1:" ‖ label).Encrypt(motion)`.

A sealed round vault holds one ciphertext per motion; it is released from its round onward. An
attacker must break both X25519 and ML-KEM-768 to read it.

Implementation: `verdict_support/src/lib/crypto/hybrid-vault.ts`.

## Tabulation ledger: SHA3-256 Sparse Merkle tree

- 256-bit key space; `keyHash = SHA3-256(record id)`.
- `leaf = SHA3-256(0x00 ‖ keyHash ‖ valueHash)`; `node = SHA3-256(0x01 ‖ left ‖ right)`.
- `valueHash = SHA3-256(JSON(value))`; empty leaves are a fixed default hash folded up the tree.
- Each pairing/result appends a leaf; the root commits to the round and an inclusion proof lets one
  room be re-verified independently.

Implementation: `verdict_support/src/lib/crypto/merkle-ledger.ts`.

## Dependencies

`@noble/curves` (Ristretto255, X25519), `@noble/post-quantum` (ML-KEM-768),
`@noble/ciphers` (XChaCha20-Poly1305), `@noble/hashes` (SHA3-256, HKDF).
