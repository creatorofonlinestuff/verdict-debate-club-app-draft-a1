import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { estimateSkill } from './lib/adaptive';
import { supabase, supabaseAnonKey, supabaseProjectUrl, type Motion, type Observation, type Profile, type Skill } from './lib/supabase';
import { recommendMotion, type MotionPreferences, type MotionWithSkills } from './lib/recommendation';
import { createPreviewData, loadPreviewData, persistPreviewData, PREVIEW_STUDENT_ID, previewMotions, previewSkills, type PreviewData } from './lib/preview';
import { localApi, type LocalAccount } from './lib/local-api';
import { ClubAdminWorkspace, LocalMentorWorkspace } from './LocalWorkspaces';
import { OrganiserPreview } from './components/OrganiserPreview';
import { ThemePicker, VoiceTextarea } from './ComfortTools';
import { CoachWorkspace } from './CoachWorkspace';
import { PaperBuilder } from './PaperBuilder';
import { PortfolioView } from './components/PortfolioView';
import { StudyVault } from './components/StudyVault';
import { MotionGenerator } from './components/MotionGenerator';
import { isReferenceArchiveMotion } from './lib/motion-generator';
import { TimeGreeting } from './components/TimeGreeting';
import { BoardStudio } from './components/BoardStudio';
import { TestLab } from './components/TestLab';
import { GuestLinkModal, RestrictedAccess } from './components/GuestAccess';
import { AdminDashboard } from './components/AdminDashboard';
import { PrepRoomStudio } from './components/PrepRoomStudio';
import { clearGuestCredentials, deviceFingerprint, readGuestCredentials, saveGuestCredentials } from './lib/guest';
import { Alert, AlertDescription, AlertTitle } from './components/ui/alert';
import {
  chamberCssVars, chamberForRole, nextChamberRole, normalizeWipeOrigin,
  wipeOriginFromPoint, writeChamberRole, CHAMBER_STORAGE_KEY, OAUTH_ROLE_STORAGE_KEY,
  type ChamberRole, type ChamberTheme, type WipeOrigin,
} from './lib/chamber-theme';
import { readOAuthCallback, resolveOAuthRole, stripOAuthErrorParams } from './lib/auth/callback';
import { completeOAuthCallback, isOAuthCallbackPath, oauthRedirectUrl, startOAuthFlow } from './lib/auth/oauth';

export type UploadedNote = {
  id: string;
  subject: string;
  chapter: string;
  source: 'school' | 'tuition';
  date: string;
  text: string;
  badgeSeed: string;
  badgeMood: 'focused' | 'streak' | 'mastery';
  createdAt: string;
};
import {
  friendlyAuthError, normalizeEmail, passwordStrength,
  validateCredentials, validateEmailAddress, validatePassword,
} from './lib/auth/policy';
import { completeMobileCallback, MOBILE_CALLBACK_URL, nativePlatformHint } from './lib/auth/mobile';
import {
  firebaseConfigured, loadProfile, requestPasswordReset, resendConfirmationEmail,
  sendSignInLink, signInWithEmail, signInWithFirebaseSocial as bridgeFirebaseSocial,
  signOutEverywhere, signUpWithEmail, updatePassword,
} from './lib/auth';

type Screen = 'login' | 'register' | 'forgot' | 'update-password';
type RoleMode = ChamberRole;
type SignupPath = 'student' | 'join' | 'club';
type Debate = { id: string; motion: string; debated_on: string; format: string | null };
type Goal = { id: string; title: string; skill_id: string | null; status: string; reason?: string | null };
type Reflection = { id: string; debate_id: string | null; went_well: string | null; difficult: string | null; learned: string | null; next_step: string | null; created_at: string };
type MentorFeedback = { id: string; student_id: string; debate_id: string | null; strength: string; development_area: string; next_step: string; created_at: string };

const emptySkills: Skill[] = [];
const defaultMotionPreferences: MotionPreferences = { categories: [], format: '', focusSkillIds: [], challenge: 'balanced', prepMinutes: 30 };
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.';

// The tournament room pulls in the ballot engine, rating models, the crypto
// integrity panel and export writers; keep it out of the first paint.
const TournamentRoom = lazy(() => import('./components/TournamentRoom').then(module => ({ default: module.TournamentRoom })));
const tournamentFallback = <div className="empty-inline" role="status"><span>01</span><p>Loading the tournament room…</p></div>;
// The flow room pulls in the adjudicator, dossier, clash graph and live console.
const FlowLab = lazy(() => import('./components/FlowLab').then(module => ({ default: module.FlowLab })));
const flowFallback = <div className="empty-inline" role="status"><span>01</span><p>Loading the flow room…</p></div>;
const previewStudentProfile: Profile = { id: PREVIEW_STUDENT_ID, display_name: 'Riley Morgan', role: 'student' };
const previewStudentUser = { id: PREVIEW_STUDENT_ID, email: 'riley.preview@example.test', user_metadata: {}, app_metadata: { provider: 'preview', providers: ['preview'] }, aud: 'authenticated', created_at: '2026-01-01T00:00:00.000Z' } as unknown as User;
const previewMentorProfile: Profile = { id: 'verdict-preview-mentor', display_name: 'Jordan Ellis', role: 'mentor' };

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [localAccount, setLocalAccount] = useState<LocalAccount | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [previewRole, setPreviewRole] = useState<RoleMode | null>(null);
  const [previewData, setPreviewData] = useState<PreviewData>(() => loadPreviewData());
  const [screen, setScreen] = useState<Screen>('login');
  const [signupPath, setSignupPath] = useState<SignupPath>('student');
  const [roleMode, setRoleMode] = useState<RoleMode>(() => {
    const saved = sessionStorage.getItem(OAUTH_ROLE_STORAGE_KEY) || sessionStorage.getItem(CHAMBER_STORAGE_KEY) || sessionStorage.getItem('verdict-local-role');
    return saved === 'mentor' || saved === 'club_admin' ? saved : 'student';
  });
  const [chamberOrigin, setChamberOrigin] = useState<WipeOrigin>({ x: 50, y: 38 });
  const [chamberAuto, setChamberAuto] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'error' | 'success' | 'info'; text: string } | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [clubName, setClubName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  // Set when an account still needs its confirmation email; drives the
  // "Resend confirmation" affordance instead of stranding the user.
  const [confirmationEmail, setConfirmationEmail] = useState('');
  const [secondaryBusy, setSecondaryBusy] = useState(false);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [workspaceError, setWorkspaceError] = useState('');
  const [skills, setSkills] = useState<Skill[]>(emptySkills);
  const [observations, setObservations] = useState<Observation[]>([]);
  const [debates, setDebates] = useState<Debate[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [reflections, setReflections] = useState<Reflection[]>([]);
  const [mentorFeedback, setMentorFeedback] = useState<MentorFeedback[]>([]);
  const [mentorGrades, setMentorGrades] = useState<{ id: string; score: number; evidence: string; created_at: string; criterion_title: string; criterion_description?: string }[]>([]);
  const [activeTab, setActiveTab] = useState<'overview' | 'development' | 'motions' | 'goals' | 'coach' | 'paper' | 'portfolio' | 'vault' | 'boards' | 'flow' | 'tests' | 'admin' | 'tournament' | 'prep'>('overview');
  const [motions, setMotions] = useState<MotionWithSkills[]>([]);
  const [motionPreferences, setMotionPreferences] = useState<MotionPreferences>(defaultMotionPreferences);
  const [preferencesLoadedFor, setPreferencesLoadedFor] = useState('');
  const [motionDraft, setMotionDraft] = useState('');
  const [assessmentOpen, setAssessmentOpen] = useState(false);
  const [reflectionOpen, setReflectionOpen] = useState(false);
  const [debateOpen, setDebateOpen] = useState(false);
  const [goalOpen, setGoalOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [assessmentSkill, setAssessmentSkill] = useState('');
  const [assessmentScore, setAssessmentScore] = useState('3');
  const [assessmentEvidence, setAssessmentEvidence] = useState('');
  const [saveBusy, setSaveBusy] = useState(false);
  const [clubSetupOpen, setClubSetupOpen] = useState(false);
  const [clubDraft, setClubDraft] = useState('');
  const [clubBusy, setClubBusy] = useState(false);
  const [coachPersonaId, setCoachPersonaId] = useState<string>('supportive');
  const [formatPreference, setFormatPreference] = useState<string | null>(null);
  const [vaultNotes, setVaultNotes] = useState<UploadedNote[]>([]);
  const [adminLevel, setAdminLevel] = useState<string | null>(null);

  function updatePreviewData(updater: (current: PreviewData) => PreviewData) {
    const next = updater(previewData);
    persistPreviewData(next);
    setPreviewData(next);
  }

  function enterPreview(role: RoleMode) {
    sessionStorage.setItem('verdict-preview-role', role);
    setPreviewRole(role);
    setRoleMode(role);
    setActiveTab('overview');
    setMessage(null);
  }

  function selectRole(role: RoleMode, origin?: WipeOrigin) {
    setRoleMode(role);
    setChamberOrigin(normalizeWipeOrigin(origin?.x, origin?.y));
    setChamberAuto(false);
  }

  function continueInDemo() {
    if (busy) return;
    setChamberAuto(false);
    enterPreview(roleMode);
  }

  function focusEmailFallback() {
    setMessage(null);
    window.requestAnimationFrame(() => document.getElementById('auth-email')?.focus());
  }

  function leavePreview() {
    sessionStorage.removeItem('verdict-preview-role');
    setPreviewRole(null);
    setMessage(null);
    setScreen('login');
  }

  function resetPreview() {
    const fresh = createPreviewData();
    persistPreviewData(fresh);
    setPreviewData(fresh);
    setMessage({ type: 'success', text: 'The sample workspace is back to its starting point.' });
  }

  useEffect(() => {
    if (!supabase) {
      (async () => {
        let user: LocalAccount | null = null;
        try { user = (await localApi<{ user: LocalAccount | null }>('/api/auth/session')).user; } catch { user = null; }
        if (!user) {
          // Persistent guest ID: the HttpOnly cookie may be gone while the
          // guest credentials survived in this browser, so try to resume.
          const credentials = readGuestCredentials();
          if (credentials) {
            try {
              user = (await localApi<{ user: LocalAccount }>('/api/guest/resume', { method: 'POST', body: { guestId: credentials.id, secret: credentials.secret, fingerprint: deviceFingerprint() } })).user;
            } catch { clearGuestCredentials(); }
          }
        }
        if (user) {
          setLocalAccount(user);
          setProfile({ id: user.id, display_name: user.display_name, role: user.role });
          setRoleMode(user.role);
          setPreviewRole(null);
          sessionStorage.removeItem('verdict-preview-role');
        }
        setAuthLoading(false);
      })();
      return;
    }
    // A hung provider must never leave the opening screen spinning forever.
    const authTimeout = window.setTimeout(() => setAuthLoading(false), 10_000);
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      if (data.session) { setPreviewRole(null); sessionStorage.removeItem('verdict-preview-role'); }
      setAuthLoading(false);
    }).catch(async () => {
      // Primary cloud auth is unreachable. Fall back to the local server
      // session so an outage at Supabase/Firebase never locks a learner out.
      try {
        const { user } = await localApi<{ user: LocalAccount | null }>('/api/auth/session');
        if (user) {
          setLocalAccount(user);
          setProfile({ id: user.id, display_name: user.display_name, role: user.role });
          setRoleMode(user.role);
        }
      } catch { /* the local server is unreachable too */ }
      setSession(null);
      setAuthLoading(false);
    }).finally(() => window.clearTimeout(authTimeout));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      // TOKEN_REFRESHED and repeated SIGNED_IN events can fire with the same
      // user; keep the previous object so React does not re-render the whole
      // workspace or restart the profile effect for an identical session.
      setSession(current => current?.user?.id === nextSession?.user?.id && current?.access_token === nextSession?.access_token ? current : nextSession);
      if (nextSession) { setPreviewRole(null); sessionStorage.removeItem('verdict-preview-role'); }
      if (event === 'PASSWORD_RECOVERY') setScreen('update-password');
    });
    const callback = readOAuthCallback(window.location.href);
    if (supabase && isOAuthCallbackPath(window.location.pathname)) {
      // Dedicated PKCE callback route: exchange the code once, then hand the
      // session to the role-hydration effect below and clean the address bar.
      void completeOAuthCallback(supabase.auth, window.location.href).then(outcome => {
        if (outcome.error) setMessage({ type: 'error', text: outcome.error });
        if (outcome.session) setSession(outcome.session as Session);
        if (outcome.recovery) setScreen('update-password');
        window.history.replaceState(null, '', `${window.location.origin}/`);
      }).catch(error => {
        setMessage({ type: 'error', text: friendlyAuthError(error) });
        window.history.replaceState(null, '', `${window.location.origin}/`);
      });
    } else {
      if (callback.error) {
        setMessage({ type: 'error', text: callback.error });
        // Strip provider error params so a refresh does not replay the failure.
        window.history.replaceState(null, '', stripOAuthErrorParams(window.location.href));
      }
      // Recovery links land with ?type=recovery (PKCE/code flow) or #type=recovery
      // (implicit). The PASSWORD_RECOVERY event usually fires too, but do not
      // depend on event ordering when restoring a session from the URL.
      if (callback.recovery) setScreen('update-password');
    }
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0 });
  }, [previewRole, screen, activeTab]);

  useEffect(() => {
    writeChamberRole(sessionStorage, roleMode);
  }, [roleMode]);

  // A calm chamber cadence previews the three debate phases until the person
  // touches the sign-in surface. It never runs under reduced motion, while a
  // message is showing, or during a request.
  useEffect(() => {
    if (!chamberAuto || screen !== 'login' || previewRole || busy || message) return;
    if (typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(() => {
      setRoleMode(current => nextChamberRole(current));
      setChamberOrigin({ x: 50, y: 38 });
    }, 14_000);
    return () => window.clearInterval(timer);
  }, [chamberAuto, screen, previewRole, busy, message]);

  useEffect(() => {
    if (!supabase) {
      if (localAccount) {
        setProfile({ id: localAccount.id, display_name: localAccount.display_name, role: localAccount.role });
        setWorkspaceError('');
        return;
      }
      setProfile(null);
      setSkills([]); setObservations([]); setDebates([]); setGoals([]); setReflections([]); setMentorFeedback([]); setMotions([]);
      setWorkspaceError('');
      return;
    }
    if (!session?.user) return;
    // Drop the previous account's cached records before loading a new profile.
    setProfile(null);
    setSkills([]); setObservations([]); setDebates([]); setGoals([]); setReflections([]); setMentorFeedback([]); setMotions([]);
    let alive = true;
    // loadProfile self-heals via the ensure_my_profile RPC (auth-hardening
    // migration) before reading, so a trigger-missed profile no longer
    // strands a signed-in user on the loading screen.
    const fallbackName = typeof session.user.user_metadata?.display_name === 'string'
      ? session.user.user_metadata.display_name
      : session.user.email?.split('@')[0] ?? '';
    loadProfile(session.user.id, { displayName: fallbackName })
      .then(result => {
        if (!alive) return;
        setProfile(result.profile);
        if (result.degraded) {
          setMessage({ type: 'info', text: 'You are signed in, but your profile is still syncing. You can keep working; cloud saves reconnect when it finishes.' });
        }
      })
      .catch(error => {
        if (!alive) return;
        // loadProfile is total, so this is an unexpected transport failure.
        setProfile({ id: session.user.id, display_name: fallbackName || 'Student', role: 'student', provisional: true });
        setMessage({ type: 'error', text: `Account profile could not be loaded: ${friendlyAuthError(error)}` });
      });
    return () => { alive = false; };
  }, [session, localAccount]);

  // OAuth returns through the session listener. Reconcile the role chosen
  // before the redirect with the profile Supabase restored, and keep that role
  // in sessionStorage for the Arena header.
  useEffect(() => {
    if (!session || !profile || screen !== 'login') return;
    const pending = sessionStorage.getItem(OAUTH_ROLE_STORAGE_KEY);
    const hydration = resolveOAuthRole(pending, profile.role);
    sessionStorage.removeItem(OAUTH_ROLE_STORAGE_KEY);
    if (hydration.mismatch && !profile.provisional) {
      void supabase?.auth.signOut();
      setMessage({
        type: 'error',
        text: pending === 'mentor'
          ? 'This account is not an authorised mentor account. Ask your club administrator for an invitation.'
          : pending === 'club_admin'
            ? 'This account is not set up as a club organiser. Ask your club owner for an invitation.'
            : 'This account is not set up for the student chamber. Choose the sign-in space that matches your role.',
      });
      return;
    }
    setRoleMode(hydration.role);
    writeChamberRole(sessionStorage, hydration.role);
  }, [session, profile, screen]);

  // Capacitor shell only: the system browser returns through
  // verdictsupport://auth/callback. The bridge is imported lazily so the web
  // bundle stays free of @capacitor/*.
  useEffect(() => {
    const client = supabase;
    if (!client) return;
    let alive = true;
    let remove: (() => void) | null = null;
    void import('./lib/auth/native').then(async bridge => {
      if (!alive || !nativePlatformHint(window)) return;
      const subscription = await bridge.onAppUrlOpen(url => {
        void completeMobileCallback(client.auth, url).then(async outcome => {
          if (!outcome.handled) return;
          await bridge.closeAuthBrowser();
          if (outcome.error) setMessage({ type: 'error', text: outcome.error });
          if (outcome.session) setSession(outcome.session as Session);
          if (outcome.recovery) setScreen('update-password');
        });
      });
      remove = () => { void subscription.remove(); };
    });
    return () => { alive = false; remove?.(); };
  }, []);

  useEffect(() => {
    if (!session?.user || profile?.role !== 'student' || !supabase) return;
    let alive = true;
    setWorkspaceLoading(true);
    setWorkspaceError('');
    Promise.all([
      supabase.from('skills').select('id,name,short_name,description,sort_order').order('sort_order'),
      supabase.from('skill_assessments').select('id,skill_id,score,source,confidence,evidence,observed_at').eq('student_id', session.user.id).order('observed_at', { ascending: false }),
      supabase.from('debates').select('id,motion,debated_on,format').eq('student_id', session.user.id).order('debated_on', { ascending: false }),
      supabase.from('goals').select('id,title,skill_id,status,reason').eq('student_id', session.user.id).eq('status', 'active').order('created_at', { ascending: false }),
      supabase.from('motions').select('id,wording,category,format,source_name,source_url,difficulty_factors,research_demand,background_context,interest_tags,stakeholders').eq('status', 'published'),
      supabase.from('motion_skill_map').select('motion_id,skill_id,skills(name)'),
      supabase.from('self_reflections').select('id,debate_id,went_well,difficult,learned,next_step,created_at').eq('student_id', session.user.id).order('created_at', { ascending: false }).limit(4),
      supabase.from('mentor_feedback').select('id,student_id,debate_id,strength,development_area,next_step,created_at').eq('student_id', session.user.id).eq('shared_with_student', true).order('created_at', { ascending: false }).limit(3),
    ]).then(([skillResult, assessmentResult, debateResult, goalResult, motionResult, motionSkillResult, reflectionResult, feedbackResult]) => {
      if (!alive) return;
      const failed = [skillResult.error, assessmentResult.error, debateResult.error, goalResult.error, motionResult.error, motionSkillResult.error, reflectionResult.error, feedbackResult.error].find(Boolean);
      if (failed) setWorkspaceError(failed.message);
      else {
        setSkills((skillResult.data ?? []) as Skill[]);
        setObservations((assessmentResult.data ?? []) as Observation[]);
        setDebates((debateResult.data ?? []) as Debate[]);
        setGoals((goalResult.data ?? []) as Goal[]);
        setReflections((reflectionResult.data ?? []) as Reflection[]);
        setMentorFeedback((feedbackResult.data ?? []) as MentorFeedback[]);
        const mapping = (motionSkillResult.data ?? []) as { motion_id: string; skill_id: string; skills: { name: string }[] }[];
        setMotions(((motionResult.data ?? []) as Motion[]).map(motion => {
          const links = mapping.filter(link => link.motion_id === motion.id);
          return { ...motion, skill_ids: links.map(link => link.skill_id), skill_names: links.map(link => link.skills[0]?.name).filter((name): name is string => Boolean(name)) };
        }));
      }
      setWorkspaceLoading(false);
    });
    return () => { alive = false; };
  }, [session, profile]);

  useEffect(() => {
    if (supabase || !localAccount || localAccount.role !== 'student') return;
    let alive = true;
    setWorkspaceLoading(true); setWorkspaceError('');
    localApi<{ skills: Skill[]; motions: MotionWithSkills[]; observations: Observation[]; debates: Debate[]; goals: Goal[]; reflections: Reflection[]; mentorFeedback: MentorFeedback[]; grades: typeof mentorGrades }>('/api/student/workspace')
      .then(data => {
        if (!alive) return;
        setSkills(data.skills); setMotions(data.motions); setObservations(data.observations); setDebates(data.debates); setGoals(data.goals); setReflections(data.reflections); setMentorFeedback(data.mentorFeedback); setMentorGrades(data.grades);
        setWorkspaceLoading(false);
      }).catch(error => { if (alive) { setWorkspaceError(errorText(error)); setWorkspaceLoading(false); } });
    return () => { alive = false; };
  }, [localAccount]);

  const isPreviewStudent = previewRole === 'student' && !session && !localAccount;
  const preferencesUserId = isPreviewStudent ? PREVIEW_STUDENT_ID : localAccount?.id ?? session?.user.id ?? '';
  useEffect(() => {
    if (!preferencesUserId) { setPreferencesLoadedFor(''); return; }
    try {
      const saved = localStorage.getItem(`verdict-motion-preferences:${preferencesUserId}`);
      const parsed = saved ? JSON.parse(saved) as Partial<MotionPreferences> : {};
      setMotionPreferences({
        categories: Array.isArray(parsed.categories) ? parsed.categories.filter((item): item is string => typeof item === 'string') : [],
        format: typeof parsed.format === 'string' ? parsed.format : '',
        focusSkillIds: Array.isArray(parsed.focusSkillIds) ? parsed.focusSkillIds.filter((item): item is string => typeof item === 'string') : [],
        challenge: parsed.challenge === 'gentle' || parsed.challenge === 'stretch' ? parsed.challenge : 'balanced',
        prepMinutes: parsed.prepMinutes === 15 || parsed.prepMinutes === 60 ? parsed.prepMinutes : 30,
      });
    } catch {
      setMotionPreferences(defaultMotionPreferences);
    }
    setPreferencesLoadedFor(preferencesUserId);
  }, [preferencesUserId]);
  useEffect(() => {
    if (!preferencesUserId || preferencesLoadedFor !== preferencesUserId) return;
    localStorage.setItem(`verdict-motion-preferences:${preferencesUserId}`, JSON.stringify(motionPreferences));
  }, [preferencesUserId, preferencesLoadedFor, motionPreferences]);
  useEffect(() => {
    if (!localAccount) { setAdminLevel(null); return; }
    let alive = true;
    localApi<{ admin: { level: string | null } }>('/api/admin/me')
      .then(data => { if (alive) setAdminLevel(data.admin.level); })
      .catch(() => { if (alive) setAdminLevel(null); });
    return () => { alive = false; };
  }, [localAccount]);
  const shownSkills = isPreviewStudent ? previewSkills : skills;
  const shownObservations = isPreviewStudent ? previewData.observations : observations;
  const shownDebates = isPreviewStudent ? previewData.debates : debates;
  const shownGoals = isPreviewStudent ? previewData.goals.filter(goal => goal.status === 'active') : goals;
  const shownReflections = isPreviewStudent ? previewData.reflections : reflections;
  const shownFeedback = isPreviewStudent ? previewData.mentorFeedback : mentorFeedback;
  const shownMotions = isPreviewStudent ? previewMotions : motions;
  const shownEstimates = useMemo(() => shownSkills.map(skill => ({
    skill,
    estimate: estimateSkill(shownObservations.filter(item => item.skill_id === skill.id)),
  })), [shownSkills, shownObservations]);
  const dynamicMotions = useMemo(() => shownMotions.filter(motion => !isReferenceArchiveMotion(motion)), [shownMotions]);
  const shownRecommendation = useMemo(() => recommendMotion(dynamicMotions, shownSkills, shownObservations, shownGoals, shownDebates, motionPreferences), [dynamicMotions, shownSkills, shownObservations, shownGoals, shownDebates, motionPreferences]);

  async function startGuest() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await localApi<{ user: LocalAccount; guest: { id: string; secret: string } }>('/api/guest/start', { method: 'POST', body: { fingerprint: deviceFingerprint() } });
      saveGuestCredentials(result.guest);
      setLocalAccount(result.user);
      setProfile({ id: result.user.id, display_name: result.user.display_name, role: result.user.role });
      setRoleMode('student');
      setPreviewRole(null);
      sessionStorage.removeItem('verdict-preview-role');
    } catch (error) {
      const text = errorText(error);
      // A deployment without a database is a mode, not a failure: the demo
      // workspace still works entirely in this browser.
      if (/not configured/i.test(text)) {
        setMessage({ type: 'info', text: 'Local Mode: this deployment has no database configured yet, so guest IDs and accounts are unavailable. Explore the demo workspace instead, or run the local server for full accounts.' });
      } else {
        setMessage({ type: 'error', text });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    // Client-side policy gate (shared with the server rules in
    // lib/auth-policy.ts). Strength is only enforced when *saving* a
    // password — never at login, so older accounts are not locked out.
    const validationProblem = screen === 'register'
      ? validateCredentials({ email, password, confirmPassword, displayName, requireDisplayName: true, requirePassword: true })
      : screen === 'update-password'
        ? (validatePassword(password) ?? (password !== confirmPassword ? 'Passwords do not match. Type the new password again to confirm it.' : null))
        : validateEmailAddress(email);
    if (validationProblem) {
      setMessage({ type: 'error', text: validationProblem });
      return;
    }
    if (!supabase) {
      setBusy(true);
      try {
        if (screen === 'register') {
          const result = await localApi<{ user: LocalAccount; message: string }>('/api/auth/signup', {
            method: 'POST', body: {
              display_name: displayName, email, password,
              club_name: signupPath === 'club' ? clubName : '',
              invite_code: signupPath === 'join' ? inviteCode : '',
            },
          });
          setLocalAccount(result.user); setProfile({ id: result.user.id, display_name: result.user.display_name, role: result.user.role });
          setRoleMode(result.user.role); setScreen('login');
          sessionStorage.removeItem('verdict-preview-role'); setPreviewRole(null);
          setMessage({ type: 'success', text: result.message });
        } else if (screen === 'forgot' || screen === 'update-password') {
          setMessage({ type: 'info', text: 'For this local account, ask your club organiser to issue a fresh invitation. Connected accounts can use email recovery.' });
        } else {
          const result = await localApi<{ user: LocalAccount }>('/api/auth/login', { method: 'POST', body: { email, password, role: roleMode } });
          setLocalAccount(result.user); setProfile({ id: result.user.id, display_name: result.user.display_name, role: result.user.role });
          setRoleMode(result.user.role); setScreen('login'); setPreviewRole(null);
          sessionStorage.removeItem('verdict-preview-role');
        }
      } catch (error) {
        setMessage({ type: 'error', text: errorText(error) });
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    try {
      if (screen === 'register') {
        const result = await signUpWithEmail({ email, password, displayName });
        if (result.needsConfirmation) {
          setConfirmationEmail(normalizeEmail(email));
          setMessage({ type: 'success', text: 'Almost there — we sent a confirmation link to your email. Open it to activate your student account, then sign in. No link? Resend it below.' });
        } else {
          setConfirmationEmail('');
          setMessage({ type: 'success', text: 'Your student account is ready. Welcome to Verdict Support.' });
          if (result.session) setSession(result.session);
        }
        setPassword(''); setConfirmPassword('');
      } else if (screen === 'forgot') {
        await requestPasswordReset(email);
        setMessage({ type: 'success', text: 'If an account exists for that email, a password reset link is on its way.' });
      } else if (screen === 'update-password') {
        await updatePassword(password);
        setPassword(''); setConfirmPassword('');
        setMessage({ type: 'success', text: 'Password updated. You can continue to your workspace.' });
        setScreen('login');
      } else {
        const session = await signInWithEmail({ email, password });
        const fallbackName = typeof session.user.user_metadata?.display_name === 'string'
          ? session.user.user_metadata.display_name
          : session.user.email?.split('@')[0] ?? '';
        const bootstrapped = await loadProfile(session.user.id, { displayName: fallbackName });
        const account = bootstrapped.profile;
        if (account.role !== roleMode && !account.provisional) {
          await supabase.auth.signOut();
          throw new Error(roleMode === 'student' ? 'This account belongs to a mentor or club organiser. Choose the matching sign-in space.' : 'This account is not set up for that sign-in space. Ask your club organiser for an invitation.');
        }
        setPassword('');
        setSession(session);
        if (bootstrapped.degraded) {
          setMessage({ type: 'info', text: 'Signed in. Your profile is still syncing, so a few cloud details may appear after a refresh.' });
        }
      }
    } catch (error) {
      // Offer the resend path whenever confirmation is the blocker, and
      // never surface raw provider wording to learners.
      const raw = error instanceof Error ? error.message : '';
      if (/not confirmed/i.test(raw)) setConfirmationEmail(normalizeEmail(email));
      setMessage({ type: 'error', text: /still being set up|matching sign-in space|invitation/i.test(raw) ? raw : friendlyAuthError(error) });
    } finally {
      setBusy(false);
    }
  }

  async function handleResendConfirmation() {
    setMessage(null);
    setSecondaryBusy(true);
    try {
      await resendConfirmationEmail(confirmationEmail || email);
      setMessage({ type: 'success', text: 'A fresh confirmation link is on its way. Check your inbox (and spam folder), then open it to finish signing up.' });
    } catch (error) {
      setMessage({ type: 'error', text: friendlyAuthError(error) });
    } finally {
      setSecondaryBusy(false);
    }
  }

  async function handleSendSignInLink() {
    setMessage(null);
    const problem = validateEmailAddress(email);
    if (problem) { setMessage({ type: 'error', text: problem }); return; }
    setSecondaryBusy(true);
    try {
      await sendSignInLink(email);
      setMessage({ type: 'success', text: 'If an account exists for that email, a one-time sign-in link is on its way. It works even if you forgot your password.' });
    } catch (error) {
      setMessage({ type: 'error', text: friendlyAuthError(error) });
    } finally {
      setSecondaryBusy(false);
    }
  }

  async function startOAuth(provider: 'google' | 'azure') {
    setMessage(null);
    const providerName = provider === 'azure' ? 'Microsoft' : 'Google';
    if (!supabase) {
      setMessage({ type: 'info', text: `${providerName} sign-in is not connected to this workspace yet. You can create an account or sign in with email here.` });
      return;
    }
    setBusy(true);
    try {
      sessionStorage.setItem(OAUTH_ROLE_STORAGE_KEY, roleMode);
      const native = nativePlatformHint(window);
      if (firebaseConfigured && !native) {
        // Firebase owns the popup; lib/auth bridges its credential into a
        // Supabase session (or falls back to Supabase OAuth redirect).
        const result = await bridgeFirebaseSocial(provider === 'google' ? 'google' : 'microsoft');
        if (result.bridged) setSession(result.session);
        return; // redirected: browser is navigating away — keep the spinner.
      }
      // The authorize URL is probed before navigating, so a disabled provider
      // or a rejected redirect URL can never render Supabase's raw JSON page.
      // On native the round-trip returns through the app's URL scheme instead
      // of a web origin, and the system browser replaces the WebView.
      const result = await startOAuthFlow(supabase.auth, provider, window.location.origin, {
        settings: { url: supabaseProjectUrl, anonKey: supabaseAnonKey },
        redirectTo: native ? MOBILE_CALLBACK_URL : undefined,
        navigate: native
          ? url => { void import('./lib/auth/native').then(bridge => bridge.openAuthBrowser(url)); }
          : undefined,
      });
      if (!result.redirected) {
        sessionStorage.removeItem(OAUTH_ROLE_STORAGE_KEY);
        setMessage({ type: 'error', text: `${providerName} sign-in could not finish. ${result.error}` });
        setBusy(false);
      }
    } catch (error) {
      sessionStorage.removeItem(OAUTH_ROLE_STORAGE_KEY);
      setMessage({ type: 'error', text: `${providerName} sign-in could not finish. ${friendlyAuthError(error)}` });
      setBusy(false);
    }
  }

  async function signOut() {
    if (previewRole && !session) { leavePreview(); return; }
    const clearAuthFields = () => {
      setEmail(''); setPassword(''); setConfirmPassword(''); setDisplayName(''); setClubName(''); setInviteCode('');
      setConfirmationEmail(''); setShowPassword(false); setSignupPath('student'); setScreen('login');
    };
    if (!supabase) {
      await localApi('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
      setLocalAccount(null); setProfile(null); setMessage(null); setRoleMode('student'); clearAuthFields();
      return;
    }
    // End the Firebase social session too, otherwise a later popup silently
    // re-authenticates the previous person on shared devices.
    await signOutEverywhere();
    setSession(null);
    setProfile(null);
    setMessage(null);
    setRoleMode('student'); clearAuthFields();
  }

  async function createClub(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!localAccount || supabase) return;
    setClubBusy(true);
    setMessage(null);
    try {
      const result = await localApi<{ user: LocalAccount; club: { id: string; name: string } }>('/api/clubs', { method: 'POST', body: { name: clubDraft } });
      setLocalAccount(result.user);
      setProfile({ id: result.user.id, display_name: result.user.display_name, role: result.user.role });
      setRoleMode('club_admin');
      setClubSetupOpen(false);
      setClubDraft('');
      setMessage({ type: 'success', text: `${result.club.name} is ready. Invite your people and set your shared criteria.` });
    } catch (error) {
      setMessage({ type: 'error', text: errorText(error) });
    } finally {
      setClubBusy(false);
    }
  }

  async function saveAssessment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaveBusy(true);
    setMessage(null);
    if (isPreviewStudent) {
      updatePreviewData(current => ({
        ...current,
        observations: [{ id: crypto.randomUUID(), skill_id: assessmentSkill, score: Number(assessmentScore), source: 'student_self', confidence: 0.65, evidence: assessmentEvidence.trim(), observed_at: new Date().toISOString() }, ...current.observations],
      }));
      setAssessmentOpen(false); setAssessmentEvidence('');
      setMessage({ type: 'success', text: 'Observation added. Your sample recommendations now reflect it.' });
      setSaveBusy(false);
      return;
    }
    if (localAccount && !session) {
      try {
        const row = await localApi<Observation>('/api/student/observations', { method: 'POST', body: { skill_id: assessmentSkill, score: Number(assessmentScore), evidence: assessmentEvidence.trim() } });
        setObservations(current => [row, ...current]); setAssessmentOpen(false); setAssessmentEvidence('');
        setMessage({ type: 'success', text: 'Your observation is saved and will shape future practice suggestions.' });
      } catch (error) { setMessage({ type: 'error', text: errorText(error) }); }
      setSaveBusy(false); return;
    }
    if (!supabase || !session?.user) { setSaveBusy(false); return; }
    const { error } = await supabase.from('skill_assessments').insert({
      student_id: session.user.id,
      assessor_id: session.user.id,
      skill_id: assessmentSkill,
      score: Number(assessmentScore),
      source: 'student_self',
      confidence: 0.65,
      evidence: assessmentEvidence.trim(),
    });
    if (error) setMessage({ type: 'error', text: `Could not save your observation: ${error.message}` });
    else {
      const { data } = await supabase.from('skill_assessments').select('id,skill_id,score,source,confidence,evidence,observed_at').eq('student_id', session.user.id).order('observed_at', { ascending: false });
      setObservations((data ?? []) as Observation[]);
      setAssessmentOpen(false);
      setAssessmentEvidence('');
      setMessage({ type: 'success', text: 'Your self-assessment was saved. It is marked as student reflection and weighted accordingly.' });
    }
    setSaveBusy(false);
  }

  async function saveDebate(event: FormEvent<HTMLFormElement>, form: { motion: string; date: string; format: string }) {
    event.preventDefault();
    setSaveBusy(true);
    if (isPreviewStudent) {
      const debate: Debate = { id: crypto.randomUUID(), motion: form.motion.trim(), debated_on: form.date, format: form.format.trim() || null };
      updatePreviewData(current => ({ ...current, debates: [debate, ...current.debates] }));
      setDebateOpen(false); setMessage({ type: 'success', text: 'Debate added. Your next practice suggestion has been refreshed.' });
      setSaveBusy(false);
      return;
    }
    if (localAccount && !session) {
      try {
        const row = await localApi<Debate>('/api/student/debates', { method: 'POST', body: { motion: form.motion.trim(), debated_on: form.date, format: form.format.trim() || null } });
        setDebates(current => [row, ...current]); setDebateOpen(false); setMessage({ type: 'success', text: 'Debate saved to your learning record.' });
      } catch (error) { setMessage({ type: 'error', text: errorText(error) }); }
      setSaveBusy(false); return;
    }
    if (!supabase || !session?.user) { setSaveBusy(false); return; }
    const { data, error } = await supabase.from('debates').insert({
      student_id: session.user.id, recorded_by: session.user.id,
      motion: form.motion.trim(), debated_on: form.date, format: form.format.trim() || null,
    }).select('id,motion,debated_on,format').single();
    if (error) setMessage({ type: 'error', text: `Could not save debate: ${error.message}` });
    else { setDebates(current => [data as Debate, ...current]); setDebateOpen(false); setMessage({ type: 'success', text: 'Debate saved to your private history.' }); }
    setSaveBusy(false);
  }

  async function saveReflection(event: FormEvent<HTMLFormElement>, form: { debateId: string; wentWell: string; difficult: string; learned: string; nextStep: string }) {
    event.preventDefault();
    setSaveBusy(true);
    if (isPreviewStudent) {
      const reflection: Reflection = { id: crypto.randomUUID(), debate_id: form.debateId || null, went_well: form.wentWell.trim() || null, difficult: form.difficult.trim() || null, learned: form.learned.trim() || null, next_step: form.nextStep.trim() || null, created_at: new Date().toISOString() };
      updatePreviewData(current => ({ ...current, reflections: [reflection, ...current.reflections] }));
      setReflectionOpen(false); setMessage({ type: 'success', text: 'Reflection saved in this browser.' });
      setSaveBusy(false);
      return;
    }
    if (localAccount && !session) {
      try {
        const row = await localApi<Reflection>('/api/student/reflections', { method: 'POST', body: { debate_id: form.debateId || null, went_well: form.wentWell.trim(), difficult: form.difficult.trim(), learned: form.learned.trim(), next_step: form.nextStep.trim() } });
        setReflections(current => [row, ...current].slice(0, 10)); setReflectionOpen(false); setMessage({ type: 'success', text: 'Reflection saved to your learning record.' });
      } catch (error) { setMessage({ type: 'error', text: errorText(error) }); }
      setSaveBusy(false); return;
    }
    if (!supabase || !session?.user) { setSaveBusy(false); return; }
    const { data, error } = await supabase.from('self_reflections').insert({
      student_id: session.user.id, debate_id: form.debateId || null,
      went_well: form.wentWell.trim() || null, difficult: form.difficult.trim() || null,
      learned: form.learned.trim() || null, next_step: form.nextStep.trim() || null,
    }).select('id,debate_id,went_well,difficult,learned,next_step,created_at').single();
    if (error) setMessage({ type: 'error', text: `Could not save reflection: ${error.message}` });
    else { setReflections(current => [data as Reflection, ...current].slice(0, 4)); setReflectionOpen(false); setMessage({ type: 'success', text: 'Your reflection is saved privately and is ready to revisit.' }); }
    setSaveBusy(false);
  }

  async function saveGoal(event: FormEvent<HTMLFormElement>, form: { title: string; skillId: string; reason: string }) {
    event.preventDefault();
    setSaveBusy(true);
    if (isPreviewStudent) {
      const goal: Goal = { id: crypto.randomUUID(), title: form.title.trim(), skill_id: form.skillId || null, status: 'active', reason: form.reason.trim() || null };
      updatePreviewData(current => ({ ...current, goals: [goal, ...current.goals] }));
      setGoalOpen(false); setMessage({ type: 'success', text: 'Goal added to your sample development plan.' });
      setSaveBusy(false);
      return;
    }
    if (localAccount && !session) {
      try {
        const row = await localApi<Goal>('/api/student/goals', { method: 'POST', body: { title: form.title.trim(), skill_id: form.skillId || null, reason: form.reason.trim() || null } });
        setGoals(current => [row, ...current]); setGoalOpen(false); setMessage({ type: 'success', text: 'Goal added to your development plan.' });
      } catch (error) { setMessage({ type: 'error', text: errorText(error) }); }
      setSaveBusy(false); return;
    }
    if (!supabase || !session?.user) { setSaveBusy(false); return; }
    const { data, error } = await supabase.from('goals').insert({
      student_id: session.user.id, created_by: session.user.id,
      title: form.title.trim(), skill_id: form.skillId || null, reason: form.reason.trim() || null,
    }).select('id,title,skill_id,status,reason').single();
    if (error) setMessage({ type: 'error', text: `Could not save goal: ${error.message}` });
    else { setGoals(current => [data as Goal, ...current]); setGoalOpen(false); setMessage({ type: 'success', text: 'Goal added to your development plan.' }); }
    setSaveBusy(false);
  }

  async function completeGoal(goalId: string) {
    if (isPreviewStudent) {
      updatePreviewData(current => ({ ...current, goals: current.goals.map(goal => goal.id === goalId ? { ...goal, status: 'completed' } : goal) }));
      setMessage({ type: 'success', text: 'Goal marked complete. Your next focus can grow from what you learned.' });
      return;
    }
    if (localAccount && !session) {
      try {
        await localApi(`/api/student/goals/${encodeURIComponent(goalId)}`, { method: 'PATCH', body: {} });
        setGoals(current => current.filter(goal => goal.id !== goalId)); setMessage({ type: 'success', text: 'Goal marked complete. Your next focus can grow from what you learned.' });
      } catch (error) { setMessage({ type: 'error', text: errorText(error) }); }
      return;
    }
    if (!supabase || !session?.user) return;
    const { error } = await supabase.from('goals').update({ status: 'completed' }).eq('id', goalId).eq('student_id', session.user.id);
    if (error) setMessage({ type: 'error', text: `Could not update goal: ${error.message}` });
    else { setGoals(current => current.filter(goal => goal.id !== goalId)); setMessage({ type: 'success', text: 'Goal marked complete. Your next focus can grow from what you learned.' }); }
  }

  function savePreviewMentorFeedback(form: { strength: string; developmentArea: string; nextStep: string }) {
    const feedback: MentorFeedback = {
      id: crypto.randomUUID(), student_id: PREVIEW_STUDENT_ID, debate_id: null,
      strength: form.strength.trim(), development_area: form.developmentArea.trim(), next_step: form.nextStep.trim(), created_at: new Date().toISOString(),
    };
    updatePreviewData(current => ({ ...current, mentorFeedback: [feedback, ...current.mentorFeedback] }));
  }

  const workspaceProfile = isPreviewStudent ? previewStudentProfile : profile as Profile;
  const workspaceUser = isPreviewStudent ? previewStudentUser : session?.user ?? ({ id: localAccount?.id, email: localAccount?.email } as unknown as User);
  const studentWorkspace = <StudentWorkspace
    profile={workspaceProfile} user={workspaceUser} activeTab={activeTab} setActiveTab={setActiveTab}
    accessToken={session?.access_token}
    guest={Boolean(localAccount?.guest)} onLinkGuest={() => setLinkOpen(true)} adminLevel={adminLevel}
    loading={isPreviewStudent ? false : workspaceLoading} workspaceError={isPreviewStudent ? '' : workspaceError} skills={shownSkills} estimates={shownEstimates} motions={shownMotions} motionRecommendation={shownRecommendation} motionPreferences={motionPreferences} onMotionPreferencesChange={setMotionPreferences}
    debates={shownDebates} goals={shownGoals} reflections={shownReflections} mentorFeedback={shownFeedback} observations={shownObservations} grades={mentorGrades} signOut={isPreviewStudent ? leavePreview : signOut}
    onAssess={() => setAssessmentOpen(true)} message={message} preview={isPreviewStudent} onResetPreview={resetPreview}
    showClubSetup={Boolean(localAccount?.role === 'student' && !localAccount.club_id)} onCreateClub={() => setClubSetupOpen(true)}
    onAddDebate={(wording) => { setMotionDraft(wording ?? ''); setDebateOpen(true); }} onAddReflection={() => setReflectionOpen(true)} onAddGoal={() => setGoalOpen(true)} onCompleteGoal={completeGoal}
    coachPersonaId={coachPersonaId} onPersonaChange={setCoachPersonaId} formatPreference={formatPreference} onFormatPreferenceChange={setFormatPreference}
    vaultNotes={vaultNotes} onVaultNotesChange={setVaultNotes}
  >
    {assessmentOpen && <div className="modal-scrim" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setAssessmentOpen(false); }}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="assessmentTitle">
        <button className="modal-close" onClick={() => setAssessmentOpen(false)} aria-label="Close">×</button>
        <p className="eyebrow">START WITH A REFLECTION</p><h2 id="assessmentTitle">Add a skill observation</h2>
        <p className="modal-lede">A self-rating is one perspective. Add a short example so it can be understood in context.</p>
        <form onSubmit={saveAssessment}>
          <label className="field">Skill<select value={assessmentSkill} onChange={event => setAssessmentSkill(event.target.value)} required><option value="">Choose a skill</option>{shownSkills.map(skill => <option value={skill.id} key={skill.id}>{skill.name}</option>)}</select></label>
          <label className="field">How did it feel? <span className="muted-inline">1 = just starting · 5 = confident</span><select value={assessmentScore} onChange={event => setAssessmentScore(event.target.value)}>{[1,2,3,4,5].map(score => <option key={score} value={score}>{score}</option>)}</select></label>
          <VoiceTextarea id="assessment-evidence" label="What happened that makes you choose this?" rows={4} value={assessmentEvidence} onChange={setAssessmentEvidence} required minLength={8} placeholder="Describe a moment from practice or a debate. Avoid names or private details." />
          <div className="notice-inline">This is saved as self-assessment evidence. It does not count as a mentor evaluation.</div>
          <button className="button primary full" disabled={saveBusy}>{saveBusy ? 'Saving…' : 'Save observation'}</button>
        </form>
      </section>
    </div>}
    {debateOpen && <DebateModal initialMotion={motionDraft} busy={saveBusy} onClose={() => setDebateOpen(false)} onSave={saveDebate} />}
    {reflectionOpen && <ReflectionModal debates={shownDebates} busy={saveBusy} onClose={() => setReflectionOpen(false)} onSave={saveReflection} />}
    {goalOpen && <GoalModal skills={shownSkills} busy={saveBusy} onClose={() => setGoalOpen(false)} onSave={saveGoal} />}
    {clubSetupOpen && <ModalFrame eyebrow="GROW YOUR DEBATE COMMUNITY" title="Start a club from scratch" lede="Create your club space, then invite a mentor and students. You can add your own assessment criteria and connect mentors to learners." onClose={() => setClubSetupOpen(false)}><form className="modal-form" onSubmit={createClub}><label className="field">Club name<input autoFocus minLength={2} maxLength={100} required value={clubDraft} onChange={event => setClubDraft(event.target.value)} placeholder="For example, Northside Debate Club" /></label><div className="notice-inline">You become the club organiser. Invite codes let members create accounts in your club.</div><button className="button primary full" disabled={clubBusy}>{clubBusy ? 'Creating your club…' : 'Create club and open organiser workspace'}</button></form></ModalFrame>}
    {linkOpen && <GuestLinkModal onClose={() => setLinkOpen(false)} onLinked={user => { setLocalAccount(user); setProfile({ id: user.id, display_name: user.display_name, role: user.role }); }} />}
  </StudentWorkspace>;

  if (authLoading) return <main className="loading-screen"><div className="loader-mark">V</div><h1>Opening your private space</h1><p>Checking your saved session.</p></main>;
  if (previewRole && !session) {
    if (previewRole === 'mentor') return <MentorPreviewWorkspace profile={previewMentorProfile} data={previewData} onExit={leavePreview} onReset={resetPreview} onSaveFeedback={savePreviewMentorFeedback} />;
    if (previewRole === 'club_admin') return <OrganiserPreview onExit={leavePreview} />;
    return studentWorkspace;
  }
  if ((!session?.user && !localAccount) || screen === 'update-password') return (
    <AuthLayout roleMode={roleMode} chamberOrigin={chamberOrigin} onInteract={() => setChamberAuto(false)}>
      <AuthPanel
        screen={screen} setScreen={next => { setScreen(next); setMessage(null); }} signupPath={signupPath} setSignupPath={setSignupPath}
        roleMode={roleMode} setRoleMode={selectRole}
        displayName={displayName} setDisplayName={setDisplayName} clubName={clubName} setClubName={setClubName} inviteCode={inviteCode} setInviteCode={setInviteCode}
        email={email} setEmail={setEmail} password={password} setPassword={setPassword}
        confirmPassword={confirmPassword} setConfirmPassword={setConfirmPassword}
        showPassword={showPassword} setShowPassword={setShowPassword}
        busy={busy} secondaryBusy={secondaryBusy} confirmationEmail={confirmationEmail}
        onResendConfirmation={handleResendConfirmation} onSendSignInLink={handleSendSignInLink}
        message={message} onSubmit={handleAuth} onOAuth={startOAuth} onPreview={enterPreview} previewEnabled={!supabase} onGuest={() => void startGuest()} guestEnabled={!supabase} showPasswordRecovery={Boolean(supabase)} oauthEnabled={Boolean(supabase)} firebaseEnabled={firebaseConfigured} localMode={!supabase}
        onEmailFallback={focusEmailFallback} onOfflineFallback={continueInDemo}
      />
    </AuthLayout>
  );

  if (!session?.user && localAccount?.status === 'restricted') return <RestrictedAccess account={localAccount} onSignOut={() => { clearGuestCredentials(); signOut(); }} onRestored={user => setLocalAccount(user)} />;
  if (!supabase && localAccount?.role === 'club_admin') return <ClubAdminWorkspace profile={localAccount} onSignOut={signOut} />;
  if (!supabase && localAccount?.role === 'mentor') return <LocalMentorWorkspace profile={localAccount} onSignOut={signOut} />;

  if (!profile) return <main className="loading-screen"><div className="loader-mark">V</div><h1>Preparing your learning space</h1><p>Your account details are being checked securely.</p>{message && <Notice message={message} />}</main>;
  if (profile.role === 'mentor') return <MentorEntry profile={profile} signOut={signOut} />;
  if (profile.role !== 'student') return <main className="loading-screen"><h1>Account access needs review</h1><p>Your account role is not available in this portal. Contact your club administrator.</p><button className="button secondary" onClick={signOut}>Sign out</button></main>;
  return studentWorkspace;
}

function AuthLayout({ children, roleMode, chamberOrigin, onInteract }: {
  children: React.ReactNode;
  roleMode: RoleMode;
  chamberOrigin: WipeOrigin;
  onInteract: () => void;
}) {
  const target = chamberForRole(roleMode);
  const [settled, setSettled] = useState<ChamberTheme>(target);
  const [wipe, setWipe] = useState<{ theme: ChamberTheme; origin: WipeOrigin; epoch: number } | null>(null);
  const shown = useRef<ChamberTheme>(target);
  const epoch = useRef(0);

  useEffect(() => {
    if (shown.current.id === target.id) return;
    shown.current = target;
    epoch.current += 1;
    setWipe({ theme: target, origin: normalizeWipeOrigin(chamberOrigin.x, chamberOrigin.y), epoch: epoch.current });
  }, [target, chamberOrigin]);

  const active = wipe?.theme ?? target;
  const style = {
    ...chamberCssVars(active),
    '--wipe-x': `${wipe?.origin.x ?? chamberOrigin.x}%`,
    '--wipe-y': `${wipe?.origin.y ?? chamberOrigin.y}%`,
  } as CSSProperties;

  return <main
    className="auth-shell chamber-shell"
    data-chamber={active.id}
    data-role={active.role}
    style={style}
    onPointerDownCapture={onInteract}
    onFocusCapture={onInteract}
    onKeyDownCapture={onInteract}
  >
    <section className="brand-panel" aria-label="Verdict Support introduction" style={{ background: settled.color }}>
      {wipe && <span
        key={wipe.epoch}
        className="chamber-wipe"
        style={{ background: wipe.theme.color }}
        aria-hidden="true"
        onAnimationEnd={() => { setSettled(wipe.theme); setWipe(null); }}
      />}
      <a className="brand-lockup" href="#" aria-label="Verdict Support"><span className="brand-glyph">V<span>•</span></span><span><b>verdict</b><small>SUPPORT</small></span></a>
      <div className="brand-copy">
        <div className="brand-phase-row">
          <p className="eyebrow light">DEBATE · COACHING · EVIDENCE</p>
          <span className="chamber-mode-pill" aria-live="polite" title={active.summary}><i aria-hidden="true" />{active.badge}</span>
        </div>
        <h1>Make your next argument <em>stronger.</em></h1>
        <p className="brand-subtitle">A calm workspace for practice, evidence and feedback - built for students, mentors and club organisers.</p>
        <ul className="auth-highlights">
          <li><span>01</span><div><b>Practice with purpose</b><small>Fresh motions, flowing and a live arena for every format.</small></div></li>
          <li><span>02</span><div><b>See the reasoning</b><small>Evidence dossiers, clash graphs and argument maps.</small></div></li>
          <li><span>03</span><div><b>Grow at your own pace</b><small>Private reflections. No public leaderboards.</small></div></li>
        </ul>
        <div className="growth-stamp"><div className="stamp-ring"><span>YOUR<br />OWN<br />PACE</span></div><small>Progress is personal.<br />You belong here.</small></div>
      </div>
      <div className="brand-bottom"><span>VERDICT SUPPORT</span><span>STUDENT DEVELOPMENT · MENTORING</span></div>
    </section>
    <section className="auth-side">
      <div className="auth-topline"><span>STUDENTS · MENTORS · CLUB ORGANISERS</span><ThemePicker /></div>
      <div className="auth-center">{children}</div>
      <footer className="auth-footer">By continuing, you agree to use this space respectfully and keep personal student information private.</footer>
    </section>
  </main>;
}

type AuthPanelProps = {
  screen: Screen; setScreen: (screen: Screen) => void; signupPath: SignupPath; setSignupPath: (path: SignupPath) => void; roleMode: RoleMode; setRoleMode: (role: RoleMode, origin?: WipeOrigin) => void;
  displayName: string; setDisplayName: (value: string) => void; clubName: string; setClubName: (value: string) => void; inviteCode: string; setInviteCode: (value: string) => void; email: string; setEmail: (value: string) => void;
  password: string; setPassword: (value: string) => void; confirmPassword: string; setConfirmPassword: (value: string) => void; showPassword: boolean; setShowPassword: (value: boolean) => void;
  busy: boolean; secondaryBusy: boolean; confirmationEmail: string; onResendConfirmation: () => void; onSendSignInLink: () => void;
  message: { type: 'error' | 'success' | 'info'; text: string } | null; onSubmit: (event: FormEvent<HTMLFormElement>) => void; onOAuth: (provider: 'google' | 'azure') => void; onPreview: (role: RoleMode) => void; previewEnabled: boolean; onGuest: () => void; guestEnabled: boolean; showPasswordRecovery: boolean; oauthEnabled: boolean; firebaseEnabled: boolean; localMode: boolean;
  onEmailFallback: () => void; onOfflineFallback: () => void;
};

function AuthPanel(props: AuthPanelProps) {
  const { screen, setScreen, signupPath, setSignupPath, roleMode, setRoleMode, displayName, setDisplayName, clubName, setClubName, inviteCode, setInviteCode, email, setEmail, password, setPassword, confirmPassword, setConfirmPassword, showPassword, setShowPassword, busy, secondaryBusy, confirmationEmail, onResendConfirmation, onSendSignInLink, message, onSubmit, onOAuth, onPreview, previewEnabled, onGuest, guestEnabled, showPasswordRecovery, oauthEnabled, firebaseEnabled, localMode, onEmailFallback, onOfflineFallback } = props;
  const strength = passwordStrength(password);
  const showOAuthDiagnostics = oauthEnabled && (import.meta.env.DEV || (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debug') === '1'));
  const savingPassword = screen === 'register' || screen === 'update-password';
  const loginTitles: Record<RoleMode, [string, string]> = {
    student: ['Your next round starts here.', 'Open your practice, motion picks and personal coaching space. You belong here - take it at your own pace.'],
    mentor: ['Your learners are ready.', 'Sign in to review assigned students and share useful next steps. Feedback that helps, not ranks.'],
    club_admin: ['Your club, moving forward.', 'Sign in to organise members, set criteria and support your coaches.'],
  };
  const titles: Record<Exclude<Screen, 'login'>, [string, string]> = {
    register: ['Start with curiosity.', 'Create your student space and choose a first skill to explore. No pressure - just a place to grow.'],
    forgot: ['Reset your password', 'We’ll send a secure link if an account matches your email.'],
    'update-password': ['Choose a new password', 'Make it something only you know.'],
  };
  const [title, subtitle] = screen === 'login' ? loginTitles[roleMode] : screen === 'register' && localMode && signupPath === 'club'
    ? ['Start your debate club.', 'Create the organiser account first. You can make member invitations after your club exists.']
    : screen === 'register' && localMode && signupPath === 'join'
      ? ['Join your debate club.', 'Use the one-time code from your organiser. Your role is set by that invitation.']
      : titles[screen];
  const primaryLabel = screen === 'login'
    ? `Sign in as ${roleMode === 'club_admin' ? 'club organiser' : roleMode}`
    : screen === 'register'
      ? signupPath === 'club' ? 'Create club and organiser account' : signupPath === 'join' ? 'Join club and create account' : 'Create student account'
      : screen === 'forgot' ? 'Send reset link' : 'Update password';

  return <div className="auth-card">
    <header className="auth-card-head">
      <div className="auth-card-brand"><span className="mini-glyph">V</span><span>verdict <small>SUPPORT</small></span></div>
      <span className="secure-chip"><i /> PRIVATE SPACE</span>
    </header>

    {(screen === 'login' || screen === 'register') && <div className="auth-mode-tabs" role="tablist" aria-label="Sign in or create an account">
      <button type="button" role="tab" aria-selected={screen === 'login'} className={screen === 'login' ? 'current' : ''} onClick={() => setScreen('login')}>Sign in</button>
      <button type="button" role="tab" aria-selected={screen === 'register'} className={screen === 'register' ? 'current' : ''} onClick={() => setScreen('register')}>Create account</button>
    </div>}

    <div className="auth-heading">
      <p className="eyebrow purple">{screen === 'register' ? 'YOUR DEVELOPMENT STARTS HERE' : screen === 'forgot' || screen === 'update-password' ? 'ACCOUNT SUPPORT' : 'YOUR DEBATE DEVELOPMENT SPACE'}</p>
      <h2>{title}</h2>
      <p className="auth-description">{subtitle}</p>
    </div>

    {screen === 'login' && <div className="role-switch" role="tablist" aria-label="Choose sign-in type">
      {([
        ['student', 'Student', 'My learning space'],
        ['mentor', 'Mentor', 'Assigned students'],
        ['club_admin', 'Club organiser', 'Criteria and support'],
      ] as const).map(([role, label, detail]) => <button
        key={role}
        type="button"
        role="tab"
        aria-selected={roleMode === role}
        className={roleMode === role ? 'selected' : ''}
        onClick={event => {
          const panel = document.querySelector('.brand-panel')?.getBoundingClientRect();
          setRoleMode(role, wipeOriginFromPoint(
            { x: event.clientX, y: event.clientY },
            panel
              ? { width: panel.width, height: panel.height, left: panel.left, top: panel.top }
              : { width: window.innerWidth, height: window.innerHeight },
          ));
        }}
      ><b>{label}</b><small>{detail}</small></button>)}
    </div>}

    {message && (screen === 'login' && message.type === 'error'
      ? <Alert tone="warning" className="auth-recovery-alert">
        <AlertTitle>Sign-in needs another route</AlertTitle>
        <AlertDescription>{message.text}</AlertDescription>
        <div className="auth-recovery-actions">
          <button type="button" className="button secondary" onClick={onEmailFallback}>Email &amp; password</button>
          <button type="button" className="button secondary" disabled={!email || secondaryBusy} onClick={onSendSignInLink}>{secondaryBusy ? 'Sending…' : 'Magic link'}</button>
          <button type="button" className="button secondary" disabled={busy} onClick={onOfflineFallback}>Offline demo</button>
        </div>
      </Alert>
      : <Notice message={message} />)}

    <form className="auth-form" onSubmit={onSubmit}>
      {screen === 'register' && localMode && <>
        <div className="signup-paths" role="group" aria-label="Choose how to get started">
          <button type="button" className={signupPath === 'student' ? 'selected' : ''} aria-pressed={signupPath === 'student'} onClick={() => { setSignupPath('student'); setClubName(''); setInviteCode(''); setRoleMode('student'); }}><b>Student</b><small>Start your own learning space</small></button>
          <button type="button" className={signupPath === 'join' ? 'selected' : ''} aria-pressed={signupPath === 'join'} onClick={() => { setSignupPath('join'); setClubName(''); setInviteCode(''); }}><b>Join a club</b><small>Use an organiser’s invitation</small></button>
          <button type="button" className={signupPath === 'club' ? 'selected' : ''} aria-pressed={signupPath === 'club'} onClick={() => { setSignupPath('club'); setInviteCode(''); setClubName(''); setRoleMode('club_admin'); }}><b>Start a club</b><small>Create the organiser space first</small></button>
        </div>
        <label className="field">Your name<input autoComplete="name" value={displayName} onChange={event => setDisplayName(event.target.value)} placeholder="What should we call you?" required minLength={2} maxLength={80} /></label>
        {signupPath === 'club' && <label className="field">Club name<input value={clubName} onChange={event => setClubName(event.target.value)} minLength={2} maxLength={100} placeholder="For example, Northside Debate Club" required /></label>}
        {signupPath === 'join' && <label className="field">Club invitation code<input value={inviteCode} onChange={event => setInviteCode(event.target.value)} minLength={8} maxLength={100} autoComplete="off" placeholder="Paste the code from your organiser" required /></label>}
        {signupPath === 'student' && <p className="signup-guidance">You can join a club later when an organiser shares an invitation code. For now, this is your own space to grow.</p>}
        {signupPath === 'club' && <p className="signup-guidance">No code needed. Your account creates the club and becomes its organiser. Invite codes come later, from your organiser workspace.</p>}
      </>}
      {screen === 'register' && !localMode && <>
        <label className="field">Your name<input autoComplete="name" value={displayName} onChange={event => setDisplayName(event.target.value)} placeholder="What should we call you?" required minLength={2} maxLength={80} /></label>
        <p className="signup-guidance">New cloud accounts start as students. Ask a club administrator to provision mentor or organiser access.</p>
      </>}
      {screen !== 'update-password' && <label className="field">Email address<input id="auth-email" type="email" autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" required /></label>}
      {screen !== 'forgot' && <label className="field">{screen === 'update-password' ? 'New password' : 'Password'}<span className="password-wrap"><input type={showPassword ? 'text' : 'password'} autoComplete={screen === 'register' ? 'new-password' : 'current-password'} value={password} onChange={event => setPassword(event.target.value)} placeholder={screen === 'register' ? 'At least 8 characters' : 'Enter your password'} required minLength={savingPassword ? 8 : undefined} aria-describedby={savingPassword ? 'password-strength-hint' : undefined} /><button type="button" className="show-password" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(!showPassword)}>{showPassword ? 'Hide' : 'Show'}</button></span></label>}
      {savingPassword && <div className="password-strength" id="password-strength-hint" aria-live="polite">
        <div className={`strength-meter strength-${strength.score}`} aria-hidden="true"><i /><i /><i /><i /></div>
        <span className="strength-label">{password ? `${strength.label} password` : 'Choose a password you can remember but others cannot guess.'}</span>
        <span className="strength-hints">{!strength.checks.longer && 'Longer is stronger (12+ characters). '}{(!strength.checks.mixedCase || !strength.checks.hasDigit) && 'Mix upper/lower case and a number or symbol. '}{!strength.checks.notCommon && strength.checks.longEnough ? 'Too common - vary it.' : ''}</span>
      </div>}
      {savingPassword && <label className="field">Confirm {screen === 'update-password' ? 'new ' : ''}password<input type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} placeholder="Type it again to be sure" required minLength={8} /></label>}
      {screen === 'login' && showPasswordRecovery && <div className="auth-secondary-links">
        <button className="forgot-link" type="button" onClick={() => setScreen('forgot')}>Forgot password?</button>
        <button className="forgot-link" type="button" disabled={secondaryBusy} onClick={onSendSignInLink}>{secondaryBusy ? 'Sending…' : 'Email me a sign-in link instead'}</button>
      </div>}
      <button className="button primary full" disabled={busy} type="submit">{busy ? <><span className="button-spinner" />Working…</> : primaryLabel}<span aria-hidden="true">↗</span></button>
      {(screen === 'login' || screen === 'register') && confirmationEmail && !localMode && <button className="resend-link" type="button" disabled={secondaryBusy} onClick={onResendConfirmation}>{secondaryBusy ? 'Resending…' : `Resend confirmation email to ${confirmationEmail}`}</button>}
    </form>

    {(screen === 'login' || screen === 'register') && <>
      <div className="email-divider"><span>OR CONTINUE WITH</span></div>
      <div className="oauth-buttons">
        <button type="button" aria-label="Continue with Google" className={`oauth-button ${oauthEnabled || firebaseEnabled ? '' : 'unconfigured'}`} disabled={busy || !(oauthEnabled || firebaseEnabled)} onClick={() => onOAuth('google')}><GoogleMark /><span><b>Google</b><small>{firebaseEnabled ? 'via Firebase' : oauthEnabled ? 'via Supabase' : 'Setup needed'}</small></span><i>{oauthEnabled || firebaseEnabled ? '↗' : 'Setup'}</i></button>
        <button type="button" aria-label="Continue with Microsoft" className={`oauth-button ${oauthEnabled || firebaseEnabled ? '' : 'unconfigured'}`} disabled={busy || !(oauthEnabled || firebaseEnabled)} onClick={() => onOAuth('azure')}><MicrosoftMark /><span><b>Microsoft</b><small>{firebaseEnabled ? 'via Firebase' : oauthEnabled ? 'via Supabase' : 'Setup needed'}</small></span><i>{oauthEnabled || firebaseEnabled ? '↗' : 'Setup'}</i></button>
      </div>
      {firebaseEnabled && <p className="provider-note">Social sign-in runs through Firebase Auth and opens your workspace through Supabase - one account either way.</p>}
      {!oauthEnabled && !firebaseEnabled && <p className="provider-note"><b>Email and password works right now.</b> Google or Microsoft sign-in needs Supabase and Firebase keys in <code>.env</code>.</p>}
      {showOAuthDiagnostics && <details className="oauth-diagnostics">
        <summary>OAuth redirect check</summary>
        <dl>
          <dt>This deployment</dt><dd><code>{typeof window === 'undefined' ? 'unknown origin' : window.location.origin}</code></dd>
          <dt>Supabase Site URL</dt><dd><code>{typeof window === 'undefined' ? 'unknown origin' : window.location.origin}</code></dd>
          <dt>Supabase redirect URL</dt><dd><code>{typeof window === 'undefined' ? '/auth/callback' : oauthRedirectUrl(window.location.origin)}</code></dd>
          <dt>Google console URI</dt><dd><code>{supabaseProjectUrl ? `${supabaseProjectUrl}/auth/v1/callback` : 'Supabase project URL is not set'}</code></dd>
        </dl>
        <p>Add the Supabase redirect URL above to Auth → URL Configuration. The Google console URI is Supabase's callback, not this app's.</p>
      </details>}
    </>}

    {screen === 'login' && <div className="auth-quick-access">
      <p className="eyebrow">EXPLORE WITHOUT AN ACCOUNT</p>
      <div>
        <a className="preview-entry sandbox-entry" href="/sandbox"><span className="preview-entry-icon">▶</span><span><b>Try Live Sandbox Round</b><small>Pre-flown debate, timer, POIs and 4-tab RFD - instantly</small></span><span className="preview-entry-arrow">↗</span></a>
        {guestEnabled && <button className="preview-entry guest-entry" type="button" onClick={onGuest} disabled={busy}><span className="preview-entry-icon">◌</span><span><b>Continue as guest</b><small>No email - progress stays on this device</small></span><span className="preview-entry-arrow">↗</span></button>}
        {previewEnabled && roleMode !== 'club_admin' && <button className="preview-entry" type="button" onClick={() => onPreview(roleMode)}><span className="preview-entry-icon">✦</span><span><b>Explore the {roleMode} workspace</b><small>A guided sample, no account needed</small></span><span className="preview-entry-arrow">↗</span></button>}
      </div>
      <p className="preview-privacy-note">Sample activity stays in this browser and can be reset at any time.</p>
    </div>}

    {screen === 'login' && roleMode === 'mentor' && <p className="mentor-note">Mentor access is invitation-only. Contact your club organiser for an invitation code - or explore the mentor preview to see how feedback works.</p>}
    {screen === 'login' && localMode && <p className="register-prompt">
      {roleMode === 'club_admin' ? <>Starting from scratch? <button type="button" onClick={() => { setSignupPath('club'); setClubName(''); setInviteCode(''); setScreen('register'); }}>Create your club</button></> : <>New here? <button type="button" onClick={() => { setSignupPath('student'); setScreen('register'); }}>Create a student account</button><span aria-hidden="true"> · </span><button type="button" onClick={() => { setSignupPath('join'); setScreen('register'); }}>Join with a code</button><span aria-hidden="true"> · </span><button type="button" onClick={() => { setSignupPath('club'); setClubName(''); setInviteCode(''); setRoleMode('club_admin'); setScreen('register'); }}>Start a club</button></>}
    </p>}
    {screen === 'login' && !localMode && <p className="register-prompt">New here? <button type="button" onClick={() => { setSignupPath('student'); setScreen('register'); }}>Create a student account</button></p>}
    {screen !== 'login' && <p className="register-prompt"><button type="button" onClick={() => setScreen('login')}>← Back to sign in</button></p>}
    <div className="privacy-reassurance"><span className="lock-icon">⌑</span><p><b>Your space is yours.</b> Students see their own records. Mentors can access only students assigned to them. Your reflections are private to you - they’re not used as automatic assessment evidence.</p></div>
  </div>;
}

function Notice({ message }: { message: { type: string; text: string } }) {
  return <div className={`notice-message ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</div>;
}

function GoogleMark() {
  return <svg className="provider-mark" viewBox="0 0 48 48" aria-hidden="true"><path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.5 9.5 0 0 1-4.1 6.2v5.1h6.7c3.9-3.6 6-8.8 6-15Z"/><path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.7-5.1c-1.9 1.3-4.2 2.1-6.8 2.1-5.2 0-9.6-3.5-11.2-8.2H5.9v5.2A20 20 0 0 0 24 44Z"/><path fill="#FBBC05" d="M12.8 27.9a12 12 0 0 1 0-7.8v-5.2H5.9a20 20 0 0 0 0 18.2l6.9-5.2Z"/><path fill="#EA4335" d="M24 12c3 0 5.6 1 7.7 3l5.8-5.8A19.5 19.5 0 0 0 24 4 20 20 0 0 0 5.9 14.9l6.9 5.2C14.4 15.5 18.8 12 24 12Z"/></svg>;
}

function MicrosoftMark() {
  return <svg className="provider-mark ms-mark" viewBox="0 0 24 24" aria-hidden="true"><path fill="#F25022" d="M1 1h10v10H1z"/><path fill="#7FBA00" d="M13 1h10v10H13z"/><path fill="#00A4EF" d="M1 13h10v10H1z"/><path fill="#FFB900" d="M13 13h10v10H13z"/></svg>;
}

function StudentWorkspace(props: {
  profile: Profile; user: Pick<User, 'email'>; activeTab: 'overview' | 'development' | 'motions' | 'goals' | 'coach' | 'paper' | 'portfolio' | 'vault' | 'boards' | 'flow' | 'tests' | 'admin' | 'tournament' | 'prep'; setActiveTab: (tab: 'overview' | 'development' | 'motions' | 'goals' | 'coach' | 'paper' | 'portfolio' | 'vault' | 'boards' | 'flow' | 'tests' | 'admin' | 'tournament' | 'prep') => void; accessToken?: string;
  loading: boolean; workspaceError: string; skills: Skill[]; estimates: { skill: Skill; estimate: ReturnType<typeof estimateSkill> }[]; motions: MotionWithSkills[]; motionRecommendation: ReturnType<typeof recommendMotion>; motionPreferences: MotionPreferences; onMotionPreferencesChange: (preferences: MotionPreferences) => void;
  debates: Debate[]; goals: Goal[]; reflections: Reflection[]; mentorFeedback: MentorFeedback[]; observations: Observation[]; grades: { id: string; score: number; evidence: string; created_at: string; criterion_title: string; criterion_description?: string }[]; signOut: () => void; onAssess: () => void;
  message: { type: 'error' | 'success' | 'info'; text: string } | null; children: React.ReactNode;
  preview: boolean; onResetPreview: () => void;
  guest: boolean; onLinkGuest: () => void; adminLevel: string | null;
  showClubSetup: boolean; onCreateClub: () => void;
  onAddDebate: (wording?: string) => void; onAddReflection: () => void; onAddGoal: () => void; onCompleteGoal: (goalId: string) => void;
  coachPersonaId: string; onPersonaChange: (id: string) => void; formatPreference: string | null; onFormatPreferenceChange: (format: string | null) => void;
  vaultNotes: UploadedNote[]; onVaultNotesChange: (notes: UploadedNote[]) => void;
}) {
  const { profile, user, activeTab, setActiveTab, accessToken, loading, workspaceError, skills, estimates, debates, goals, reflections, mentorFeedback, observations, grades, motions, motionRecommendation, motionPreferences, onMotionPreferencesChange, signOut, onAssess, message, children, preview, onResetPreview, guest, onLinkGuest, adminLevel, showClubSetup, onCreateClub, onAddDebate, onAddReflection, onAddGoal, onCompleteGoal, coachPersonaId, onPersonaChange, formatPreference, onFormatPreferenceChange, vaultNotes, onVaultNotesChange } = props;
  const firstName = profile.display_name?.split(' ')[0] || user.email?.split('@')[0] || 'Debater';
  const assessed = estimates.filter(item => item.estimate.evidenceCount > 0).length;
  return <div className="workspace-shell">
    <aside className="workspace-sidebar"><a className="workspace-brand"><span className="mini-glyph">V</span><span>verdict <small>SUPPORT</small></span></a>
      <div className="workspace-club"><span className="club-avatar">VS</span><span><b>My learning space</b><small>Student workspace</small></span><span className="chevron">⌄</span></div>
      <p className="nav-caption">YOUR WORKSPACE</p><nav className="workspace-nav" aria-label="Student workspace">
        <button className={activeTab === 'overview' ? 'current' : ''} onClick={() => setActiveTab('overview')}><span>◫</span> Overview</button>
        <p className="nav-caption nav-caption-inline">PRACTISE &amp; CREATE</p>
        <button className={activeTab === 'development' ? 'current' : ''} onClick={() => setActiveTab('development')}><span>⌁</span> Skill development</button>
        <button className={activeTab === 'motions' ? 'current' : ''} onClick={() => setActiveTab('motions')}><span>◇</span> Motion library</button>
        <button className={activeTab === 'paper' ? 'current' : ''} onClick={() => setActiveTab('paper')}><span>▣</span> Custom paper</button>
        <p className="nav-caption nav-caption-inline">AI &amp; STUDIO</p>
        <button className={activeTab === 'coach' ? 'current' : ''} onClick={() => setActiveTab('coach')}><span>✳</span> AI debate coach</button><button className={activeTab === 'boards' ? 'current' : ''} onClick={() => setActiveTab('boards')}><span>▦</span> Board studio</button><button className={activeTab === 'flow' ? 'current' : ''} onClick={() => setActiveTab('flow')}><span>▥</span> Flow &amp; delivery</button><button className={activeTab === 'tournament' ? 'current' : ''} onClick={() => setActiveTab('tournament')}><span>⚑</span> Tournament room</button><button className={activeTab === 'prep' ? 'current' : ''} onClick={() => setActiveTab('prep')}><span>◈</span> Prep room</button><button className={activeTab === 'tests' ? 'current' : ''} onClick={() => setActiveTab('tests')}><span>✓</span> Test lab</button>{adminLevel && <button className={activeTab === 'admin' ? 'current' : ''} onClick={() => setActiveTab('admin')}><span>⚿</span> Admin &amp; roles</button>}
        <p className="nav-caption nav-caption-inline">TRACK</p>
        <button className={activeTab === 'goals' ? 'current' : ''} onClick={() => setActiveTab('goals')}><span>◎</span> Goals</button>
        <button className={activeTab === 'portfolio' ? 'current' : ''} onClick={() => setActiveTab('portfolio')}><span>📁</span> Portfolio</button>
        <button className={activeTab === 'vault' ? 'current' : ''} onClick={() => setActiveTab('vault')}><span>📓</span> Study Vault</button>
        <p className="nav-caption nav-caption-inline">QUICK NOTES</p>
        <button onClick={() => onAddDebate()}><span>＋</span> Record a debate</button>
        <button onClick={onAddReflection}><span>✎</span> Write a reflection</button>
        <button onClick={onAddGoal}><span>◎</span> Set a goal</button>
      </nav>
      <div className="sidebar-note"><span className="note-spark">✳</span><b>Built around your next step</b><p>Your progress is personal. This space has no public rankings.</p></div>
      <button className="account-row" onClick={signOut}><span className="account-avatar">{firstName.slice(0, 1).toUpperCase()}</span><span><b>{preview ? 'Exit preview' : firstName}</b><small>{preview ? 'Sample learning space' : 'Student account'}</small></span><span className="logout-icon">↗</span></button>
    </aside>
    <main className="workspace-main"><header className="workspace-header"><div><p className="eyebrow purple">VERDICT SUPPORT <span className="crumb">/</span> STUDENT</p><h1>{activeTab === 'overview' ? 'Your development space' : activeTab === 'development' ? 'Skill development' : activeTab === 'motions' ? 'Motion library' : activeTab === 'paper' ? 'Custom paper builder' : activeTab === 'coach' ? 'AI debate coach' : activeTab === 'boards' ? 'Board studio' : activeTab === 'flow' ? 'Flow & delivery lab' : activeTab === 'tournament' ? 'Tournament room' : activeTab === 'prep' ? 'Prep room studio' : activeTab === 'tests' ? 'Test lab' : activeTab === 'admin' ? 'Admin & roles' : 'Development goals'}</h1></div><div className="header-right"><ThemePicker /><span className="privacy-pill"><i /> {preview ? 'SAMPLE WORKSPACE' : supabase ? 'PRIVATE WORKSPACE' : 'LOCAL MODE'}</span><button className="avatar-button" onClick={signOut} aria-label={preview ? 'Exit preview' : 'Sign out'}>{firstName.slice(0, 1).toUpperCase()}</button></div></header>
      {guest && <aside className="guest-banner"><div><b>You are using a guest ID.</b><span>Your progress is saved on this device. Add an email so it survives clearing this browser.</span></div><button type="button" className="button secondary" onClick={onLinkGuest}>Add an email <span aria-hidden="true">↗</span></button></aside>}
      {preview && <aside className="sample-banner"><div><b>Sample workspace</b><span>Illustrative learner records. Your edits stay in this browser.</span></div><div><button type="button" onClick={onResetPreview}>Reset sample</button><button type="button" onClick={signOut}>Exit preview</button></div></aside>}
      {message && <Notice message={message} />}
      {workspaceError && <div className="notice-message error">Could not load your records. {workspaceError}</div>}
      {activeTab === 'overview' ? <>
        <TimeGreeting displayName={profile.display_name ?? ''} activeGoal={goals[0]?.title} skillFocus={skills.find(skill => skill.id === motionPreferences.focusSkillIds[0])?.short_name} debates={debates} />
        {showClubSetup && <section className="club-setup-prompt"><div><span className="club-setup-icon">✳</span><div><b>Bring your debate community together</b><p>Create a club, invite mentors and students, and agree on shared assessment criteria.</p></div></div><button type="button" className="button secondary" onClick={onCreateClub}>Set up a club <span>↗</span></button></section>}
        <section className="metric-row" aria-label="Your activity summary">
          <article><span className="metric-icon violet">↗</span><div><small>Debates recorded</small><b>{loading ? '—' : debates.length}</b><span>{debates.length ? 'In your recent activity' : 'Ready when you are'}</span></div></article>
          <article><span className="metric-icon sand">◎</span><div><small>Skills with evidence</small><b>{loading ? '—' : <>{assessed} <i>/ {skills.length || 10}</i></>}</b><span>Only observed skills appear here</span></div></article>
          <article><span className="metric-icon mint">✳</span><div><small>Current goals</small><b>{loading ? '—' : goals.length}</b><span>{goals.length ? 'Your saved focus areas' : 'Set a focus as you get started'}</span></div></article>
        </section>
        <div className="quick-actions" aria-label="Quick actions"><button onClick={() => onAddDebate()}><span>＋</span> Record a debate</button><button onClick={onAddReflection}><span>✎</span> Write a reflection</button><button onClick={onAddGoal}><span>◎</span> Set a goal</button></div>
        <section className="dashboard-grid">
          <article className="surface skill-surface"><div className="surface-heading"><div><p className="eyebrow">EVIDENCE, NOT A RANKING</p><h2>Your skill snapshot</h2><p>Estimates grow carefully as you add observations.</p></div><button className="quiet-link" onClick={() => setActiveTab('development')}>See how it works <span>↗</span></button></div>
            {loading ? <div className="skeleton-list"><i /><i /><i /><i /></div> : estimates.length ? <div className="skill-list">{estimates.slice(0, 5).map(({ skill, estimate }) => <SkillRow key={skill.id} skill={skill} estimate={estimate} />)}</div> : <EmptySkills onAdd={onAssess} />}
          </article>
          <article className="surface next-step-surface"><div className="surface-heading"><div><p className="eyebrow">A SMALL, USEFUL START</p><h2>Your next step</h2></div><span className="next-spark">✳</span></div>
            {goals.length ? <div className="goal-highlight"><span className="goal-label">CURRENT FOCUS</span><h3>{goals[0].title}</h3><p>Choose a short practice moment, then add what you noticed.</p><button className="button secondary" onClick={onAssess}>Add an observation <span>↗</span></button></div> : <div className="first-step"><span className="first-step-number">01</span><h3>Build your baseline</h3><p>Start by reflecting on one debate skill. Add an example from a real practice moment; you can revise your view as you learn.</p><button className="button primary" onClick={onAssess}>Add your first observation <span>↗</span></button><small>No past scores are assumed. Your dashboard begins with your own evidence.</small></div>}
          </article>
          <article className="surface recommendation-surface"><div className="surface-heading"><div><p className="eyebrow">PRACTICE PICK</p><h2>A motion to explore</h2></div><button className="quiet-link" onClick={() => setActiveTab('motions')}>Browse all <span>↗</span></button></div>
            {loading ? <div className="loading-line" /> : motionRecommendation ? <><div className="recommendation-tags"><span className="motion-category">{motionRecommendation.motion.category} <i>·</i> {motionRecommendation.motion.research_demand} research</span><span className={`challenge-fit ${motionRecommendation.challengeFit.replaceAll(' ', '-')}`}>{motionRecommendation.challengeFit}</span></div><h3>{motionRecommendation.motion.wording}</h3><p className="recommendation-reason">{motionRecommendation.rationale}</p><div className="skill-chips">{motionRecommendation.motion.skill_names.slice(0, 3).map(name => <span key={name}>{name}</span>)}</div><button className="button secondary" onClick={() => onAddDebate(motionRecommendation.motion.wording)}>Record practice with this motion <span>↗</span></button></> : <div className="empty-inline"><p>Motions will appear when the catalog is available.</p></div>}
          </article>
          <article className="surface recent-surface"><div className="surface-heading"><div><p className="eyebrow">YOUR RECORD</p><h2>Recent debates</h2></div><button className="quiet-link" onClick={() => onAddDebate()}>Record a debate <span>↗</span></button></div>
            {loading ? <div className="loading-line" /> : debates.length ? <div className="debate-list">{debates.slice(0, 3).map(debate => <div className="debate-item" key={debate.id}><span className="debate-dot" /><div><b>{debate.motion}</b><small>{new Date(debate.debated_on).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}{debate.format ? ` · ${debate.format}` : ''}</small></div><span>↗</span></div>)}</div> : <div className="empty-inline"><span>01</span><p>Your debate history will show here after you record a debate.</p></div>}
          </article>
          <article className="surface reflection-prompt"><div className="prompt-ornament">“</div><div><p className="eyebrow">A QUESTION TO CARRY WITH YOU</p><h2>What changed your mind today?</h2><p>Good debaters stay curious about the evidence and perspectives they encounter.</p><button className="quiet-link" onClick={onAddReflection}>Capture a reflection <span>↗</span></button></div></article>
          <article className="surface reflection-history"><div className="surface-heading"><div><p className="eyebrow">YOUR NOTES</p><h2>Recent reflections</h2></div><button className="quiet-link" onClick={onAddReflection}>Write a reflection <span>↗</span></button></div>{loading ? <div className="loading-line" /> : reflections.length ? <div className="reflection-list">{reflections.map(reflection => <article key={reflection.id}><span>{new Date(reflection.created_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span><p>{reflection.next_step || reflection.learned || reflection.went_well || reflection.difficult || 'Reflection saved.'}</p></article>)}</div> : <div className="empty-inline"><p>Your reflections will stay here so you can revisit your own learning.</p></div>}</article>
          <article className="surface feedback-history"><div className="surface-heading"><div><p className="eyebrow">SHARED WITH YOU</p><h2>Mentor feedback</h2></div></div>{loading ? <div className="loading-line" /> : mentorFeedback.length ? mentorFeedback.map(item => <div className="shared-feedback" key={item.id}><span className="feedback-date">{new Date(item.created_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span><b>A strength</b><p>{item.strength}</p><b>Keep developing</b><p>{item.development_area}</p><b>Try next</b><p>{item.next_step}</p></div>) : <div className="empty-inline"><p>Feedback your mentor shares will appear here.</p></div>}</article>
          <article className="surface feedback-history"><div className="surface-heading"><div><p className="eyebrow">CRITERIA-BASED ASSESSMENT</p><h2>Mentor grades with evidence</h2></div></div>{loading ? <div className="loading-line" /> : grades.length ? <div className="grade-list">{grades.slice(0, 6).map(grade => <article key={grade.id}><span className="grade-score">{grade.score}<small>/5</small></span><div><b>{grade.criterion_title}</b><p>{grade.evidence}</p><small>{new Date(grade.created_at).toLocaleDateString()}</small></div></article>)}</div> : <div className="empty-inline"><p>When your mentor assesses a shared club criterion, you’ll see the score and the observation that explains it here.</p></div>}</article>
        </section>
        <div className="learning-footnote"><span>ⓘ</span><p>Skill estimates are developmental aids, not validated grades. Your current view is based on {observations.length} saved observation{observations.length === 1 ? '' : 's'} and is never compared with another student.</p></div>
      </> : activeTab === 'development' ? <section className="development-view"><div className="development-intro"><span className="date-chip">HOW YOUR ESTIMATE WORKS</span><h2>Evidence builds the picture.</h2><p>Every observation stays visible. A developing estimate uses recency, confidence and source; it is never a fixed label.</p></div><div className="model-explainer"><div><span>01</span><h3>Keep each observation</h3><p>Your self-reflection and mentor observations remain distinct records.</p></div><div><span>02</span><h3>Give context a voice</h3><p>Recent observations count more. Mentor and structured observations have a little more influence than self-ratings.</p></div><div><span>03</span><h3>Stay cautious with little evidence</h3><p>With few observations, estimates move gently toward the middle and show a limited-evidence label.</p></div></div><div className="model-disclaimer">How to read this estimate · Its weighting helps organise reflection, but it is not a validated assessment. Use the visible evidence and discuss it with your mentor.</div><div className="surface development-table"><div className="surface-heading"><div><p className="eyebrow">10 DEBATE SKILLS</p><h2>Your evidence by skill</h2></div><button className="button primary" onClick={onAssess}>＋ Add observation</button></div>{loading ? <div className="skeleton-list"><i /><i /><i /></div> : estimates.length ? <div className="skill-list expanded">{estimates.map(({ skill, estimate }) => <SkillRow key={skill.id} skill={skill} estimate={estimate} expanded />)}</div> : <EmptySkills onAdd={onAssess} />}</div></section> : activeTab === 'motions' ? <MotionLibrary motions={motions} skills={skills} recommendation={motionRecommendation} loading={loading} preferences={motionPreferences} onPreferencesChange={onMotionPreferencesChange} onSelect={onAddDebate} accessToken={accessToken} goals={goals} debates={debates} /> : activeTab === 'paper' ? <PaperBuilder skills={skills} accessToken={accessToken} preview={preview} /> : activeTab === 'boards' ? <BoardStudio preview={preview} /> : activeTab === 'flow' ? <Suspense fallback={flowFallback}><FlowLab learnerId={profile.id} accessToken={accessToken} /></Suspense> : activeTab === 'tournament' ? <Suspense fallback={tournamentFallback}><TournamentRoom /></Suspense> : activeTab === 'prep' ? <PrepRoomStudio /> : activeTab === 'tests' ? <TestLab preview={preview} /> : activeTab === 'admin' ? <AdminDashboard /> : activeTab === 'coach' ? <CoachWorkspace displayName={firstName} motions={motions} skills={skills} goals={goals} debates={debates} reflections={reflections} observations={observations} preferences={motionPreferences} recommendation={motionRecommendation} accessToken={accessToken} coachPersonaId={coachPersonaId} onPersonaChange={onPersonaChange} onFormatPreferenceChange={onFormatPreferenceChange} formatPreference={formatPreference} /> : activeTab === 'portfolio' ? <PortfolioView displayName={profile.display_name ?? firstName} userId={profile.id} createdAt={new Date().toISOString()} debates={debates} reflections={reflections} goals={goals} observations={observations} skills={skills} /> : activeTab === 'vault' ? <StudyVault displayName={profile.display_name ?? firstName} studentId={profile.id} notes={vaultNotes} onNotesChange={onVaultNotesChange} /> : <GoalList goals={goals} skills={skills} loading={loading} onAdd={onAddGoal} onComplete={onCompleteGoal} />}
      <footer className="workspace-footer"><span>VERDICT SUPPORT · PERSONAL DEVELOPMENT, NOT PUBLIC COMPARISON</span><span>Need help? Talk to your mentor.</span></footer>
    </main>{children}
  </div>;
}

function SkillRow({ skill, estimate, expanded = false }: { skill: Skill; estimate: ReturnType<typeof estimateSkill>; expanded?: boolean }) {
  return <div className={`skill-row ${expanded ? 'expanded' : ''}`}>
    <div className="skill-info"><b>{skill.name}</b>{expanded && <small>{skill.description}</small>}</div>
    {estimate.level === null ? <div className="skill-unassessed"><span className="unassessed-dot" /> Not assessed</div> : <div className="skill-estimate"><div className="skill-scale" aria-label={`Developmental estimate ${estimate.level.toFixed(1)} out of 5`}><span style={{ left: `${((estimate.level - 1) / 4) * 100}%` }} /></div><b>{estimate.level.toFixed(1)}<small> / 5</small></b></div>}
    <span className={`evidence-badge ${estimate.evidenceCount ? 'has-evidence' : ''}`}>{estimate.confidence}</span>
    {estimate.evidenceCount > 0 && <span className={`trend-badge trend-${estimate.trend.replaceAll(' ', '-')}`}>{estimate.trend}</span>}
    {expanded && <p className="estimate-explanation">{estimate.explanation}</p>}
  </div>;
}

function EmptySkills({ onAdd }: { onAdd: () => void }) {
  return <div className="empty-skills"><span className="empty-signal">◎</span><div><b>Your skill picture starts with your evidence.</b><p>No assessments have been recorded yet. Add a self-reflection or ask your mentor to observe a practice round.</p><button className="quiet-link" onClick={onAdd}>Add a first observation <span>↗</span></button></div></div>;
}

function ModalFrame({ title, eyebrow, lede, onClose, children }: { title: string; eyebrow: string; lede: string; onClose: () => void; children: React.ReactNode }) {
  return <div className="modal-scrim" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle"><button className="modal-close" onClick={onClose} aria-label="Close">×</button><p className="eyebrow">{eyebrow}</p><h2 id="modalTitle">{title}</h2><p className="modal-lede">{lede}</p>{children}</section></div>;
}

function DebateModal({ initialMotion, busy, onClose, onSave }: { initialMotion: string; busy: boolean; onClose: () => void; onSave: (event: FormEvent<HTMLFormElement>, form: { motion: string; date: string; format: string }) => void }) {
  const [motion, setMotion] = useState(initialMotion);
  const [date, setDate] = useState(() => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`; });
  const [format, setFormat] = useState('');
  return <ModalFrame eyebrow="YOUR DEBATE HISTORY" title="Record a debate" lede="Add a debate you took part in. You can reflect on it now or come back later." onClose={onClose}><form className="modal-form" onSubmit={event => onSave(event, { motion, date, format })}>
    <label className="field">Motion<input value={motion} onChange={event => setMotion(event.target.value)} minLength={5} maxLength={1200} required placeholder="Enter the exact debate motion" /></label>
    <div className="two-fields"><label className="field">Date<input type="date" value={date} onChange={event => setDate(event.target.value)} required /></label><label className="field">Format <span className="muted-inline">optional</span><select value={format} onChange={event => setFormat(event.target.value)}><option value="">Choose later</option><option>World Schools</option><option>British Parliamentary</option><option>Public Forum</option><option>Classroom practice</option><option>Other</option></select></label></div>
    <button className="button primary full" disabled={busy}>{busy ? 'Saving…' : 'Save debate'}<span>↗</span></button>
  </form></ModalFrame>;
}

function ReflectionModal({ debates, busy, onClose, onSave }: { debates: Debate[]; busy: boolean; onClose: () => void; onSave: (event: FormEvent<HTMLFormElement>, form: { debateId: string; wentWell: string; difficult: string; learned: string; nextStep: string }) => void }) {
  const [debateId, setDebateId] = useState('');
  const [wentWell, setWentWell] = useState('');
  const [difficult, setDifficult] = useState('');
  const [learned, setLearned] = useState('');
  const [nextStep, setNextStep] = useState('');
  const [validation, setValidation] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    if (![wentWell, difficult, learned, nextStep].some(value => value.trim())) {
      event.preventDefault();
      setValidation('Add at least one thought before saving your reflection.');
      return;
    }
    setValidation('');
    onSave(event, { debateId, wentWell, difficult, learned, nextStep });
  }
  return <ModalFrame eyebrow="STUDENT VOICE" title="Write a reflection" lede="A useful reflection can be brief. Share only what you are comfortable recording." onClose={onClose}><form className="modal-form" onSubmit={submit}>
    <label className="field">Link to a debate <span className="muted-inline">optional</span><select value={debateId} onChange={event => setDebateId(event.target.value)}><option value="">No debate selected</option>{debates.map(debate => <option value={debate.id} key={debate.id}>{debate.motion}</option>)}</select></label>
    <VoiceTextarea id="reflection-went-well" label="What went well? (optional)" rows={2} value={wentWell} onChange={setWentWell} placeholder="A moment or choice that worked…" />
    <VoiceTextarea id="reflection-difficult" label="What was difficult? (optional)" rows={2} value={difficult} onChange={setDifficult} placeholder="A point you want to understand better…" />
    <VoiceTextarea id="reflection-learned" label="What did you learn? (optional)" rows={2} value={learned} onChange={setLearned} placeholder="An idea, perspective or strategy…" />
    <VoiceTextarea id="reflection-next-step" label="One next step (optional)" rows={2} value={nextStep} onChange={setNextStep} placeholder="Something specific you want to practise…" />
    {validation && <div className="notice-message error">{validation}</div>}<div className="notice-inline">Your reflection is private to you and authorised mentors. It is not used as automatic assessment evidence.</div>
    <button className="button primary full" disabled={busy}>{busy ? 'Saving…' : 'Save reflection'}<span>↗</span></button>
  </form></ModalFrame>;
}

function GoalModal({ skills, busy, onClose, onSave }: { skills: Skill[]; busy: boolean; onClose: () => void; onSave: (event: FormEvent<HTMLFormElement>, form: { title: string; skillId: string; reason: string }) => void }) {
  const [title, setTitle] = useState('');
  const [skillId, setSkillId] = useState('');
  const [reason, setReason] = useState('');
  return <ModalFrame eyebrow="PERSONAL DEVELOPMENT" title="Set a useful goal" lede="Choose one action you can practise and revisit. Your mentor can help you shape it." onClose={onClose}><form className="modal-form" onSubmit={event => onSave(event, { title, skillId, reason })}>
    <label className="field">My goal<input value={title} onChange={event => setTitle(event.target.value)} required minLength={3} maxLength={180} placeholder="For example: explain why my evidence supports my claim" /></label>
    <label className="field">Skill to focus on <span className="muted-inline">optional</span><select value={skillId} onChange={event => setSkillId(event.target.value)}><option value="">Choose later</option>{skills.map(skill => <option key={skill.id} value={skill.id}>{skill.name}</option>)}</select></label>
    <VoiceTextarea id="goal-reason" label="Why does this matter to me? (optional)" rows={3} value={reason} onChange={setReason} placeholder="Connect the goal to a debate moment or a personal interest…" />
    <button className="button primary full" disabled={busy}>{busy ? 'Saving…' : 'Save my goal'}<span>↗</span></button>
  </form></ModalFrame>;
}

function GoalList({ goals, skills, loading, onAdd, onComplete }: { goals: Goal[]; skills: Skill[]; loading: boolean; onAdd: () => void; onComplete: (id: string) => void }) {
  return <section className="development-view"><div className="development-intro"><span className="date-chip">AIM FOR ONE PRACTICEABLE CHANGE</span><h2>Goals that belong to you.</h2><p>A useful development goal names an action, connects it to a skill and gives you something to notice next time.</p></div><div className="surface goal-list-surface"><div className="surface-heading"><div><p className="eyebrow">YOUR ACTIVE GOALS</p><h2>Small steps, noticed over time</h2></div><button className="button primary" onClick={onAdd}>＋ Add a goal</button></div>{loading ? <div className="skeleton-list"><i /><i /></div> : goals.length ? <div className="goal-list">{goals.map(goal => <article className="goal-list-item" key={goal.id}><span className="goal-check">◎</span><div><h3>{goal.title}</h3>{goal.skill_id && <span className="goal-skill">{skills.find(skill => skill.id === goal.skill_id)?.name ?? 'Skill focus'}</span>}{goal.reason && <p>{goal.reason}</p>}</div><button className="complete-goal" onClick={() => onComplete(goal.id)}>Mark complete <span>✓</span></button></article>)}</div> : <div className="empty-skills"><span className="empty-signal">◎</span><div><b>No active goals yet.</b><p>Choose one thing you would like to practise. You can update or complete it as you learn.</p><button className="quiet-link" onClick={onAdd}>Create your first goal <span>↗</span></button></div></div>}</div></section>;
}

function MotionLibrary({ motions, skills, recommendation, loading, preferences, onPreferencesChange, onSelect, accessToken, goals, debates }: { motions: MotionWithSkills[]; skills: Skill[]; recommendation: ReturnType<typeof recommendMotion>; loading: boolean; preferences: MotionPreferences; onPreferencesChange: (preferences: MotionPreferences) => void; onSelect: (wording?: string) => void; accessToken?: string; goals: Goal[]; debates: Debate[] }) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [format, setFormat] = useState('all');
  const [demand, setDemand] = useState('all');
  const [source, setSource] = useState<'fresh' | 'archive'>('fresh');
  const freshMotions = motions.filter(motion => !isReferenceArchiveMotion(motion));
  const archiveMotions = motions.filter(isReferenceArchiveMotion);
  const scoped = source === 'archive' ? archiveMotions : freshMotions;
  const categories = [...new Set(scoped.map(motion => motion.category))].sort();
  const formats = [...new Set(scoped.map(motion => motion.format).filter((item): item is string => Boolean(item)))].sort();
  const filtered = scoped.filter(motion => {
    const matchesSearch = `${motion.wording} ${motion.category} ${motion.background_context} ${motion.skill_names.join(' ')} ${(motion.interest_tags ?? []).join(' ')} ${(motion.stakeholders ?? []).join(' ')}`.toLowerCase().includes(search.toLowerCase());
    return matchesSearch && (category === 'all' || motion.category === category) && (format === 'all' || motion.format === format) && (demand === 'all' || motion.research_demand === demand);
  });
  const visibleRecommendation = recommendation && !isReferenceArchiveMotion(recommendation.motion) ? recommendation : null;

  return <section className="motion-library">
    <div className="development-intro"><span className="date-chip">DYNAMIC MOTION STUDIO</span><h2>Fresh motions, shaped for this round.</h2><p>The AI + combinatorial generator is the default across debate creation. Curated prompts are kept in an opt-in reference archive, never in default recommendations.</p></div>

    <div className="motion-library-tabs" role="tablist" aria-label="Motion sources">
      <button type="button" role="tab" aria-selected={source === 'fresh'} className={source === 'fresh' ? 'current' : ''} onClick={() => setSource('fresh')}>Fresh practice <span>{freshMotions.length}</span></button>
      <button type="button" role="tab" aria-selected={source === 'archive'} className={source === 'archive' ? 'current' : ''} onClick={() => setSource('archive')}>Reference Archive <span>{archiveMotions.length}</span></button>
    </div>

    {source === 'fresh' ? <>
      {visibleRecommendation && <>
        <div className="recommendation-banner"><div><span className="eyebrow">{visibleRecommendation.revisitingAll ? 'A FAMILIAR MOTION FOR DELIBERATE PRACTICE' : `BEST FIT FROM ${visibleRecommendation.evaluatedCount} UNSEEN MOTIONS`}</span><span className={`challenge-fit ${visibleRecommendation.challengeFit.replaceAll(' ', '-')}`}>{visibleRecommendation.challengeFit}</span><h3>{visibleRecommendation.motion.wording}</h3><p>{visibleRecommendation.rationale}</p></div><button className="button primary" onClick={() => onSelect(visibleRecommendation.motion.wording)}>Use this motion <span>↗</span></button></div>
        {visibleRecommendation.alternatives.length > 0 && <div className="recommendation-alternatives" aria-label="Alternative recommended motions"><p className="eyebrow">OTHER STRONG FITS</p><div>{visibleRecommendation.alternatives.map((option) => <article className="recommendation-option" key={option.motion.id}><div className="recommendation-option-tags"><span>{option.motion.category}</span><span className={`challenge-fit ${option.challengeFit.replaceAll(' ', '-')}`}>{option.challengeFit}</span></div><h3>{option.motion.wording}</h3><p>{option.rationale}</p><button className="quiet-link" onClick={() => onSelect(option.motion.wording)}>Use this motion <span>↗</span></button></article>)}</div></div>}
      </>}

      <MotionGenerator preferences={preferences} skills={skills} goals={goals} debates={debates} accessToken={accessToken} onUseMotion={wording => onSelect(wording)} />

      <section className="motion-preferences surface" aria-labelledby="motionPreferencesTitle"><div className="motion-preferences-heading"><div><p className="eyebrow">YOUR PRACTICE PROFILE</p><h3 id="motionPreferencesTitle">What would make a good next round?</h3><p>These settings are saved for your account in this browser. You can change them whenever you like.</p></div></div>
        <div className="motion-profile-controls">
          <label className="filter-control"><span>Preferred format</span><select value={preferences.format} onChange={event => onPreferencesChange({ ...preferences, format: event.target.value })}><option value="">Any format</option>{formats.map(item => <option key={item}>{item}</option>)}</select></label>
          <label className="filter-control"><span>Preparation time</span><select value={preferences.prepMinutes} onChange={event => onPreferencesChange({ ...preferences, prepMinutes: Number(event.target.value) as MotionPreferences['prepMinutes'] })}><option value={15}>About 15 minutes</option><option value={30}>About 30 minutes</option><option value={60}>About an hour</option></select></label>
          <label className="filter-control"><span>Challenge you want</span><select value={preferences.challenge} onChange={event => onPreferencesChange({ ...preferences, challenge: event.target.value as MotionPreferences['challenge'] })}><option value="gentle">Gentle start</option><option value="balanced">Balanced practice</option><option value="stretch">A thoughtful stretch</option></select></label>
        </div>
        <p className="interest-label">Topics you want to explore</p><div className="interest-options" role="group" aria-label="Topics to include in recommendations">{[...new Set(motions.map(motion => motion.category))].sort().map(item => { const selected = preferences.categories.includes(item); return <button type="button" key={item} className={selected ? 'selected' : ''} aria-pressed={selected} onClick={() => onPreferencesChange({ ...preferences, categories: selected ? preferences.categories.filter(value => value !== item) : [...preferences.categories, item] })}>{selected ? '✓ ' : '＋ '}{item}</button>; })}</div>
        <p className="interest-label">Skills you choose to practise</p><div className="interest-options" role="group" aria-label="Skills to prioritise in recommendations">{skills.map(skill => { const selected = preferences.focusSkillIds.includes(skill.id); return <button type="button" key={skill.id} className={selected ? 'selected' : ''} aria-pressed={selected} onClick={() => onPreferencesChange({ ...preferences, focusSkillIds: selected ? preferences.focusSkillIds.filter(value => value !== skill.id) : [...preferences.focusSkillIds, skill.id] })}>{selected ? '✓ ' : '＋ '}{skill.short_name}</button>; })}</div>
      </section>

      <details className="recommendation-method"><summary>How the motion suggestions are chosen</summary><div><p>The engine compares each unseen generated motion against your active goals, chosen skill focus, skill-specific evidence, desired preparation time, difficulty factors, selected topics, preferred format and the subjects and skills from your recent debates. It ranks the available prompts and gives you two alternatives.</p><ul><li>Active goal match: 20 points</li><li>Your selected skills: 17 points</li><li>Opportunity to gather or revisit skill evidence: 13 points</li><li>Preparation and challenge fit: 16 points</li><li>Selected topic and format: up to 17 points</li><li>Topic variety, skill variety and new motions: up to 17 points</li></ul><p>These are transparent product weights, not research-validated scores. No debate difficulty changes a skill estimate. If you have tried every prompt, familiar motions return as deliberate practice.</p></div></details>
    </> : <div className="motion-archive-note"><b>Reference Archive</b><p>These are the legacy curated prompts, kept for study and comparison. They are excluded from default recommendations and from the generator, so every new practice motion is freshly synthesised. Generate a fresh motion instead when you want something new.</p></div>}

    <div className="motion-controls"><label className="search-control"><span>⌕</span><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search a motion, topic or skill" aria-label="Search motions" /></label><label className="filter-control"><span>Category</span><select value={category} onChange={event => setCategory(event.target.value)}><option value="all">All topics</option>{categories.map(item => <option key={item}>{item}</option>)}</select></label><label className="filter-control"><span>Format</span><select value={format} onChange={event => setFormat(event.target.value)}><option value="all">Any format</option>{formats.map(item => <option key={item}>{item}</option>)}</select></label><label className="filter-control"><span>Research</span><select value={demand} onChange={event => setDemand(event.target.value)}><option value="all">Any demand</option><option value="low">Low</option><option value="moderate">Moderate</option><option value="high">High</option></select></label><span className="result-count">{loading ? 'Loading…' : `${filtered.length} ${filtered.length === 1 ? 'motion' : 'motions'}`}</span></div>
    {loading ? <div className="motion-cards"><div className="skeleton-list"><i /><i /></div></div> : filtered.length ? <div className="motion-cards">{filtered.map(motion => {
      const isRecommended = motion.id === visibleRecommendation?.motion.id;
      return <article className={`motion-card ${isRecommended ? 'recommended' : ''}`} key={motion.id}>
        <div className="motion-card-top"><span className="motion-category">{motion.category}</span><span className={`demand-pill ${motion.research_demand}`}>{motion.research_demand} research</span></div>
        <h3>{motion.wording}</h3><p>{motion.background_context}</p>
        <div className="motion-factor-line"><span>Challenge dimensions: research {motion.difficulty_factors?.research ?? '–'}/5 · concept {motion.difficulty_factors?.conceptual ?? '–'}/5 · rebuttal {motion.difficulty_factors?.rebuttal ?? '–'}/5</span><span>{motion.format || 'Adaptable format'}</span></div>
        <div className="skill-chips">{motion.skill_names.map(name => <span key={name}>{name}</span>)}</div>
        {Boolean(motion.stakeholders?.length) && <p className="motion-stakeholders"><b>Perspectives:</b> {motion.stakeholders?.join(' · ')}</p>}
        <div className="motion-source"><span>Source: {motion.source_name}</span>{motion.source_url && <a href={motion.source_url} target="_blank" rel="noreferrer">View source ↗</a>}</div>
        <button className="quiet-link" onClick={() => onSelect(motion.wording)}>Record a debate with this motion <span>↗</span></button>
      </article>;
    })}</div> : <div className="surface no-motions"><b>No motions match these filters.</b><p>{source === 'archive' ? 'The archive is empty for this filter.' : 'Generate a fresh motion above, or try a different topic or research level.'}</p></div>}
  </section>;
}

type MentorStudent = { id: string; display_name: string };
type MentorDebate = Debate & { student_id: string };
type MentorGoal = { id: string; student_id: string; title: string; status: string };

function MentorPreviewWorkspace({ profile, data, onExit, onReset, onSaveFeedback }: {
  profile: Profile; data: PreviewData; onExit: () => void; onReset: () => void;
  onSaveFeedback: (form: { strength: string; developmentArea: string; nextStep: string }) => void;
}) {
  const [modalOpen, setModalOpen] = useState(false);
  const [strength, setStrength] = useState('');
  const [developmentArea, setDevelopmentArea] = useState('');
  const [nextStep, setNextStep] = useState('');
  const [notice, setNotice] = useState('');
  const studentName = previewStudentProfile.display_name || 'Sample student';
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSaveFeedback({ strength, developmentArea, nextStep });
    setStrength(''); setDevelopmentArea(''); setNextStep(''); setModalOpen(false);
    setNotice('Feedback added to the sample student workspace on this browser.');
  };

  return <div className="mentor-shell"><aside className="mentor-sidebar"><a className="workspace-brand"><span className="mini-glyph">V</span><span>verdict <small>SUPPORT</small></span></a><div className="mentor-role-card"><span className="mentor-avatar">J</span><div><b>{profile.display_name}</b><small>Mentor preview</small></div></div><p className="nav-caption">MENTOR WORKSPACE</p><div className="mentor-nav current">▤ <span>My students</span></div><div className="mentor-assurance"><b>Student-centred support</b><p>Feedback in this preview is sample content saved only in this browser.</p></div><button className="account-row" onClick={onExit}><span className="account-avatar">J</span><span><b>Exit preview</b><small>Return to sign in</small></span><span className="logout-icon">↗</span></button></aside>
    <main className="mentor-main"><header className="workspace-header"><div><p className="eyebrow purple">VERDICT SUPPORT <span className="crumb">/</span> MENTOR</p><h1>Support growth, one conversation at a time.</h1></div><span className="privacy-pill"><i /> SAMPLE WORKSPACE</span></header>
      <aside className="sample-banner"><div><b>Mentor preview</b><span>Illustrative learner records. Feedback you add also appears in the student preview.</span></div><div><button type="button" onClick={() => { onReset(); setNotice('Sample records restored.'); }}>Reset sample</button><button type="button" onClick={onExit}>Exit preview</button></div></aside>
      {notice && <div className="notice-message success" role="status">{notice}</div>}
      <section className="mentor-welcome"><div><span className="date-chip">YOUR MENTORING SPACE</span><h2>Welcome, {profile.display_name?.split(' ')[0] || 'mentor'}.</h2><p>Make feedback specific, supportive and practical.</p></div><button className="button primary" onClick={() => setModalOpen(true)}>＋ Write feedback</button></section>
      <section className="metric-row mentor-metrics"><article><span className="metric-icon violet">◎</span><div><small>Students in this preview</small><b>1</b><span>Sample learner record</span></div></article><article><span className="metric-icon sand">↗</span><div><small>Debates recorded</small><b>{data.debates.length}</b><span>For the sample learner</span></div></article><article><span className="metric-icon mint">✎</span><div><small>Feedback entries</small><b>{data.mentorFeedback.length}</b><span>Visible in student preview</span></div></article></section>
      <div className="mentor-grid"><section className="surface assigned-students"><div className="surface-heading"><div><p className="eyebrow">SAMPLE LEARNER</p><h2>Individual learning space</h2></div></div><article className="assigned-student"><span className="student-chip">R</span><div className="assigned-student-info"><b>{studentName}</b><span>{data.debates.length} debate records · {data.goals.filter(goal => goal.status === 'active').length} active goals</span>{data.debates[0] && <small>Most recent: {data.debates[0].motion}</small>}</div><button className="quiet-link" onClick={() => setModalOpen(true)}>Write feedback ↗</button></article><div className="notice-inline">A live mentor account only sees students with an authorised assignment.</div></section>
        <section className="surface mentor-feedback-list"><div className="surface-heading"><div><p className="eyebrow">RECENT MENTORING</p><h2>Feedback shared</h2></div></div>{data.mentorFeedback.length ? data.mentorFeedback.slice(0, 6).map(item => <article className="mentor-feedback-item" key={item.id}><span>{studentName}</span><p><b>Strength:</b> {item.strength}</p><p><b>Development:</b> {item.development_area}</p><p><b>Next step:</b> {item.next_step}</p></article>) : <div className="empty-inline"><p>Write a feedback note to see it in the student preview.</p></div>}</section></div>
      <footer className="workspace-footer"><span>VERDICT SUPPORT · MENTORING, NOT STUDENT RANKING</span><span>Use examples and observable actions.</span></footer>
    </main>
    {modalOpen && <ModalFrame eyebrow="EVIDENCE-BASED GUIDANCE" title="Share mentor feedback" lede="Describe what you observed and give the student one practical next step." onClose={() => setModalOpen(false)}><form className="modal-form" onSubmit={handleSubmit}>
      <VoiceTextarea id="preview-strength" label="A specific strength" rows={2} value={strength} onChange={setStrength} required minLength={5} placeholder="What did the student do? Include the moment you observed." />
      <VoiceTextarea id="preview-development" label="An area to develop" rows={2} value={developmentArea} onChange={setDevelopmentArea} required minLength={5} placeholder="Which action or skill could improve, and why?" />
      <VoiceTextarea id="preview-next-step" label="One practical next step" rows={2} value={nextStep} onChange={setNextStep} required minLength={5} placeholder="Give the student something specific to practise." />
      <div className="notice-inline">This sample feedback is stored only in this browser and is visible in the student preview.</div>
      <button className="button primary full">Save and share feedback</button>
    </form></ModalFrame>}
  </div>;
}

function MentorEntry({ profile, signOut }: { profile: Profile; signOut: () => void }) {
  const [students, setStudents] = useState<MentorStudent[]>([]);
  const [debates, setDebates] = useState<MentorDebate[]>([]);
  const [goals, setGoals] = useState<MentorGoal[]>([]);
  const [feedback, setFeedback] = useState<MentorFeedback[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [studentId, setStudentId] = useState('');
  const [debateId, setDebateId] = useState('');
  const [strength, setStrength] = useState('');
  const [developmentArea, setDevelopmentArea] = useState('');
  const [nextStep, setNextStep] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!supabase) return;
    let alive = true;
    async function load() {
      setLoading(true);
      const { data: assignments, error: assignmentError } = await supabase!.from('mentor_assignments').select('student_id').eq('mentor_id', profile.id).eq('status', 'active');
      if (!alive) return;
      if (assignmentError) { setError(assignmentError.message); setLoading(false); return; }
      const ids = (assignments ?? []).map(item => item.student_id);
      if (!ids.length) { setStudents([]); setDebates([]); setGoals([]); setFeedback([]); setLoading(false); return; }
      const [profileResult, debateResult, goalResult, feedbackResult] = await Promise.all([
        supabase!.from('profiles').select('id,display_name').in('id', ids),
        supabase!.from('debates').select('id,student_id,motion,debated_on,format').in('student_id', ids).order('debated_on', { ascending: false }),
        supabase!.from('goals').select('id,student_id,title,status').in('student_id', ids).eq('status', 'active'),
        supabase!.from('mentor_feedback').select('id,student_id,debate_id,strength,development_area,next_step,created_at').eq('mentor_id', profile.id).order('created_at', { ascending: false }).limit(20),
      ]);
      if (!alive) return;
      const failed = [profileResult.error, debateResult.error, goalResult.error, feedbackResult.error].find(Boolean);
      if (failed) setError(failed.message);
      else {
        setStudents((profileResult.data ?? []) as MentorStudent[]);
        setDebates((debateResult.data ?? []) as MentorDebate[]);
        setGoals((goalResult.data ?? []) as MentorGoal[]);
        setFeedback((feedbackResult.data ?? []) as MentorFeedback[]);
        if (!studentId && ids[0]) setStudentId(ids[0]);
      }
      setLoading(false);
    }
    void load();
    return () => { alive = false; };
  }, [profile.id]);

  const selectedDebates = debates.filter(debate => debate.student_id === studentId);
  async function saveFeedback(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !studentId) return;
    setSaving(true); setNotice('');
    const { data, error: saveError } = await supabase.from('mentor_feedback').insert({
      student_id: studentId, mentor_id: profile.id, debate_id: debateId || null,
      strength: strength.trim(), development_area: developmentArea.trim(), next_step: nextStep.trim(), shared_with_student: true,
    }).select('id,student_id,debate_id,strength,development_area,next_step,created_at').single();
    if (saveError) setNotice(`Feedback was not saved: ${saveError.message}`);
    else {
      setFeedback(current => [data as MentorFeedback, ...current]);
      setModalOpen(false); setStrength(''); setDevelopmentArea(''); setNextStep(''); setDebateId('');
      setNotice('Feedback saved and shared with the student.');
    }
    setSaving(false);
  }

  return <div className="mentor-shell"><aside className="mentor-sidebar"><a className="workspace-brand"><span className="mini-glyph">V</span><span>verdict <small>SUPPORT</small></span></a><div className="mentor-role-card"><span className="mentor-avatar">M</span><div><b>{profile.display_name || 'Mentor'}</b><small>Authorised mentor</small></div></div><p className="nav-caption">MENTOR WORKSPACE</p><div className="mentor-nav current">▤ <span>My students</span></div><div className="mentor-assurance"><b>Student-centred support</b><p>Only students assigned to your account appear here. No public scores or rankings.</p></div><button className="account-row" onClick={signOut}><span className="account-avatar">{(profile.display_name || 'M').slice(0, 1)}</span><span><b>Sign out</b><small>End this session</small></span><span className="logout-icon">↗</span></button></aside>
    <main className="mentor-main"><header className="workspace-header"><div><p className="eyebrow purple">VERDICT SUPPORT <span className="crumb">/</span> MENTOR</p><h1>Support growth, one conversation at a time.</h1></div><div className="header-right"><ThemePicker /><span className="privacy-pill"><i /> {supabase ? 'ASSIGNED STUDENTS ONLY' : 'LOCAL MODE'}</span></div></header>
      {error && <div className="notice-message error">Some mentor records could not be loaded. {error}</div>}{notice && <div className="notice-message success" role="status">{notice}</div>}
      <section className="mentor-welcome"><div><span className="date-chip">YOUR MENTORING SPACE</span><h2>Welcome, {profile.display_name?.split(' ')[0] || 'mentor'}.</h2><p>Make feedback specific, supportive and practical.</p></div><button className="button primary" onClick={() => setModalOpen(true)} disabled={!students.length}>＋ Write feedback</button></section>
      <section className="metric-row mentor-metrics"><article><span className="metric-icon violet">◎</span><div><small>Students assigned to you</small><b>{loading ? '—' : students.length}</b><span>Authorised relationships only</span></div></article><article><span className="metric-icon sand">↗</span><div><small>Debates recorded</small><b>{loading ? '—' : debates.length}</b><span>Across your assigned students</span></div></article><article><span className="metric-icon mint">✎</span><div><small>Feedback entries</small><b>{loading ? '—' : feedback.length}</b><span>Shared with students</span></div></article></section>
      <div className="mentor-grid"><section className="surface assigned-students"><div className="surface-heading"><div><p className="eyebrow">YOUR AUTHORISED STUDENTS</p><h2>Individual learning spaces</h2></div></div>{loading ? <div className="skeleton-list"><i /><i /></div> : students.length ? students.map(student => {
        const studentDebates = debates.filter(debate => debate.student_id === student.id);
        const studentGoals = goals.filter(goal => goal.student_id === student.id);
        return <article className="assigned-student" key={student.id}><span className="student-chip">{student.display_name.slice(0, 1).toUpperCase() || 'S'}</span><div className="assigned-student-info"><b>{student.display_name}</b><span>{studentDebates.length} debate record{studentDebates.length === 1 ? '' : 's'} · {studentGoals.length} active goal{studentGoals.length === 1 ? '' : 's'}</span>{studentDebates[0] && <small>Most recent: {studentDebates[0].motion}</small>}</div><button className="quiet-link" onClick={() => { setStudentId(student.id); setModalOpen(true); }}>Write feedback ↗</button></article>;
      }) : <div className="empty-skills"><span className="empty-signal">◎</span><div><b>No student assignments yet.</b><p>Your workspace will show students after your club administrator creates an authorised mentor assignment.</p></div></div>}</section>
      <section className="surface mentor-feedback-list"><div className="surface-heading"><div><p className="eyebrow">RECENT MENTORING</p><h2>Feedback shared</h2></div></div>{loading ? <div className="loading-line" /> : feedback.length ? feedback.slice(0, 6).map(item => <article className="mentor-feedback-item" key={item.id}><span>{students.find(student => student.id === item.student_id)?.display_name || 'Assigned student'}</span><p><b>Strength:</b> {item.strength}</p><p><b>Next step:</b> {item.next_step}</p></article>) : <div className="empty-inline"><p>Your structured feedback will appear here after you share an entry.</p></div>}</section></div>
      <footer className="workspace-footer"><span>VERDICT SUPPORT · MENTORING, NOT STUDENT RANKING</span><span>Use examples and observable actions.</span></footer>
    </main>
    {modalOpen && <ModalFrame eyebrow="EVIDENCE-BASED GUIDANCE" title="Share mentor feedback" lede="Describe what you saw, why it mattered and one thing the student can try next." onClose={() => setModalOpen(false)}><form className="modal-form" onSubmit={saveFeedback}>
      <label className="field">Student<select value={studentId} onChange={event => { setStudentId(event.target.value); setDebateId(''); }} required><option value="">Choose an assigned student</option>{students.map(student => <option key={student.id} value={student.id}>{student.display_name}</option>)}</select></label>
      <label className="field">Related debate <span className="muted-inline">optional</span><select value={debateId} onChange={event => setDebateId(event.target.value)}><option value="">No debate selected</option>{selectedDebates.map(debate => <option key={debate.id} value={debate.id}>{debate.motion}</option>)}</select></label>
      <VoiceTextarea id="supabase-strength" label="A specific strength" rows={2} value={strength} onChange={setStrength} required minLength={5} placeholder="What did the student do? Include the moment you observed." />
      <VoiceTextarea id="supabase-development" label="An area to develop" rows={2} value={developmentArea} onChange={setDevelopmentArea} required minLength={5} placeholder="Which action or skill could improve, and why?" />
      <VoiceTextarea id="supabase-next-step" label="One practical next step" rows={2} value={nextStep} onChange={setNextStep} required minLength={5} placeholder="Give the student something specific to practise." />
      <div className="notice-inline">This feedback is shared with the student. Write about observed work, not personal labels.</div>
      <button className="button primary full" disabled={saving || !students.length}>{saving ? 'Saving…' : 'Save and share feedback'}<span>↗</span></button>
    </form></ModalFrame>}
  </div>;
}
