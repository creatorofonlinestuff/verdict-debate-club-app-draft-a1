// Flat ESLint config. The repository predates linting, so the TS block starts
// with the serverless layer and the modules owned by the hardening sprint;
// widen `files` as older modules are cleaned up.
import tseslint from 'typescript-eslint';

const sharedRules = {
  'no-eval': 'error',
  'no-debugger': 'error',
  'no-console': ['error', { allow: ['warn', 'error'] }],
  eqeqeq: ['error', 'smart'],
  'prefer-const': 'error',
  'no-var': 'error',
};

export default [
  { ignores: ['dist/**', 'node_modules/**', '.local-data/**', '.vercel/**', 'android/**', 'ios/**', 'playwright-report/**', 'test-results/**'] },
  {
    files: ['shared/**/*.mjs', 'scripts/**/*.mjs'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    rules: sharedRules,
  },
  ...tseslint.configs.recommended.map(config => ({
    ...config,
    files: ['api/**/*.ts', 'e2e/**/*.ts', 'src/lib/liveClub.ts', 'src/lib/debate-coach.ts', 'src/lib/sandbox.ts', 'src/components/ClubRoom.tsx', 'src/components/ClubTabulation.tsx', 'src/components/SandboxRound.tsx', 'src/components/RfdDrawer.tsx'],
  })),
  {
    files: ['api/**/*.ts', 'e2e/**/*.ts', 'src/lib/liveClub.ts', 'src/lib/debate-coach.ts', 'src/lib/sandbox.ts', 'src/components/ClubRoom.tsx', 'src/components/ClubTabulation.tsx', 'src/components/SandboxRound.tsx', 'src/components/RfdDrawer.tsx'],
    rules: {
      ...sharedRules,
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
];
