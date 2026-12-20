import { useMemo, useState } from 'react';
import { Boxes, Fingerprint, KeyRound, Lock, LockOpen, PenLine, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  detectDoubleVotes, judgeKeyFromSeed, signRing, signatureToJson, verifyRing,
  type JudgeKey, type LsagSignature,
} from '../lib/crypto/lsag';
import {
  generateVaultKeypair, openMotion, publicKeyOf, sealMotion, secretKeyOf,
  type SealedVault, type VaultKeypair,
} from '../lib/crypto/hybrid-vault';
import { TabulationLedger, verifyMerkleProof } from '../lib/crypto/merkle-ledger';
import { Badge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tabs, TabsContent, TabsList, TabsTrigger } from './ui';
import { CalcPopover } from './CalcPopover';

type RoomRecord = { room: number; proposition: string; opposition: string; judge: string };

const short = (value: string, length = 22) => value.length > length ? `${value.slice(0, length)}…` : value;

export function CryptoIntegrityPanel({ rooms, judges, round }: { rooms: RoomRecord[]; judges: string[]; round: number }) {
  const ringMembers = useMemo(() => {
    const names = judges.length >= 2 ? judges : ['A. Rao', 'M. Chen', 'S. Okafor'];
    const seen = new Set<string>();
    const members: { name: string; key: JudgeKey }[] = [];
    for (const name of names.slice(0, 16)) {
      const key = judgeKeyFromSeed(`tournament-${name.trim().toLowerCase()}`);
      if (seen.has(key.publicKey)) continue;
      seen.add(key.publicKey);
      members.push({ name, key });
    }
    return members;
  }, [judges]);

  const [signer, setSigner] = useState('');
  const [ballotText, setBallotText] = useState(`Round ${round} · room 1 · winner proposition`);
  const [signatures, setSignatures] = useState<LsagSignature[]>([]);
  const [lastSignature, setLastSignature] = useState<LsagSignature | null>(null);
  const [cryptoNote, setCryptoNote] = useState('');

  const [keypair, setKeypair] = useState<VaultKeypair | null>(null);
  const [motionText, setMotionText] = useState('This House would publish every sealed round motion at the buzzer.');
  const [sealed, setSealed] = useState<SealedVault | null>(null);
  const [unlocked, setUnlocked] = useState('');
  const [vaultNote, setVaultNote] = useState('');

  const ledger = useMemo(() => {
    const tree = new TabulationLedger();
    for (const room of rooms) {
      tree.append(`room-${room.room}`, { round, proposition: room.proposition, opposition: room.opposition, judge: room.judge });
    }
    return tree;
  }, [rooms, round]);
  const [proofKey, setProofKey] = useState('');
  const [tampered, setTampered] = useState(false);

  const records = ledger.records();
  const selectedRecord = records.find(record => record.key === proofKey) ?? records[0];
  const proof = selectedRecord ? ledger.prove(selectedRecord.key) : null;
  const auditedProof = tampered && proof ? { ...proof, valueHash: `${proof.valueHash.slice(0, -1)}${proof.valueHash.endsWith('0') ? '1' : '0'}` } : proof;
  const proofValid = auditedProof ? verifyMerkleProof(auditedProof) : false;
  const doubleVotes = useMemo(() => detectDoubleVotes(signatures), [signatures]);

  function submitSignature() {
    const member = ringMembers.find(item => item.name === signer) ?? ringMembers[0];
    if (!member) { setCryptoNote('Add at least two judge keys before signing.'); return; }
    try {
      const signature = signRing(ballotText.trim() || `Round ${round} anonymous ballot`, ringMembers.map(item => item.key.publicKey), member.key.secret);
      setLastSignature(signature);
      setSignatures(current => [...current, signature].slice(-12));
      setCryptoNote(verifyRing(signature) ? `Signed by ${member.name} inside a ${ringMembers.length}-judge ring. The signature reveals only the key image.` : 'The signature did not verify - check the ring keys.');
    } catch (error) {
      setCryptoNote(error instanceof Error ? error.message : 'The ring signature failed.');
    }
  }

  function makeKeypair() {
    setKeypair(generateVaultKeypair());
    setSealed(null);
    setUnlocked('');
    setVaultNote('Hybrid keypair generated for this tab. The ML-KEM-768 secret never leaves it.');
  }

  function seal() {
    if (!keypair) { setVaultNote('Generate a keypair first.'); return; }
    try {
      setSealed(sealMotion(motionText, publicKeyOf(keypair), { label: `round-${round}:motion` }));
      setUnlocked('');
      setVaultNote('Motion sealed to X25519 + ML-KEM-768 and encrypted with XChaCha20-Poly1305.');
    } catch {
      setVaultNote('Sealing failed - regenerate the keypair and try again.');
    }
  }

  function unlock() {
    if (!keypair || !sealed) { setVaultNote('There is no sealed motion to open yet.'); return; }
    try {
      setUnlocked(openMotion(sealed, secretKeyOf(keypair)));
      setVaultNote('Vault opened with both shared secrets.');
    } catch {
      setUnlocked('');
      setVaultNote('Opening failed - the sealed label or key does not match.');
    }
  }

  return <section className="command-block command-crypto" aria-labelledby="commandCryptoTitle">
    <div className="surface-heading"><div><p className="eyebrow"><ShieldCheck size={11} /> INTEGRITY LAYER</p><h2 id="commandCryptoTitle">Anonymous ballots, sealed motions, auditable tab.</h2><p>Every control below runs the local cryptography: LSAG ring signatures over Ristretto255, an ML-KEM-768 + X25519 vault, and a SHA3-256 sparse Merkle ledger.</p></div></div>

    <Tabs defaultValue="ballots">
      <TabsList aria-label="Integrity tools">
        <TabsTrigger value="ballots"><PenLine size={12} /> Ring ballots</TabsTrigger>
        <TabsTrigger value="vault"><Lock size={12} /> Motion vault</TabsTrigger>
        <TabsTrigger value="ledger"><Boxes size={12} /> Merkle ledger</TabsTrigger>
      </TabsList>

      <TabsContent value="ballots">
        <div className="crypto-grid">
          <div className="crypto-form">
            <label className="field">Signer<select value={signer} onChange={event => setSigner(event.target.value)} aria-label="Judge signing the ballot">
              {ringMembers.map(member => <option key={member.name} value={member.name}>{member.name}</option>)}
            </select></label>
            <label className="field">Ballot statement<input value={ballotText} onChange={event => setBallotText(event.target.value)} maxLength={200} aria-label="Ballot statement" /></label>
            <button type="button" className="button primary" onClick={submitSignature}><PenLine size={14} />Sign anonymously</button>
          </div>
          <div className="crypto-facts">
            <div><Fingerprint size={14} /><span>Ring size</span><b>{ringMembers.length} judge keys</b></div>
            <div><ShieldCheck size={14} /><span>Signatures</span><b>{signatures.length} submitted · {signatures.filter(signature => verifyRing(signature)).length} valid</b></div>
            <div><ShieldAlert size={14} /><span>Double votes</span><b>{doubleVotes.length ? `${doubleVotes.length} detected` : 'none'}</b></div>
          </div>
        </div>
        {cryptoNote && <p className="crypto-note" role="status">{cryptoNote}</p>}
        {lastSignature && <div className="crypto-signature">
          <header>
            <Badge tone={verifyRing(lastSignature) ? 'success' : 'danger'}>{verifyRing(lastSignature) ? 'Ring signature valid' : 'Invalid'}</Badge>
            <Badge tone="muted">key image {short(lastSignature.keyImage, 14)}</Badge>
            <Badge tone="outline">{lastSignature.ring.length}-member ring</Badge>
          </header>
          <pre>{signatureToJson(lastSignature)}</pre>
        </div>}
        {doubleVotes.length > 0 && <div className="crypto-alert" role="alert"><b>Linkable double vote:</b> {doubleVotes.map(item => `${item.count} ballots share key image ${item.keyImage}…`).join(' · ')}</div>}
        {signatures.length > 0 && <Table aria-label="Submitted ring ballots">
          <TableHeader><TableRow><TableHead>#</TableHead><TableHead>Ballot</TableHead><TableHead>Ring</TableHead><TableHead>Key image</TableHead><TableHead>Valid</TableHead></TableRow></TableHeader>
          <TableBody>{signatures.map((signature, index) => <TableRow key={`${signature.keyImage}-${index}`}>
            <TableCell className="numeric">{index + 1}</TableCell>
            <TableCell>{short(signature.message, 44)}</TableCell>
            <TableCell className="numeric">{signature.ring.length}</TableCell>
            <TableCell className="numeric">{short(signature.keyImage, 16)}</TableCell>
            <TableCell>{verifyRing(signature) ? <Badge tone="success">valid</Badge> : <Badge tone="danger">invalid</Badge>}</TableCell>
          </TableRow>)}</TableBody>
        </Table>}
        <CalcPopover formula="L_i = s_i·G + c_i·P_i · R_i = s_i·Hp(P_i) + c_i·I · c_i+1 = H(messageHash ‖ L_i ‖ R_i ‖ i)" title="How ring signatures are calculated">The judge proves membership in the ring without naming themselves: a challenge chain wraps the ring and closes only if the signer knew one secret. The key image I = x·Hp(P) is deterministic, so two ballots from the same judge collide without unmasking them.</CalcPopover>
      </TabsContent>

      <TabsContent value="vault">
        <div className="crypto-grid">
          <div className="crypto-form">
            <label className="field">Motion to seal<textarea rows={3} value={motionText} onChange={event => setMotionText(event.target.value)} maxLength={600} aria-label="Motion to seal" /></label>
            <div className="crypto-actions">
              <button type="button" className="button secondary" onClick={makeKeypair}><KeyRound size={14} />{keypair ? 'Regenerate keys' : 'Generate keypair'}</button>
              <button type="button" className="button primary" onClick={seal} disabled={!keypair}><Lock size={14} />Seal motion</button>
              <button type="button" className="button secondary" onClick={unlock} disabled={!sealed}><LockOpen size={14} />Unlock</button>
            </div>
          </div>
          <div className="crypto-facts">
            <div><KeyRound size={14} /><span>X25519 public</span><b>{keypair ? short(keypair.x25519Public, 18) : 'not generated'}</b></div>
            <div><KeyRound size={14} /><span>ML-KEM-768 public</span><b>{keypair ? short(keypair.mlKemPublic, 18) : 'not generated'}</b></div>
            <div><Lock size={14} /><span>Sealed label</span><b>{sealed?.label ?? 'no sealed motion'}</b></div>
          </div>
        </div>
        {vaultNote && <p className="crypto-note" role="status">{vaultNote}</p>}
        {sealed && <pre className="crypto-output" aria-label="Sealed vault JSON">{JSON.stringify(sealed, null, 2)}</pre>}
        {unlocked && <div className="crypto-unlocked"><Badge tone="success">Unlocked</Badge><p>{unlocked}</p></div>}
        <CalcPopover formula="key = HKDF-SHA3( X25519(sk, ephPk) ‖ ML-KEM-768 shared, salt = SHA3(ephPk ‖ kemCt), info = 'verdict-motion-vault-v1' )" title="How the motion vault is sealed">Two independent KEMs produce one 256-bit key: a classical X25519 exchange and a post-quantum ML-KEM-768 encapsulation. Breaking the seal requires breaking both. XChaCha20-Poly1305 encrypts the motion and authenticates its label as associated data, so a swapped label fails to open.</CalcPopover>
      </TabsContent>

      <TabsContent value="ledger">
        <div className="crypto-ledger-head">
          <div><span>Tabulation root</span><code>{short(ledger.root(), 34)}</code></div>
          <Badge tone="muted">{ledger.size} room records</Badge>
        </div>
        {records.length ? <>
          <Table aria-label="Ledger records">
            <TableHeader><TableRow><TableHead>Key</TableHead><TableHead>Recorded</TableHead><TableHead>Value hash</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>{records.map(record => <TableRow key={record.key}>
              <TableCell>{record.key}</TableCell>
              <TableCell>{new Date(record.recordedAt).toLocaleTimeString()}</TableCell>
              <TableCell className="numeric">{short(record.valueHash, 18)}</TableCell>
              <TableCell><button type="button" className="quiet-link" onClick={() => setProofKey(record.key)}>{selectedRecord?.key === record.key ? 'Proving' : 'Prove'}</button></TableCell>
            </TableRow>)}</TableBody>
          </Table>
          <div className="crypto-proof">
            <div>
              <Badge tone={proofValid ? 'success' : 'danger'}>{proofValid ? 'Inclusion proof valid' : 'Proof rejected'}</Badge>
              <Badge tone="outline">{selectedRecord?.key}</Badge>
              <label className="crypto-tamper"><input type="checkbox" checked={tampered} onChange={event => setTampered(event.target.checked)} />Tamper with the proof</label>
            </div>
            <p>{proofValid ? 'Re-walking the 256 sibling hashes from the leaf reproduces the published root.' : 'The recomputed root no longer matches: the record was altered after tabulation.'}</p>
          </div>
        </> : <p className="command-empty">Tabulate a round first - rooms become ledger leaves.</p>}
        <CalcPopover formula="leaf = SHA3-256(0x00 ‖ keyHash ‖ valueHash) · node = SHA3-256(0x01 ‖ left ‖ right) · root = level 256" title="How the tabulation root is computed">Every room result is a leaf at the 256-bit path of its key hash, so the root commits to the whole round. An inclusion proof carries one sibling per level; recomputing upward must reproduce the published root exactly, which is why a single altered record is detected.</CalcPopover>
      </TabsContent>
    </Tabs>
  </section>;
}
