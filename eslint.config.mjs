import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export const sharedTypeScriptRules = {
  '@typescript-eslint/no-floating-promises': 'error',
  '@typescript-eslint/no-misused-promises': 'error',
  '@typescript-eslint/require-await': 'error',
  '@typescript-eslint/no-explicit-any': 'error',
  '@typescript-eslint/no-unused-vars': [
    'error',
    {
      argsIgnorePattern: '^_',
      varsIgnorePattern: '^_',
      caughtErrorsIgnorePattern: '^_',
    },
  ],
};

export function createTypeAwareConfig({
  files = ['**/*.{ts,tsx}'],
  tsconfigRootDir = process.cwd(),
  extraRules = {},
} = {}) {
  return tseslint.config(
    {
      ignores: ['**/dist/**', '**/.next/**', '**/node_modules/**', '**/next-env.d.ts', 'contracts/**'],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
      files,
      languageOptions: {
        parserOptions: {
          projectService: true,
          tsconfigRootDir,
        },
      },
      rules: {
        ...sharedTypeScriptRules,
        ...extraRules,
      },
    },
  );
}

export default createTypeAwareConfig();
