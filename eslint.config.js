import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    // src/core and src/bridge are generated from the sdk/internal repository and
    // are linted there, against the same configuration. Linting them again here
    // would report the same finding in five places and tempt an edit that the
    // digest check then rejects.
    ignores: [
      'dist/**',
      'node_modules/**',
      'coverage/**',
      'eslint.config.js',
      'src/core/**',
      'src/bridge/**',
    ],
  },
  js.configs.recommended,
  // Type-aware rules at their strictest, the tests included: a suite excluded
  // from the type-checker is where a spec keeps asserting against a signature
  // that no longer exists.
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-definitions': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      // Off deliberately, and the two sites it reports here are why. The rule
      // cannot see a boolean field mutated from a different method, so it reads
      // `this.closed` as never changing across an await - and both guards it
      // calls dead are what release a client created while onClose was running.
      // They are proven by tests instead.
      '@typescript-eslint/no-unnecessary-condition': 'off',
      // An interface-required parameter this implementation does not read is
      // named with a leading underscore, which is the same convention tsc's
      // noUnusedParameters follows.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      // A number in a template literal is unambiguous; requiring String() around
      // every duration and count buys nothing.
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      'no-console': 'error',
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      globals: { console: 'readonly', process: 'readonly' },
      parserOptions: { projectService: false },
    },
    rules: {
      'no-console': 'off',
    },
  },
  {
    files: ['src/tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
    },
  },
);
