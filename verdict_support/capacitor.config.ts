import type { CapacitorConfig } from '@capacitor/cli';

// Native shell for the same Vite build. The web app is untouched: `npm run
// build` produces dist/, and Capacitor copies it into the Android/iOS project.
// OAuth returns through the custom scheme declared in ./src/lib/auth/mobile.ts
// (verdictsupport://auth/callback), which Supabase must allow-list.
const config: CapacitorConfig = {
  appId: 'com.verdict.support',
  appName: 'Verdict Support',
  webDir: 'dist',
  server: {
    // https://localhost inside the Android WebView keeps secure-context APIs
    // (crypto, storage) available without mixed-content warnings.
    androidScheme: 'https',
  },
  android: { allowMixedContent: false },
};

export default config;
