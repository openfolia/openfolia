import { createTestApp, type TestApp } from './test-app.js';
import {
  configAt,
  DIRECTION_ISSUES,
  expectMeta,
  git,
  withDirection,
} from './config-meta.js';

/**
 * `GET /config`'s `meta` (#999) without a mapping: none for the sample, and the language
 * directions' check alone. With a mapping: `project-config-meta.e2e.spec.ts`.
 */
let t: TestApp;
let sample: string;
/** The sample's own commit, before any test here commits a configuration. */
let sampleCommit: string;
beforeAll(async () => {
  t = await createTestApp();
  sample = git('show', 'main:openfolia.yaml');
  sampleCommit = git('rev-parse', 'refs/heads/main');
});
afterAll(() => t?.close());

describe('GET /config meta (#999)', () => {
  it('has no meta without a mapping or a direction issue', async () => {
    const res = await t.get(`/config?ref=${sampleCommit}`);
    expect(res.status).toBe(200);
    expect(Object.hasOwn(res.body.data, 'meta')).toBe(false);
  });

  it('serves the directions’ issues', async () => {
    expectMeta(await configAt(t, withDirection(sample)), {
      directionIssues: DIRECTION_ISSUES,
    });
  });
});
