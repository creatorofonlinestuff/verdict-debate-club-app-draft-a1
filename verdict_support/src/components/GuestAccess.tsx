import { useEffect, useState, type FormEvent } from 'react';
import { localApi, type LocalAccount } from '../lib/local-api';
import { clearGuestCredentials, deviceFingerprint } from '../lib/guest';

type AppealDecision = { approved: boolean; confidence: number; reason: string; temporaryPassHours?: number };
type GuestAppeal = { id: string; justification: string; createdAt: string; decision: AppealDecision | null };
type GuestStatus = { guest: boolean; restricted?: boolean; reason?: string; appeals?: GuestAppeal[]; canAppeal?: boolean; nextAppealAt?: string | null };

export function RestrictedAccess({ account, onSignOut, onRestored }: {
  account: LocalAccount;
  onSignOut: () => void;
  onRestored: (user: LocalAccount) => void;
}) {
  const [status, setStatus] = useState<GuestStatus | null>(null);
  const [justification, setJustification] = useState('');
  const [decision, setDecision] = useState<AppealDecision | null>(null);
  const [restored, setRestored] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function loadStatus() {
    try { setStatus(await localApi<GuestStatus>('/api/guest/status')); }
    catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'Your access status could not be loaded.'); }
  }
  useEffect(() => { void loadStatus(); }, []);

  async function submitAppeal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(''); setDecision(null);
    try {
      const result = await localApi<{ decision: AppealDecision; restored: boolean }>('/api/guest/appeal', {
        method: 'POST',
        body: { justification: justification.trim(), fingerprint: deviceFingerprint() },
      });
      setDecision(result.decision);
      setRestored(result.restored);
      setJustification('');
      await loadStatus();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The appeal could not be submitted.');
    } finally { setBusy(false); }
  }

  async function continueToWorkspace() {
    try {
      const { user } = await localApi<{ user: LocalAccount | null }>('/api/auth/session');
      if (user) onRestored(user);
    } catch { setError('Your access was restored but the session could not be refreshed. Reload the page.'); }
  }

  const appeals = status?.appeals ?? [];
  return <main className="restricted-screen">
    <section className="restricted-card" aria-labelledby="restrictedTitle">
      <span className="restricted-mark" aria-hidden="true">V</span>
      <p className="eyebrow purple">ACCESS REVIEW</p>
      <h1 id="restrictedTitle">This guest account is paused, {account.display_name}.</h1>
      <p className="restricted-lede">Too many guest accounts were created from this device or network. <b>Nothing has been deleted</b> - your debates, scores, goals and reflections are preserved while we review access.</p>
      {status?.reason && <div className="notice-message error" role="status">{status.reason}</div>}
      <div className="restricted-data">
        <div><span>01</span><p><b>Your work is safe.</b> Saved records stay in the database and come back the moment access is restored.</p></div>
        <div><span>02</span><p><b>Signals, not identities.</b> The limit uses one-way hashes of your network and device - raw addresses are never stored.</p></div>
        <div><span>03</span><p><b>A human-scale review.</b> An AI reviewer reads your justification and the account signals; you can appeal twice a day.</p></div>
      </div>
      {error && <div className="notice-message error" role="alert">{error}</div>}

      {restored ? <div className="appeal-result approved">
        <b>Access restored.</b>
        <p>{decision?.reason}</p>
        <button className="button primary" onClick={() => void continueToWorkspace()}>Continue to my workspace <span aria-hidden="true">↗</span></button>
      </div> : <>
        {decision && <div className={`appeal-result ${decision.approved ? 'approved' : 'denied'}`}>
          <b>{decision.approved ? 'Appeal approved' : 'Appeal not approved yet'}</b>
          <p>{decision.reason}</p>
          <small>Reviewer confidence {Math.round(decision.confidence * 100)}%{decision.temporaryPassHours ? ` · pass ${decision.temporaryPassHours}h` : ''}</small>
        </div>}
        <form className="appeal-form" onSubmit={submitAppeal}>
          <label className="field">Why should access be restored?
            <textarea rows={4} minLength={20} maxLength={2000} required value={justification} onChange={event => setJustification(event.target.value)} placeholder="For example: this is a shared school library computer and my classmates each have their own guest ID. Or: I cleared my browser data and lost my old guest cookie." />
          </label>
          <p className="muted-inline">{status?.canAppeal === false ? `You have used today’s appeals.${status.nextAppealAt ? ` Next window: ${new Date(status.nextAppealAt).toLocaleString()}.` : ''}` : 'Your justification is sent with non-sensitive signals (account age, saved activity counts, device/network match counts) to the appeal reviewer.'}</p>
          <button className="button primary" disabled={busy || justification.trim().length < 20 || status?.canAppeal === false}>{busy ? 'Reviewing…' : 'Submit appeal'}<span aria-hidden="true">↗</span></button>
        </form>
      </>}

      {appeals.length > 0 && <div className="appeal-list">
        <p className="eyebrow">YOUR PREVIOUS APPEALS</p>
        {appeals.map(appeal => <article key={appeal.id}>
          <div><b>{appeal.decision?.approved ? 'Approved' : 'Not approved'}</b><small>{new Date(appeal.createdAt).toLocaleString()}</small></div>
          <p>{appeal.decision?.reason ?? 'Awaiting review.'}</p>
        </article>)}
      </div>}
      <button type="button" className="quiet-link" onClick={onSignOut}>Sign out of this session</button>
    </section>
  </main>;
}

export function GuestLinkModal({ onClose, onLinked }: { onClose: () => void; onLinked: (user: LocalAccount) => void }) {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const result = await localApi<{ user: LocalAccount; message: string }>('/api/guest/link', {
        method: 'POST',
        body: { display_name: displayName.trim(), email: email.trim(), password },
      });
      clearGuestCredentials();
      onLinked(result.user);
      onClose();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The account could not be linked.');
    } finally { setBusy(false); }
  }

  return <div className="modal-scrim" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal" role="dialog" aria-modal="true" aria-labelledby="guestLinkTitle">
      <button className="modal-close" onClick={onClose} aria-label="Close">×</button>
      <p className="eyebrow">KEEP YOUR PROGRESS</p>
      <h2 id="guestLinkTitle">Add an email to your guest account</h2>
      <p className="modal-lede">Everything you have saved with your guest ID moves with you. You can still use the app without this.</p>
      {error && <div className="notice-message error" role="alert">{error}</div>}
      <form className="modal-form" onSubmit={submit}>
        <label className="field">Your name<input value={displayName} onChange={event => setDisplayName(event.target.value)} minLength={2} maxLength={80} required placeholder="What should we call you?" /></label>
        <label className="field">Email<input type="email" value={email} onChange={event => setEmail(event.target.value)} maxLength={254} required autoComplete="email" /></label>
        <label className="field">Password<input type="password" value={password} onChange={event => setPassword(event.target.value)} minLength={8} required autoComplete="new-password" placeholder="At least 8 characters" /></label>
        <button className="button primary full" disabled={busy}>{busy ? 'Linking…' : 'Link my account'}</button>
      </form>
    </section>
  </div>;
}
