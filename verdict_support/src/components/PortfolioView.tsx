import { useState, type FormEvent } from 'react';
import type { Skill } from '../lib/supabase';
import type { Observation } from '../lib/supabase';
import { openWithPassphrase, sealWithPassphrase } from '../lib/crypto';
import { VoiceTextarea } from '../ComfortTools';

export type PortfolioDebate = { id: string; motion: string; format: string | null; debated_on: string };
export type PortfolioReflection = { id: string; debate_id: string | null; went_well: string | null; difficult: string | null; learned: string | null; next_step: string | null; created_at: string };
export type PortfolioGoal = { id: string; title: string; skill_id: string | null; status: string; reason: string | null; created_at: string };

type PortfolioProps = {
  displayName: string;
  userId: string;
  createdAt: string;
  debates: PortfolioDebate[];
  reflections: PortfolioReflection[];
  goals: PortfolioGoal[];
  observations: Observation[];
  skills: Skill[];
  onExport?: (data: string) => void;
};

type VaultStatus = { state: 'idle' | 'busy' | 'success' | 'error'; message: string };

export function PortfolioView({ displayName, userId, createdAt, debates, reflections, goals, observations, skills }: PortfolioProps) {
  const [vaultPassphrase, setVaultPassphrase] = useState('');
  const [vaultLocked, setVaultLocked] = useState(true);
  const [notes, setNotes] = useState('');
  const [exportReady, setExportReady] = useState(false);
  const [exportData, setExportData] = useState<string | null>(null);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus>({
    state: 'idle',
    message: 'Notes are encrypted on this device before they are saved.',
  });

  const skillById = new Map(skills.map(s => [s.id, s]));
  const vaultAad = `verdict-vault:${userId}:${createdAt}`;

  function lockVault() {
    setVaultLocked(true);
    setVaultPassphrase('');
    setNotes('');
    setVaultStatus({ state: 'idle', message: 'Vault locked. Unlock it to read or save private notes.' });
  }

  async function unlockVault(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!vaultPassphrase) return;
    let stored: string | null = null;
    try { stored = localStorage.getItem(`verdict-vault:${userId}`); } catch { stored = null; }
    if (!stored) {
      setVaultLocked(false);
      setVaultStatus({ state: 'success', message: 'Vault unlocked for this session. Notes never leave this device.' });
      return;
    }
    setVaultStatus({ state: 'busy', message: 'Deriving your key and unlocking the saved note…' });
    try {
      const opened = await openWithPassphrase(stored, vaultPassphrase, vaultAad);
      setNotes(opened);
      setVaultLocked(false);
      setVaultStatus({ state: 'success', message: 'Saved note decrypted. It never left this device.' });
    } catch {
      setVaultStatus({ state: 'error', message: 'That passphrase could not unlock the saved note. Check it and try again.' });
    }
  }

  async function saveEncryptedNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!vaultPassphrase || vaultLocked) return;
    setVaultStatus({ state: 'busy', message: 'Deriving your key and encrypting the note…' });
    try {
      const sealed = await sealWithPassphrase(notes, vaultPassphrase, vaultAad);
      localStorage.setItem(`verdict-vault:${userId}`, sealed);
      setVaultStatus({ state: 'success', message: 'Note sealed with AES-256-GCM and saved to this device.' });
    } catch {
      setVaultStatus({ state: 'error', message: 'The note could not be encrypted or saved. Check that local storage is available.' });
    }
  }

  function buildExport() {
    const payload = {
      student: { displayName, userId, createdAt, exportedAt: new Date().toISOString() },
      debates: debates.map(d => ({ id: d.id, motion: d.motion, format: d.format, debated_on: d.debated_on })),
      reflections: reflections.map(r => ({ id: r.id, debate_id: r.debate_id, went_well: r.went_well, difficult: r.difficult, learned: r.learned, next_step: r.next_step, created_at: r.created_at })),
      goals: goals.map(g => ({ id: g.id, title: g.title, skill: skillById.get(g.skill_id ?? '')?.name, status: g.status, reason: g.reason, created_at: g.created_at })),
      observations: observations.map(o => ({ id: o.id, skill: skillById.get(o.skill_id)?.name, score: o.score, source: o.source, evidence: o.evidence, observed_at: o.observed_at })),
    };
    setExportData(JSON.stringify(payload, null, 2));
    setExportReady(true);
  }

  function downloadExport() {
    if (!exportData) return;
    const blob = new Blob([exportData], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `verdict-support-portfolio-${displayName.replace(/\s+/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="portfolio-view" aria-label="Student portfolio">
      <div className="portfolio-header">
        <div className="portfolio-avatar">{displayName.slice(0, 1).toUpperCase()}</div>
        <div>
          <h2>Your Portfolio</h2>
          <p>Your debates, reflections, goals, and evidence — all yours. Download or archive them anytime.</p>
        </div>
        <span className="status-badge" data-state={vaultLocked ? 'locked' : 'unlocked'}>
          {vaultLocked ? 'Vault locked' : 'Vault unlocked'}
        </span>
      </div>

      <div className="portfolio-metrics">
        <article className="metric-card">
          <span className="metric-label">Debates recorded</span>
          <b className="metric-value">{debates.length}</b>
          <span className="metric-note">{debates.length ? debates[debates.length - 1].motion : 'None yet'}</span>
        </article>
        <article className="metric-card">
          <span className="metric-label">Reflections written</span>
          <b className="metric-value">{reflections.length}</b>
          <span className="metric-note">Private to you</span>
        </article>
        <article className="metric-card">
          <span className="metric-label">Active goals</span>
          <b className="metric-value">{goals.filter(g => g.status === 'active').length}</b>
          <span className="metric-note">Your development focus</span>
        </article>
        <article className="metric-card">
          <span className="metric-label">Skills with evidence</span>
          <b className="metric-value">{[...new Set(observations.map(o => o.skill_id))].length}</b>
          <span className="metric-note">Only assessed skills appear</span>
        </article>
      </div>

      <section className="portfolio-vault">
        <div className="vault-header">
          <h3>Private Vault</h3>
          <span>Encrypted personal notes — only you can read them.</span>
        </div>
        {vaultLocked ? (
          <form className="vault-unlock" onSubmit={unlockVault}>
            <label className="field">Unlock passphrase<input type="password" autoComplete="off" value={vaultPassphrase} onChange={e => setVaultPassphrase(e.target.value)} required minLength={4} placeholder="Set a passphrase to lock your notes" /></label>
            <button className="button primary full" type="submit">Unlock vault</button>
          </form>
        ) : (
          <>
            <form className="vault-notes" onSubmit={saveEncryptedNote}>
              <VoiceTextarea id="vault-notes" label="Your private notes" value={notes} onChange={setNotes} rows={4} placeholder="Write anything — this is encrypted before it is saved." />
              <button className="button primary full" type="submit">Save encrypted note</button>
            </form>
            <button className="button secondary full" type="button" onClick={lockVault}>Lock vault</button>
          </>
        )}
        <div
          className="crypto-status"
          data-state={vaultStatus.state}
          role={vaultStatus.state === 'error' ? 'alert' : 'status'}
        >
          <div>
            <strong>Private vault</strong>
            <span>{vaultStatus.message}</span>
          </div>
        </div>
      </section>

      <section className="portfolio-export">
        <div className="export-header">
          <h3>Export your data</h3>
          <span>Download everything as JSON. Your records, your file.</span>
        </div>
        {!exportReady && (
          <button className="button primary full" type="button" onClick={buildExport}>Prepare export</button>
        )}
        {exportReady && exportData && (
          <>
            <button className="button primary full" type="button" onClick={downloadExport}>Download portfolio (.json)</button>
            <button className="button secondary full" type="button" onClick={() => setExportReady(false)}>Cancel</button>
          </>
        )}
      </section>

      <section className="portfolio-history">
        <div className="section-header">
          <h3>Debate history</h3>
        </div>
        <div className="history-list">
          {debates.length ? debates.map(debate => (
            <article key={debate.id} className="history-item">
              <div><b>{debate.motion}</b><span>{debate.format ?? 'Open format'}</span></div>
              <time>{new Date(debate.debated_on).toLocaleDateString()}</time>
            </article>
          )) : <p className="empty">No debates recorded yet.</p>}
        </div>
      </section>
    </section>
  );
}
