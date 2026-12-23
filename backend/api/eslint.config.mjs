import baseConfig, { CORE_CONFIG_IMPORTS } from '../../eslint.config.mjs';
// The documentation domain's components and the platform's, listed once: the baseline migration
// (`src/database/baseline.ts`) reads them too.
import {
  DOMAIN_COMPONENTS,
  DOMAIN_FREE_FOLDERS,
  PLATFORM_FOLDERS,
} from './src/components.ts';

const noConnectors = {
  group: ['@openfolia/connector-*', '**/connectors/**'],
  message:
    'The API never imports a connector: connectors produce the import format.',
};

/** What core/ may not import (`@typescript-eslint/no-restricted-imports`). */
const CORE_BOUNDARY = {
  paths: [
    ...[
      'express',
      '@nestjs/swagger',
      '@nestjs/platform-express',
      '@nestjs/config',
      '@openfolia/content-repo',
      '@openfolia/render-typst',
      '@openfolia/render-html',
      'drizzle-orm',
      'pg',
      '@aws-sdk/client-s3',
    ].map((name) => ({
      name,
      message: 'core/ must not depend on frameworks or adapters.',
    })),
    {
      name: '@nestjs/common',
      importNames: [
        'HttpException',
        'BadRequestException',
        'NotFoundException',
        'ConflictException',
        'ForbiddenException',
        'UnauthorizedException',
        'UnprocessableEntityException',
        'ServiceUnavailableException',
        'InternalServerErrorException',
      ],
      message:
        'core/ throws domain errors (base/core/errors.ts); the API maps them to HTTP.',
    },
  ],
  patterns: [
    {
      group: ['**/api/*', '**/repos/*', '**/database/*', 'drizzle-orm/*'],
      message: 'core/ must not import from api/, repos/ or the database.',
    },
    {
      // The blob store's adapters (S3) stay in repos/.
      group: ['@aws-sdk/*', '@smithy/*'],
      message: 'core/ must not depend on frameworks or adapters.',
    },
  ],
};

export default [
  ...baseConfig,
  {
    files: ['**/*.json'],
    rules: {
      '@nx/dependency-checks': [
        'error',
        {
          // Only its types are imported; at runtime it comes with
          // @nestjs/platform-express. `@openfolia/theme`: its CSS and fonts are
          // read by file at run time, never imported.
          ignoredDependencies: ['express', '@openfolia/theme'],
          ignoredFiles: [
            // The baseline migration command, a development tool: it imports drizzle-kit (a
            // devDependency), which the API itself never does.
            '{projectRoot}/src/database/baseline.ts',
            '{projectRoot}/src/database/baseline.main.ts',
            '{projectRoot}/eslint.config.{js,cjs,mjs,ts,cts,mts}',
            '{projectRoot}/vitest.config.{js,ts,mjs,mts}',
            '{projectRoot}/vitest.perf.config.{js,ts,mjs,mts}',
          ],
        },
      ],
    },
    languageOptions: {
      parser: await import('jsonc-eslint-parser'),
    },
  },
  {
    // Hexagonal layout: core/ (use cases, ports) knows nothing of HTTP,
    // the database or Git; api/ and repos/ depend on it, never the reverse.
    files: ['src/**/core/**/*.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', CORE_BOUNDARY],
    },
  },
  {
    // The root config's rule on the configuration's imports too, which the block above replaces
    // (a later block replaces a rule's options).
    files: ['src/**/core/**/*.ts'],
    ignores: ['src/**/*.spec.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          ...CORE_BOUNDARY,
          paths: [...CORE_BOUNDARY.paths, CORE_CONFIG_IMPORTS],
        },
      ],
    },
  },
  {
    // Import connectors (#141) are optional tools outside the core: the API knows only the
    // import format. Its tests may drive one against the real API (tests/import-connectors.e2e.spec.ts).
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [noConnectors] }],
    },
  },
  {
    // Same rule, so the connector pattern is repeated: a later block replaces its options. The
    // shared code (`base/`) imports no domain component either (#1000).
    files: [...PLATFORM_FOLDERS, ...DOMAIN_FREE_FOLDERS, 'base'].map(
      (folder) => `src/${folder}/**/*.ts`,
    ),
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            noConnectors,
            {
              group: DOMAIN_COMPONENTS.map((name) => `**/${name}/**`),
              message:
                'The platform (and base/ and src/components.ts DOMAIN_FREE_FOLDERS) imports no component of the documentation domain: each component registers its own types (src/permissions.ts, src/webhook-events.ts, src/audit-actions.ts, src/notification-kinds.ts, src/settings.ts) or provides a port (assets/core/kept-blobs.ts).',
            },
          ],
        },
      ],
    },
  },
  {
    // The releases build no output (#990): each component that makes one provides its
    // `ReleaseOutputHandler`, so `releases/` imports none of them. Its specs may (a handler
    // under test is constructed there). Same rule, so the connector pattern is repeated.
    files: ['src/releases/**/*.ts'],
    ignores: ['src/releases/**/*.spec.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            noConnectors,
            {
              group: DOMAIN_COMPONENTS.map((name) => `**/${name}/**`),
              message:
                'The releases import no component of the documentation domain: a component that builds a release output registers it (src/release-outputs.ts) and provides its ReleaseOutputHandler.',
            },
          ],
        },
      ],
    },
  },
  // kit:techdoc
  {
    // The project and the previews name no export (#999): a configuration section brings its own
    // check (`@openfolia/project-config`'s `CONFIG_SECTIONS`), and what packages share lives in
    // base/. Same rule, so the connector pattern is repeated.
    files: ['src/project/**/*.ts', 'src/preview/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            noConnectors,
            {
              group: [
                '**/dita/**',
                '**/iirds/**',
                '@openfolia/dita',
                '@openfolia/dita/*',
                '@openfolia/iirds',
                '@openfolia/iirds/*',
              ],
              message:
                'project/ and preview/ import nothing of the DITA and iiRDS components: a configuration section serves its own check (CONFIG_SECTIONS), and shared code lives in base/.',
            },
          ],
        },
      ],
    },
  },
  // /kit:techdoc
  {
    // Translations share code with imports only through base/ (the zip archive reader): the
    // connector pattern is repeated, as above.
    files: ['src/translations/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            noConnectors,
            {
              group: ['**/imports/**'],
              message:
                'translations/ imports nothing from imports/: shared code lives in base/.',
            },
          ],
        },
      ],
    },
  },
  {
    // Third-party files, copied verbatim (tests/iirds/vendor/README.md).
    ignores: ['**/out-tsc', 'tests/iirds/vendor/**', '.cache/**'],
  },
];
