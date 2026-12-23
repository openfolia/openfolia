import { createHash } from 'node:crypto';
import { HeldBlobs } from '../src/assets/core/held-blobs.js';
import { assetRenditions } from '../src/assets/repos/asset-renditions.tables.js';
import { UnitOfWork } from '../src/base/core/unit-of-work.js';
import { brandingImages } from '../src/branding/repos/branding.tables.js';
import { imports } from '../src/imports/repos/imports.tables.js';
import {
  MediaMeter,
  StorageUsage,
} from '../src/storage-usage/core/storage-usage.js';
import { createTestApp, type TestApp } from './test-app.js';

/**
 * What the imports' kept bundles mean to the assets and the storage usage, through the app's own
 * wiring: a bundle is held (never unused, never deleted as a file of content) and left out of the
 * media, beside the branding's images, which are held and counted.
 */
describe('the blobs imports keep, to the assets and the storage usage', () => {
  let t: TestApp;
  const blob = (text: string) => Buffer.from(text);
  const BUNDLE = blob('an import bundle');
  const IMAGE = blob('a branding image, counted');
  const BOTH = blob('kept by an import and the branding');
  const PLAIN = blob('a file of content, counted as media');
  const RENDITION = blob('a rendition');
  const hash = (bytes: Buffer) =>
    createHash('sha256').update(bytes).digest('hex');
  const NEITHER = 'f'.repeat(64);

  beforeAll(async () => {
    t = await createTestApp();
    for (const bytes of [BUNDLE, IMAGE, BOTH, PLAIN, RENDITION]) {
      await t.blobs.put(
        (async function* () {
          yield bytes;
        })(),
        { contentType: 'application/octet-stream', maxBytes: 1024 },
      );
    }
    const now = new Date();
    const anImport = (id: string, bytes: Buffer) => ({
      id,
      importerId: 'bundle',
      options: {},
      updateExisting: false,
      baseRef: 'main',
      baseCommit: 'e'.repeat(40),
      createdByKind: 'user',
      createdById: 'sample-importer',
      fileName: 'bundle.zip',
      uploadSha256: hash(bytes),
      uploadSize: bytes.length,
      uploadCreated: true,
      state: 'validated',
      report: {},
      progress: {},
      createdAt: now,
      expiresAt: new Date(now.getTime() + 3_600_000),
    });
    // Two imports of the same bundle: held once.
    await t.database.db
      .insert(imports)
      .values([
        anImport('01900000-0000-7000-8000-000000000001', BUNDLE),
        anImport('01900000-0000-7000-8000-000000000002', BUNDLE),
        anImport('01900000-0000-7000-8000-000000000003', BOTH),
      ]);
    const anImage = (bytes: Buffer) => ({
      sha256: hash(bytes),
      contentType: 'image/png',
      size: bytes.length,
      width: 1,
      height: 1,
      uploadedByKind: 'user',
      uploadedById: 'sample-admin',
      uploadedAt: now,
    });
    await t.database.db
      .insert(brandingImages)
      .values([anImage(IMAGE), anImage(BOTH)]);
    await t.database.db.insert(assetRenditions).values({
      sourceSha256: hash(PLAIN),
      width: 320,
      sha256: hash(RENDITION),
      size: RENDITION.length,
      createdAt: now,
    });
  });
  afterAll(() => t?.close());

  const inTx = <T>(work: Parameters<UnitOfWork['run']>[0]) =>
    t.app.get(UnitOfWork, { strict: false }).run(work) as Promise<T>;

  it('holds each import bundle once and every branding image', async () => {
    const held = await t.app.get(HeldBlobs, { strict: false }).held();
    const order = (a: { sha256: string; by: string }, b: typeof a) =>
      `${a.by}:${a.sha256}`.localeCompare(`${b.by}:${b.sha256}`);
    expect([...held].sort(order)).toEqual(
      [
        { sha256: hash(BUNDLE), by: 'import' },
        { sha256: hash(BOTH), by: 'import' },
        { sha256: hash(IMAGE), by: 'branding' },
        { sha256: hash(BOTH), by: 'branding' },
      ].sort(order),
    );
  });

  it('names who holds a blob, the import first, and one holder only when asked', async () => {
    const held = t.app.get(HeldBlobs, { strict: false });
    const asked = [
      [hash(BUNDLE)],
      [hash(IMAGE)],
      [hash(BOTH)],
      [hash(PLAIN)],
      [NEITHER],
      [hash(BOTH), 'branding'],
      [hash(BUNDLE), 'branding'],
      [hash(BOTH), 'import'],
      [hash(IMAGE), 'import'],
    ] as const;
    const answers = await inTx<(string | null)[]>(async (tx) => {
      const out: (string | null)[] = [];
      for (const [sha256, by] of asked)
        out.push(await held.holds(tx, sha256, by));
      return out;
    });
    expect(answers).toEqual([
      'import',
      'branding',
      'import',
      null,
      null,
      'branding',
      null,
      'import',
      null,
    ]);
  });

  it('leaves an import bundle out of the media, after a rendition', async () => {
    const usage = t.app.get(StorageUsage, { strict: false });
    const answers = await inTx<(string | undefined)[]>(async (tx) => {
      const out: (string | undefined)[] = [];
      for (const bytes of [BUNDLE, BOTH, IMAGE, PLAIN, RENDITION]) {
        out.push(await usage.apartFromMedia(tx, hash(bytes)));
      }
      return out;
    });
    expect(answers).toEqual([
      'bundle',
      'bundle',
      undefined,
      undefined,
      'rendition',
    ]);
  });

  it('measures the media without the bundles or the rendition', async () => {
    const media = await t.app.get(MediaMeter, { strict: false }).measure();
    expect(media).toEqual({
      bytes: IMAGE.length + PLAIN.length,
      files: 2,
    });
  });
});
