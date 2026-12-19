import { useEffect, useState, type FormEvent } from 'react';
import { TestDesk } from './components/TestDesk';
import { localApi, type LocalAccount } from './lib/local-api';
import type { Skill } from './lib/supabase';
import { ThemePicker, VoiceTextarea } from './ComfortTools';

type Member = { id: string; email: string; display_name: string; role: 'club_admin' | 'mentor' | 'student' };
type Criterion = { id: string; title: string; description: string; skill_id: string | null; max_score: number };
type Grade = { id: string; student_id: string; assessor_id?: string; score: number; evidence: string; created_at: string; criterion_title: string; student_name?: string; assessor_name?: string };
type AssignedStudent = { id: string; display_name: string };
type Debate = { id: string; student_id: string; motion: string; debated_on: string; format: string | null };
type Goal = { id: string; student_id: string; title: string; status: string };
type Feedback = { id: string; student_id: string; strength: string; development_area: string; next_step: string; created_at: string };

function ErrorLine({ children }: { children: string }) { return children ? <div className="notice-message error" role="alert">{children}</div> : null; }
function SuccessLine({ children }: { children: string }) { return children ? <div className="notice-message success" role="status">{children}</div> : null; }

export function ClubAdminWorkspace({ profile, onSignOut }: { profile: LocalAccount; onSignOut: () => void }) {
  const [club, setClub] = useState<{ id: string; name: string } | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [assignments, setAssignments] = useState<{ mentor_id: string; student_id: string; mentor_name: string; student_name: string }[]>([]);
  const [criteria, setCriteria] = useState<Criterion[]>([]);
  const [grades, setGrades] = useState<Grade[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [criterionTitle, setCriterionTitle] = useState('');
  const [criterionDescription, setCriterionDescription] = useState('');
  const [criterionSkill, setCriterionSkill] = useState('');
  const [inviteRole, setInviteRole] = useState<'student' | 'mentor'>('student');
  const [invite, setInvite] = useState<{ code: string; role: string; expires_at: string } | null>(null);
  const [mentorId, setMentorId] = useState('');
  const [studentId, setStudentId] = useState('');
  const mentors = members.filter(member => member.role === 'mentor');
  const students = members.filter(member => member.role === 'student');

  async function load() {
    setLoading(true); setError('');
    try {
      const data = await localApi<{ club: { id: string; name: string }; members: Member[]; assignments: typeof assignments; criteria: Criterion[]; grades: Grade[]; skills: Skill[] }>('/api/club/workspace');
      setClub(data.club); setMembers(data.members); setAssignments(data.assignments); setCriteria(data.criteria); setGrades(data.grades); setSkills(data.skills);
      if (!mentorId && data.members.some(member => member.role === 'mentor')) setMentorId(data.members.find(member => member.role === 'mentor')!.id);
      if (!studentId && data.members.some(member => member.role === 'student')) setStudentId(data.members.find(member => member.role === 'student')!.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load your club workspace.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);

  async function createCriterion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setNotice(''); setError('');
    try {
      await localApi('/api/club/criteria', { method: 'POST', body: { title: criterionTitle, description: criterionDescription, skill_id: criterionSkill || null } });
      setCriterionTitle(''); setCriterionDescription(''); setCriterionSkill(''); setNotice('Criterion added to the club rubric.'); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save this criterion.'); }
  }

  async function createInvitation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setNotice(''); setError(''); setInvite(null);
    try {
      const result = await localApi<{ code: string; role: string; expires_at: string }>('/api/club/invitations', { method: 'POST', body: { role: inviteRole } });
      setInvite(result); setNotice(`${inviteRole === 'mentor' ? 'Mentor' : 'Student'} invitation ready. Share this one-time code with the person you are inviting.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not create the invitation.'); }
  }

  async function assignMentor(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setNotice(''); setError('');
    try {
      await localApi('/api/club/assignments', { method: 'POST', body: { mentor_id: mentorId, student_id: studentId } });
      setNotice('Mentor assignment saved. The mentor can now see this learner.'); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not assign this mentor.'); }
  }

  return <div className="org-shell">
    <aside className="org-sidebar"><a className="workspace-brand"><span className="mini-glyph">V</span><span>verdict <small>SUPPORT</small></span></a><div className="org-club-badge"><span>◇</span><div><b>{club?.name || 'Your debate club'}</b><small>Club organiser</small></div></div><p className="nav-caption">CLUB SETUP</p><a href="#people">People</a><a href="#criteria">Assessment criteria</a><a href="#mentoring">Mentor assignments</a><div className="org-sidebar-note"><b>Start small</b><p>Invite a few members, set clear criteria, then adjust together.</p></div><button className="account-row" onClick={onSignOut}><span className="account-avatar">{profile.display_name.slice(0, 1).toUpperCase()}</span><span><b>Sign out</b><small>{profile.display_name}</small></span><span className="logout-icon">↗</span></button></aside>
    <main className="org-main"><header className="workspace-header"><div><p className="eyebrow purple">VERDICT SUPPORT <span className="crumb">/</span> CLUB ORGANISER</p><h1>Build a thoughtful debate community.</h1></div><ThemePicker /></header>
      <section className="org-welcome"><span className="date-chip">{club?.name || 'YOUR CLUB'}</span><h2>Set up your club, step by step.</h2><p>Invite your students and mentors, agree how progress is described, and connect mentors to learners.</p><div className="setup-steps"><span><i>1</i> Invite people</span><span><i>2</i> Set criteria</span><span><i>3</i> Assign mentors</span></div></section>
      <ErrorLine>{error}</ErrorLine><SuccessLine>{notice}</SuccessLine>
      {loading ? <div className="surface loading-line" /> : <div className="org-grid">
        <section className="surface org-section" id="people"><div className="surface-heading"><div><p className="eyebrow">PEOPLE</p><h2>{members.length} club member{members.length === 1 ? '' : 's'}</h2><p>Invitations are one-time codes that expire after seven days.</p></div></div>
          <form className="inline-form" onSubmit={createInvitation}><label className="field">Invite as<select value={inviteRole} onChange={event => setInviteRole(event.target.value as 'student' | 'mentor')}><option value="student">Student</option><option value="mentor">Mentor</option></select></label><button className="button primary">Create invitation</button></form>
          {invite && <div className="invite-result"><div><b>{invite.role === 'mentor' ? 'Mentor' : 'Student'} invite code</b><code>{invite.code}</code><small>Expires {new Date(invite.expires_at).toLocaleDateString()}</small></div><button type="button" className="button secondary" onClick={() => { void navigator.clipboard?.writeText(invite.code); setNotice('Invitation code copied.'); }}>Copy code</button></div>}
          <div className="member-list">{members.map(member => <article key={member.id}><span className="member-avatar">{member.display_name.slice(0, 1).toUpperCase()}</span><div><b>{member.display_name}</b><small>{member.email}</small></div><span className={`role-pill ${member.role}`}>{member.role.replace('_', ' ')}</span></article>)}</div>
        </section>
        <section className="surface org-section" id="criteria"><div className="surface-heading"><div><p className="eyebrow">ASSESSMENT CRITERIA</p><h2>Describe what good practice looks like.</h2><p>Use observable actions and a shared 1–5 scale. Add criteria before mentors grade.</p></div></div>
          <form className="modal-form" onSubmit={createCriterion}><label className="field">Criterion name<input required minLength={3} maxLength={100} value={criterionTitle} onChange={event => setCriterionTitle(event.target.value)} placeholder="For example: Evidence supports the claim" /></label><VoiceTextarea id="criterion-description" label="What should mentors look for?" value={criterionDescription} onChange={setCriterionDescription} required minLength={5} maxLength={1000} rows={3} placeholder="Describe observable evidence, not a label about the student." /><label className="field">Connect to a development skill <span className="muted-inline">optional</span><select value={criterionSkill} onChange={event => setCriterionSkill(event.target.value)}><option value="">No linked skill</option>{skills.map(skill => <option key={skill.id} value={skill.id}>{skill.name}</option>)}</select></label><button className="button primary">Add criterion</button></form>
          <div className="criteria-list">{criteria.length ? criteria.map(item => <article key={item.id}><b>{item.title}</b><p>{item.description}</p><small>{item.skill_id ? skills.find(skill => skill.id === item.skill_id)?.name : 'General club criterion'} · 1–5</small></article>) : <div className="empty-inline"><p>No criteria yet. Add the first criterion above so mentors grade against shared expectations.</p></div>}</div>
        </section>
        <section className="surface org-section" id="mentoring"><div className="surface-heading"><div><p className="eyebrow">MENTOR ASSIGNMENTS</p><h2>Connect a mentor to a learner.</h2><p>Mentors will only see students you assign to them.</p></div></div>
          {mentors.length && students.length ? <form className="inline-form assignment-form" onSubmit={assignMentor}><label className="field">Mentor<select value={mentorId} onChange={event => setMentorId(event.target.value)}>{mentors.map(member => <option key={member.id} value={member.id}>{member.display_name}</option>)}</select></label><label className="field">Student<select value={studentId} onChange={event => setStudentId(event.target.value)}>{students.map(member => <option key={member.id} value={member.id}>{member.display_name}</option>)}</select></label><button className="button primary">Assign mentor</button></form> : <div className="notice-inline">Create one mentor invitation and one student invitation first. Then you can assign their accounts here.</div>}
          <div className="assignment-list">{assignments.length ? assignments.map(item => <article key={`${item.mentor_id}-${item.student_id}`}><span>{item.mentor_name}</span><i>supports</i><b>{item.student_name}</b></article>) : <div className="empty-inline"><p>No mentor assignments yet.</p></div>}</div>
        </section>
        <section className="surface org-section"><div className="surface-heading"><div><p className="eyebrow">RECENT GRADES</p><h2>Assessment activity</h2><p>Review the evidence behind each grade.</p></div></div>{grades.length ? <div className="grade-list">{grades.slice(0, 8).map(grade => <article key={grade.id}><span className="grade-score">{grade.score}<small>/5</small></span><div><b>{grade.student_name} · {grade.criterion_title}</b><p>{grade.evidence}</p><small>Assessed by {grade.assessor_name} · {new Date(grade.created_at).toLocaleDateString()}</small></div></article>)}</div> : <div className="empty-inline"><p>Grades will appear when assigned mentors assess a student against your criteria.</p></div>}</section>
      </div>}
      <footer className="workspace-footer"><span>VERDICT SUPPORT · CLUB LEARNING, NOT PUBLIC RANKING</span><span>Criteria can be updated as your club learns.</span></footer>
    </main>
  </div>;
}

export function LocalMentorWorkspace({ profile, onSignOut }: { profile: LocalAccount; onSignOut: () => void }) {
  const [students, setStudents] = useState<AssignedStudent[]>([]);
  const [debates, setDebates] = useState<Debate[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [criteria, setCriteria] = useState<Criterion[]>([]);
  const [feedback, setFeedback] = useState<Feedback[]>([]);
  const [grades, setGrades] = useState<Grade[]>([]);
  const [selectedStudent, setSelectedStudent] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [openModal, setOpenModal] = useState<'feedback' | 'grade' | null>(null);
  const [saving, setSaving] = useState(false);
  const [criterionId, setCriterionId] = useState('');
  const [score, setScore] = useState('3');
  const [evidence, setEvidence] = useState('');
  const [strength, setStrength] = useState('');
  const [developmentArea, setDevelopmentArea] = useState('');
  const [nextStep, setNextStep] = useState('');

  async function load() {
    setLoading(true); setError('');
    try {
      const data = await localApi<{ students: AssignedStudent[]; debates: Debate[]; goals: Goal[]; criteria: Criterion[]; feedback: Feedback[]; grades: Grade[] }>('/api/mentor/workspace');
      setStudents(data.students); setDebates(data.debates); setGoals(data.goals); setCriteria(data.criteria); setFeedback(data.feedback); setGrades(data.grades);
      if (!selectedStudent && data.students[0]) setSelectedStudent(data.students[0].id);
      if (!criterionId && data.criteria[0]) setCriterionId(data.criteria[0].id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load your assigned students.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);

  const selectedDebates = debates.filter(debate => debate.student_id === selectedStudent);
  const selectedName = students.find(student => student.id === selectedStudent)?.display_name || 'your assigned learner';

  async function saveFeedback(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(''); setNotice('');
    try {
      await localApi('/api/mentor/feedback', { method: 'POST', body: { student_id: selectedStudent, strength, development_area: developmentArea, next_step: nextStep } });
      setNotice(`Feedback shared with ${selectedName}.`); setStrength(''); setDevelopmentArea(''); setNextStep(''); setOpenModal(null); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save feedback.'); }
    finally { setSaving(false); }
  }

  async function saveGrade(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(''); setNotice('');
    try {
      await localApi('/api/mentor/grades', { method: 'POST', body: { student_id: selectedStudent, criterion_id: criterionId, score: Number(score), evidence } });
      setNotice(`Assessment saved for ${selectedName}.`); setEvidence(''); setOpenModal(null); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save this assessment.'); }
    finally { setSaving(false); }
  }

  return <div className="mentor-shell"><aside className="mentor-sidebar"><a className="workspace-brand"><span className="mini-glyph">V</span><span>verdict <small>SUPPORT</small></span></a><div className="mentor-role-card"><span className="mentor-avatar">{profile.display_name.slice(0, 1).toUpperCase()}</span><div><b>{profile.display_name}</b><small>Mentor</small></div></div><p className="nav-caption">MENTOR WORKSPACE</p><div className="mentor-nav current">▤ <span>Assigned learners</span></div><div className="mentor-assurance"><b>Student-centred support</b><p>Only learners assigned by your club organiser appear here.</p></div><button className="account-row" onClick={onSignOut}><span className="account-avatar">{profile.display_name.slice(0, 1).toUpperCase()}</span><span><b>Sign out</b><small>End this session</small></span><span className="logout-icon">↗</span></button></aside>
    <main className="mentor-main"><header className="workspace-header"><div><p className="eyebrow purple">VERDICT SUPPORT <span className="crumb">/</span> MENTOR</p><h1>Support growth with specific evidence.</h1></div><ThemePicker /></header><ErrorLine>{error}</ErrorLine><SuccessLine>{notice}</SuccessLine>
      <section className="mentor-welcome"><div><span className="date-chip">YOUR ASSIGNED LEARNERS</span><h2>Welcome, {profile.display_name.split(' ')[0]}.</h2><p>Use club criteria to record a grade and one practical next step.</p></div><div className="mentor-actions"><button className="button secondary" onClick={() => setOpenModal('feedback')} disabled={!students.length}>Write feedback</button><button className="button primary" onClick={() => setOpenModal('grade')} disabled={!students.length || !criteria.length}>Assess a skill</button></div></section>
      <section className="metric-row mentor-metrics"><article><span className="metric-icon violet">◎</span><div><small>Assigned learners</small><b>{loading ? '—' : students.length}</b><span>Organiser-approved</span></div></article><article><span className="metric-icon sand">↗</span><div><small>Debates recorded</small><b>{debates.length}</b><span>Across your learners</span></div></article><article><span className="metric-icon mint">✎</span><div><small>Assessments saved</small><b>{grades.length}</b><span>Against club criteria</span></div></article></section>
      <div className="mentor-tools-grid"><section className="surface assigned-students"><div className="surface-heading"><div><p className="eyebrow">YOUR LEARNERS</p><h2>Choose a student</h2></div></div>{students.length ? <><label className="field">Assigned student<select value={selectedStudent} onChange={event => setSelectedStudent(event.target.value)}>{students.map(student => <option key={student.id} value={student.id}>{student.display_name}</option>)}</select></label><div className="student-activity"><p>{selectedDebates.length} debate record{selectedDebates.length === 1 ? '' : 's'} · {goals.filter(goal => goal.student_id === selectedStudent).length} active goals</p>{selectedDebates.slice(0, 3).map(debate => <article key={debate.id}><b>{debate.motion}</b><small>{new Date(debate.debated_on).toLocaleDateString()}</small></article>)}</div></> : <div className="empty-skills"><span className="empty-signal">◎</span><div><b>No learner assignments yet</b><p>Ask the club organiser to invite you and assign students. Your workspace will show only those learners.</p></div></div>}</section>
        <section className="surface mentor-feedback-list"><div className="surface-heading"><div><p className="eyebrow">RECENT ASSESSMENTS</p><h2>Criteria-based grades</h2></div></div>{grades.length ? grades.slice(0, 8).map(grade => <article className="mentor-feedback-item" key={grade.id}><span>{students.find(student => student.id === grade.student_id)?.display_name} · {grade.criterion_title}</span><p><b>{grade.score}/5</b> — {grade.evidence}</p><small>{new Date(grade.created_at).toLocaleDateString()}</small></article>) : <div className="empty-inline"><p>Grades you record against club criteria will appear here.</p></div>}</section>
        <section className="surface mentor-feedback-list"><div className="surface-heading"><div><p className="eyebrow">FEEDBACK SHARED</p><h2>Specific next steps</h2></div></div>{feedback.length ? feedback.slice(0, 6).map(item => <article className="mentor-feedback-item" key={item.id}><span>{students.find(student => student.id === item.student_id)?.display_name}</span><p><b>Strength:</b> {item.strength}</p><p><b>Develop:</b> {item.development_area}</p><p><b>Try next:</b> {item.next_step}</p></article>) : <div className="empty-inline"><p>Written feedback you share with learners will show here.</p></div>}</section>
      </div>
      <TestDesk />
      <footer className="workspace-footer"><span>VERDICT SUPPORT · FEEDBACK IS SHARED WITH THE LEARNER</span><span>Grade what you observe, not who a student is.</span></footer>
    </main>
    {openModal === 'feedback' && <section className="modal-scrim" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setOpenModal(null); }}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="localFeedbackTitle"><button className="modal-close" onClick={() => setOpenModal(null)} aria-label="Close">×</button><p className="eyebrow">MENTOR FEEDBACK · {selectedName}</p><h2 id="localFeedbackTitle">Share one useful next step</h2><form className="modal-form" onSubmit={saveFeedback}><VoiceTextarea id="mentor-strength" label="A specific strength" value={strength} onChange={setStrength} placeholder="Name the action you observed and why it helped." /><VoiceTextarea id="mentor-area" label="An area to develop" value={developmentArea} onChange={setDevelopmentArea} placeholder="Describe an action the student can practise." /><VoiceTextarea id="mentor-next" label="One practical next step" value={nextStep} onChange={setNextStep} placeholder="Give one focused action for the next round." /><button className="button primary full" disabled={saving}>{saving ? 'Saving…' : 'Save and share feedback'}</button></form></div></section>}
    {openModal === 'grade' && <section className="modal-scrim" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setOpenModal(null); }}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="gradeTitle"><button className="modal-close" onClick={() => setOpenModal(null)} aria-label="Close">×</button><p className="eyebrow">CRITERIA-BASED ASSESSMENT · {selectedName}</p><h2 id="gradeTitle">Record an observed skill</h2><p className="modal-lede">The grade is saved with your evidence and shared with the student.</p><form className="modal-form" onSubmit={saveGrade}><label className="field">Club criterion<select value={criterionId} onChange={event => setCriterionId(event.target.value)} required><option value="">Choose a criterion</option>{criteria.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>{criteria.find(item => item.id === criterionId) && <div className="notice-inline">{criteria.find(item => item.id === criterionId)?.description}</div>}<label className="field">Observed level<select value={score} onChange={event => setScore(event.target.value)}>{[1,2,3,4,5].map(value => <option value={value} key={value}>{value} — {['Starting','Building','Practising','Confident','Extending'][value - 1]}</option>)}</select></label><VoiceTextarea id="grade-evidence" label="What did you observe?" value={evidence} onChange={setEvidence} placeholder="Describe a moment from the debate that supports this level." /><button className="button primary full" disabled={saving}>{saving ? 'Saving…' : 'Save assessment'}</button></form></div></section>}
  </div>;
}
