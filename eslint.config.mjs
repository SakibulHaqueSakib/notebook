import { builtinModules } from 'node:module';
import js from '@eslint/js';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const PURE = 'src/core must stay pure: no Node, Electron or src/node imports.';

export default tseslint.config(
  { ignores: ['out/', 'dist/', 'release/', 'coverage/', 'test-results/', 'playwright-report/', 'docs/', '.agents/', '.worktrees/', 'android/'] },
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.json', './src/ui/tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // An async Desk method need not await (the fake one, mostly).
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    files: ['src/ui/**/*.{ts,tsx}'],
    extends: [jsxA11y.flatConfigs.recommended, reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['src/core/**/*.{ts,tsx,mts,cts,js,mjs,cjs}'],
    linterOptions: { noInlineConfig: true },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: builtinModules.map((name) => ({ name, message: PURE })),
          patterns: [
            {
              regex: `^(node:|electron($|[-/])|@electron/)|^(${builtinModules.join('|')})/|(^|/)\\.\\./node(/|$)`,
              message: PURE,
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: 'ImportExpression', message: PURE },
        { selector: "CallExpression[callee.name='require']", message: PURE },
      ],
    },
  },
);
