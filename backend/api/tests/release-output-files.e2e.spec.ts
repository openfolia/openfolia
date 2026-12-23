import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import type { Actor } from '../src/access/core/actor.js';
import { ReleaseOutputPageDocument } from '../src/releases/api/release-output.resources.js';
import { ReleaseDocument } from '../src/releases/api/release.resources.js';
import { actorWith } from './fakes/actors.js';
import { pdfDigest } from './pdf-text.js';
import { createTestApp, type TestApp } from './test-app.js';

// Renders every PDF of the sample, then its offline packages.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

/**
 * Every file a release of the sample content produces (#990), pinned: per output kind, which
 * outputs there are, the name and media type each downloads as, and what each holds.
 *
 * - **A PDF** by what a reader notices (`pdfDigest`): its pages, its fonts and each page's
 *   text. Never its bytes, which a system font or a Typst release may change.
 * - **An offline package** by its entries' order and bytes (SHA-256): its pages, styles,
 *   fonts, images and symbols are the same on every run. A PDF it holds is pinned as the
 *   release's output with the same bytes, and the manifest with the release's ID, commit and
 *   moment, and its PDFs' hashes and sizes, replaced.
 * - **The archive** by its name and entries, each the release's PDF with the same bytes.
 *
 * So a refactoring of who builds an output can change none of it.
 */

const publisher: Actor = {
  ...actorWith(['content.read', 'release.publish']),
  id: 'sample-publisher',
};

const sha = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');

let t: TestApp;

const NOW = Date.parse('2026-06-10T12:00:00Z');

beforeAll(async () => {
  // The sample's commits all at one moment, however long Git takes: the commit IDs, and the
  // time a PDF carries, are the same on every run.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  t = await createTestApp({ CCMS_OFFLINE_PACKAGES: 'true' });
  // Then the clock runs on from there: the day the release prints and its packages are dated with.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW, shouldAdvanceTime: true });
});
afterAll(async () => {
  await t?.close();
  vi.useRealTimers();
});

const download = async (path: string) => {
  t.actAs(publisher);
  const res = await t
    .get(path)
    .buffer(true)
    .parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });
  expect(res.status).toBe(200);
  return {
    bytes: new Uint8Array(res.body as Buffer),
    name: /filename="([^"]+)"/.exec(
      String(res.headers['content-disposition']),
    )?.[1],
    type: res.headers['content-type'],
  };
};

describe('the files a release produces (#990)', () => {
  it('are, per output kind, the same outputs, names, media types and contents', async () => {
    t.actAs(publisher);
    const res = await t.post('/releases').send(
      JSON.stringify({
        data: {
          type: 'Release',
          attributes: { product: 'north', revision: '4.2' },
        },
      }),
    );
    expect(res.status).toBe(201);
    const release = ReleaseDocument.parse(res.body).data;
    // Planning, every PDF, then the packages (each waits for the PDFs).
    while ((await t.runJobs()) > 0);

    t.actAs(publisher);
    const listed = await t.get(
      `/releases/${release.id}/outputs?page[size]=200`,
    );
    expect(listed.status).toBe(200);
    const outputs = ReleaseOutputPageDocument.parse(listed.body).data;
    // Every output on one page.
    expect(outputs.length).toBeLessThan(200);

    const files = [];
    for (const o of outputs) {
      const a = o.attributes;
      const file = await download(
        `/releases/${release.id}/outputs/${o.id}/file`,
      );
      expect(a.sha256).toBe(sha(file.bytes));
      files.push({
        key: `${a.kind} ${a.manual ?? '-'} ${a.variant ?? '-'} ${a.lang} ${a.audience ?? '-'}`,
        attributes: a,
        ...file,
      });
    }
    // A PDF held elsewhere is the release's output with the same bytes.
    const pdfOutput = new Map(
      files
        .filter((f) => f.attributes.kind === 'pdf')
        .map((f) => [sha(f.bytes), `= ${f.key}`]),
    );
    const pdfEntry = (bytes: Uint8Array) =>
      pdfOutput.get(sha(bytes)) ?? { unknownPdf: pdfDigest(bytes) };

    const pinned: Record<string, unknown> = {};
    for (const { key, attributes: a, bytes, name, type } of files) {
      const what: Record<string, unknown> = { state: a.state, name, type };
      if (a.kind === 'pdf') what['pdf'] = pdfDigest(bytes);
      if (a.kind === 'offline-package') {
        const entries = unzipSync(bytes);
        // The order they are written in (the manifest last), then each one's bytes.
        what['order'] = Object.keys(entries);
        what['entries'] = Object.fromEntries(
          Object.keys(entries)
            .sort()
            .map((entry) => {
              const body = entries[entry] as Uint8Array;
              if (entry.endsWith('.pdf')) return [entry, pdfEntry(body)];
              if (entry !== 'manifest.json') return [entry, sha(body)];
              const manifest = JSON.parse(new TextDecoder().decode(body)) as {
                release: Record<string, unknown>;
                files: { path: string; size: number | null; sha256: string }[];
              };
              expect(manifest.release).toMatchObject({
                id: release.id,
                commit: release.attributes.commit,
                publishedAt: release.attributes.publishedAt,
              });
              manifest.release['id'] = '<release>';
              manifest.release['commit'] = '<commit>';
              manifest.release['publishedAt'] = '<published-at>';
              for (const f of manifest.files)
                if (f.path.endsWith('.pdf')) {
                  const held = pdfOutput.get(f.sha256);
                  expect(held, f.path).toBeDefined();
                  f.sha256 = held as string;
                  f.size = null;
                }
              return [entry, manifest];
            }),
        );
      }
      pinned[key] = what;
    }
    // The release's archive: its PDFs in one ZIP.
    const archive = await download(`/releases/${release.id}/outputs/archive`);
    const archived = unzipSync(archive.bytes);
    pinned['archive'] = {
      name: archive.name,
      type: archive.type,
      order: Object.keys(archived),
      entries: Object.fromEntries(
        Object.keys(archived)
          .sort()
          .map((entry) => [entry, pdfEntry(archived[entry] as Uint8Array)]),
      ),
    };
    const sorted = Object.fromEntries(
      Object.entries(pinned).sort(([x], [y]) => x.localeCompare(y)),
    );
    await expect(`${JSON.stringify(sorted, null, 2)}\n`).toMatchFileSnapshot(
      './__snapshots__/release-output-files.json',
    );
  });
});
