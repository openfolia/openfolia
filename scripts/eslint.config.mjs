import baseConfig from '../eslint.config.mjs';

export default [
  ...baseConfig,
  {
    // The starter's sample component, at the paths it takes in a starter: linted there, by the
    // rules of the projects it joins (scripts/starter.manifest.json, "sample").
    ignores: ['starter/sample/**'],
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly' } },
  },
  {
    // Test doubles: no-op loggers and sleeps are the point.
    files: ['__tests__/**/*.ts'],
    rules: { '@typescript-eslint/no-empty-function': 'off' },
  },
];
