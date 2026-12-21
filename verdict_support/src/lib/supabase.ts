import { createClient } from '@supabase/supabase-js';

// `import.meta.env` only exists under Vite; guard so Node-side tooling and
// unit tests can import types/helpers without crashing.
const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
const url = viteEnv.VITE_SUPABASE_URL?.trim();
const anonKey = viteEnv.VITE_SUPABASE_ANON_KEY?.trim();

export const supabaseConfigured = Boolean(url && anonKey);
// Public project coordinates for non-client preflights (provider availability).
export const supabaseProjectUrl = url ?? '';
export const supabaseAnonKey = anonKey ?? '';
export const supabase = supabaseConfigured
  ? createClient(url!, anonKey!, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        // Stable key so sessions survive deploys and are easy to clear in
        // sign-out-from-everywhere flows; not the library default.
        storageKey: 'verdict-support-auth',
        // PKCE is Supabase's recommended browser flow: the authorization
        // response carries a short-lived code instead of tokens in the URL,
        // which keeps session tokens out of browser history and referers.
        flowType: 'pkce',
      },
    })
  : null;

export type ProfileRole = 'student' | 'mentor' | 'club_admin';
export type Profile = {
  id: string;
  display_name: string | null;
  role: ProfileRole;
  // Populated by the auth-hardening migration; optional so older projects
  // (pre-migration) still type-check against the narrower select lists.
  email?: string | null;
  firebase_uid?: string | null;
  auth_providers?: string[] | null;
};
export type Skill = { id: string; name: string; short_name: string; description: string; sort_order: number };
export type Observation = {
  id: string;
  skill_id: string;
  score: number;
  source: 'mentor' | 'student_self' | 'structured_observation';
  confidence: number;
  evidence: string;
  observed_at: string;
};
export type Motion = {
  id: string;
  wording: string;
  category: string;
  format: string | null;
  source_name: string;
  source_url: string | null;
  difficulty_factors: Record<string, number>;
  research_demand: 'low' | 'moderate' | 'high';
  background_context: string;
  interest_tags?: string[];
  stakeholders?: string[];
};
