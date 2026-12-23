// `pnpm merge:pr`: the checks and steps (scripts/merge-pr-plan.mjs) and the flow
// (scripts/merge-pr-flow.mjs) end to end against an injected gh and git, so no network and no
// repository: every call is recorded, and a scripted answer stands in for each.
import { describe, expect, it } from 'vitest';

import { acceptDialog, mergePr } from '@/scripts/merge-pr-flow.mjs';
import {
  checkoutProblem,
  mergeSteps,
  mergeSubject,
  parseMergeArgs,
  prProblem,
  stepLine,
} from '@/scripts/merge-pr-plan.mjs';
import {
  checkedShaFrom,
  leftoverWorktrees,
  othersNote,
  sharedFiles,
} from '@/scripts/merge-pr-report.mjs';

const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
const CHECKED = '1234567890abcdef1234567890abcdef12345678';
const ROOT = '/repo';
const SLOT = {
  name: 'agent-a',
  branch: 'agent/agent-a',
  worktree: '/repo/.claude/worktrees/agent-a',
};
const PR = {
  number: 12,
  title: 'projects, the reference entity (#5)',
  state: 'OPEN',
  isDraft: false,
  mergeable: 'MERGEABLE',
  headRefOid: HEAD,
  headRefName: 'agent/agent-a',
  baseRefName: 'main',
  isCrossRepository: false,
  closingIssuesReferences: [{ number: 5 }],
  body: `Closes #5\n\n## What ran\n\n- pnpm check on ${CHECKED.slice(0, 12)}: green.`,
  comments: [] as {
    author: { login: string };
    body: string;
    url?: string;
    createdAt?: string;
  }[],
  reviews: [] as {
    id?: string;
    author: { login: string };
    body: string;
    state: string;
    submittedAt?: string;
  }[],
  url: 'https://github.com/acme/app/pull/12',
  // The PR's author: gh's own login, the agents' shared one.
  author: { login: 'octo' },
};

interface Fake {
  pr?: Partial<typeof PR>;
  slots?: (typeof SLOT)[];
  /** git calls (joined, with the dir) that fail. */
  gitFails?: RegExp[];
  /** `status --porcelain` per dir. */
  porcelain?: Record<string, string>;
  slotHead?: string;
  mainBranch?: string;
  /** The repository's default branch (origin/HEAD). */
  defaultBranch?: string;
  env?: Record<string, string>;
  /** run calls (cmd + args joined) that fail. */
  runFails?: RegExp;
  /** The PR's review threads (GraphQL). */
  threads?: { isResolved: boolean; path: string }[];
  /** The review threads over several GraphQL pages. */
  threadPages?: { isResolved: boolean; path: string }[][];
  /** `git worktree list --porcelain`. */
  worktrees?: string;
  /** GitHub no longer has the branch (`ls-remote --exit-code` exits 2). */
  branchGone?: boolean;
  /** What `gh pr view` gives from its second read on (a comment posted meanwhile). */
  laterPr?: Partial<typeof PR>;
  /** gh's own login (GraphQL `viewer`). */
  viewer?: string;
  /** The head's `ci` check runs, the one the fake requires (default: one, green). */
  checkRuns?: object[];
  /** GitHub's `total_count` (default: as many as listed; null leaves it out). */
  checkRunsTotal?: number | null;
  /** The PR's files (`diff --name-only` against its base). */
  files?: string[];
  /** origin/<base>'s kit.config.json (null: the base has none). */
  baseConfig?: string | null;
  /** Commits git knows by full SHA: the files they change themselves (`diff-tree -c`). */
  commits?: Record<string, { files: string[] }>;
  /** The head's first-parent line back to origin/<base> (`rev-list`), head first. */
  line?: string[];
  /** The first-parent line of each head (`rev-list <head>`), in place of `line`. */
  lines?: Record<string, string[]>;
  /** `gh pr comment` fails. */
  commentFails?: boolean;
  /** The person's answer in the --accept dialog (null: none shown; default: "Accept"). */
  confirm?: string | null;
}

const GREEN = {
  id: 7,
  name: 'ci',
  status: 'completed',
  conclusion: 'success',
  html_url: 'https://github.com/acme/app/actions/runs/7',
  head_sha: HEAD,
  app: { slug: 'github-actions' },
};

function fakeIo(fake: Fake = {}) {
  const calls: string[] = [];
  const out: string[] = [];
  let views = 0;
  const io = {
    root: ROOT,
    // The check run kit.config.json `mergeCheckRun` would name: fixed here, whatever the file says.
    mergeCheckRun: 'ci' as string | null,
    env: fake.env ?? { GH_PROJECT_OWNER: 'acme', GH_PROJECT_NUMBER: '3' },
    gh(args: string[]) {
      calls.push(`gh ${args.join(' ')}`);
      if (args[0] === 'pr' && args[1] === 'view') {
        views++;
        const later = views > 1 ? fake.laterPr : {};
        return JSON.stringify({ ...PR, ...fake.pr, ...later });
      }
      if (args[0] === 'api' && args[1] === 'graphql') {
        // One page per entry of threadPages (cursor `p<i>`), else one page of `threads`.
        const pages = fake.threadPages ?? [fake.threads ?? []];
        const after = args
          .find((arg) => arg.startsWith('after='))
          ?.slice('after='.length);
        const at = after ? Number(after.slice(1)) + 1 : 0;
        const hasNextPage = at < pages.length - 1;
        return JSON.stringify({
          data: {
            ...(fake.viewer ? { viewer: { login: fake.viewer } } : {}),
            repository: {
              pullRequest: {
                reviewThreads: {
                  nodes: pages[at],
                  pageInfo: {
                    hasNextPage,
                    endCursor: hasNextPage ? `p${at}` : null,
                  },
                },
              },
            },
          },
        });
      }
      if (
        args[0] === 'api' &&
        args[1] ===
          `repos/{owner}/{repo}/commits/${(fake.pr?.headRefOid as string | undefined) ?? HEAD}/check-runs?check_name=ci&filter=latest&per_page=100`
      ) {
        const checkRuns = fake.checkRuns ?? [GREEN];
        return JSON.stringify({
          total_count:
            fake.checkRunsTotal === undefined
              ? checkRuns.length
              : fake.checkRunsTotal,
          check_runs: checkRuns,
        });
      }
      if (args[0] === 'pr' && args[1] === 'comment') {
        if (fake.commentFails) throw new Error('HTTP 502');
        return '';
      }
      throw new Error(`unexpected gh ${args.join(' ')}`);
    },
    git(args: string[], cwd = ROOT) {
      const call = `${cwd}: git ${args.join(' ')}`;
      calls.push(call);
      if ((fake.gitFails ?? []).some((re) => re.test(call))) {
        return { ok: false, status: 128, stdout: '' };
      }
      if (args[0] === 'ls-remote' && fake.branchGone)
        return { ok: false, status: 2, stdout: '' };
      if (args[0] === 'ls-tree')
        return {
          ok: true,
          stdout: fake.baseConfig == null ? '' : 'kit.config.json',
        };
      if (args[0] === 'cat-file' && args[1] === 'blob')
        return { ok: true, stdout: fake.baseConfig ?? '' };
      if (args[0] === 'status')
        return { ok: true, stdout: fake.porcelain?.[cwd] ?? '' };
      const commit = (sha: string) =>
        Object.keys(fake.commits ?? {}).find((full) => full.startsWith(sha));
      const asked = (args.at(-1) ?? '').replace(/\^\{commit\}$/, '');
      if (
        fake.commits &&
        args[0] === 'rev-parse' &&
        asked !== args.at(-1) &&
        !CHECKED.startsWith(asked)
      ) {
        const full = commit(asked);
        return full ? { ok: true, stdout: full } : { ok: false, stdout: '' };
      }
      if (fake.commits && args[0] === 'rev-list')
        return {
          ok: true,
          stdout: (fake.lines
            ? (fake.lines[args[2]] ?? [])
            : (fake.line ?? [])
          ).join('\n'),
        };
      if (fake.commits && args[0] === 'diff-tree')
        return {
          ok: true,
          stdout: (fake.commits[args.at(-1) ?? '']?.files ?? [])
            .map((f) => `${f}\0`)
            .join(''),
        };
      if (args[0] === 'rev-parse')
        return { ok: true, stdout: fake.slotHead ?? HEAD };
      if (
        args[0] === 'symbolic-ref' &&
        args.includes('refs/remotes/origin/HEAD')
      ) {
        return { ok: true, stdout: `origin/${fake.defaultBranch ?? 'main'}` };
      }
      if (args[0] === 'symbolic-ref')
        return { ok: true, stdout: fake.mainBranch ?? 'main' };
      if (args[0] === 'diff' && args[2] === CHECKED.slice(0, 12)) {
        return { ok: true, stdout: 'lib/a.ts\ndocs/en.md' };
      }
      if (args[0] === 'diff' && args[1] === '--name-only') {
        // `-z`: NUL after each path, none quoted.
        const files = fake.files ?? [
          'lib/a.ts',
          'docs/en.md',
          'app/CLAUDE.md',
          'pnpm-lock.yaml',
        ];
        return { ok: true, stdout: files.map((f) => `${f}\0`).join('') };
      }
      if (args[0] === 'worktree' && args[1] === 'list') {
        return {
          ok: true,
          stdout: fake.worktrees ?? `worktree ${ROOT}\nHEAD ${HEAD}\n`,
        };
      }
      return { ok: true, stdout: '' };
    },
    run(cmd: string, args: string[], { cwd }: { cwd: string | null }) {
      const call = `${cwd}: ${[cmd, ...args].join(' ')}`;
      calls.push(`RUN ${call}`);
      return fake.runFails?.test(call) ? 3 : 0;
    },
    slots: () => fake.slots ?? [SLOT],
    isOwnTemp: (dir: string) => dir.startsWith('/tmp/merge-pr-'),
    log: (line: string) => out.push(line),
    error: (line: string) => out.push(`ERR ${line}`),
    confirm: (prompt: string) => {
      calls.push(`CONFIRM ${prompt}`);
      return fake.confirm === undefined ? 'Accept' : fake.confirm;
    },
  };
  return { io, calls, out: () => out.join('\n') };
}

const OPTIONS = {
  number: 12,
  reviewed: HEAD.slice(0, 8),
  checked: null,
  dryRun: false,
};
const runs = (calls: string[]) =>
  calls.filter((call) => call.startsWith('RUN ')).map((call) => call.slice(4));

describe('merge:pr arguments', () => {
  it('needs a PR number and the reviewed head', () => {
    expect(parseMergeArgs(['12', '--reviewed', 'ABCDEF12'])).toEqual({
      number: 12,
      reviewed: 'abcdef12',
      checked: null,
      next: null,
      dryRun: false,
      noMergeCheck: null,
      accept: [],
    });
    expect(
      parseMergeArgs(['12', '--checked', '1234567', '--reviewed', 'abcdef12']),
    ).toMatchObject({
      number: 12,
      checked: '1234567',
    });
    expect(
      parseMergeArgs(['12', '--reviewed', 'abcdef12', '--checked', 'nope'])
        .error,
    ).toMatch(/--checked takes a SHA/);
    expect(
      parseMergeArgs(['#12', '--reviewed=abcdef12', '--dry-run']),
    ).toMatchObject({
      number: 12,
      dryRun: true,
    });
    expect(parseMergeArgs(['12']).error).toMatch(/--reviewed <SHA>/);
    expect(parseMergeArgs(['12', '--reviewed', 'xyz']).error).toMatch(
      /--reviewed/,
    );
    expect(parseMergeArgs(['--reviewed', 'abcdef12']).error).toMatch(/Usage/);
    expect(
      parseMergeArgs(['12', '13', '--reviewed', 'abcdef12']).error,
    ).toMatch(/Usage/);
  });

  it('takes --no-merge-check only with a reason of one line', () => {
    expect(
      parseMergeArgs([
        '12',
        '--reviewed',
        'abcdef12',
        '--no-merge-check',
        ' GitHub Actions is down ',
      ]),
    ).toMatchObject({ number: 12, noMergeCheck: 'GitHub Actions is down' });
    expect(
      parseMergeArgs(['12', '--reviewed', 'abcdef12', '--no-merge-check=a=b']),
    ).toMatchObject({ noMergeCheck: 'a=b' });
    for (const reason of [
      [],
      [''],
      ['--dry-run'],
      ['a\nb'],
      [`a${String.fromCodePoint(0x2028)}b`],
      ['a\x1bb'],
    ])
      expect(
        parseMergeArgs([
          '12',
          '--reviewed',
          'abcdef12',
          '--no-merge-check',
          ...reason,
        ]).error,
      ).toMatch(/--no-merge-check takes the reason/);
  });
});

describe('merge:pr and the required check run', () => {
  const running = { ...GREEN, id: 8, status: 'in_progress', conclusion: null };
  const failed = { ...GREEN, id: 8, conclusion: 'failure' };

  it('merges when the latest run of each suite is green', () => {
    const { io, calls } = fakeIo({ checkRuns: [GREEN, { ...GREEN, id: 9 }] });
    expect(mergePr(OPTIONS, io)).toBe(0);
    expect(runs(calls).some((c) => c.includes(': gh pr merge 12'))).toBe(true);
    expect(runs(calls).join('\n')).not.toMatch(/--body/);
  });

  it('takes no run of another app, of another commit, or of another name as the one', () => {
    for (const other of [
      { ...GREEN, app: { slug: 'some-bot' } },
      { ...GREEN, head_sha: 'f'.repeat(40) },
      { ...GREEN, name: 'ci-lite' },
      { ...GREEN, app: undefined },
    ]) {
      const { io, out } = fakeIo({ checkRuns: [other] });
      expect(mergePr(OPTIONS, io)).toBe(1);
      expect(out()).toMatch(/has no `ci` check run/);
    }
  });

  it.each([101, null])(
    'holds when GitHub lists only some of the runs (total_count %s)',
    (checkRunsTotal) => {
      const { io, out } = fakeIo({ checkRunsTotal });
      expect(mergePr(OPTIONS, io)).toBe(1);
      expect(out()).toMatch(/listed only some/);
    },
  );

  it.each([
    ['no run', [], /has no `ci` check run: its workflow did not run/],
    ['a running one', [GREEN, running], /is in_progress .*wait for it/],
    ['a failed one', [GREEN, failed], /ended failure .*back to its agent/],
    [
      'a cancelled one',
      [GREEN, { ...failed, conclusion: 'cancelled' }],
      /was cancelled .*re-run it/,
    ],
  ])(
    'holds the merge with %s, naming the way past it',
    (_, checkRuns, message) => {
      const { io, calls, out } = fakeIo({ checkRuns });
      expect(mergePr(OPTIONS, io)).toBe(1);
      expect(out()).toMatch(message);
      expect(out()).toMatch(/--no-merge-check "<reason>"/);
      expect(runs(calls)).toEqual([]);
    },
  );

  it('merges past it with --no-merge-check, the reason in the merge commit', () => {
    const { io, calls } = fakeIo({ checkRuns: [] });
    const options = { ...OPTIONS, noMergeCheck: 'Actions outage' };
    expect(mergePr(options, io)).toBe(0);
    const merge = runs(calls).find((c) => c.includes(': gh pr merge 12'));
    expect(merge).toContain(
      '--body Merged without the required check run (--no-merge-check): Actions outage',
    );
    expect(calls.some((c) => c.includes('check-runs'))).toBe(false);
  });

  it('asks for no check run where kit.config.json names none', () => {
    const { io, calls } = fakeIo({
      checkRuns: [],
      files: ['.github/workflows/ci.yml'],
    });
    const options = { ...OPTIONS, noMergeCheck: 'nothing to skip' };
    expect(mergePr(options, { ...io, mergeCheckRun: null })).toBe(0);
    expect(calls.some((c) => c.includes('check-runs'))).toBe(false);
    expect(runs(calls).join('\n')).not.toMatch(/--body/);
  });

  it.each([
    ['.github/workflows/ci.yml'],
    ['.github/workflows/é.yml'],
    ['.github/actions/setup/action.yml'],
    ['kit.config.json'],
  ])('holds a green PR that changes %s: its check run is its own', (file) => {
    const { io, calls, out } = fakeIo({ files: ['lib/a.ts', file] });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(
      new RegExp(`changes ${file.replace(/\./g, '\\.')}: .*cannot vouch`),
    );
    expect(out()).toMatch(/--no-merge-check "<reason>"/);
    expect(runs(calls)).toEqual([]);
    // Reviewed, it merges past the hold, the reason in the merge commit.
    const reviewed = { ...OPTIONS, noMergeCheck: 'workflow change reviewed' };
    expect(mergePr(reviewed, fakeIo({ files: [file] }).io)).toBe(0);
  });

  it('holds when the PR files cannot be listed', () => {
    const { io, out } = fakeIo({
      gitFails: [/git diff --name-only --no-renames -z origin\//],
    });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(/git diff of PR #12's files failed/);
  });
});

describe('checkoutProblem: merge:pr runs only the main checkout’s own code', () => {
  const main = {
    gitDir: '/repo/.git',
    commonDir: '/repo/.git',
    root: '/repo',
    codeRoot: '/repo',
  };

  it('runs in the main checkout, with its own scripts', () => {
    expect(checkoutProblem(main)).toBeNull();
  });

  it("refuses a worktree (a slot), whose copy of it is its PR's", () => {
    expect(
      checkoutProblem({
        ...main,
        gitDir: '/repo/.git/worktrees/agent-a',
        codeRoot: '/repo/.claude/worktrees/agent-a',
      }),
    ).toMatch(/only in the main checkout \(\/repo\), never in a worktree/);
  });

  it("refuses another checkout's scripts run from the main checkout", () => {
    expect(
      checkoutProblem({ ...main, codeRoot: '/repo/.claude/worktrees/agent-a' }),
    ).toMatch(/only its main checkout's own scripts/);
  });
});

describe('merge:pr reads the required check run from the base', () => {
  // The real lookup: no `mergeCheckRun` on io, so origin/main's kit.config.json decides.
  const fromBase = (fake: Fake) => {
    const made = fakeIo(fake);
    const io: Partial<typeof made.io> = { ...made.io };
    delete io.mergeCheckRun;
    return { ...made, io: io as typeof made.io };
  };

  it("holds by the base's config, whatever the checkout running it says", () => {
    const { io, calls, out } = fromBase({
      baseConfig: '{"mergeCheckRun":"ci"}',
      files: ['kit.config.json'],
    });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(/changes kit\.config\.json: .*cannot vouch/);
    expect(calls).toContain(
      `${ROOT}: git cat-file blob origin/main:kit.config.json`,
    );
  });

  it('asks for no check run when the base has no kit.config.json', () => {
    const { io, calls } = fromBase({
      baseConfig: null,
      files: ['kit.config.json'],
    });
    expect(mergePr(OPTIONS, io)).toBe(0);
    expect(calls.some((c) => c.includes('check-runs'))).toBe(false);
  });

  it("holds when the base's kit.config.json is not valid", () => {
    const { io, out } = fromBase({ baseConfig: '{"mergeCheckRun":""}' });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(/origin\/main's kit\.config\.json: .*mergeCheckRun/);
  });
});

describe('prProblem', () => {
  it.each([
    [{ state: 'MERGED' }, /merged, not open/],
    [{ isDraft: true }, /draft/],
    [{ mergeable: 'CONFLICTING' }, /conflicts with main/],
    [{ mergeable: 'UNKNOWN' }, /run this again/],
    [{ headRefOid: 'ffff' + HEAD.slice(4) }, /not the reviewed/],
  ])('refuses %o', (change, message) => {
    expect(prProblem({ ...PR, ...change }, HEAD.slice(0, 8))).toMatch(message);
  });

  it('passes an open, mergeable PR whose head is the reviewed one', () => {
    expect(prProblem(PR, HEAD.slice(0, 8))).toBeNull();
    expect(mergeSubject(PR)).toBe(
      'Merge pull request #12: projects, the reference entity (#5)',
    );
  });
});

describe('mergePr', () => {
  it('merges the reviewed head, then branch, board, slot and sync', () => {
    const { io, calls, out } = fakeIo();
    expect(mergePr(OPTIONS, io)).toBe(0);
    expect(runs(calls)).toEqual([
      `${ROOT}: gh pr merge 12 --merge --match-head-commit ${HEAD} --subject Merge pull request #12: projects, the reference entity (#5)`,
      `${ROOT}: git push origin --delete agent/agent-a`,
      `${ROOT}: bash scripts/set-project-status.sh Done 5`,
      `${ROOT}: node scripts/agent-slot.mjs remove agent-a`,
      `${ROOT}: node scripts/sync-main.mjs --base main`,
    ]);
    // Checked before anything ran: the head contains the fetched base.
    expect(calls).toContain(
      `${ROOT}: git merge-base --is-ancestor origin/main ${HEAD}`,
    );
    expect(out()).toMatch(/PR #12 merged/);
    expect(out()).toMatch(/every other open PR/);
  });

  it('merges a branch without a slot, and removes no slot', () => {
    const { io, calls } = fakeIo({ slots: [] });
    expect(mergePr(OPTIONS, io)).toBe(0);
    expect(runs(calls).some((call) => call.includes('gh pr merge 12'))).toBe(
      true,
    );
    expect(calls.some((call) => call.includes('worktree add'))).toBe(false);
    expect(
      runs(calls).some((call) => call.includes('agent-slot.mjs remove')),
    ).toBe(false);
  });

  it('stops before changing anything when the head lacks the latest base, naming the slot', () => {
    const { io, calls, out } = fakeIo({
      gitFails: [/merge-base --is-ancestor/],
    });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(/doesn't contain the latest origin\/main/);
    expect(out()).toMatch(
      /slot "agent-a".*pnpm install and pnpm check on that head/,
    );
    expect(out()).toMatch(/Nothing was changed/);
    expect(runs(calls)).toEqual([]);
  });

  it('stops when the slot is ahead of or behind the PR head', () => {
    const { io, calls, out } = fakeIo({ slotHead: 'f'.repeat(40) });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(/is at f+, not the PR head/);
    expect(runs(calls)).toEqual([]);
  });

  it('stops at local changes in the slot, and never forces the removal', () => {
    const { io, calls, out } = fakeIo({
      porcelain: { [SLOT.worktree]: ' M pnpm-lock.yaml\n' },
    });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(
      /slot "agent-a" \(.*\) has local changes \(pnpm-lock\.yaml\)/,
    );
    expect(runs(calls)).toEqual([]);
    expect(calls.join('\n')).not.toMatch(/--force/);
  });

  it('merges with local changes in the main checkout, and leaves sync:main as a note', () => {
    const { io, calls, out } = fakeIo({
      porcelain: { [ROOT]: '?? notes.txt\n' },
    });
    expect(mergePr(OPTIONS, io)).toBe(0);
    expect(runs(calls).some((call) => call.includes('gh pr merge'))).toBe(true);
    expect(runs(calls).some((call) => call.includes('sync-main.mjs'))).toBe(
      false,
    );
    expect(out()).toMatch(
      /main checkout[\s\S]*notes\.txt[\s\S]*Then run pnpm sync:main/,
    );
  });

  it.each([
    ['sprint-3', 'main'],
    ['main', 'main'],
    ['trunk', 'trunk'],
  ])(
    'never deletes a base or default head branch: %s (default %s)',
    (head, defaultBranch) => {
      const { io, calls, out } = fakeIo({
        pr: { headRefName: head },
        defaultBranch,
        slots: [],
      });
      expect(mergePr(OPTIONS, io)).toBe(0);
      expect(runs(calls).some((call) => call.includes('--delete'))).toBe(false);
      expect(out()).toMatch(
        new RegExp(`${head} is a base branch.*left on GitHub`),
      );
    },
  );

  it('stops at a refused PR', () => {
    const { io, calls, out } = fakeIo({ pr: { mergeable: 'CONFLICTING' } });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(/conflicts/);
    expect(runs(calls)).toEqual([]);
  });

  it('a failed merge stops before the branch, the board and the slot', () => {
    const { io, calls, out } = fakeIo({ runFails: /gh pr merge/ });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(/Nothing was merged/);
    expect(runs(calls)).toHaveLength(1);
  });

  it('after the merge, a failed step says the PR is merged and lists what is left', () => {
    const { io, calls, out } = fakeIo({ runFails: /set-project-status/ });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(/PR #12 IS merged/);
    expect(out()).toMatch(
      /set-project-status\.sh Done 5[\s\S]*agent-slot\.mjs remove agent-a/,
    );
    expect(
      runs(calls).some((call) => call.includes('agent-slot.mjs remove')),
    ).toBe(false);
  });

  it('--dry-run checks, then prints the steps without running one', () => {
    const { io, calls, out } = fakeIo();
    expect(mergePr({ ...OPTIONS, dryRun: true }, io)).toBe(0);
    expect(runs(calls)).toEqual([]);
    expect(out()).toMatch(/none ran/);
    expect(out()).toMatch(/gh pr merge 12 --merge --match-head-commit/);
  });

  it('--next prepares only after the whole merge, and a dry run only names it', () => {
    const { io, calls, out } = fakeIo();
    io.gh = ((original) => (args: string[]) =>
      args[1] === 'list'
        ? (calls.push(`gh ${args.join(' ')}`), '[]')
        : original(args))(io.gh);
    expect(mergePr({ ...OPTIONS, next: 'auto' }, io)).toBe(0);
    const list = calls.findIndex((call) => call.startsWith('gh pr list'));
    const sync = calls.findIndex((call) => call.includes('sync-main.mjs'));
    expect(sync).toBeGreaterThan(-1);
    expect(list).toBeGreaterThan(sync);
    expect(calls[list]).toMatch(/--state open --base main/);
    expect(out()).toMatch(/no other open PR on main has a slot here/);

    const dry = fakeIo();
    expect(mergePr({ ...OPTIONS, next: 14, dryRun: true }, dry.io)).toBe(0);
    expect(dry.out()).toMatch(
      /Then --next 14: merge origin\/main into that PR's idle slot/,
    );
    expect(runs(dry.calls)).toEqual([]);
  });

  it('skips what it cannot do and says so: no board env, no issue', () => {
    const { io, calls, out } = fakeIo({ env: {} });
    expect(mergePr(OPTIONS, io)).toBe(0);
    expect(out()).toMatch(/GH_PROJECT_OWNER.*#5 to Done yourself/);
    expect(runs(calls).some((call) => /set-project-status/.test(call))).toBe(
      false,
    );
  });

  it('holds a PR whose base is no base branch, before switching or reading anything of it', () => {
    const { io, calls, out } = fakeIo({
      pr: { baseRefName: 'agent/other' },
      mainBranch: 'agent/other',
    });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(/base agent\/other is not a base branch/);
    expect(out()).not.toMatch(/git switch/);
    expect(calls.some((c) => c.includes('git fetch'))).toBe(false);
  });

  it('holds on a detached main checkout', () => {
    const { io, out } = fakeIo({
      gitFails: [/symbolic-ref --quiet --short HEAD/],
    });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(/main checkout is on no branch/);
  });

  it("holds while the main checkout is on another branch than the PR's base: it would run that branch's code", () => {
    const { io, calls, out } = fakeIo({ mainBranch: 'agent/agent-a' });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(
      /main checkout is on agent\/agent-a, not PR #12's base main: .*git switch main/,
    );
    expect(runs(calls)).toEqual([]);
    expect(calls.some((c) => c.includes('git fetch'))).toBe(false);
  });

  it('leaves a fork’s branch and an already deleted one alone', () => {
    const fork = fakeIo({ pr: { isCrossRepository: true } });
    mergePr(OPTIONS, fork.io);
    expect(runs(fork.calls).some((call) => call.includes('--delete'))).toBe(
      false,
    );
    const gone = fakeIo({ branchGone: true });
    expect(mergePr(OPTIONS, gone.io)).toBe(0);
    expect(runs(gone.calls).some((call) => call.includes('--delete'))).toBe(
      false,
    );
    expect(gone.out()).toMatch(/agent\/agent-a is already gone on GitHub/);
    // Still the board, the slot and sync:main after it.
    expect(
      runs(gone.calls).some((call) => call.includes('sync-main.mjs')),
    ).toBe(true);
  });

  it('asks GitHub for the branch only after the merge (auto-delete removes it during it)', () => {
    const { io, calls } = fakeIo();
    expect(mergePr(OPTIONS, io)).toBe(0);
    const merge = calls.findIndex((call) => call.includes('gh pr merge'));
    const lsRemote = calls.findIndex((call) => call.includes('ls-remote'));
    expect(merge).toBeGreaterThan(-1);
    expect(lsRemote).toBeGreaterThan(merge);
  });

  it('asks for the exact branch ref, not a suffix match', () => {
    const { io, calls } = fakeIo();
    mergePr(OPTIONS, io);
    const lsRemote = calls.find((call) => call.includes('ls-remote')) ?? '';
    expect(lsRemote).toMatch(
      /ls-remote --exit-code origin refs\/heads\/agent\/agent-a$/,
    );
    expect(lsRemote).not.toMatch(/--heads/);
  });

  it('a failed branch delete warns and goes on: board, slot and sync:main still run', () => {
    const { io, calls, out } = fakeIo({
      gitFails: [/ls-remote/],
      runFails: /push origin --delete/,
    });
    expect(mergePr(OPTIONS, io)).toBe(0);
    expect(runs(calls).some((call) => call.includes('--delete'))).toBe(true);
    expect(
      runs(calls).some((call) => call.includes('set-project-status')),
    ).toBe(true);
    expect(
      runs(calls).some((call) => call.includes('agent-slot.mjs remove')),
    ).toBe(true);
    expect(runs(calls).some((call) => call.includes('sync-main.mjs'))).toBe(
      true,
    );
    expect(out()).toMatch(/failed \(exit 3\); going on without it/);
    expect(out()).toMatch(
      /still to do: delete agent\/agent-a[\s\S]*git push origin --delete/,
    );
  });

  it('a later failure after a failed branch delete lists both as still to do', () => {
    const { io, out } = fakeIo({
      gitFails: [/ls-remote/],
      runFails: /push origin --delete|set-project-status/,
    });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(/PR #12 IS merged/);
    expect(out()).toMatch(
      /Still to do[\s\S]*git push origin --delete[\s\S]*agent-slot\.mjs remove/,
    );
  });
});

describe('merge:pr around the merge', () => {
  it('holds on an unresolved review thread or an unanswered bot security comment', () => {
    const thread = fakeIo({
      threads: [{ isResolved: false, path: 'lib/x.ts' }],
    });
    expect(mergePr(OPTIONS, thread.io)).toBe(1);
    expect(thread.out()).toMatch(
      /open review findings[\s\S]*lib\/x\.ts[\s\S]*branch owner answers/,
    );
    expect(runs(thread.calls)).toEqual([]);

    const url = `${PR.url}#issuecomment-101`;
    const finding = {
      author: { login: 'security-review[bot]' },
      body: 'Security: SSRF in x',
      url,
    };
    const bot = fakeIo({ pr: { comments: [finding] } });
    expect(mergePr(OPTIONS, bot.io)).toBe(1);
    expect(bot.out()).toMatch(/unanswered comment by security-review\[bot\]/);

    const reply = {
      author: { login: 'octo' },
      body: `${url}: doesn't apply, the URL is fixed.`,
    };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { comments: [finding, reply] } }).io),
    ).toBe(0);
    expect(
      mergePr(
        OPTIONS,
        fakeIo({ threads: [{ isResolved: true, path: 'x' }] }).io,
      ),
    ).toBe(0);
    const allClear = {
      author: { login: 'security-review[bot]' },
      body: 'Security: no findings.',
    };
    expect(mergePr(OPTIONS, fakeIo({ pr: { comments: [allClear] } }).io)).toBe(
      0,
    );
  });

  it('holds a security comment whoever wrote it: an App login without [bot], a person', () => {
    const url = `${PR.url}#issuecomment-201`;
    // gh's GraphQL gives a GitHub App's login bare.
    const app = {
      author: { login: 'claude' },
      body: '**Security**: SSRF in lib/x.ts',
      url,
    };
    const held = fakeIo({ pr: { comments: [app] } });
    expect(mergePr(OPTIONS, held.io)).toBe(1);
    expect(held.out()).toMatch(/unanswered comment by claude/);
    expect(runs(held.calls)).toEqual([]);
    const answer = {
      author: { login: 'octo' },
      body: `${url}: doesn't apply, fixed URL.`,
    };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { comments: [app, answer] } }).io),
    ).toBe(0);

    const human = {
      author: { login: 'octo' },
      body: 'Possible injection in the search query.',
      url,
      viewerDidAuthor: true,
    };
    const own = fakeIo({ pr: { comments: [human] } });
    expect(mergePr(OPTIONS, own.io)).toBe(1);
    expect(own.out()).toMatch(/by octo .*\(yours: /);
    const reply = {
      author: { login: 'reviewer' },
      body: `${url} fixed in abc1234.`,
    };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { comments: [human, reply] } }).io),
    ).toBe(0);

    const allClear = {
      author: { login: 'coderabbitai' },
      body: 'No security findings.',
    };
    expect(mergePr(OPTIONS, fakeIo({ pr: { comments: [allClear] } }).io)).toBe(
      0,
    );
    // A reply linking a comment that wasn't a finding is a finding of its own.
    const note = { author: { login: 'octo' }, body: 'Ready for review.', url };
    const later = {
      author: { login: 'claude' },
      body: `Re ${url}: XSS in lib/y.ts`,
    };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { comments: [note, later] } }).io),
    ).toBe(1);
  });

  it.each([
    "Missing RLS policy on invoices lets any authenticated user read every tenant's rows",
    'Auth bypass: the admin route skips private.is_admin',
    'IDOR in /api/files/[id]: no owner check',
    'The service_role key reaches the client bundle',
    'Privilege escalation through the role column',
    'Leaks the token in the log',
  ])('holds a finding worded around access, not "security": %j', (body) => {
    const url = `${PR.url}#issuecomment-301`;
    const finding = { author: { login: 'claude' }, body, url };
    expect(mergePr(OPTIONS, fakeIo({ pr: { comments: [finding] } }).io)).toBe(
      1,
    );
  });

  it('matches the finding words as words: "Ready for review", "policyholder" are none', () => {
    const notes = [
      { author: { login: 'octo' }, body: 'Ready for review, rebased.' },
      { author: { login: 'octo' }, body: 'Renamed the policyholder column.' },
    ];
    expect(mergePr(OPTIONS, fakeIo({ pr: { comments: notes } }).io)).toBe(0);
  });

  it('anchors the linked URL: #issuecomment-123 is not answered by a link to -1234', () => {
    const url = `${PR.url}#issuecomment-123`;
    const finding = {
      author: { login: 'claude' },
      body: 'Security: SSRF in x',
      url,
    };
    const other = { author: { login: 'octo' }, body: `${url}4 is fixed.` };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { comments: [finding, other] } }).io),
    ).toBe(1);
    const exact = {
      author: { login: 'octo' },
      body: `${url} fixed in abc1234`,
    };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { comments: [finding, exact] } }).io),
    ).toBe(0);
    const end = { author: { login: 'octo' }, body: `False positive: ${url}` };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { comments: [finding, end] } }).io),
    ).toBe(0);
  });

  it('reads a comment that quotes the finding as no answer', () => {
    const url = `${PR.url}#issuecomment-123`;
    const finding = {
      author: { login: 'claude' },
      body: 'Security: SSRF in lib/x.ts',
      url,
    };
    const quoted = {
      author: { login: 'octo' },
      body: `> Security: SSRF in lib/x.ts\n\n${url} fixed.`,
    };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { comments: [finding, quoted] } }).io),
    ).toBe(1);
    // The URL only inside a quote links nothing.
    const inQuote = { author: { login: 'octo' }, body: `> ${url}\nfixed` };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { comments: [finding, inQuote] } }).io),
    ).toBe(1);
  });

  it('reads the reviews: changes requested hold until the same author approves', () => {
    const requested = {
      id: 'PRR_a1',
      author: { login: 'reviewer' },
      body: 'Please rename the helper.',
      state: 'CHANGES_REQUESTED',
      submittedAt: '2026-11-10T10:00:00Z',
    };
    const held = fakeIo({ pr: { reviews: [requested] } });
    expect(mergePr(OPTIONS, held.io)).toBe(1);
    expect(held.out()).toMatch(/a review requesting changes by reviewer/);
    expect(runs(held.calls)).toEqual([]);
    const otherApproves = {
      ...requested,
      id: 'PRR_a2',
      author: { login: 'x' },
      state: 'APPROVED',
    };
    expect(
      mergePr(
        OPTIONS,
        fakeIo({ pr: { reviews: [requested, otherApproves] } }).io,
      ),
    ).toBe(1);
    const approves = {
      ...requested,
      id: 'PRR_a3',
      body: '',
      state: 'APPROVED',
    };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { reviews: [requested, approves] } }).io),
    ).toBe(0);
  });

  it('reads a review summary: a finding holds until another author names its id later', () => {
    const review = {
      id: 'PRR_kwDOAbc123',
      author: { login: 'claude' },
      body: 'Missing RLS policy on invoices.',
      state: 'COMMENTED',
      submittedAt: '2026-11-10T10:00:00Z',
    };
    const held = fakeIo({ pr: { reviews: [review] } });
    expect(mergePr(OPTIONS, held.io)).toBe(1);
    expect(held.out()).toMatch(
      /unanswered review by claude \(id PRR_kwDOAbc123\)/,
    );
    const answer = {
      author: { login: 'octo' },
      body: 'PRR_kwDOAbc123: fixed in 3f9e2a1c.',
      createdAt: '2026-11-10T11:00:00Z',
    };
    const io = (reviews: (typeof review)[], comments: (typeof answer)[] = []) =>
      fakeIo({ pr: { reviews, comments } }).io;
    expect(mergePr(OPTIONS, io([review], [answer]))).toBe(0);
    // Before the review, without a time, by its own author, or naming a longer id: no answer.
    const before = { ...answer, createdAt: '2026-11-10T09:00:00Z' };
    const noTime = { ...answer, createdAt: undefined as unknown as string };
    const own = { ...answer, author: { login: 'claude' } };
    const longer = { ...answer, body: 'PRR_kwDOAbc1234 fixed in 3f9e2a1c' };
    for (const comment of [before, noTime, own, longer]) {
      expect(mergePr(OPTIONS, io([review], [comment]))).toBe(1);
    }
    // A review without an id can't be named: it holds.
    expect(mergePr(OPTIONS, io([{ ...review, id: '' }], [answer]))).toBe(1);
    // A later review by another author naming it answers it; one raising another doesn't.
    const later = {
      ...review,
      id: 'PRR_b',
      author: { login: 'octo' },
      body: 'PRR_kwDOAbc123: fixed in 3f9e2a1c.',
      submittedAt: '2026-11-10T12:00:00Z',
    };
    expect(mergePr(OPTIONS, io([review, later]))).toBe(0);
    const policy = {
      ...later,
      body: 'PRR_kwDOAbc123: fixed in 3f9e2a1c, but the view still leaks.',
    };
    expect(mergePr(OPTIONS, io([review, policy]))).toBe(1);
    // Submitted at the same time (or before) it answers nothing.
    expect(
      mergePr(
        OPTIONS,
        io([review, { ...later, submittedAt: review.submittedAt }]),
      ),
    ).toBe(1);
    const clean = { ...review, body: 'Looks good.', state: 'APPROVED' };
    expect(mergePr(OPTIONS, io([clean]))).toBe(0);
  });

  it('holds a finding by its shape, without a security word', () => {
    const url = `${PR.url}#issuecomment-401`;
    for (const body of [
      "Finding (high): delete_project lets any signed-in person delete another person's project; it never checks the owner.",
      'High: save_project skips the owner check.',
      'severity: medium, the export runs for any authenticated user',
      "It lets one person overwrite another person's notes.",
    ]) {
      const comment = { author: { login: 'claude' }, body, url };
      expect(
        mergePr(OPTIONS, fakeIo({ pr: { comments: [comment] } }).io),
        body,
      ).toBe(1);
    }
    const notes = [
      { author: { login: 'octo' }, body: 'High time we merged this one.' },
      {
        author: { login: 'octo' },
        body: 'Moved the owner column, tests green.',
      },
    ];
    expect(mergePr(OPTIONS, fakeIo({ pr: { comments: notes } }).io)).toBe(0);
  });

  it('reads a reply that links a finding but raises one as no answer, and reopens it', () => {
    const url = `${PR.url}#issuecomment-100`;
    const finding = {
      author: { login: 'claude' },
      body: 'Security: the RLS policy on projects leaks rows.',
      url,
    };
    const io = (
      ...comments: { author: { login: string }; body: string; url?: string }[]
    ) => fakeIo({ pr: { comments } }).io;
    const notFixed = {
      author: { login: 'octo' },
      body: `${url} is NOT fixed yet, the RLS policy still leaks via the view.`,
      url: `${url}1`,
    };
    expect(mergePr(OPTIONS, io(finding, notFixed))).toBe(1);
    const another = {
      author: { login: 'octo' },
      body: `Re ${url}: also, the share-link token is exposed in logs.`,
      url: `${PR.url}#issuecomment-200`,
    };
    const held = fakeIo({ pr: { comments: [finding, another] } });
    expect(mergePr(OPTIONS, held.io)).toBe(1);
    expect(held.out()).toMatch(/issuecomment-200/);
    // A pure reply answers; a later finding-like comment linking it opens it again.
    const fixed = {
      author: { login: 'octo' },
      body: `${url}: fixed in abc1234.`,
    };
    expect(mergePr(OPTIONS, io(finding, fixed))).toBe(0);
    const reopened = fakeIo({
      pr: { comments: [finding, fixed, { ...notFixed, url: '' }] },
    });
    expect(mergePr(OPTIONS, reopened.io)).toBe(1);
    expect(reopened.out()).toMatch(/issuecomment-100\)/);
    // A review answered, then named again by a comment saying it still holds: held.
    const review = {
      id: 'PRR_x1',
      author: { login: 'claude' },
      body: 'Missing RLS policy on invoices.',
      state: 'COMMENTED',
      submittedAt: '2026-11-10T10:00:00Z',
    };
    const answer = {
      author: { login: 'octo' },
      body: 'PRR_x1: fixed in 3f9e2a1c.',
      createdAt: '2026-11-10T11:00:00Z',
    };
    const still = {
      ...answer,
      body: 'PRR_x1 still open: not fixed.',
      createdAt: '2026-11-10T12:00:00Z',
    };
    expect(
      mergePr(
        OPTIONS,
        fakeIo({ pr: { reviews: [review], comments: [answer] } }).io,
      ),
    ).toBe(0);
    expect(
      mergePr(
        OPTIONS,
        fakeIo({ pr: { reviews: [review], comments: [answer, still] } }).io,
      ),
    ).toBe(1);
  });

  it('reads the findings again right before the merge: one posted meanwhile holds', () => {
    const url = `${PR.url}#issuecomment-501`;
    const late = {
      author: { login: 'claude' },
      body: 'Security: SSRF in lib/x.ts',
      url,
    };
    const { io, calls, out } = fakeIo({ laterPr: { comments: [late] } });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(
      /unanswered comment by claude[\s\S]*Nothing was merged/,
    );
    expect(runs(calls)).toEqual([]);
    // Nothing new by then: it merges.
    expect(mergePr(OPTIONS, fakeIo({ laterPr: {} }).io)).toBe(0);
  });

  it('reads every page of review threads: an unresolved one past the first 100 holds', () => {
    const resolved = Array.from({ length: 100 }, (_, i) => ({
      isResolved: true,
      path: `f${i}`,
    }));
    const { io, calls, out } = fakeIo({
      threadPages: [resolved, [{ isResolved: false, path: 'lib/late.ts' }]],
    });
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(/unresolved review thread on lib\/late\.ts/);
    expect(calls.some((call) => call.includes('after=p0'))).toBe(true);
    expect(runs(calls)).toEqual([]);
  });

  it('holds when unsure: a later unrelated comment, an all-clear with findings, no URL', () => {
    const url = `${PR.url}#issuecomment-101`;
    const finding = {
      author: { login: 'security-review[bot]' },
      body: 'Security: SSRF in x',
      url,
    };
    const chatter = {
      author: { login: 'octo' },
      body: 'Looks good, merging soon.',
    };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { comments: [finding, chatter] } }).io),
    ).toBe(1);
    // Its own author linking it answers nothing.
    const selfReply = {
      author: { login: 'security-review[bot]' },
      body: `${url} fixed`,
    };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { comments: [finding, selfReply] } }).io),
    ).toBe(1);
    // "no findings" inside a comment that has one is not an all-clear.
    const mixed = {
      author: { login: 'security-review[bot]' },
      body: 'Security review: no findings in lib/a.ts. Finding: SSRF in lib/b.ts.',
      url,
    };
    expect(mergePr(OPTIONS, fakeIo({ pr: { comments: [mixed] } }).io)).toBe(1);
    // A finding without a URL can't be linked: it holds.
    const bare = {
      author: { login: 'security-review[bot]' },
      body: 'Security: XSS in y',
    };
    const answer = {
      author: { login: 'octo' },
      body: 'Security: fixed in abc1234.',
    };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { comments: [bare, answer] } }).io),
    ).toBe(1);
  });

  it('holds every comment by another author until answered, unless an all-clear', () => {
    const url = `${PR.url}#issuecomment-601`;
    const io = (...comments: object[]) =>
      fakeIo({ pr: { comments } as Partial<typeof PR> }).io;
    // No finding word: held all the same, because someone else wrote it.
    const chatty = {
      author: { login: 'reviewer' },
      body: 'Please rename the helper.',
      url,
    };
    const held = fakeIo({ pr: { comments: [chatty] } });
    expect(mergePr(OPTIONS, held.io)).toBe(1);
    expect(held.out()).toMatch(/unanswered comment by reviewer \(.*601\)/);
    expect(
      mergePr(
        OPTIONS,
        io(chatty, {
          author: { login: 'octo' },
          body: `${url} fixed in abc1234.`,
        }),
      ),
    ).toBe(0);
    // Short approvals are all-clears; anything more holds.
    for (const body of [
      'LGTM',
      'LGTM, nice',
      'Looks good to me!',
      'Approved.',
      '👍',
      'ship it 🚀',
    ]) {
      expect(
        mergePr(OPTIONS, io({ author: { login: 'reviewer' }, body, url })),
        body,
      ).toBe(0);
    }
    for (const body of [
      'LGTM, but rename x',
      'LGTM. One thing: the route is open to anyone',
    ]) {
      expect(
        mergePr(OPTIONS, io({ author: { login: 'reviewer' }, body, url })),
        body,
      ).toBe(1);
    }
    // gh's own login (GraphQL viewer) writes plain notes freely; unknown, it is another's.
    const note = {
      author: { login: 'agent-login' },
      body: 'Rebased on main.',
      url,
    };
    expect(
      mergePr(
        OPTIONS,
        fakeIo({ pr: { comments: [note] }, viewer: 'agent-login' }).io,
      ),
    ).toBe(0);
    expect(mergePr(OPTIONS, fakeIo({ pr: { comments: [note] } }).io)).toBe(1);
    expect(mergePr(OPTIONS, io({ ...note, viewerDidAuthor: true }))).toBe(0);
    // Another author's review summary holds too; their later approval clears it.
    const review = {
      id: 'PRR_c1',
      author: { login: 'reviewer' },
      body: 'Please split the file.',
      state: 'COMMENTED',
      submittedAt: '2026-11-10T10:00:00Z',
    };
    expect(mergePr(OPTIONS, fakeIo({ pr: { reviews: [review] } }).io)).toBe(1);
    const approved = { ...review, id: 'PRR_c2', body: '', state: 'APPROVED' };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { reviews: [review, approved] } }).io),
    ).toBe(0);
  });

  it.each([
    '**Low**: open redirect via unchecked `next` param in /auth/callback.',
    'Path traversal: `../` in the file name reaches other folders in storage.',
    'Race: the quota is checked before the insert, so two requests both pass (TOCTOU).',
    'The upload has no rate limit, so one person can fill the bucket (DoS).',
    'The login form allows email enumeration.',
    'The CSP allows inline scripts; CORS echoes any origin.',
    'Unsafe deserialization of the cookie.',
    'The PDF renderer can escape its sandbox.',
    'Low: the error page echoes the query.',
  ])('holds the viewer’s own comment of every finding class: %j', (body) => {
    const comment = {
      author: { login: 'octo' },
      body,
      url: `${PR.url}#issuecomment-701`,
    };
    expect(mergePr(OPTIONS, fakeIo({ pr: { comments: [comment] } }).io)).toBe(
      1,
    );
  });

  it('reads a reply that names a finding of its own, or keeps it open, as no answer', () => {
    const url = `${PR.url}#issuecomment-801`;
    const finding = {
      author: { login: 'claude' },
      body: 'Security: the share token leaks.',
      url,
    };
    const io = (...comments: object[]) =>
      fakeIo({ pr: { comments } as Partial<typeof PR> }).io;
    for (const body of [
      `${url} fixed in abc1234, but the RLS policy on files now lets anon read every row.`,
      `${url} fixed in abc1234. Separately, the export endpoint leaks other tenants' rows.`,
      `${url} fixed in abc1234; any user could still read it.`,
    ]) {
      const reply = {
        author: { login: 'octo' },
        body,
        url: `${PR.url}#issuecomment-802`,
      };
      expect(mergePr(OPTIONS, io(finding, reply)), body).toBe(1);
    }
    // A chain: a pure reply, then another author's finding linking the reply holds.
    const fixed = {
      author: { login: 'octo' },
      body: `${url} fixed in abc1234`,
      url: `${url}2`,
    };
    const back = {
      author: { login: 'claude' },
      body: `${url}2 the bypass is back in the view`,
    };
    expect(mergePr(OPTIONS, io(finding, fixed))).toBe(0);
    expect(mergePr(OPTIONS, io(finding, fixed, back))).toBe(1);
    // A link's own words (a repository called secure-app) are no finding.
    const repoUrl = 'https://github.com/acme/secure-app/pull/12#issuecomment-9';
    const inRepo = { ...finding, url: repoUrl };
    const answer = {
      author: { login: 'octo' },
      body: `${repoUrl} fixed in abc1234.`,
    };
    expect(mergePr(OPTIONS, io(inRepo, answer))).toBe(0);
  });

  it("reads only a reply saying it is fixed or doesn't apply as an answer", () => {
    const url = `${PR.url}#issuecomment-811`;
    const finding = {
      author: { login: 'coderabbitai' },
      body: 'The RLS policy on notes lets any signed-in user read every row.',
      url,
    };
    const io = (...comments: object[]) =>
      fakeIo({ pr: { comments } as Partial<typeof PR> }).io;
    const reply = (login: string, body: string) => ({
      author: { login },
      body: `${url} ${body}`,
      url: `${PR.url}#issuecomment-812`,
      viewerDidAuthor: login === 'octo',
    });
    for (const body of [
      'Good catch, will fix.',
      'Confirmed — working on a fix now.',
      'Agreed, this needs fixing before merge.',
      '+1',
      'Acknowledged; tracking in #321.',
      'Will address in a follow-up PR.',
      'TODO',
      'Fix pending.',
      "Won't fix.",
      'Not a problem.',
      'fixed in 1234567.',
      'This is not a false positive.',
      "It isn't by design.",
    ]) {
      expect(mergePr(OPTIONS, io(finding, reply('octo', body))), body).toBe(1);
      expect(mergePr(OPTIONS, io(finding, reply('bob', body))), body).toBe(1);
    }
    for (const body of [
      'fixed in 3f9e2a1c',
      'Resolved in 3f9e2a1c.',
      'Fixed by #42.',
      'fixed by https://github.com/acme/app/commit/3f9e2a1c',
      'false positive: the function is service_role only',
      "Doesn't apply: the route is behind the admin guard.",
      'Not applicable here, the table has no rows of people.',
      'By design: the list is public.',
    ]) {
      expect(mergePr(OPTIONS, io(finding, reply('octo', body))), body).toBe(0);
    }
    // A review named with an acknowledgement stays held too.
    const review = {
      id: 'PRR_kwDO1',
      author: { login: 'alice' },
      state: 'COMMENTED',
      body: 'The token is exposed in the URL.',
      submittedAt: '2026-11-10T10:00:00Z',
    };
    const ack = {
      author: { login: 'octo' },
      body: 'PRR_kwDO1 good catch, will fix.',
      createdAt: '2026-11-10T11:00:00Z',
    };
    const reviews = (comment: typeof ack) =>
      fakeIo({ pr: { reviews: [review], comments: [comment] } }).io;
    expect(mergePr(OPTIONS, reviews(ack))).toBe(1);
    expect(
      mergePr(
        OPTIONS,
        reviews({ ...ack, body: 'PRR_kwDO1 fixed in 3f9e2a1c.' }),
      ),
    ).toBe(0);
  });

  it.each([
    'Any user can delete another project: delete_project does not check the caller is an admin.',
    "This lets anyone read other people's invoices.",
    'The new action skips the admin check, so a non-admin can change roles.',
    'Please do not merge yet: the delete is not restricted to admins.',
    'Do not merge: the migration drops the people table data.',
    'Wait — this deletes rows of other offices.',
    "Don't merge, blocking: the role check is gone.",
    'Hold off: this is data loss on rollback.',
  ])(
    'holds the viewer’s own comment that says so in plain words: %j',
    (body) => {
      const comment = {
        author: { login: 'octo' },
        body,
        url: `${PR.url}#issuecomment-821`,
        viewerDidAuthor: true,
      };
      expect(mergePr(OPTIONS, fakeIo({ pr: { comments: [comment] } }).io)).toBe(
        1,
      );
    },
  );

  it('lists what changed since pnpm check (from the body, or --checked), without deciding', () => {
    const { io, out } = fakeIo();
    expect(mergePr({ ...OPTIONS, dryRun: true }, io)).toBe(0);
    expect(out()).toMatch(
      /Since pnpm check ran on 12345678, 2 file\(s\) changed/,
    );
    expect(out()).toMatch(/lib\/a\.ts\n {2}docs\/en\.md/);

    const none = fakeIo({ pr: { body: 'Closes #5' } });
    expect(mergePr(OPTIONS, none.io)).toBe(1);
    expect(none.out()).toMatch(/pass --checked <SHA>/);
    expect(
      mergePr(
        { ...OPTIONS, checked: CHECKED.slice(0, 12) },
        fakeIo({ pr: { body: '' } }).io,
      ),
    ).toBe(0);

    const elsewhere = fakeIo({ gitFails: [/is-ancestor 1234567890/] });
    expect(mergePr(OPTIONS, elsewhere.io)).toBe(1);
    expect(elsewhere.out()).toMatch(/the check ran on another history/);
  });

  it('ends with the note for the running agents, the handover line and the cleanup', () => {
    const { io, calls, out } = fakeIo({
      worktrees: [
        `worktree ${ROOT}`,
        `worktree ${SLOT.worktree}`,
        'worktree /tmp/merge-pr-old',
        '/repo-other',
      ]
        .map((line) =>
          line.startsWith('worktree') ? line : `worktree ${line}`,
        )
        .join('\n\n'),
    });
    expect(mergePr(OPTIONS, io)).toBe(0);
    const text = out();
    expect(text).toMatch(/for the running agents: PR #12 is merged into main/);
    expect(text).toMatch(/git merge origin\/main/);
    expect(text).toMatch(
      /Shared files it changed.*docs\/en\.md, app\/CLAUDE\.md, pnpm-lock\.yaml/,
    );
    expect(text).toMatch(
      /Add to \.claude\/handover\/handover\.md:\n- PR #12 .* at abcdef12, closing #5; slot "agent-a" removed\./,
    );
    // Its own leftover removed; another worktree only listed.
    expect(calls).toContain(
      `${ROOT}: git worktree remove --force /tmp/merge-pr-old`,
    );
    expect(text).toMatch(/Other worktrees[\s\S]*\/repo-other/);
    expect(calls.join('\n')).not.toMatch(/remove --force \/repo-other/);
  });
});

describe('merge-pr-report', () => {
  it('reads the pnpm check SHA from a PR body', () => {
    expect(checkedShaFrom('- `pnpm check` on `1a2b3c4d`: green')).toBe(
      '1a2b3c4d',
    );
    expect(checkedShaFrom('Ran checks on 1a2b3c4d')).toBeNull();
    // check:changed is not the full check.
    expect(
      checkedShaFrom('- `pnpm check:changed` on `1a2b3c4d`: green'),
    ).toBeNull();
    expect(checkedShaFrom(undefined)).toBeNull();
    // A number is no SHA; of several, the one that is a commit here, else the last.
    expect(checkedShaFrom('pnpm check passed (1523406 ms) on 3f9e2a1c')).toBe(
      '3f9e2a1c',
    );
    expect(checkedShaFrom('pnpm check passed in 1523406 ms')).toBeNull();
    expect(checkedShaFrom('pnpm check on abc1234, then on 3f9e2a1c')).toBe(
      '3f9e2a1c',
    );
    expect(
      checkedShaFrom(
        'pnpm check on abc1234, then 3f9e2a1c',
        (sha: string) => sha === 'abc1234',
      ),
    ).toBe('abc1234');
  });

  it('finds the shared files', () => {
    expect(
      sharedFiles([
        'backend/api/package.json',
        'pnpm-lock.yaml',
        'nx.json',
        'tsconfig.base.json',
        'lib/CLAUDE.md',
        '.claude/hooks/guard-rules.mjs',
        '.claude/skills/x/SKILL.md',
        'docs/agent-rules.md',
        'lib/a.ts',
        'apps/web/tsconfig.json',
      ]),
    ).toEqual([
      'backend/api/package.json',
      'pnpm-lock.yaml',
      'nx.json',
      'tsconfig.base.json',
      'lib/CLAUDE.md',
      '.claude/hooks/guard-rules.mjs',
      '.claude/skills/x/SKILL.md',
      'docs/agent-rules.md',
    ]);
  });

  it('tells its own worktrees from the others', () => {
    const porcelain = [
      'worktree /m',
      'worktree /m/.claude/worktrees/a',
      'worktree /m/.claude/worktrees/stray',
      'worktree /t/merge-pr-1',
    ].join('\n\n');
    const own = (dir: string) => dir.startsWith('/t/');
    // A folder under .claude/worktrees/ that no slot names is listed, not passed over.
    expect(
      leftoverWorktrees(porcelain, '/m', own, ['/m/.claude/worktrees/a']),
    ).toEqual({
      own: ['/t/merge-pr-1'],
      others: ['/m/.claude/worktrees/stray'],
    });
  });

  it('quiets a PR without shared files', () => {
    const note = othersNote({ pr: PR, shared: [] }).join('\n');
    expect(note).toMatch(/no shared file/);
    expect(note).toMatch(/pnpm install and pnpm check:changed/);
  });
});

describe('stepLine', () => {
  it('runs the merge first, in the main checkout', () => {
    const [merge] = mergeSteps({
      pr: PR,
      root: ROOT,
      slot: SLOT,
      board: false,
      syncMain: false,
    });
    expect(merge.key).toBe('merge');
    expect(stepLine(merge)).toMatch(
      new RegExp(`^\\(cd '${ROOT}' && gh pr merge 12 `),
    );
  });

  it('quotes what the shell would split', () => {
    const [merge] = mergeSteps({
      pr: PR,
      root: ROOT,
      slot: null,
      board: false,
      syncMain: false,
    });
    expect(stepLine(merge)).toBe(
      `(cd '${ROOT}' && gh pr merge 12 --merge --match-head-commit ${HEAD} --subject 'Merge pull request #12: projects, the reference entity (#5)')`,
    );
  });
});

describe('merge:pr with one login for everyone', () => {
  const at = (n: number) => `${PR.url}#issuecomment-${n}`;
  // The shared login's own finding-like notes: no one else can answer them.
  const note = (
    n: number,
    body = `Note: the token cache is not shared (${n}).`,
  ) => ({
    author: { login: 'octo' },
    body,
    url: at(n),
    createdAt: '2026-11-29T10:00:00Z',
  });
  const accept = (...urls: string[]) => ({
    ...OPTIONS,
    accept: urls.map((url) => ({ url, reason: 'a plain note, no finding' })),
  });

  it('--accept answers exactly the named held comments, recorded on the PR before the merge', () => {
    const comments = [note(1), note(2)];
    const one = fakeIo({ pr: { comments } });
    expect(mergePr(accept(at(1)), one.io)).toBe(1);
    expect(one.out()).toMatch(/issuecomment-2/);
    expect(one.out()).not.toMatch(/issuecomment-1\b/);
    expect(runs(one.calls)).toEqual([]);
    expect(one.calls.some((call) => call.includes('pr comment'))).toBe(false);

    const both = fakeIo({ pr: { comments } });
    expect(mergePr(accept(at(1), at(2)), both.io)).toBe(0);
    const record = both.calls.findIndex((call) =>
      call.includes('gh pr comment 12'),
    );
    const merge = both.calls.findIndex((call) =>
      call.includes('gh pr merge 12'),
    );
    expect(record).toBeGreaterThan(-1);
    expect(record).toBeLessThan(merge);
    expect(both.calls[record]).toContain(
      `Accepted by the person: a plain note, no finding (${at(1)})`,
    );
    expect(both.calls[record]).toContain(`(${at(2)})`);

    // Per run: the next run without --accept holds again (nothing persisted).
    expect(mergePr(OPTIONS, fakeIo({ pr: { comments } }).io)).toBe(1);
    // A dry run posts nothing, and shows the record.
    const dry = fakeIo({ pr: { comments } });
    expect(mergePr({ ...accept(at(1), at(2)), dryRun: true }, dry.io)).toBe(0);
    expect(dry.calls.some((call) => call.includes('pr comment'))).toBe(false);
    expect(dry.out()).toMatch(/Accepted by the person/);
  });

  it('--accept refuses a URL that is no held comment of the shared login', () => {
    const plain = { ...note(3, 'Rebased on main.'), url: at(3) };
    const other = {
      author: { login: 'reviewer' },
      body: 'Possible injection in the search query.',
      url: at(4),
    };
    for (const url of [at(3), at(4), at(99), `${at(1)}0`]) {
      const { io, calls, out } = fakeIo({
        pr: { comments: [note(1), plain, other] },
      });
      expect(mergePr(accept(at(1), url), io)).toBe(1);
      expect(out()).toMatch(/is not a held comment of the shared login/);
      expect(calls.some((call) => call.includes('pr comment'))).toBe(false);
      expect(runs(calls)).toEqual([]);
    }
    // Another author's comment is answered by a reply, as before.
    const answered = {
      author: { login: 'octo' },
      body: `${at(4)} doesn't apply: the query is parameterised.`,
      url: at(5),
    };
    expect(
      mergePr(OPTIONS, fakeIo({ pr: { comments: [other, answered] } }).io),
    ).toBe(0);
  });

  it('--accept holds when the comment changed before the merge, or the record cannot be posted', () => {
    const changed = fakeIo({
      pr: { comments: [note(1)] },
      laterPr: { comments: [note(1, 'Note: the token is logged in full.')] },
    });
    expect(mergePr(accept(at(1)), changed.io)).toBe(1);
    expect(changed.out()).toMatch(/changed since merge:pr first read it/);
    expect(runs(changed.calls)).toEqual([]);

    const failed = fakeIo({ pr: { comments: [note(1)] }, commentFails: true });
    expect(mergePr(accept(at(1)), failed.io)).toBe(1);
    expect(failed.out()).toMatch(
      /record couldn't be posted[\s\S]*Nothing was merged/,
    );
    expect(runs(failed.calls)).toEqual([]);
  });

  it('a record left by a failed merge holds the next run like any own note, and is accepted the same way', () => {
    const record = {
      author: { login: 'octo' },
      body: `Accepted by the person: the token note is no finding (${at(1)})`,
      url: at(2),
      createdAt: '2026-11-29T10:05:00Z',
    };
    const comments = [note(1), record];
    expect(mergePr(accept(at(1)), fakeIo({ pr: { comments } }).io)).toBe(1);
    expect(mergePr(accept(at(1), at(2)), fakeIo({ pr: { comments } }).io)).toBe(
      0,
    );
  });

  it('shows each accepted comment as read at the prompt', () => {
    const { io, calls } = fakeIo({ pr: { comments: [note(1)] } });
    expect(mergePr(accept(at(1)), io)).toBe(0);
    expect(calls.find((call) => call.startsWith('CONFIRM'))).toContain(
      '“Note: the token cache is not shared (1).”',
    );
  });

  it("--accept merges only on the Accept button of the person's dialog", () => {
    for (const confirm of [null, 'Cancel', 'accept', '', '12']) {
      const { io, calls, out } = fakeIo({
        pr: { comments: [note(1)] },
        confirm,
      });
      expect(mergePr(accept(at(1)), io), String(confirm)).toBe(1);
      expect(out()).toMatch(
        confirm === 'Cancel'
          ? /cancelled in the dialog/
          : /none could be shown/,
      );
      expect(calls.some((call) => call.includes('pr comment'))).toBe(false);
      expect(runs(calls)).toEqual([]);
    }
    const { io, calls } = fakeIo({ pr: { comments: [note(1)] } });
    expect(mergePr(accept(at(1)), io)).toBe(0);
    const asked = calls.findIndex((call) => call.startsWith('CONFIRM'));
    expect(calls[asked]).toContain('PR #12');
    expect(calls[asked]).toContain(at(1));
    expect(calls[asked]).toContain('Reason: a plain note, no finding');
    expect(asked).toBeLessThan(
      calls.findIndex((call) => call.includes('gh pr comment 12')),
    );
    // Without --accept nothing is asked.
    const plain = fakeIo();
    expect(mergePr(OPTIONS, plain.io)).toBe(0);
    expect(plain.calls.some((call) => call.startsWith('CONFIRM'))).toBe(false);
  });

  it('shows control characters in an accepted comment written out, never raw', () => {
    const hidden = note(1, `Note: token${'\u001b'}[2K${'\r'}looks fine`);
    const { io, calls } = fakeIo({ pr: { comments: [hidden] } });
    expect(mergePr(accept(at(1)), io)).toBe(0);
    const prompt = calls.find((call) => call.startsWith('CONFIRM')) ?? '';
    expect(prompt).toContain(String.raw`token\x1b[2K\x0dlooks fine`);
    expect(prompt).not.toContain('\u001b');
    expect(prompt).not.toContain('\r');
  });

  it('takes --accept only with a comment URL and a reason of one line', () => {
    const base = ['12', '--reviewed', 'abcdef12'];
    expect(
      parseMergeArgs([
        ...base,
        '--accept',
        at(1),
        ' plain note ',
        '--accept',
        at(2),
        'b',
      ]),
    ).toMatchObject({
      accept: [
        { url: at(1), reason: 'plain note' },
        { url: at(2), reason: 'b' },
      ],
    });
    for (const rest of [
      [at(1)],
      [at(1), ''],
      [at(1), '--dry-run'],
      [at(1), 'a\nb'],
    ])
      expect(parseMergeArgs([...base, '--accept', ...rest]).error).toMatch(
        /needs the reason/,
      );
    expect(
      parseMergeArgs([...base, '--accept', at(1), 'a', '--accept', at(1), 'b'])
        .error,
    ).toMatch(/given twice/);
    expect(parseMergeArgs([...base, '--accept', 'abc', 'why']).error).toMatch(
      /takes a PR comment's URL/,
    );
    expect(parseMergeArgs([...base, `--accept=${at(1)}`, 'why']).error).toMatch(
      /write --accept <comment URL>/,
    );
    expect(
      parseMergeArgs(['--prepare', '12', '--accept', at(1), 'why']).error,
    ).toMatch(/--prepare takes one PR number/);
  });

  it('a same-login "fixed in <sha>" answers only for a PR commit after the comment that changes a file', () => {
    const LATER = 'a1b2c3d4'.repeat(5);
    const EARLIER = 'b1c2d3e4'.repeat(5);
    const FOREIGN = 'c1d2e3f4'.repeat(5);
    const BASE = 'd1e2f3a4'.repeat(5);
    const EMPTY = 'e1f2a3b4'.repeat(5);
    const MERGE = 'f1a2b3c4'.repeat(5);
    const commits = {
      [LATER]: { files: ['lib/cache.ts'] },
      [EARLIER]: { files: ['lib/cache.ts'] },
      [FOREIGN]: { files: ['lib/cache.ts'] },
      [BASE]: { files: ['lib/cache.ts'] },
      // `commit --allow-empty`, and a merge that only brings in the base's changes.
      [EMPTY]: { files: [] },
      [MERGE]: { files: [] },
    };
    const before = '2026-11-29T09:00:00Z';
    const after = '2026-11-29T10:30:00Z';
    // GitHub's commit list; FOREIGN is in none of the PR's, BASE is the base's (merged in).
    const listed = [
      { oid: EMPTY, committedDate: after },
      { oid: MERGE, committedDate: after },
      { oid: LATER, committedDate: after },
      { oid: EARLIER, committedDate: before },
    ];
    const reply = (body: string) => ({
      author: { login: 'octo' },
      body,
      url: at(9),
      createdAt: '2026-11-29T11:00:00Z',
    });
    const run = (
      body: string,
      {
        line = [EMPTY, MERGE, LATER, EARLIER],
        prCommits = listed,
        finding = note(1),
      }: {
        line?: string[];
        prCommits?: { oid: string; committedDate: string }[];
        finding?: ReturnType<typeof note>;
      } = {},
    ) =>
      mergePr(
        OPTIONS,
        fakeIo({
          commits,
          line,
          pr: { comments: [finding, reply(body)], commits: prCommits },
        }).io,
      );
    const fixed = (sha: string) => `${at(1)} fixed in ${sha.slice(0, 10)}.`;
    expect(run(fixed(LATER))).toBe(0);
    expect(run(`${at(1)} fixed in ${'d'.repeat(10)}.`)).toBe(1); // no such commit
    expect(run(fixed(EARLIER))).toBe(1); // before the comment
    expect(run(fixed(FOREIGN))).toBe(1); // not on the PR's line
    expect(run(fixed(BASE))).toBe(1); // the base's, merged in
    expect(run(fixed(EMPTY))).toBe(1); // changes no file
    expect(run(fixed(MERGE))).toBe(1); // a merge of the base: no change of its own
    // Every SHA it names must be one: a real one beside a fake is no answer.
    expect(
      run(
        `${at(1)} fixed in ${LATER.slice(0, 10)}, resolved in ${FOREIGN.slice(0, 10)}.`,
      ),
    ).toBe(1);
  });

  it("a same-login fix commit counts by the PR's commit order, not by its own timestamp", () => {
    const OLD = 'a9b8c7d6'.repeat(5);
    const NEXT = 'b9c8d7e6'.repeat(5);
    const commits = {
      [OLD]: { files: ['lib/a.ts'] },
      [NEXT]: { files: ['lib/b.ts'] },
    };
    const reply = {
      author: { login: 'octo' },
      body: `${at(1)} fixed in ${OLD.slice(0, 10)}.`,
      url: at(9),
      createdAt: '2026-11-29T11:00:00Z',
    };
    const run = (
      dates: Record<string, string | undefined>,
      line = [NEXT, OLD],
    ) =>
      mergePr(
        OPTIONS,
        fakeIo({
          commits,
          line,
          pr: {
            comments: [note(1), reply],
            commits: Object.entries(dates).map(([oid, committedDate]) => ({
              oid,
              committedDate,
            })),
          },
        }).io,
      );
    // OLD's own date says after the comment, but NEXT, after it on the line, is dated before:
    // the comment came after both, whatever OLD's timestamp claims.
    expect(
      run({ [OLD]: '2026-11-29T12:00:00Z', [NEXT]: '2026-11-29T09:30:00Z' }),
    ).toBe(1);
    expect(
      run({ [OLD]: '2026-11-29T10:30:00Z', [NEXT]: '2026-11-29T12:00:00Z' }),
    ).toBe(0);
    // A commit after it GitHub doesn't date, or no commit list at all: no order, no answer.
    expect(run({ [OLD]: '2026-11-29T10:30:00Z' })).toBe(1);
    expect(run({})).toBe(1);
    // A line git can't list: no answer.
    expect(
      run(
        { [OLD]: '2026-11-29T10:30:00Z', [NEXT]: '2026-11-29T12:00:00Z' },
        [],
      ),
    ).toBe(1);
  });

  it('a same-login fix commit must change a file the held comment names, if it names any', () => {
    const FIX = 'c9d8e7f6'.repeat(5);
    const run = (finding: string, files: string[]) =>
      mergePr(
        OPTIONS,
        fakeIo({
          commits: { [FIX]: { files } },
          line: [FIX],
          pr: {
            comments: [
              note(1, finding),
              {
                author: { login: 'octo' },
                body: `${at(1)} fixed in ${FIX.slice(0, 10)}.`,
                url: at(9),
                createdAt: '2026-11-29T11:00:00Z',
              },
            ],
            commits: [{ oid: FIX, committedDate: '2026-11-29T10:30:00Z' }],
          },
        }).io,
      );
    const finding = 'Token leak: `lib/cache.ts:42` logs the token.';
    expect(run(finding, ['lib/cache.ts', 'docs/en.md'])).toBe(0);
    expect(run(finding, ['docs/en.md'])).toBe(1); // not the file it names
    // A bare path, a basename and a folder name the file too; one of several is enough.
    expect(
      run('Token leak in src/lib/cache.ts and `x/y.ts`.', ['src/lib/cache.ts']),
    ).toBe(0);
    expect(run('Token leak in `cache.ts`.', ['src/lib/cache.ts'])).toBe(0);
    expect(run('Token leak under `src/lib/`.', ['src/lib/cache.ts'])).toBe(0);
    expect(run('Token leak under `src/lib/`.', ['src/libx/cache.ts'])).toBe(1);
    // A line range, a folder with brackets, a dotfile: each still names its file.
    expect(run('Token leak: `lib/cache.ts:42-58`.', ['docs/en.md'])).toBe(1);
    expect(run('Token leak: `lib/cache.ts:42-58`.', ['lib/cache.ts'])).toBe(0);
    expect(
      run('Token leak in `src/app/[id]/page.tsx`.', ['src/app/page.tsx']),
    ).toBe(1);
    expect(
      run('Token leak in `src/app/[id]/page.tsx`.', ['src/app/[id]/page.tsx']),
    ).toBe(0);
    expect(run('The token is in `.env.example`.', ['docs/en.md'])).toBe(1);
    // A route is no file: only some file changed is needed.
    expect(
      run('Off by one in `.length`, see `src/**/*.ts`.', ['docs/en.md']),
    ).toBe(0);
    expect(run('Token leak on `/api/items`.', ['docs/en.md'])).toBe(0);
    // A link is no path; a comment naming none needs only some file changed.
    expect(
      run('Token leak, see https://example.com/a/b.html', ['docs/en.md']),
    ).toBe(0);
  });

  it('a same-login fix keeps the other rules of its answer', () => {
    const LATER = 'a1b2c3d4'.repeat(5);
    const commits = { [LATER]: { files: ['lib/cache.ts'] } };
    const reply = (body: string) => ({
      author: { login: 'octo' },
      body,
      url: at(9),
      createdAt: '2026-11-29T11:00:00Z',
    });
    const pr = (comments: object[]) => ({
      comments,
      commits: [{ oid: LATER, committedDate: '2026-11-29T10:30:00Z' }],
    });
    const run = (body: string) =>
      mergePr(
        OPTIONS,
        fakeIo({ commits, line: [LATER], pr: pr([note(1), reply(body)]) }).io,
      );
    expect(run(`${at(1)} fixed in ${LATER.slice(0, 10)}.`)).toBe(0);
    // Only the shared login answers itself so: another author's own reply, or one of two
    // authors GitHub doesn't name, never does.
    for (const author of [{ login: 'reviewer' }, null]) {
      const finding = { ...note(1), author };
      const self = {
        ...reply(`${at(1)} fixed in ${LATER.slice(0, 10)}.`),
        author,
      };
      expect(
        mergePr(
          OPTIONS,
          fakeIo({ commits, line: [LATER], pr: pr([finding, self]) }).io,
        ),
      ).toBe(1);
    }
    // Its own words alone never answer its own login.
    expect(run(`${at(1)} doesn't apply: a plain note.`)).toBe(1);
    expect(run(`${at(1)} by design.`)).toBe(1);
    // A comment without its time can't be dated against: no answer.
    const undated = { ...note(1), createdAt: undefined };
    expect(
      mergePr(
        OPTIONS,
        fakeIo({
          commits,
          line: [LATER],
          pr: pr([undated, reply(`${at(1)} fixed in ${LATER.slice(0, 10)}.`)]),
        }).io,
      ),
    ).toBe(1);
  });

  it('--accept followed by a failed merge posts, right after the record, that nothing was merged', () => {
    const { io, calls, out } = fakeIo({
      pr: { comments: [note(1)] },
      runFails: /gh pr merge 12/,
    });
    expect(mergePr(accept(at(1)), io)).toBe(1);
    expect(out()).toMatch(/Nothing was merged/);
    const posted = calls
      .map((call, index) => ({ call, index }))
      .filter(({ call }) => call.startsWith('gh pr comment 12'));
    expect(posted).toHaveLength(2);
    const merge = calls.findIndex((call) => call.includes('gh pr merge 12'));
    expect(posted[0].call).toContain('Accepted by the person');
    expect(posted[0].index).toBeLessThan(merge);
    expect(posted[1].index).toBeGreaterThan(merge);
    expect(posted[1].call).toContain(
      'Not merged: the merge after the acceptance above failed (exit 3).',
    );
    // That note adds no hold on the next run; the record is accepted the same way as before.
    const left = (n: number, body: string) => ({
      author: { login: 'octo' },
      body,
      url: at(n),
      createdAt: '2026-11-29T10:05:00Z',
    });
    const comments = [
      note(1),
      left(2, `Accepted by the person: a plain note, no finding (${at(1)})`),
      left(3, posted[1].call.split('--body ')[1]),
    ];
    expect(mergePr(accept(at(1), at(2)), fakeIo({ pr: { comments } }).io)).toBe(
      0,
    );
    // Without --accept a failed merge posts nothing.
    const plain = fakeIo({ runFails: /gh pr merge 12/ });
    expect(mergePr(OPTIONS, plain.io)).toBe(1);
    expect(plain.calls.some((call) => call.includes('pr comment'))).toBe(false);
  });

  it('a same-login fix commit pushed during the preflight is judged against the head read right before the merge, which then holds as moved', () => {
    const FIX = 'd9e8f7a6'.repeat(5);
    const { io, calls, out } = fakeIo({
      commits: { [FIX]: { files: ['lib/cache.ts'] } },
      // Each head's own first-parent line: the preflight's head has no FIX on it.
      lines: { [HEAD]: [HEAD], [FIX]: [FIX, HEAD] },
      pr: {
        comments: [],
        commits: [{ oid: HEAD, committedDate: '2026-11-29T09:00:00Z' }],
      },
      // Posted, fixed and answered while the preflight ran.
      laterPr: {
        headRefOid: FIX,
        commits: [
          { oid: HEAD, committedDate: '2026-11-29T09:00:00Z' },
          { oid: FIX, committedDate: '2026-11-29T10:30:00Z' },
        ],
        comments: [
          note(1),
          {
            author: { login: 'octo' },
            body: `${at(1)} fixed in ${FIX.slice(0, 10)}.`,
            url: at(9),
            createdAt: '2026-11-29T11:00:00Z',
          },
        ],
      },
    });
    // The fix counts on the fresh head (no "unanswered" hold), but the head moved from the one
    // the preflight checked and the merge would pin: it holds, before any merge, dialog or record.
    expect(mergePr(OPTIONS, io)).toBe(1);
    expect(out()).toMatch(
      new RegExp(`head moved during the checks, from ${HEAD} to ${FIX}`),
    );
    expect(out()).not.toMatch(/unanswered security comment/);
    expect(runs(calls)).toEqual([]);
    expect(calls.some((call) => call.startsWith('CONFIRM'))).toBe(false);
    expect(calls.some((call) => call.includes('pr comment'))).toBe(false);
  });

  it('reads each option value as its own, never as another option', () => {
    const base = ['12', '--reviewed', 'abcdef12'];
    // A reason that starts with `--accept=` is --no-merge-check's (and refused as a reason).
    expect(
      parseMergeArgs([...base, '--no-merge-check', `--accept=${at(1)}`]).error,
    ).toMatch(/--no-merge-check takes the reason/);
    expect(
      parseMergeArgs([...base, '--accept', at(1), `--accept=${at(2)}`]).error,
    ).toMatch(/needs the reason/);
    // An option is read where it stands, once.
    expect(parseMergeArgs([...base, '--reviewed', 'abcdef13']).error).toMatch(
      /--reviewed is given twice/,
    );
    expect(
      parseMergeArgs([
        '12',
        '--accept',
        at(1),
        'why',
        '--reviewed',
        'abcdef12',
        '--no-merge-check',
        'down',
      ]),
    ).toMatchObject({
      number: 12,
      reviewed: 'abcdef12',
      noMergeCheck: 'down',
      accept: [{ url: at(1), reason: 'why' }],
    });
    expect(parseMergeArgs(['--prepare=12'])).toEqual({ prepare: 12 });
    expect(parseMergeArgs(['--prepare', '12', '--dry-run']).error).toMatch(
      /--prepare takes one PR number/,
    );
  });

  it('cuts a long accepted comment by code points, never inside an emoji', () => {
    const body = `${'a'.repeat(399)}😀${'b'.repeat(10)}`;
    const text = acceptDialog({ number: 12, title: 't' }, [
      { url: at(1), body, reason: 'r' },
    ]);
    expect(text).toContain(`“${'a'.repeat(399)}😀…”`);
    // With the u flag only a lone surrogate matches.
    expect(text).not.toMatch(/[\uD800-\uDFFF]/u);
    // 400 code points or fewer: shown whole.
    const whole = `${'a'.repeat(399)}😀`;
    expect(
      acceptDialog({ number: 12, title: 't' }, [
        { url: at(1), body: whole, reason: 'r' },
      ]),
    ).toContain(`“${whole}”`);
  });
});
