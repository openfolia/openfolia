import { execFileSync } from 'node:child_process';
import { GitWriter } from '@openfolia/content-repo';
import type { TestApp } from './test-app.js';

/**
 * What the specs of `GET /config`'s `meta` (#999) share: the configuration at a new commit, `meta`
 * as served, and the language directions' check.
 */
const dir = () => process.env['CCMS_CONTENT_DIR'] as string;
export const git = (...args: string[]) =>
  execFileSync('git', ['-C', dir(), ...args], { encoding: 'utf8' }).trim();

/** `data` of `GET /config` at a commit on main whose `openfolia.yaml` is `config`. */
export const configAt = async (t: TestApp, config: string) => {
  const { commit } = await new GitWriter(dir()).commit({
    branch: 'main',
    parent: git('rev-parse', 'refs/heads/main'),
    changes: [{ path: 'openfolia.yaml', content: config }],
    message: 'Change the configuration',
    author: { name: 'Someone', email: 'someone@example.com' },
  });
  const res = await t.get(`/config?ref=${commit}`);
  expect(res.status).toBe(200);
  return res.body.data as Record<string, unknown>;
};

/** `meta` exactly as served: the same members, values and key order. */
export const expectMeta = (
  data: Record<string, unknown>,
  expected: unknown,
) => {
  expect(data['meta']).toStrictEqual(expected);
  expect(JSON.stringify(data['meta'])).toBe(JSON.stringify(expected));
};

/** The sample's configuration with a direction for `fa`, a language it does not configure. */
export const withDirection = (sample: string) => {
  const targets = '  targets: [de, fr]\n';
  expect(sample).toContain(targets);
  return sample.replace(targets, `${targets}  direction:\n    fa: rtl\n`);
};

export const DIRECTION_ISSUES = [
  {
    code: 'unknown-direction-language',
    path: 'languages.direction.fa',
    message:
      'Language "fa" has a direction but is not configured (neither the source nor a target): it is ignored, and left out when the configuration is next saved.',
  },
];
