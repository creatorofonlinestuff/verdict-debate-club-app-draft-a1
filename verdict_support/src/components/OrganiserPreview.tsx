import { ThemePicker } from '../ComfortTools';

const members = [
  { name: 'Riley Morgan', role: 'Student', detail: 'Constructive · 12 rounds' },
  { name: 'Jordan Ellis', role: 'Mentor', detail: '8 learners assigned' },
  { name: 'Sam Okafor', role: 'Student', detail: 'Rebuttal · 9 rounds' },
];
const criteria = [
  { title: 'Claim is clear', detail: 'One sentence names the change and the actor.' },
  { title: 'Evidence is traceable', detail: 'The warrant points to a source a mentor can check.' },
  { title: 'Clash is answered', detail: 'The strongest opposing case is met, not the easiest.' },
];

/** Read-only organiser chamber used when cloud OAuth is unavailable. */
export function OrganiserPreview({ onExit }: { onExit: () => void }) {
  return <div className="org-shell chamber-preview" data-chamber="adjudication">
    <aside className="org-sidebar">
      <a className="workspace-brand"><span className="mini-glyph">V</span><span>verdict <small>SUPPORT</small></span></a>
      <div className="org-club-badge"><span>◇</span><div><b>Northside Debate Club</b><small>Offline organiser demo</small></div></div>
      <p className="nav-caption">CLUB SETUP</p>
      <a href="#people">People</a><a href="#criteria">Assessment criteria</a><a href="#mentoring">Mentor assignments</a>
      <div className="org-sidebar-note"><b>Sample only</b><p>Nothing here is saved to the cloud. Sign in when the provider is available.</p></div>
      <button className="account-row" onClick={onExit}><span className="account-avatar">O</span><span><b>Exit demo</b><small>Return to sign in</small></span><span className="logout-icon">↗</span></button>
    </aside>
    <main className="org-main">
      <header className="workspace-header">
        <div><p className="eyebrow purple">VERDICT SUPPORT <span className="crumb">/</span> CLUB ORGANISER</p><h1>Adjudicate with a steady hand.</h1></div>
        <div className="header-right"><ThemePicker /><span className="privacy-pill"><i /> OFFLINE DEMO</span></div>
      </header>
      <section className="org-welcome">
        <span className="date-chip">ADJUDICATION CHAMBER</span>
        <h2>Your club, without the noise.</h2>
        <p>This read-only sample shows the organiser surface while Google sign-in is unavailable. Email and magic-link sign-in still reach your real workspace.</p>
        <div className="setup-steps"><span><i>1</i> People</span><span><i>2</i> Criteria</span><span><i>3</i> Mentoring</span></div>
      </section>
      <div className="org-grid">
        <section className="surface org-section" id="people">
          <div className="surface-heading"><div><p className="eyebrow">PEOPLE</p><h2>{members.length} sample members</h2><p>Invitations are one-time codes in the live workspace.</p></div></div>
          <div className="member-list">{members.map(member => <article key={member.name}><span className="member-avatar">{member.name[0]}</span><div><b>{member.name}</b><small>{member.detail}</small></div><span className="role-pill">{member.role}</span></article>)}</div>
        </section>
        <section className="surface org-section" id="criteria">
          <div className="surface-heading"><div><p className="eyebrow">ASSESSMENT CRITERIA</p><h2>What good practice looks like.</h2><p>Observable actions, shared across mentors.</p></div></div>
          <div className="criteria-list">{criteria.map(item => <article key={item.title}><b>{item.title}</b><p>{item.detail}</p><small>Club criterion · 1–5</small></article>)}</div>
        </section>
        <section className="surface org-section" id="mentoring">
          <div className="surface-heading"><div><p className="eyebrow">MENTOR ASSIGNMENTS</p><h2>One mentor, a small circle.</h2><p>Learners only see the mentor assigned to them.</p></div></div>
          <div className="assignment-list"><article><span>Jordan Ellis</span><i>supports</i><b>Riley Morgan</b></article><article><span>Jordan Ellis</span><i>supports</i><b>Sam Okafor</b></article></div>
        </section>
      </div>
      <footer className="workspace-footer"><span>VERDICT SUPPORT · OFFLINE ORGANISER DEMO</span><span>No learner records are loaded.</span></footer>
    </main>
  </div>;
}
