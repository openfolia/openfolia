import {
  addSampleNoticeLeaflet,
  addSampleSafetyLeaflet,
  SAMPLE_NOTICE_LEAFLET_ID,
} from '@openfolia/content-repo/testing';
import { ReleaseOutputPageDocument } from '../src/releases/api/release-output.resources.js';
import { ReleaseDocument } from '../src/releases/api/release.resources.js';
import { actorWith, READER } from './fakes/actors.js';
import { createTestApp, type TestApp } from './test-app.js';

/**
 * #670: a derived manual gathering the operating manual's safety notices
 * (`derived-notices.e2e.spec.ts`) is refused as a DITA package.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const dir = () => process.env['CCMS_CONTENT_DIR'] as string;

const publisher = {
  ...actorWith(['content.read', 'release.publish']),
  id: 'notices-publisher',
};

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
  await addSampleSafetyLeaflet(dir());
  await addSampleNoticeLeaflet(dir());
});
afterAll(() => t?.close());
afterEach(() => t?.actAs(undefined));

describe('a derived manual gathering safety notices as a DITA package (#670)', () => {
  it('refuses a DITA package', async () => {
    t.actAs(publisher);
    const created = await t.post('/releases').send(
      JSON.stringify({
        data: {
          type: 'Release',
          attributes: { product: 'north', revision: '1.0' },
        },
      }),
    );
    expect(created.status).toBe(201);
    const release = ReleaseDocument.parse(created.body).data;
    await t.runJobs();
    t.actAs(READER);
    const outputs = ReleaseOutputPageDocument.parse(
      (await t.get(`/releases/${release.id}/outputs?page[size]=100`)).body,
    ).data.filter((o) => o.attributes.manual === SAMPLE_NOTICE_LEAFLET_ID);
    const output = outputs[0]!;
    const dita = await t.get(
      `/releases/${release.id}/dita-packages/${output.id}`,
    );
    expect(dita.status).toBe(422);
    expect(dita.body.errors?.[0]?.code).toBe('dita-notices-unsupported');
  });
});
