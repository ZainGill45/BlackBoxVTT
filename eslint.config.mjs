import js from '@eslint/js';
import tsPlugin from '@typescript-eslint/eslint-plugin';
import {
  createNodeResolver,
  flatConfigs as importConfigs,
} from 'eslint-plugin-import-x';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

/* The import rules resolve TypeScript sources through Node resolution with
   TypeScript extensions, not the separate TypeScript resolver package. */
const { 'import-x/resolver': _typescriptResolver, ...importTypeScriptSettings } =
  importConfigs.typescript.settings;

export default defineConfig([
  // Only TypeScript sources are linted; build output and plain scripts are not.
  { ignores: ['.vite/', 'out/', '**/*.{js,cjs,mjs}'] },
  {
    files: ['**/*.{ts,tsx,mts}'],
    extends: [
      js.configs.recommended,
      tsPlugin.configs['flat/recommended'],
      reactHooks.configs.flat.recommended,
      importConfigs.recommended,
      importConfigs.electron,
    ],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: importConfigs.typescript.rules,
    settings: {
      ...importTypeScriptSettings,
      'import-x/resolver-next': [
        createNodeResolver({
          extensions: ['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.cjs'],
        }),
      ],
    },
  },
  {
    files: ['forge.config.ts', 'vite.renderer.config.mts', 'vitest.config.mts'],
    rules: { 'import-x/no-unresolved': 'off' },
  },
]);
