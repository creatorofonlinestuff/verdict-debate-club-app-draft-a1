// Firebase Auth (web) — optional, lazily loaded.
//
// Firebase is used as a social identity provider (Google / Microsoft).
// The Firebase SDK is imported dynamically inside the functions below so it
// lands in its own chunk and costs nothing when Firebase env vars are absent
// (the default local/Supabase-only setup). Supabase remains the canonical
// session + database authority: src/lib/auth.ts bridges the credential
// Firebase returns into a Supabase session so Row Level Security works
// unchanged. See FIREBASE_SUPABASE_AUTH.md for the setup checklist.

export type FirebaseWebConfig = {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
};

type EnvRecord = Record<string, unknown>;

function viteEnv(): EnvRecord {
  const meta = import.meta as unknown as { env?: EnvRecord };
  return meta.env ?? {};
}

function envString(env: EnvRecord, key: string): string {
  const value = env[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** Pure parser (unit-tested): returns null unless the full web config exists. */
export function parseFirebaseConfig(env: EnvRecord): FirebaseWebConfig | null {
  const config: FirebaseWebConfig = {
    apiKey: envString(env, 'VITE_FIREBASE_API_KEY'),
    authDomain: envString(env, 'VITE_FIREBASE_AUTH_DOMAIN'),
    projectId: envString(env, 'VITE_FIREBASE_PROJECT_ID'),
    appId: envString(env, 'VITE_FIREBASE_APP_ID'),
  };
  if (!config.apiKey || !config.authDomain || !config.projectId || !config.appId) return null;
  return config;
}

export const firebaseConfig: FirebaseWebConfig | null = parseFirebaseConfig(viteEnv());
export const firebaseConfigured = firebaseConfig !== null;

export type FirebaseSocialProvider = 'google' | 'microsoft';

export type FirebaseSocialCredential = {
  /** 'google' | 'azure' — the provider name Supabase expects. */
  supabaseProvider: 'google' | 'azure';
  /** Provider ID token from the Firebase credential (Google/Microsoft). */
  idToken: string | null;
  accessToken: string | null;
  email: string | null;
  displayName: string | null;
  firebaseUid: string;
};

type FirebaseAuthModule = typeof import('firebase/auth');
type FirebaseAppModule = typeof import('firebase/app');
type FirebaseAuthInstance = ReturnType<FirebaseAuthModule['getAuth']>;

let authPromise: Promise<FirebaseAuthInstance> | null = null;

async function loadFirebaseAuth(): Promise<FirebaseAuthInstance> {
  if (!firebaseConfig) {
    throw Object.assign(new Error('Firebase is not configured for this deployment.'), { code: 'auth/firebase-not-configured' });
  }
  if (!authPromise) {
    authPromise = (async () => {
      const [appModule, authModule]: [FirebaseAppModule, FirebaseAuthModule] = await Promise.all([
        import('firebase/app'),
        import('firebase/auth'),
      ]);
      const app = appModule.getApps().length
        ? appModule.getApp()
        : appModule.initializeApp(firebaseConfig);
      const auth = authModule.getAuth(app);
      // Explicit local persistence so a social sign-in round-trip survives
      // the popup/redirect and tab reloads (same UX as Supabase sessions).
      await authModule.setPersistence(auth, authModule.browserLocalPersistence).catch(() => undefined);
      return auth;
    })();
  }
  return authPromise;
}

/**
 * Opens the Firebase provider popup and returns the provider credential.
 * The caller (lib/auth.ts) bridges `idToken` into Supabase; Firebase itself
 * never owns workspace data or roles.
 */
export async function signInWithFirebaseSocial(
  provider: FirebaseSocialProvider,
): Promise<FirebaseSocialCredential> {
  const [auth, authModule] = await Promise.all([loadFirebaseAuth(), import('firebase/auth')]);
  if (provider === 'google') {
    const fbProvider = new authModule.GoogleAuthProvider();
    fbProvider.setCustomParameters({ prompt: 'select_account' });
    const result = await authModule.signInWithPopup(auth, fbProvider);
    const credential = authModule.GoogleAuthProvider.credentialFromResult(result);
    return {
      supabaseProvider: 'google',
      idToken: credential?.idToken ?? null,
      accessToken: credential?.accessToken ?? null,
      email: result.user.email,
      displayName: result.user.displayName,
      firebaseUid: result.user.uid,
    };
  }
  const fbProvider = new authModule.OAuthProvider('microsoft.com');
  fbProvider.setCustomParameters({ prompt: 'select_account' });
  fbProvider.addScope('email');
  const result = await authModule.signInWithPopup(auth, fbProvider);
  const credential = authModule.OAuthProvider.credentialFromResult(result) as
    | { idToken?: string | null; accessToken?: string | null }
    | null;
  return {
    supabaseProvider: 'azure',
    idToken: credential?.idToken ?? null,
    accessToken: credential?.accessToken ?? null,
    email: result.user.email,
    displayName: result.user.displayName,
    firebaseUid: result.user.uid,
  };
}

/** Best-effort Firebase sign-out; never throws into the UI sign-out path. */
export async function signOutFirebase(): Promise<void> {
  if (!firebaseConfigured) return;
  try {
    const [auth, authModule] = await Promise.all([loadFirebaseAuth(), import('firebase/auth')]);
    if (auth.currentUser) await authModule.signOut(auth);
  } catch {
    // A stale Firebase session must not block signing out of Supabase/local.
  }
}

/**
 * Subscribes to Firebase auth state (used to keep the two SDK sessions in
 * step: if Firebase signs out elsewhere, the UI can offer a clean reset).
 * Returns an unsubscribe function.
 */
export async function watchFirebaseUser(
  listener: (user: { uid: string; email: string | null } | null) => void,
): Promise<() => void> {
  const [auth, authModule] = await Promise.all([loadFirebaseAuth(), import('firebase/auth')]);
  const callback: Parameters<FirebaseAuthModule['onAuthStateChanged']>[1] = user => {
    listener(user ? { uid: user.uid, email: user.email } : null);
  };
  return authModule.onAuthStateChanged(auth, callback);
}
