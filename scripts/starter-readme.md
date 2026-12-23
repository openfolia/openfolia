# {{DISPLAY}}

A starter for document-centric products: controlled content kept in Git, edited, reviewed,
approved, released and read. It gives you a working platform to build your own product on, so
you start from sign-in, roles, review and release rather than from an empty folder.

Generated with the kits: {{KITS}}.

## What is in it

- **The platform** (`backend/api`): a NestJS JSON:API with people, roles and permissions, sign-in
  (password, email code, OIDC, SAML, SCIM), the append-only audit log, notifications, webhooks,
  jobs, mail, backups and installation settings. Postgres holds operational state; Git holds the
  content.
- **The Git workflow**: content as modules and manifests in a Git repository, read at any ref;
  change sets on branches, comments, review and approval, releases.
- **The documents kit**: manuals assembled per variant and language, translations, terminology,
  checks, style review, page designs, PDF and HTML output, preview, downloads, search and an MCP
  server.
- **The editor** (`frontend/editor`): an Angular app built from the component library
  (`frontend/ui`) and the design tokens (`frontend/theme`), with its browser flows
  (`frontend/editor-e2e`).
- **The docs site** (`frontend/docs`): the user guide, the self-hosting guide and the generated
  references (API, settings, permissions, error codes).
- **The tooling** for working with agents: agent slots, the guard hooks, review and merge helpers
  (`scripts/kit/README.md`, `docs/agent-rules.md`).
- **Deployment** (`deploy/`): container images and a compose file with the API, the editor,
  Postgres and backups.

## Start

You need Node 24 and pnpm 11.

1. Install: `pnpm install`.
2. Check that everything works: `pnpm check` (tests, lint, typecheck, build, browser flows).
3. Run the API on sample content: start Postgres (`docker compose up -d`), then
   `pnpm nx run api:setup-local` and `pnpm nx run api:serve-local`.
4. Run the editor against it: `pnpm nx serve editor`.

The settings are in `.env.example`, each with what it is for; they all start with
`{{PREFIX}}_`.

Then push it to a new GitHub repository. Its `.github/` is ready: `check.yml` runs `pnpm check` on
every pull request and every merge to main (no secret needed), and `pnpm merge:pr` waits for it
(`kit.config.json`, `mergeCheckRun`); `images.yml` builds the container images and pushes them to
your registry on main and on a release tag; `release.yml` writes a release's notes on a `vX.Y.Z`
tag.

## Make it yours

- **Name and look**: the display name, logos and colours are set in Admin, Branding, and the
  design tokens live in `frontend/theme`. The package scope is `@{{NAME}}/*`.
- **A component of your own**: start from the sample, "Notes" (`backend/api/src/notes/`, the
  editor's `frontend/editor/src/app/notes/`, the guide's `notes` page). It registers settings,
  permissions, audit actions, a webhook event and a notification kind with their handlers, and has
  its unit, route and browser tests; `backend/api/README.md`, "The Notes sample: adding a
  component", lists where each is registered. Keep it as a reference or remove it as that section
  says.
- **Step by step**, for a component called `tasks`, with `pnpm check` green after each:
  1. The domain: `backend/api/src/tasks/` with its actions in `core/actions/`, its ports in
     `core/`, a fake of each in `tests/fakes/` and a unit test per action against it.
  2. The table: `repos/tasks.tables.ts`, re-exported by `tasks.schema.ts`, in
     `src/database/schema.ts` and `COMPONENT_SCHEMAS`; then
     `pnpm nx run api:db-generate -- --name tasks`.
  3. The routes: the controller and the JSON:API resources in `api/`, every list paginated, an
     e2e test per route.
  4. The registries it needs: the module (`src/app.module.ts`, `src/components.ts`), settings
     (`src/settings.ts`, `.env.example`), permissions, audit actions, webhook events,
     notification kinds, error codes (`error-codes.yaml`), each registry's spec updated.
  5. The editor: a page folder in `frontend/editor/src/app/`, its route (`app.routes.ts`), a
     navigation item (`shell/nav.ts`), its texts in `src/i18n/en.json` and `de.json`, and a
     browser flow in `frontend/editor-e2e/specs/`.
  6. The docs: a user guide page in English and German, in the guide's `meta.json` and
     `meta.de.json`.
- **The database**: the first migration (`backend/api/migrations/0000_baseline.sql`) makes every
  table of the components here. Generate the next one on top with
  `pnpm nx run api:db-generate -- --name <what>`.
- **Your rules**: `CLAUDE.md` and `docs/agent-rules.md` hold the conventions; change them to
  yours.

## Licence

AGPL-3.0-only; see `LICENSE` and `THIRD-PARTY-NOTICES.md`.
