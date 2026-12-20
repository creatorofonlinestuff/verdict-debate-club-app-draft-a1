// Linkable Spontaneous Anonymous Group (LSAG) ring signatures over
// Ristretto255. A judge signs a ballot as one member of a ring of judge keys:
// the signature proves that *some* ring member signed, without revealing which,
// while the key image I is deterministically derived from the signer's key.
// Two signatures with the same key image reveal a double vote without
// unmasking the judge.

import { ristretto255 } from '@noble/curves/ed25519.js';
import { sha3_256 } from '@noble/hashes/sha3.js';
import { concat, fromHex, fromUtf8, randomBytes, toHex, utf8 } from './bytes';

const Point = ristretto255.Point;
export const RISTRETTO_ORDER = 2n ** 252n + 27742317777372353535851937790883648493n;

export type JudgeKey = { secret: string; publicKey: string };
export type LsagSignature = {
  version: 1;
  message: string;
  messageHash: string;
  ring: string[];
  keyImage: string;
  c0: string;
  responses: string[];
};

const scalarFromBytes = (bytes: Uint8Array): bigint => {
  const value = BigInt(`0x${toHex(bytes)}`) % (RISTRETTO_ORDER - 1n);
  return value + 1n;
};

const hashToScalar = (domain: string, ...parts: Uint8Array[]): bigint => {
  return scalarFromBytes(sha3_256(concat(utf8(domain), ...parts)));
};

const pointOf = (hexKey: string) => Point.fromHex(hexKey);

const hp = (publicKeyHex: string) => Point.BASE.multiply(hashToScalar('verdict-lsag-hp', fromHex(publicKeyHex)));

function challenge(messageHash: Uint8Array, left: InstanceType<typeof Point>, right: InstanceType<typeof Point>, index: number): bigint {
  return hashToScalar('verdict-lsag-challenge', messageHash, left.toBytes(), right.toBytes(), utf8(String(index)));
}

export function judgeKeyFromSeed(seed: string): JudgeKey {
  const secret = scalarFromBytes(sha3_256(utf8(`verdict-judge-key:${seed}`)));
  return { secret: secret.toString(16), publicKey: Point.BASE.multiply(secret).toHex() };
}

export function randomJudgeKey(): JudgeKey {
  const secret = scalarFromBytes(randomBytes(32));
  return { secret: secret.toString(16), publicKey: Point.BASE.multiply(secret).toHex() };
}

export function judgeKeyImage(secretHex: string, publicKeyHex: string): string {
  const secret = BigInt(`0x${secretHex}`);
  return hp(publicKeyHex).multiply(secret).toHex();
}

/** Sign as any ring member. The signer index is found from the ring, not supplied. */
export function signRing(message: string, ring: string[], signerSecret: string): LsagSignature {
  const ringKeys = [...new Set(ring.map(key => String(key).toLowerCase()))].slice(0, 16);
  if (ringKeys.length < 2) throw new Error('A ring needs at least two judge keys.');
  const secret = BigInt(`0x${String(signerSecret)}`) % RISTRETTO_ORDER;
  const signerPublic = Point.BASE.multiply(secret).toHex();
  const signerIndex = ringKeys.indexOf(signerPublic);
  if (signerIndex < 0) throw new Error('The signer key is not part of this ring.');
  const ringPoints = ringKeys.map(pointOf);
  const hps = ringKeys.map(hp);
  const keyImage = hps[signerIndex].multiply(secret);
  const messageHash = sha3_256(utf8(message));
  const alpha = hashToScalar('verdict-lsag-alpha', fromHex(secretHex(signerSecret)), messageHash, utf8(ringKeys.join('|')));
  const responses = new Array<bigint>(ringKeys.length).fill(0n);
  const challenges = new Array<bigint>(ringKeys.length).fill(0n);
  const start = (signerIndex + 1) % ringKeys.length;
  challenges[start] = challenge(messageHash, Point.BASE.multiply(alpha), hps[signerIndex].multiply(alpha), signerIndex);
  let cursor = start;
  while (cursor !== signerIndex) {
    responses[cursor] = hashToScalar('verdict-lsag-s', messageHash, utf8(String(cursor)), utf8(challenges[cursor].toString(16).padStart(64, '0')));
    const left = Point.BASE.multiply(responses[cursor]).add(ringPoints[cursor].multiply(challenges[cursor]));
    const right = hps[cursor].multiply(responses[cursor]).add(keyImage.multiply(challenges[cursor]));
    const next = (cursor + 1) % ringKeys.length;
    challenges[next] = challenge(messageHash, left, right, cursor);
    cursor = next;
  }
  responses[signerIndex] = (alpha - challenges[signerIndex] * secret) % RISTRETTO_ORDER;
  if (responses[signerIndex] < 0n) responses[signerIndex] += RISTRETTO_ORDER;
  return {
    version: 1,
    message,
    messageHash: toHex(messageHash),
    ring: ringKeys,
    keyImage: keyImage.toHex(),
    c0: challenges[0].toString(16).padStart(64, '0'),
    responses: responses.map(value => value.toString(16).padStart(64, '0')),
  };
}

function secretHex(value: string): string {
  return BigInt(`0x${value}`).toString(16).padStart(64, '0');
}

export function verifyRing(signature: LsagSignature): boolean {
  try {
    if (!signature || signature.version !== 1 || !Array.isArray(signature.ring) || signature.ring.length !== signature.responses.length) return false;
    if (signature.ring.length < 2 || signature.ring.length > 16) return false;
    const messageHash = sha3_256(utf8(signature.message));
    if (toHex(messageHash) !== signature.messageHash) return false;
    const ringPoints = signature.ring.map(pointOf);
    const hps = signature.ring.map(hp);
    const keyImage = Point.fromHex(signature.keyImage);
    let challengeValue = BigInt(`0x${signature.c0}`);
    for (let index = 0; index < signature.ring.length; index += 1) {
      const response = BigInt(`0x${signature.responses[index]}`);
      if (response <= 0n || response >= RISTRETTO_ORDER) return false;
      const left = Point.BASE.multiply(response).add(ringPoints[index].multiply(challengeValue));
      const right = hps[index].multiply(response).add(keyImage.multiply(challengeValue));
      challengeValue = challenge(messageHash, left, right, index);
    }
    return challengeValue.toString(16).padStart(64, '0') === signature.c0;
  } catch {
    return false;
  }
}

/** Signatures sharing a key image came from the same judge - a double vote. */
export function detectDoubleVotes(signatures: LsagSignature[]): { keyImage: string; count: number; messages: string[] }[] {
  const groups = new Map<string, LsagSignature[]>();
  for (const signature of Array.isArray(signatures) ? signatures : []) {
    if (!signature || !verifyRing(signature)) continue;
    groups.set(signature.keyImage, [...(groups.get(signature.keyImage) ?? []), signature]);
  }
  return [...groups.entries()].filter(([, items]) => items.length > 1).map(([keyImage, items]) => ({ keyImage: keyImage.slice(0, 16), count: items.length, messages: items.map(item => item.message.slice(0, 80)) }));
}

export function signatureToJson(signature: LsagSignature): string {
  return JSON.stringify(signature, null, 2);
}

export function signatureFromJson(raw: string): LsagSignature | null {
  try {
    const parsed = JSON.parse(raw) as LsagSignature;
    return parsed && parsed.version === 1 && Array.isArray(parsed.ring) ? parsed : null;
  } catch {
    return null;
  }
}

export { fromUtf8 };
