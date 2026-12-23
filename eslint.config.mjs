import nx from '@nx/eslint-plugin';

/**
 * `@openfolia/content-model`'s configuration schema, reader and printer know only the core's
 * sections: they drop a component's (an export's mapping), and printing a file read with them loses
 * it. Code reads and writes `openfolia.yaml` with `@openfolia/project-config`'s. A later block
 * that sets `@typescript-eslint/no-restricted-imports` replaces the rule's options: the API's
 * core/ block repeats this path; the editor refuses every value import of the content model.
 */
export const CORE_CONFIG_IMPORTS = {
  name: '@openfolia/content-model',
  importNames: [
    'ProjectConfig',
    'StrictProjectConfig',
    'parseConfig',
    'printConfig',
  ],
  allowTypeImports: true,
  message:
    "Read and write the configuration with '@openfolia/project-config': the content model's knows only the core's sections.",
};

export default [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  {
    ignores: ['**/dist', '**/out-tsc', '**/vitest.config.*.timestamp*'],
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: ['^.*/eslint(\\.base)?\\.config\\.[cm]?[jt]s$'],
          depConstraints: [
            // Frontend layering: the app builds on the UI library, which builds on the theme, and on the
            // content model packages.
            {
              sourceTag: 'type:theme',
              onlyDependOnLibsWithTags: ['type:theme'],
            },
            {
              sourceTag: 'type:ui',
              onlyDependOnLibsWithTags: ['type:ui', 'type:theme'],
            },
            {
              sourceTag: 'type:app',
              onlyDependOnLibsWithTags: ['type:ui', 'type:theme', 'type:model'],
            },
            // The content model and its editor schema: framework-free, shared by the API and the
            // editor app, built only on each other.
            {
              sourceTag: 'type:model',
              onlyDependOnLibsWithTags: ['type:model'],
            },
            // Import connectors (#141): optional tools outside the core that produce the documented
            // import format. They build on the content model (and each other) only; the model never
            // depends on one (above), nor does the API's source (backend/api/eslint.config.mjs).
            {
              sourceTag: 'type:connector',
              onlyDependOnLibsWithTags: ['type:model', 'type:connector'],
            },
            {
              sourceTag: '*',
              onlyDependOnLibsWithTags: ['*'],
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      '**/*.ts',
      '**/*.tsx',
      '**/*.cts',
      '**/*.mts',
      '**/*.js',
      '**/*.jsx',
      '**/*.cjs',
      '**/*.mjs',
    ],
    // Override or add rules here
    rules: {},
  },
  {
    // Tests may read a core-only configuration with the content model's own.
    files: ['**/*.ts', '**/*.mts'],
    ignores: [
      '**/*.spec.ts',
      '**/*.test.ts',
      '**/tests/**',
      '**/testing/**',
      '**/__tests__/**',
    ],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        { paths: [CORE_CONFIG_IMPORTS] },
      ],
    },
  },
];
