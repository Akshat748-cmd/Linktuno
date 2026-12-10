import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const NETWORK_MODULES = ['node:http', 'node:https', 'http', 'https', 'axios', 'undici', 'node-fetch', 'got'];

export default tseslint.config(
  {
    ignores: ['**/dist/**', '**/.next/**', '**/.next-build/**', '**/.next-e2e/**', '**/playwright-report/**', '**/test-results/**', '**/node_modules/**', '**/*.d.ts', '**/drizzle/**', 'frontend/next-env.d.ts'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  { files: ['**/*.mjs', '**/*.js'], languageOptions: { globals: { process: 'readonly' } } },
  // All outbound HTTP to arbitrary hosts must go through packages/net (safeFetch).
  {
    files: ['**/*.ts', '**/*.tsx'],
    ignores: ['packages/net/**', 'packages/providers/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: NETWORK_MODULES.map((name) => ({ name, message: 'Use safeFetch from @linktuno/net.' })) },
      ],
      'no-restricted-globals': ['error', { name: 'fetch', message: 'Use safeFetch from @linktuno/net.' }],
    },
  },
  // The browser talks to our own API origin only.
  {
    files: ['frontend/**/*.ts', 'frontend/**/*.tsx'],
    rules: { 'no-restricted-globals': 'off' },
  },
);
