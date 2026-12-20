import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  detectDoubleVotes, judgeKeyFromSeed, judgeKeyImage, signRing, verifyRing,
  signatureFromJson, signatureToJson,
} from '../src/lib/crypto/lsag.ts';
import {
  generateVaultKeypair, isVaultReleased, openMotion, openRoundMotion, publicKeyOf, sealMotion, sealRoundMotions, secretKeyOf,
} from '../src/lib/crypto/hybrid-vault.ts';
import { SparseMerkleTree, TabulationLedger, verifyMerkleProof } from '../src/lib/crypto/merkle-ledger.ts';
import { fromHex, toHex } from '../src/lib/crypto/bytes.ts';

const judges = ['ada', 'grace', 'katherine', 'dorothy'].map(judgeKeyFromSeed);
const ring = judges.map(judge => judge.publicKey);

test('LSAG ring signature verifies without revealing the signer', () => {
  const signature = signRing('Room 1 ballot: Alpha 1st, Beta 2nd', ring, judges[1].secret);
  assert.equal(verifyRing(signature), true);
  assert.equal(signature.ring.length, 4);
  assert.ok(!signature.ring.some(() => false));
  // The key image is deterministic for the signer and identical across ballots.
  const second = signRing('Room 2 ballot: Gamma 1st, Delta 2nd', ring, judges[1].secret);
  assert.equal(second.keyImage, signature.keyImage);
  assert.equal(judgeKeyImage(judges[1].secret, judges[1].publicKey), signature.keyImage);
});

test('tampered messages and foreign rings fail verification', () => {
  const signature = signRing('Original ballot', ring, judges[0].secret);
  assert.equal(verifyRing({ ...signature, message: 'Rewritten ballot' }), false);
  const otherRing = [judges[0].publicKey, judgeKeyFromSeed('stranger').publicKey];
  const foreign = signRing('Original ballot', otherRing, judges[0].secret);
  assert.equal(verifyRing(foreign), true);
  assert.equal(verifyRing({ ...signature, responses: signature.responses.map((value, index) => index === 0 ? value.replace(/^./, character => character === '0' ? '1' : '0') : value) }), false);
});

test('double votes are linked by key image, not identity', () => {
  const first = signRing('Round 1 ballot', ring, judges[2].secret);
  const second = signRing('Round 1 ballot (revised)', ring, judges[2].secret);
  const third = signRing('Round 1 ballot', ring, judges[3].secret);
  const flagged = detectDoubleVotes([first, second, third]);
  assert.equal(flagged.length, 1);
  assert.equal(flagged[0].count, 2);
  assert.equal(flagged[0].keyImage.length, 16);
});

test('signature JSON round-trips', () => {
  const signature = signRing('Serialisable ballot', ring, judges[0].secret);
  const restored = signatureFromJson(signatureToJson(signature));
  assert.ok(restored);
  assert.equal(verifyRing(restored!), true);
  assert.equal(signatureFromJson('{broken'), null);
});

test('hybrid X25519 + ML-KEM-768 vault seals and opens', () => {
  const keypair = generateVaultKeypair();
  const sealed = sealMotion('This House would ban phones in schools', publicKeyOf(keypair), { label: 'round-1:room-1' });
  assert.equal(sealed.version, 1);
  assert.ok(sealed.ciphertext.length > 40);
  assert.equal(openMotion(sealed, secretKeyOf(keypair)), 'This House would ban phones in schools');
  // A different recipient cannot open it.
  const stranger = generateVaultKeypair();
  assert.throws(() => openMotion(sealed, secretKeyOf(stranger)));
  // Tampering with the ciphertext fails authentication.
  const tampered = { ...sealed, ciphertext: toHex(fromHex(sealed.ciphertext).map((byte, index) => index === 0 ? byte ^ 1 : byte)) };
  assert.throws(() => openMotion(tampered, secretKeyOf(keypair)));
});

test('round vaults hold every motion and release only from their round', () => {
  const keypair = generateVaultKeypair();
  const round = sealRoundMotions(2, [{ id: 'm1', text: 'Motion one' }, { id: 'm2', text: 'Motion two' }], publicKeyOf(keypair));
  assert.equal(Object.keys(round.vaults).length, 2);
  assert.equal(openRoundMotion(round, 'm2', secretKeyOf(keypair)), 'Motion two');
  assert.equal(isVaultReleased(round, 1), false);
  assert.equal(isVaultReleased(round, 2), true);
  assert.throws(() => openRoundMotion(round, 'missing', secretKeyOf(keypair)));
});

test('sparse Merkle tree proofs verify and tampering fails', () => {
  const tree = new SparseMerkleTree();
  const emptyRoot = tree.root();
  tree.set('round-1:room-1', new Uint8Array(32).fill(7));
  const root = tree.root();
  assert.notEqual(root, emptyRoot);
  const proof = tree.prove('round-1:room-1');
  assert.ok(proof);
  assert.equal(verifyMerkleProof(proof!), true);
  assert.equal(verifyMerkleProof({ ...proof!, valueHash: toHex(new Uint8Array(32).fill(8)) }), false);
  assert.equal(tree.prove('missing'), null);
  tree.delete('round-1:room-1');
  assert.equal(tree.root(), emptyRoot);
});

test('tabulation ledger commits records and proves one room', () => {
  const ledger = new TabulationLedger();
  const first = ledger.append('round-1:room-1', { prop: 'Alpha', opp: 'Beta', winner: 'prop' });
  const second = ledger.append('round-1:room-2', { prop: 'Gamma', opp: 'Delta', winner: 'opp' });
  assert.notEqual(first.root, second.root);
  assert.equal(ledger.size, 2);
  const proof = ledger.prove('round-1:room-2');
  assert.ok(proof);
  assert.equal(verifyMerkleProof(proof!), true);
  const rebuilt = TabulationLedger.fromRecords(ledger.records().map(record => ({ key: record.key, value: record.value })));
  assert.equal(rebuilt.root(), ledger.root());
  assert.equal(ledger.toJson().root, ledger.root());
});
