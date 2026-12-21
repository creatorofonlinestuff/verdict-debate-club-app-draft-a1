// Push the Google OAuth provider to the hosted Supabase project.
//
// Usage: npm run oauth:google
// Reads .env (ignored) for the project ref, then the shell for the credentials.
// With all four values present it PATCHes the Management API; otherwise it
// prints the exact one-line curl command. It never prints a secret.
import {
  googleAuthConfigPayload,
  googleOAuthActivationCommand,
  managementAuthConfigUrl,
  missingGoogleOAuthEnv,
  projectRefFromUrl,
  type GoogleOAuthEnv,
} from '../src/lib/auth/management';

for (const file of ['.env', '.env.local']) {
  try {
    process.loadEnvFile(file);
  } catch {
    // Optional: the shell may already carry everything.
  }
}

const env: GoogleOAuthEnv = {
  accessToken: process.env.SUPABASE_ACCESS_TOKEN,
  clientId: process.env.GOOGLE_CLIENT_ID,
  clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  projectRef: process.env.SUPABASE_PROJECT_REF
    ?? projectRefFromUrl(process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL),
};

const missing = missingGoogleOAuthEnv(env);
if (missing.length) {
  console.log(`Google OAuth is declared in supabase/config.toml but was not pushed: ${missing.join(', ')} missing.`);
  console.log('Activate it with this one-liner once the values are in your shell (never commit them):');
  console.log(googleOAuthActivationCommand(env.projectRef ?? '$SUPABASE_PROJECT_REF'));
  console.log('Or, with an authenticated Supabase CLI: npx supabase link --project-ref $SUPABASE_PROJECT_REF; npx supabase config push');
  process.exit(0);
}

const payload = googleAuthConfigPayload(env);
const response = await fetch(managementAuthConfigUrl(String(env.projectRef)), {
  method: 'PATCH',
  headers: {
    Authorization: `Bearer ${env.accessToken}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify(payload),
});
if (!response.ok) {
  // Never echo the response body: it can quote the submitted configuration.
  console.error(`Management API rejected the update (HTTP ${response.status}). Check SUPABASE_ACCESS_TOKEN and the project ref.`);
  process.exit(1);
}
console.log('Google provider enabled: external_google_enabled = true.');
