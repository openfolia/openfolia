import { execFileSync } from 'node:child_process';
import type { Actor } from '../src/access/core/actor.js';
import type { Permission } from '../src/access/core/permissions.js';
import { seedAccess } from '../src/access/repos/seed.js';
import { JSON_API, REQUEST_HEADER } from '../src/base/api/json-api.js';
import { changeSetBranch } from '../src/change-sets/core/change-set.js';
import { ImportDocument } from '../src/imports/api/import.resources.js';
import {
  docxBytes,
  docxFixtures,
  image,
  p,
  PNG,
} from '@openfolia/docx/fixtures';
import { createTestApp, TOKEN, type TestApp } from './test-app.js';

const ROLE_PERMISSIONS: Permission[] = [
  'admin.roles',
  'content.edit',
  'content.read',
  'content.read.draft',
];
const importer: Actor = {
  kind: 'user',
  id: 'docx-importer',
  roles: [
    {
      id: 'importer',
      name: 'Importer',
      permissions: ROLE_PERMISSIONS,
      scope: {},
    },
  ],
};

let t: TestApp;
const git = (...args: string[]) =>
  execFileSync(
    'git',
    ['-C', process.env['CCMS_CONTENT_DIR'] as string, ...args],
    {
      encoding: 'utf8',
    },
  ).trim();

beforeAll(async () => {
  t = await createTestApp();
  await seedAccess(t.database, {
    roles: [
      {
        id: 'importer',
        name: 'Importer',
        permissions: ROLE_PERMISSIONS,
        scope: {},
      },
    ],
    users: [{ id: importer.id, name: 'Importer', roles: ['importer'] }],
  });
});
afterAll(() => t?.close());
beforeEach(() => t.actAs(importer));

const upload = (
  bytes: Uint8Array,
  name: string,
  fields: Record<string, string> = {},
) => {
  let req = t
    .anonymous()
    .post('/imports')
    .set('Authorization', `Bearer ${TOKEN}`)
    .set('Accept', JSON_API)
    .set(REQUEST_HEADER, '1')
    .field('importer', 'docx');
  for (const [field, value] of Object.entries(fields)) {
    req = req.field(field, value);
  }
  return req.attach('file', Buffer.from(bytes), name);
};

/** A manual of two chapters, a section, a list, a table and an image, and an underline the report names. */
const manual = () =>
  docxBytes({
    body:
      p('Pump manual', 'Title') +
      p('Installation', 'Heading1') +
      `<w:p><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>Unpack</w:t></w:r><w:r><w:t xml:space="preserve"> the pump.</w:t></w:r></w:p>` +
      image('pump.png', 'The pump') +
      p('Tools', 'Heading2') +
      p('A spanner.') +
      p('Operation', 'Heading1') +
      p('Switch it on.'),
    media: { 'pump.png': PNG },
  });

describe('the Word importer (#1011)', () => {
  it('is listed with the others', async () => {
    const res = await t.get('/importers');
    expect(res.status).toBe(200);
    const docx = (
      res.body.data as { id: string; attributes: { label: string } }[]
    ).find((i) => i.id === 'docx');
    expect(docx?.attributes.label).toBe('Word document');
  });

  it('reports a dry run: a module per chapter, the manual, the image, what was dropped', async () => {
    const res = await upload(manual(), 'pump-manual.docx', { dryRun: 'true' });
    expect(res.status).toBe(200);
    const { report } = ImportDocument.parse(res.body).data.meta;
    expect(report).toMatchObject({ valid: true, applicable: true });
    expect(report.source).toMatchObject({ system: 'Word document' });
    expect(report.counts).toMatchObject({
      modules: 2,
      manuals: 1,
      assets: 1,
      create: 4,
      refuse: 0,
    });
    expect(
      report.items.filter((i) => i.kind !== 'asset').map((i) => i.id),
    ).toEqual([
      'pump-manual-installation',
      'pump-manual-operation',
      'pump-manual',
    ]);
    expect(report.converterReport).toEqual([
      {
        sourceId: 'pump-manual.docx#Installation',
        message: '[formatting] Underlined text was kept without its underline.',
        module: 'pump-manual-installation',
      },
    ]);
  });

  it('imports into a change set: the modules, the manual and the image', async () => {
    const created = ImportDocument.parse(
      (await upload(manual(), 'pump-manual.docx')).body,
    );
    const apply = await t
      .post(`/imports/${created.data.id}/apply`)
      .set('Content-Type', JSON_API);
    expect(apply.status).toBe(202);
    await t.runJobs();
    const done = ImportDocument.parse(
      (await t.get(`/imports/${created.data.id}`)).body,
    );
    expect(done.data.meta.failure).toBeNull();
    expect(done.data.attributes.state).toBe('applied');
    const branch = `refs/heads/${changeSetBranch(done.data.relationships?.changeSet.data.id ?? '')}`;
    const paths = git(
      'diff',
      '--name-only',
      'refs/heads/main',
      branch,
      '--',
      'modules',
      'manuals',
    );
    expect(paths.split('\n').sort()).toEqual([
      'manuals/pump-manual.yaml',
      'modules/en/pump-manual-installation.adoc',
      'modules/en/pump-manual-operation.adoc',
    ]);
    expect(
      git('show', `${branch}:modules/en/pump-manual-installation.adoc`),
    ).toContain('== Tools');
  }, 60_000);

  it('refuses a zip bomb before converting it', async () => {
    const res = await upload(
      docxFixtures()['zip-bomb.docx'] as Uint8Array,
      'bomb.docx',
      { dryRun: 'true' },
    );
    expect(res.status).toBe(422);
    expect(res.body.errors[0]).toMatchObject({
      code: 'invalid-archive',
      meta: { reason: 'too-compressed' },
    });
  });

  it('refuses a malformed file and one that is no Word document', async () => {
    const malformed = await upload(
      docxFixtures()['malformed.docx'] as Uint8Array,
      'broken.docx',
      { dryRun: 'true' },
    );
    expect(malformed.status).toBe(422);
    expect(malformed.body.errors[0]).toMatchObject({
      code: 'invalid-docx',
      meta: { reason: 'malformed' },
    });
    const old = await upload(Buffer.from('an old .doc file'), 'old.doc', {
      dryRun: 'true',
    });
    expect(old.status).toBe(422);
    expect(old.body.errors[0]).toMatchObject({
      code: 'invalid-docx',
      meta: { reason: 'not-a-zip' },
    });
  });
});
