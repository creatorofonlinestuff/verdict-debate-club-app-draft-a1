import { useEffect, useMemo, useState } from 'react';
import { localApi } from '../lib/local-api';
import {
  PERMISSION_LABELS, ROLE_LABELS, SUB_ADMIN_PERMISSIONS, appealOverrideFor, canWithRole, loadRbacState, pendingRbacTasks,
  queueRbacSync, recordAppealOverride, saveRbacState, setActiveRole, togglePermission, type ClientRbacState, type ClientRole,
} from '../lib/client-rbac';

type AdminLevel = 'owner' | 'admin' | 'sub_admin' | null;
type AdminMe = { admin: { level: AdminLevel; permissions: string[]; storedRole: string }; ownerConfigured: boolean; subAdminPermissions: string[] };
type AdminUser = {
  id: string; email: string; displayName: string; role: string; status: string; createdAt: string;
  guestId: string | null; adminLevel: AdminLevel; adminRole: string | null; permissions: string[]; isOwner: boolean;
};
type AuditLog = { id: string; actorId: string | null; targetUserId: string | null; action: string; detail: string | null; createdAt: string };
type AdminAppeal = { id: string; userId: string; displayName: string; email: string; justification: string; decision: { approved?: boolean; reason?: string } | null; createdAt: string };
type RoleDraft = { role: 'member' | 'sub_admin' | 'admin'; permissions: string[] };

const permissionLabels: Record<string, string> = {
  can_review_appeals: 'Review AI appeals',
  can_restrict_or_unban_users: 'Restrict or restore users',
  can_manage_debates: 'Manage debate content',
  can_view_audit_logs: 'View audit logs',
  can_invite_members: 'Invite members',
  can_create_multiple_accounts: 'Create multiple accounts',
};

const levelLabel = (level: AdminLevel) => level === 'owner' ? 'Owner' : level === 'admin' ? 'Admin' : level === 'sub_admin' ? 'Sub-admin' : 'Member';

export function AdminDashboard() {
  const [me, setMe] = useState<AdminMe | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [appeals, setAppeals] = useState<AdminAppeal[]>([]);
  const [search, setSearch] = useState('');
  const [drafts, setDrafts] = useState<Record<string, RoleDraft>>({});
  const [inviteCode, setInviteCode] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const level = me?.admin.level ?? null;
  const permissions = me?.admin.permissions ?? [];
  const can = (permission: string) => level === 'owner' || level === 'admin' || permissions.includes(permission);

  useEffect(() => {
    let alive = true;
    localApi<AdminMe>('/api/admin/me')
      .then(data => { if (alive) setMe(data); })
      .catch(requestError => { if (alive) setError(requestError instanceof Error ? requestError.message : 'Admin status could not be loaded.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  async function loadUsers(query = search) {
    try {
      const data = await localApi<{ users: AdminUser[] }>(`/api/admin/users?search=${encodeURIComponent(query)}`);
      setUsers(data.users);
      setDrafts(Object.fromEntries(data.users.map(user => [user.id, { role: (user.adminRole === 'admin' || user.adminRole === 'sub_admin' ? user.adminRole : 'member') as RoleDraft['role'], permissions: user.permissions }])));
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'Users could not be loaded.'); }
  }

  async function loadSidePanels() {
    if (can('can_view_audit_logs')) {
      try { setLogs((await localApi<{ logs: AuditLog[] }>('/api/admin/audit')).logs); } catch { /* permission changed */ }
    }
    if (can('can_review_appeals')) {
      try { setAppeals((await localApi<{ appeals: AdminAppeal[] }>('/api/admin/appeals')).appeals); } catch { /* permission changed */ }
    }
  }

  useEffect(() => {
    if (!level) return;
    void loadUsers('');
    void loadSidePanels();
  }, [level]);

  const memberCount = useMemo(() => users.filter(user => !user.adminLevel).length, [users]);

  async function saveRole(user: AdminUser) {
    const draft = drafts[user.id];
    if (!draft) return;
    setBusy(`role-${user.id}`); setError(''); setNotice('');
    try {
      await localApi(`/api/admin/users/${user.id}/role`, { method: 'POST', body: { role: draft.role, permissions: draft.role === 'sub_admin' ? draft.permissions : [] } });
      setNotice(`${user.displayName} is now ${levelLabel(draft.role === 'member' ? null : draft.role)}.`);
      await loadUsers();
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'The role could not be saved.'); }
    finally { setBusy(''); }
  }

  async function toggleRestriction(user: AdminUser) {
    const restricted = user.status !== 'restricted';
    setBusy(`restrict-${user.id}`); setError(''); setNotice('');
    try {
      await localApi(`/api/admin/users/${user.id}/restrict`, { method: 'POST', body: { restricted, reason: restricted ? 'Restricted from the admin dashboard.' : '' } });
      setNotice(restricted ? `${user.displayName} is restricted.` : `${user.displayName} can sign in again.`);
      await loadUsers();
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'The restriction could not be saved.'); }
    finally { setBusy(''); }
  }

  async function decideAppeal(appeal: AdminAppeal, approved: boolean) {
    setBusy(`appeal-${appeal.id}`); setError(''); setNotice('');
    try {
      await localApi(`/api/admin/appeals/${appeal.id}/decision`, { method: 'POST', body: { approved, note: approved ? 'Reviewed by an administrator.' : 'Restriction upheld after manual review.' } });
      setNotice(approved ? 'Access restored for that learner.' : 'The restriction was upheld.');
      await loadSidePanels();
      await loadUsers();
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'The appeal could not be updated.'); }
    finally { setBusy(''); }
  }

  async function createInvite() {
    setBusy('invite'); setError('');
    try {
      const result = await localApi<{ code: string }>('/api/admin/invites', { method: 'POST' });
      setInviteCode(result.code);
      setNotice('Invite code created. Share it once with the new member - it is single-use.');
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'The invite could not be created.'); }
    finally { setBusy(''); }
  }

  if (loading) return <section className="admin-dashboard"><div className="skeleton-list"><i /><i /></div></section>;
  if (!level) return <section className="admin-dashboard">
    <div className="development-intro"><span className="date-chip">ADMIN &amp; ROLES</span><h2>Admin access is required.</h2><p>This space is for the owner, admins and sub-admins. Ask an administrator for a role, or sign in with the owner account configured on the server.</p></div>
    {error && <div className="notice-message error" role="alert">{error}</div>}
    <LocalRbacSandbox />
  </section>;

  return <section className="admin-dashboard" aria-labelledby="adminHeading">
    <div className="development-intro">
      <span className="date-chip">ADMIN &amp; ROLES · {levelLabel(level).toUpperCase()}</span>
      <h2 id="adminHeading">You hold the keys.</h2>
      <p>The owner is configured on the server and cannot be demoted. Admins manage people and content; sub-admins only get the permissions you tick.</p>
    </div>
    {error && <div className="notice-message error" role="alert">{error}</div>}
    {notice && <div className="notice-message success" role="status">{notice}</div>}
    {!me?.ownerConfigured && <div className="notice-message info">No OWNER_EMAIL or OWNER_USER_ID is set on this server yet, so nobody has guaranteed root access. Add one to <code>.env</code>.</div>}
    <LocalRbacSandbox />

    <section className="surface admin-users">
      <div className="surface-heading">
        <div><p className="eyebrow">PEOPLE</p><h2>Users and roles</h2><p>{users.length} shown · {memberCount} member{memberCount === 1 ? '' : 's'}. Search by email, name or guest ID.</p></div>
        {can('can_invite_members') && <button className="button secondary" onClick={() => void createInvite()} disabled={busy === 'invite'}>{busy === 'invite' ? 'Creating…' : '＋ Invite member'}</button>}
      </div>
      {inviteCode && <div className="admin-invite"><span>Single-use invite code</span><code>{inviteCode}</code><button type="button" className="quiet-link" onClick={() => { void navigator.clipboard?.writeText(inviteCode); }}>Copy</button></div>}
      <form className="admin-search" onSubmit={event => { event.preventDefault(); void loadUsers(); }}>
        <label className="search-control"><span>⌕</span><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Email, name or guest ID" aria-label="Search users" /></label>
        <button className="button secondary">Search</button>
      </form>
      <div className="admin-user-list">
        {users.map(user => {
          const draft = drafts[user.id] ?? { role: 'member', permissions: [] };
          const locked = user.isOwner || (user.adminLevel === 'admin' && level !== 'owner');
          return <article className={`admin-user ${user.isOwner ? 'owner' : ''}`} key={user.id}>
            <header>
              <div><b>{user.displayName}</b><small>{user.email}{user.guestId ? ` · guest ${user.guestId.slice(0, 8)}` : ''}</small></div>
              <span className={`stakes-chip ${user.isOwner ? 'mastery' : user.adminLevel ? 'peer' : 'diagnostic'}`}>{levelLabel(user.adminLevel)}</span>
              {user.status === 'restricted' && <span className="stakes-chip gpa">Restricted</span>}
            </header>
            {locked ? <p className="admin-locked">{user.isOwner ? 'The owner account is protected from every change.' : 'Only the owner can change another admin.'}</p> : <div className="admin-user-controls">
              <label className="field">Role<select value={draft.role} onChange={event => setDrafts(current => ({ ...current, [user.id]: { ...draft, role: event.target.value as RoleDraft['role'] } }))}><option value="member">Member</option><option value="sub_admin">Sub-admin</option><option value="admin">Admin</option></select></label>
              {draft.role === 'sub_admin' && <div className="admin-permissions" role="group" aria-label="Sub-admin permissions">
                {(me?.subAdminPermissions ?? []).map(permission => <label key={permission} className="admin-permission">
                  <input type="checkbox" checked={draft.permissions.includes(permission)} onChange={event => setDrafts(current => ({ ...current, [user.id]: { ...draft, permissions: event.target.checked ? [...draft.permissions, permission] : draft.permissions.filter(item => item !== permission) } }))} />
                  <span>{permissionLabels[permission] ?? permission}</span>
                </label>)}
              </div>}
              <div className="admin-user-actions">
                <button className="button primary" onClick={() => void saveRole(user)} disabled={busy === `role-${user.id}`}>{busy === `role-${user.id}` ? 'Saving…' : 'Save role'}</button>
                {can('can_restrict_or_unban_users') && <button className="quiet-link" onClick={() => void toggleRestriction(user)} disabled={busy === `restrict-${user.id}`}>{user.status === 'restricted' ? 'Restore access' : 'Restrict access'}</button>}
              </div>
            </div>}
          </article>;
        })}
        {!users.length && <div className="empty-inline"><span>01</span><p>No users match that search.</p></div>}
      </div>
    </section>

    <div className="admin-panels">
      {can('can_review_appeals') && <section className="surface">
        <div className="surface-heading"><div><p className="eyebrow">APPEALS</p><h2>Restriction appeals</h2><p>AI decisions can be overridden by a human reviewer.</p></div></div>
        {appeals.length ? <div className="admin-appeals">{appeals.map(appeal => <article key={appeal.id}>
          <header><b>{appeal.displayName}</b><small>{new Date(appeal.createdAt).toLocaleString()}</small></header>
          <p className="appeal-quote">“{appeal.justification}”</p>
          <p className="appeal-decision">{appeal.decision?.approved ? 'AI: approved' : 'AI: not approved'} · {appeal.decision?.reason ?? 'No reason recorded.'}</p>
          <div className="admin-user-actions"><button className="button secondary" disabled={busy === `appeal-${appeal.id}`} onClick={() => void decideAppeal(appeal, true)}>Approve &amp; restore</button><button className="quiet-link" disabled={busy === `appeal-${appeal.id}`} onClick={() => void decideAppeal(appeal, false)}>Uphold restriction</button></div>
        </article>)}</div> : <div className="empty-inline"><p>No appeals waiting.</p></div>}
      </section>}
      {can('can_view_audit_logs') && <section className="surface">
        <div className="surface-heading"><div><p className="eyebrow">ACCOUNTABILITY</p><h2>Audit trail</h2><p>Every role change, permission toggle and restriction is recorded.</p></div></div>
        {logs.length ? <ul className="admin-audit">{logs.map(log => <li key={log.id}><span className={`audit-action ${log.action}`}>{log.action.replaceAll('_', ' ')}</span><div><b>{log.actorId ? `Actor ${log.actorId.slice(0, 8)}` : 'System'}{log.targetUserId ? ` → ${log.targetUserId.slice(0, 8)}` : ''}</b>{log.detail && <small>{log.detail}</small>}</div><time>{new Date(log.createdAt).toLocaleString()}</time></li>)}</ul> : <div className="empty-inline"><p>No audit entries yet.</p></div>}
      </section>}
    </div>
  </section>;
}

const roleDescriptions: Record<ClientRole, string> = {
  owner: 'Everything, and untouchable',
  admin: 'Manage people and content',
  sub_admin: 'Only ticked permissions',
  member: 'No admin powers',
};

const probePermissions = ['can_review_appeals', 'can_manage_debates', 'can_view_audit_logs'];

function LocalRbacSandbox() {
  const [state, setState] = useState<ClientRbacState>(() => loadRbacState());
  const [pending, setPending] = useState(() => pendingRbacTasks());
  const [notice, setNotice] = useState('');
  const [appealId, setAppealId] = useState('appeal-local-1');
  const [appealNote, setAppealNote] = useState('');
  const currentOverride = appealOverrideFor(state, appealId.trim());

  function commit(next: ClientRbacState, sync?: { kind: 'role_change' | 'appeal_override'; payload: Record<string, unknown> }) {
    setState(next);
    const saved = saveRbacState(next);
    if (sync) queueRbacSync(sync.kind, sync.payload);
    setPending(pendingRbacTasks());
    setNotice(saved.ok
      ? sync ? 'Saved in this browser and queued for the server.' : 'Saved in this browser.'
      : `Could not save: ${saved.error ?? 'storage unavailable'}`);
  }

  function switchRole(role: ClientRole) {
    commit(setActiveRole(state, role), { kind: 'role_change', payload: { role } });
  }

  function override(decision: 'approved' | 'denied') {
    const id = appealId.trim();
    if (!id) { setNotice('Enter an appeal id first.'); return; }
    commit(recordAppealOverride(state, id, decision, appealNote), { kind: 'appeal_override', payload: { appealId: id, decision, note: appealNote } });
    setAppealNote('');
  }

  return <section className="surface rbac-sandbox" aria-labelledby="rbacSandboxTitle">
    <div className="surface-heading">
      <div><p className="eyebrow">OFFLINE RBAC SANDBOX</p><h2 id="rbacSandboxTitle">Switch roles and test permissions instantly.</h2><p>Works before the Supabase admin tables exist: state lives in this browser&apos;s self-healing storage and every change is queued in the sync outbox. The server still enforces the real rules when you are online.</p></div>
      <span className="rbac-outbox">{pending} queued</span>
    </div>
    {notice && <p className="rbac-notice" role="status">{notice}</p>}
    <div className="rbac-role-switch" role="group" aria-label="Switch local role">
      {(['owner', 'admin', 'sub_admin', 'member'] as ClientRole[]).map(role => <button key={role} type="button" aria-pressed={state.activeRole === role} className={state.activeRole === role ? 'selected' : ''} onClick={() => switchRole(role)}>
        <b>{ROLE_LABELS[role]}</b><span>{roleDescriptions[role]}</span>
      </button>)}
    </div>
    {state.activeRole === 'sub_admin' && <div className="rbac-permissions" role="group" aria-label="Sub-admin permissions">
      {SUB_ADMIN_PERMISSIONS.map(permission => <label key={permission} className="rbac-permission">
        <input type="checkbox" checked={state.permissions.includes(permission)} onChange={() => commit(togglePermission(state, permission))} />
        <span>{PERMISSION_LABELS[permission] ?? permission}</span>
      </label>)}
    </div>}
    <div className="rbac-probe">
      <h3>Permission probe</h3>
      <div>{probePermissions.map(permission => {
        const allowed = canWithRole(state.activeRole, state.permissions, permission);
        return <span key={permission} className={`rbac-probe-chip ${allowed ? 'allowed' : 'denied'}`}>{allowed ? '✓' : '×'} {PERMISSION_LABELS[permission] ?? permission}</span>;
      })}</div>
    </div>
    <div className="rbac-appeals">
      <h3>Appeal overrides</h3>
      <form className="rbac-appeal-form" onSubmit={event => { event.preventDefault(); override('approved'); }}>
        <input value={appealId} onChange={event => setAppealId(event.target.value)} placeholder="Appeal id" aria-label="Appeal id" maxLength={80} />
        <input value={appealNote} onChange={event => setAppealNote(event.target.value)} placeholder="Reviewer note (optional)" aria-label="Reviewer note" maxLength={300} />
        <button className="button secondary" type="submit">Approve locally</button>
        <button className="button secondary" type="button" onClick={() => override('denied')}>Uphold locally</button>
      </form>
      {currentOverride && <p className="rbac-current">Current local decision for <b>{currentOverride.appealId}</b>: <span className={`rbac-override ${currentOverride.decision}`}>{currentOverride.decision}</span></p>}
      {state.appealOverrides.length ? <ul className="rbac-override-list">{state.appealOverrides.map(item => <li key={item.appealId}>
        <b>{item.appealId}</b><span className={`rbac-override ${item.decision}`}>{item.decision}</span>
        <small>{item.note || 'No note'} · {new Date(item.at).toLocaleString()}</small>
      </li>)}</ul> : <p className="rbac-empty">No local appeal overrides yet.</p>}
    </div>
  </section>;
}
