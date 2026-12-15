import js from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['dist/', 'coverage/', 'node_modules/', '.team/', '.claude/']),
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  // Plain JS files (this config) are not part of any tsconfig, so type-aware rules cannot run on them.
  { files: ['**/*.js'], extends: [tseslint.configs.disableTypeChecked] },
  {
    rules: {
      // stdout carries the MCP protocol; all diagnostics go through the stderr logger.
      'no-console': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  { files: ['src/logger.ts'], rules: { 'no-console': 'off' } },
  {
    // D8: node:sqlite binds undefined (and missing values) as NULL; only the prepare() wrapper
    // in src/db/statement.ts checks parameters, so nothing else may call db.prepare directly.
    files: ['src/**/*.ts'],
    ignores: ['src/db/statement.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.property.name='prepare'][callee.object.name!='Object']",
          message: 'Use prepare() from src/db/statement.ts (D8 undefined guard).',
        },
      ],
    },
  },
  // Must stay last so it turns off every stylistic rule that would fight Prettier.
  prettier,
);
