// SHA3-256 Sparse Merkle tree and the tabulation ledger. Every pairing and
// result is a leaf keyed by its record id; the root commits to the whole round
// and an inclusion proof lets anyone re-check one room without the rest.

import { sha3_256 } from '@noble/hashes/sha3.js';
import { concat, fromHex, toHex, utf8 } from './bytes';

const DEPTH = 256;

const EMPTY_LEAF: Uint8Array = sha3_256(utf8('verdict-smt:empty'));
const DEFAULTS: Uint8Array[] = (() => {
  const list: Uint8Array[] = [EMPTY_LEAF];
  for (let depth = 1; depth <= DEPTH; depth += 1) list.push(sha3_256(concat(new Uint8Array([1]), list[depth - 1], list[depth - 1])));
  return list;
})();

const leafHash = (key: Uint8Array, valueHash: Uint8Array): Uint8Array => sha3_256(concat(new Uint8Array([0]), key, valueHash));
const nodeHash = (left: Uint8Array, right: Uint8Array): Uint8Array => sha3_256(concat(new Uint8Array([1]), left, right));
const keyBytes = (key: string): Uint8Array => sha3_256(utf8(String(key)));
const pathOf = (keyHash: Uint8Array): bigint => BigInt(`0x${toHex(keyHash)}`);

export type MerkleProof = { key: string; keyHash: string; valueHash: string; siblings: string[]; root: string };

export class SparseMerkleTree {
  private leaves = new Map<string, Uint8Array>();
  private levels: Map<bigint, Uint8Array>[] = [];
  private rootValue: Uint8Array = DEFAULTS[DEPTH];
  private dirty = false;

  // Insertions only touch the leaf set; the 256-level rebuild happens once,
  // lazily, when a root or proof is actually requested. Building a queue root
  // from n entries is then O(n) tree work instead of O(n^2).
  set(key: string, valueHash: Uint8Array): void {
    this.leaves.set(toHex(keyBytes(key)), valueHash);
    this.dirty = true;
  }

  delete(key: string): void {
    this.leaves.delete(toHex(keyBytes(key)));
    this.dirty = true;
  }

  private ensure(): void {
    if (!this.dirty) return;
    this.rebuild();
    this.dirty = false;
  }

  private rebuild(): void {
    const levels: Map<bigint, Uint8Array>[] = Array.from({ length: DEPTH + 1 }, () => new Map<bigint, Uint8Array>());
    for (const [keyHashHex, valueHash] of this.leaves) {
      levels[0].set(BigInt(`0x${keyHashHex}`), leafHash(fromHex(keyHashHex), valueHash));
    }
    for (let depth = 0; depth < DEPTH; depth += 1) {
      for (const [path, hash] of levels[depth]) {
        const parent = path >> 1n;
        if (levels[depth + 1].has(parent)) continue;
        const sibling = levels[depth].get(path ^ 1n) ?? DEFAULTS[depth];
        const right = (path & 1n) === 1n;
        levels[depth + 1].set(parent, nodeHash(right ? sibling : hash, right ? hash : sibling));
      }
    }
    this.levels = levels;
    this.rootValue = levels[DEPTH].get(0n) ?? DEFAULTS[DEPTH];
  }

  root(): string {
    this.ensure();
    return toHex(this.rootValue);
  }

  get size(): number {
    return this.leaves.size;
  }

  /** Inclusion proof, or null when the key has no leaf. */
  prove(key: string): MerkleProof | null {
    this.ensure();
    const keyHash = keyBytes(key);
    const valueHash = this.leaves.get(toHex(keyHash));
    if (!valueHash) return null;
    const path = pathOf(keyHash);
    const siblings: string[] = [];
    for (let depth = 0; depth < DEPTH; depth += 1) {
      const siblingPath = (path >> BigInt(depth)) ^ 1n;
      siblings.push(toHex(this.levels[depth].get(siblingPath) ?? DEFAULTS[depth]));
    }
    return { key, keyHash: toHex(keyHash), valueHash: toHex(valueHash), siblings, root: this.root() };
  }
}

export function verifyMerkleProof(proof: MerkleProof): boolean {
  try {
    if (!proof || proof.siblings.length !== DEPTH) return false;
    const keyHash = fromHex(proof.keyHash);
    const path = pathOf(keyHash);
    let current = leafHash(keyHash, fromHex(proof.valueHash));
    for (let depth = 0; depth < DEPTH; depth += 1) {
      const sibling = fromHex(proof.siblings[depth]);
      current = ((path >> BigInt(depth)) & 1n) === 1n ? nodeHash(sibling, current) : nodeHash(current, sibling);
    }
    return toHex(current) === proof.root;
  } catch {
    return false;
  }
}

export type LedgerRecord = { key: string; value: unknown; recordedAt: string; valueHash: string };

export class TabulationLedger {
  private tree = new SparseMerkleTree();
  private entries = new Map<string, LedgerRecord>();

  append(key: string, value: unknown, now?: Date): { root: string; proof: MerkleProof | null } {
    const valueHash = sha3_256(utf8(JSON.stringify(value)));
    this.entries.set(String(key), { key: String(key), value, recordedAt: (now ?? new Date()).toISOString(), valueHash: toHex(valueHash) });
    this.tree.set(String(key), valueHash);
    return { root: this.tree.root(), proof: this.tree.prove(String(key)) };
  }

  root(): string {
    return this.tree.root();
  }

  get size(): number {
    return this.entries.size;
  }

  prove(key: string): MerkleProof | null {
    return this.tree.prove(String(key));
  }

  records(): LedgerRecord[] {
    return [...this.entries.values()];
  }

  toJson(): { version: 1; root: string; records: LedgerRecord[] } {
    return { version: 1, root: this.root(), records: this.records() };
  }

  static fromRecords(records: { key: string; value: unknown; recordedAt?: string }[]): TabulationLedger {
    const ledger = new TabulationLedger();
    for (const record of records) ledger.append(record.key, record.value);
    return ledger;
  }
}
