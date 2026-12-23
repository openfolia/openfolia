// The coordinator's merge of one PR (`pnpm merge:pr <N> --reviewed <SHA>`), stopping at the
// first problem with what to do. Every check that only reads runs first, so a refusal leaves
// nothing half-done: the PR on GitHub, open review findings, the head's green check run that
// base's kit.config.json `mergeCheckRun` names (and, as a PR runs its own copy of the workflows,
// no change to them, SELF_CHECKED; `--no-merge-check <reason>` skips both), a base branch
// (BASE_BRANCH) the main checkout is on, the latest base in the head, the slot clean (local
// changes in the main checkout only turn sync:main into a note). It lists what changed since
// the last `pnpm check` (the coordinator decides on a re-run), then runs the merge
// (the review findings read again right before it), the branch, the board, the slot and
// sync:main, and ends with the note for the running agents, the handover line and the leftover
// worktrees. gh and git are injected (`io`), so a test runs it without a network:
//   io.gh(args) → stdout (throws with gh's message), io.git(args, cwd?) → { ok, status, stdout },
//   io.run(cmd, args, { cwd }) → exit status, io.slots() → slot records, io.isOwnTemp(dir) →
//   whether merge:pr made that folder (an older run's temporary worktree), io.root (the main
//   checkout), io.env, io.log(line), io.error(line), io.confirm(text) → "Accept" or "Cancel"
//   from the person's dialog, or null when none could be shown (asked only for --accept).
// Over ~250 lines on purpose: one sequence whose steps share the preflight's state; what can be
// pure already lives in merge-pr-plan.mjs and merge-pr-report.mjs.
import {
  AFTER_MERGE,
  PR_FIELDS,
  behindBaseMessage,
  mergeSteps,
  prProblem,
  remainingLines,
  slotForBranch,
  slotHeadProblem,
  checkRunProblem,
  selfCheckedProblem,
  stepLine,
} from './merge-pr-plan.mjs';
import {
  KIT_CONFIG_FILE,
  parseKitConfig,
} from '../.claude/hooks/kit-config.mjs';
import { BASE_BRANCH } from '../.claude/hooks/subagent-rules.mjs';
import { REVIEW_THREADS_QUERY, securityHold } from './merge-pr-hold.mjs';
import {
  checkedShaFrom,
  handoverLine,
  leftoverWorktrees,
  othersNote,
  sharedFiles,
  sinceCheckLines,
} from './merge-pr-report.mjs';
import { prepareNext } from './merge-pr-next.mjs';
import { dirtyReason } from './sync-main-plan.mjs';

/** A checkout's dirtyReason, read through io.git. */
function dirtyIn(io, where, dir) {
  return dirtyReason({
    where,
    dir,
    porcelain: io.git(['status', '--porcelain'], dir).stdout,
  });
}

const lines = (text) => text.split('\n').filter(Boolean);

/**
 * The PR's review threads (the background security-review hook's findings among them), every
 * page, and gh's own login (`viewer`, null when GitHub doesn't say: every author is then
 * another's). (`gh pr view --json comments` already pages through the comments itself.)
 */
function reviewThreads(io, number) {
  const threads = [];
  let viewer = null;
  let after = null;
  for (;;) {
    const out = JSON.parse(
      io.gh([
        'api',
        'graphql',
        '-F',
        'owner={owner}',
        '-F',
        'repo={repo}',
        '-F',
        `number=${number}`,
        ...(after ? ['-f', `after=${after}`] : []),
        '-f',
        `query=${REVIEW_THREADS_QUERY}`,
      ]),
    );
    const page = out.data?.repository?.pullRequest?.reviewThreads;
    if (!page)
      throw new Error(`GitHub returned no review threads for PR #${number}.`);
    threads.push(...(page.nodes ?? []));
    viewer = out.data?.viewer?.login ?? viewer;
    if (!page.pageInfo?.hasNextPage) return { threads, viewer };
    // Fails closed: a next page it can't ask for would leave its threads unread.
    const next = page.pageInfo.endCursor;
    if (!next || next === after)
      throw new Error(
        `GitHub's review-thread pages for PR #${number} don't advance.`,
      );
    after = next;
  }
}

/**
 * Whether `sha` (a "fixed in <sha>" of the shared login's own reply) is one of the PR's own
 * commits after `since` (the held comment's createdAt) that changes a file, one of `paths` (the
 * files the comment names) if there are any, asked of git: the head and the base fetched once,
 * the SHA resolved to the commit it abbreviates.
 * - One of the PR's own: on the head's first-parent line back to origin/<base>
 *   (`rev-list --first-parent`), so neither a base commit nor one a merge brought in.
 * - After the comment by the PR's commit order, not a timestamp one commit sets for itself: it
 *   and every commit after it on that line are dated after the comment in the PR's commit list
 *   as GitHub reports it (`pr.commits`). An earlier commit dated into the future is followed by
 *   one dated before the comment, so it is no fix.
 * - Changes a file: its own files (`diff-tree -c`: for a merge, only what differs from every
 *   parent, so a merge that only brings in the base's changes has none; an empty commit none).
 * Anything git or GitHub can't confirm is no fix (fail closed).
 */
function fixCommitCheck(io, pr) {
  let fetched = null;
  let line = null;
  const dated = new Map(
    (Array.isArray(pr.commits) ? pr.commits : []).map((commit) => [
      commit?.oid,
      Date.parse(commit?.committedDate),
    ]),
  );
  return (sha, since, paths = []) => {
    const created = Date.parse(since);
    if (!/^[0-9a-f]{7,40}$/.test(sha) || Number.isNaN(created)) return false;
    fetched ??=
      io.git(['fetch', 'origin', `pull/${pr.number}/head`]).ok &&
      io.git(['fetch', 'origin', pr.baseRefName]).ok;
    if (!fetched) return false;
    const full = io.git([
      'rev-parse',
      '--verify',
      '--quiet',
      `${sha}^{commit}`,
    ]);
    // The commit itself, not a ref that happens to be named like the hex.
    if (
      !full.ok ||
      !/^[0-9a-f]{40}$/.test(full.stdout) ||
      !full.stdout.startsWith(sha)
    )
      return false;
    if (line === null) {
      const listed = io.git([
        'rev-list',
        '--first-parent',
        pr.headRefOid,
        `^origin/${pr.baseRefName}`,
      ]);
      line = listed.ok ? listed.stdout.split('\n').filter(Boolean) : [];
    }
    // Head first: the fix and every commit after it.
    const at = line.indexOf(full.stdout);
    if (at < 0) return false;
    const after = (oid) => dated.get(oid) > created;
    if (!line.slice(0, at + 1).every(after)) return false;
    const changed = io.git([
      'diff-tree',
      '-r',
      '-c',
      '--no-commit-id',
      '--name-only',
      '-z',
      full.stdout,
    ]);
    if (!changed.ok) return false;
    const files = changed.stdout.split('\0').filter(Boolean);
    return paths.length === 0
      ? files.length > 0
      : files.some((file) =>
          paths.some(
            (named) =>
              file === named ||
              file.endsWith(`/${named}`) ||
              file.startsWith(`${named}/`),
          ),
        );
  };
}

/**
 * Why open review findings hold the merge, read again from GitHub right before it: the
 * preflight can take a while, and the background security-review hook may post meanwhile.
 * `accept`: the person's acceptances, each with the body the preflight read. A fix commit is
 * judged against the head and commit list read now (one pushed during the preflight is on it),
 * and a head that moved since the preflight then holds anyway, before the dialog and the record:
 * the merge goes in only at the preflight's head (`--match-head-commit`), so a fix judged on
 * another head must never let it through.
 */
function holdNow(io, pr, accept) {
  const now = JSON.parse(
    io.gh([
      'pr',
      'view',
      String(pr.number),
      '--json',
      'comments,reviews,headRefOid,commits',
    ]),
  );
  const fresh = { ...pr, headRefOid: now.headRefOid, commits: now.commits };
  const hold = securityHold({
    pr: fresh,
    ...reviewThreads(io, pr.number),
    comments: now.comments ?? [],
    reviews: now.reviews ?? [],
    accept,
    fixCommit: fixCommitCheck(io, fresh),
  });
  if (hold || now.headRefOid === pr.headRefOid) return hold;
  return `PR #${pr.number}'s head moved during the checks, from ${pr.headRefOid} to ${now.headRefOid}: the new commits were never reviewed or checked. Review them, then run merge:pr again on that head.`;
}

/**
 * Text shown to the person: control and direction characters (ESC, a carriage return, C1,
 * bidi overrides) written out as `\\xNN`, so a comment can't hide or rewrite what is shown.
 */
const printable = (text) =>
  String(text ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (ch) =>
    ch === '\n' || ch === '\t'
      ? ch
      : `\\x${ch.codePointAt(0).toString(16).padStart(2, '0')}`,
  );

/**
 * The confirmation dialog's text: the PR, then each accepted comment's URL, its body as
 * merge:pr read it (shortened) and the reason.
 */
export function acceptDialog(pr, accepted) {
  // Cut by code points, so an emoji at the cut is never split into a lone surrogate.
  const short = (text) => {
    const points = [...printable(text)];
    return points.length > 400
      ? `${points.slice(0, 400).join('')}…`
      : points.join('');
  };
  return [
    `Accept ${accepted.length} held comment(s) of PR #${pr.number} (${printable(pr.title)}) as answered, and merge it?`,
    ...accepted.map(
      ({ url, body, reason }) =>
        `\n${printable(url)}\n“${short(body)}”\nReason: ${printable(reason)}`,
    ),
  ].join('\n');
}

/** The PR comment that records the person's acceptances, posted right before the merge. */
export function acceptRecord(accept) {
  return accept
    .map(({ url, reason }) => `Accepted by the person: ${reason} (${url})`)
    .join('\n\n');
}

/** The PR comment posted right after the record when the merge then failed. */
const acceptNotMerged = (status) =>
  `Not merged: the merge after the acceptance above failed (exit ${status}). Nothing was merged.`;

/** What changed since `pnpm check`, or `{ problem }`. */
function sinceCheck(io, pr, checked) {
  if (!checked) {
    return {
      problem: `PR #${pr.number}'s body names no commit \`pnpm check\` ran on (a line with "pnpm check" and its SHA): pass --checked <SHA>.`,
    };
  }
  if (!io.git(['merge-base', '--is-ancestor', checked, pr.headRefOid]).ok) {
    return {
      problem: `${checked} (where pnpm check ran) is not here or not in PR #${pr.number}'s head ${pr.headRefOid}: the check ran on another history. Ask its agent to run pnpm check on the head.`,
    };
  }
  const files = lines(
    io.git(['diff', '--name-only', checked, pr.headRefOid]).stdout,
  );
  return { since: sinceCheckLines({ checked, head: pr.headRefOid, files }) };
}

/** Why the head's check run `name` (the required one) holds the merge, or null when green. */
function checkRunHold(io, pr, name) {
  const out = JSON.parse(
    io.gh([
      'api',
      `repos/{owner}/{repo}/commits/${pr.headRefOid}/check-runs?check_name=${encodeURIComponent(name)}&filter=latest&per_page=100`,
    ]),
  );
  const runs = Array.isArray(out?.check_runs) ? out.check_runs : [];
  return checkRunProblem({
    pr,
    runs,
    name,
    // Fails closed: no count, or more than one page, would leave runs unread.
    complete:
      Number.isInteger(out?.total_count) && out.total_count <= runs.length,
  });
}

/**
 * `{ name }`: the check run the base's kit.config.json requires (null: none; `io.mergeCheckRun`
 * in a test), or `{ problem }`. Read from origin/<base>, never from the checkout this runs in:
 * run from a PR's own slot, that would be the PR's config, which could switch the gate off (and
 * the code reading it runs only in the main checkout, on a base branch: checkoutProblem).
 */
function requiredCheckRun(io, base) {
  if ('mergeCheckRun' in io) return { name: io.mergeCheckRun };
  const at = `origin/${base}`;
  const listed = io.git(['ls-tree', '--name-only', at, '--', KIT_CONFIG_FILE]);
  if (!listed.ok) return { problem: `git ls-tree ${at} failed.` };
  let text = null;
  if (listed.stdout.trim() !== '') {
    // The blob's bytes: `git show` could pass them through a textconv driver.
    const shown = io.git(['cat-file', 'blob', `${at}:${KIT_CONFIG_FILE}`]);
    if (!shown.ok)
      return { problem: `git cat-file ${at}:${KIT_CONFIG_FILE} failed.` };
    text = shown.stdout;
  }
  try {
    return { name: parseKitConfig(text).mergeCheckRun };
  } catch (error) {
    return { problem: `${at}'s ${error.message}` };
  }
}

/** The read-only checks; `{ problem }` or what the steps need. */
function preflight(
  { number, reviewed, checked, noMergeCheck = null, accept = [] },
  io,
) {
  const pr = JSON.parse(
    io.gh(['pr', 'view', String(number), '--json', PR_FIELDS]),
  );
  const problem =
    prProblem(pr, reviewed) ??
    securityHold({
      pr,
      ...reviewThreads(io, pr.number),
      comments: pr.comments ?? [],
      reviews: pr.reviews ?? [],
      accept,
      fixCommit: fixCommitCheck(io, pr),
    });
  if (problem) return { problem };
  // Each accepted comment as the person's run read it: the re-read before the merge must match.
  const accepted = accept.map(({ url, reason }) => ({
    url,
    reason,
    body: (pr.comments ?? []).find((comment) => comment.url === url)?.body,
  }));
  const base = pr.baseRefName;
  const branch = pr.headRefName;
  // A PR chooses its base: only a base branch (main or a sprint branch, which no agent pushes)
  // is one this checkout may switch to and run, and whose kit.config.json may set the gate.
  if (!BASE_BRANCH.test(base)) {
    return {
      problem: `PR #${pr.number}'s base ${base} is not a base branch (${BASE_BRANCH.source}): its code and its kit.config.json would be whoever pushed it. Point the PR at a base branch (gh pr edit ${pr.number} --base <branch>), then run this again.`,
    };
  }
  // merge:pr runs the main checkout's code: on another branch, that would be the other branch's
  // copy of it (the PR's own, checked out there), gate included.
  const mainBranch = io.git(['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (!mainBranch.ok || mainBranch.stdout !== base) {
    return {
      problem: `The main checkout is on ${mainBranch.ok ? mainBranch.stdout : 'no branch'}, not PR #${pr.number}'s base ${base}: merge:pr runs this checkout's own code. Switch it to ${base} (git switch ${base}), then run this again.`,
    };
  }
  if (!io.git(['fetch', 'origin', base]).ok)
    return { problem: `git fetch origin ${base} failed.` };
  const required = requiredCheckRun(io, base);
  if (required.problem) return { problem: required.problem };
  const name = required.name;
  if (name && !noMergeCheck) {
    const held = checkRunHold(io, pr, name);
    if (held) return { problem: held };
  }
  // The head itself (a fork's PR has no branch here: its pull ref).
  if (!io.git(['fetch', 'origin', `pull/${pr.number}/head`]).ok) {
    return { problem: `git fetch origin pull/${pr.number}/head failed.` };
  }
  const slot = slotForBranch(io.slots(), branch);
  // GitHub's MERGEABLE says nothing of whether the head has the newest base: asked here.
  if (
    !io.git(['merge-base', '--is-ancestor', `origin/${base}`, pr.headRefOid]).ok
  ) {
    return { problem: behindBaseMessage({ pr, slot }) };
  }
  const isCommit = (sha) =>
    io.git(['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]).ok;
  const since = sinceCheck(
    io,
    pr,
    checked ?? checkedShaFrom(pr.body, isCommit),
  );
  if (since.problem) return since;
  if (slot) {
    const slotHead = io.git(['rev-parse', 'HEAD'], slot.worktree);
    const headProblem = slotHeadProblem({
      pr,
      slot,
      slotHead: slotHead.ok ? slotHead.stdout : null,
    });
    if (headProblem) return { problem: headProblem };
    // Checked now: `agent-slot remove` refuses a dirty worktree after the merge, and it is
    // never forced on its own.
    const dirty = dirtyIn(io, `The slot "${slot.name}"`, slot.worktree);
    if (dirty) return { problem: dirty };
  }
  // On the base (held above), so the main checkout is synced after the merge.
  const syncMain = true;
  // Local changes there don't hold the merge: the sync becomes a note.
  const mainDirty = syncMain ? dirtyIn(io, 'The main checkout', io.root) : null;
  // The repository's default branch (origin/HEAD), never deleted as a PR's head.
  const originHead = io.git([
    'symbolic-ref',
    '--quiet',
    '--short',
    'refs/remotes/origin/HEAD',
  ]);
  const defaultBranch = originHead.ok
    ? originHead.stdout.replace(/^origin\//, '')
    : null;
  const board = Boolean(io.env.GH_PROJECT_OWNER && io.env.GH_PROJECT_NUMBER);
  // For the note to the running agents and the self-checked rule: the PR's files.
  // No rename detection: a file moved away from a held path is listed under its old path too.
  // `-z`: each path as it is, never quoted (a quoted one would miss the held paths).
  const diff = io.git([
    'diff',
    '--name-only',
    '--no-renames',
    '-z',
    `origin/${base}...${pr.headRefOid}`,
  ]);
  const files = diff.stdout.split('\0').filter(Boolean);
  if (name && !noMergeCheck) {
    if (!diff.ok)
      return { problem: `git diff of PR #${pr.number}'s files failed.` };
    const selfChecked = selfCheckedProblem({ pr, files, name });
    if (selfChecked) return { problem: selfChecked };
  }
  return {
    pr,
    slot,
    accepted,
    since: since.since,
    note: othersNote({ pr, shared: sharedFiles(files) }),
    steps: mergeSteps({
      pr,
      root: io.root,
      slot,
      board,
      syncMain,
      mainDirty,
      defaultBranch,
      // Said in the merge commit only where a check run was required and skipped.
      noMergeCheck: name ? noMergeCheck : null,
    }),
  };
}

/**
 * Whether GitHub still has the PR's branch, asked after the merge: a repository that deletes
 * merged branches itself has removed it during `gh pr merge`. Asked by its full ref name
 * (`ls-remote` matches a bare name by suffix, so `x` would also match `refs/heads/y/x`).
 * `git ls-remote --exit-code` exits 2 when no ref matches; any other failure (the network) is
 * not taken as "deleted", so the delete runs and reports it.
 */
function branchGone(io, branch) {
  const out = io.git([
    'ls-remote',
    '--exit-code',
    'origin',
    `refs/heads/${branch}`,
  ]);
  return !out.ok && out.status === 2;
}

/**
 * After the merge: merge:pr's own leftover worktrees (an older run's temporary ones) removed,
 * every other one listed.
 */
function cleanUp(io) {
  const { own, others } = leftoverWorktrees(
    io.git(['worktree', 'list', '--porcelain']).stdout,
    io.root,
    io.isOwnTemp,
    io.slots().map((slot) => slot?.worktree),
  );
  for (const dir of own) {
    const removed = io.git(['worktree', 'remove', '--force', dir]).ok;
    io.log(
      `merge:pr: ${removed ? 'removed' : "couldn't remove"} its leftover worktree ${dir}.`,
    );
  }
  if (others.length > 0) {
    io.log(
      'Other worktrees (not a slot, not made by merge:pr; remove yours once done):',
    );
    for (const dir of others) io.log(`  ${dir}`);
  }
}

/** Runs the merge; returns the exit code. */
export function mergePr(options, io) {
  let checked;
  try {
    checked = preflight(options, io);
  } catch (error) {
    io.error(`merge:pr: ${error instanceof Error ? error.message : error}`);
    return 1;
  }
  if (checked.problem) {
    io.error(`merge:pr: ${checked.problem}\nNothing was changed.`);
    return 1;
  }
  const { pr, slot, accepted, since, note, steps } = checked;
  // Steps that failed without stopping the flow (only the branch delete: cosmetic).
  const warnings = [];
  for (const line of since) io.log(line);
  if (options.dryRun) {
    io.log(
      `merge:pr: PR #${pr.number} passes the checks. The steps (--dry-run: none ran):`,
    );
    if (accepted.length > 0) {
      io.log('  Before the merge, this PR comment (the --accept record):');
      for (const line of acceptRecord(accepted).split('\n'))
        io.log(`    ${line}`);
    }
    for (const step of steps) io.log(`  ${stepLine(step)}`);
    io.log('Then the note for the running agents:');
    for (const line of note) io.log(line);
    if (options.next) {
      io.log(
        `Then --next ${options.next}: merge origin/${pr.baseRefName} into that PR's idle slot and start its checks (never pushed).`,
      );
    }
    return 0;
  }
  for (const [index, step] of steps.entries()) {
    if (step.note) {
      io.log(`merge:pr: ${step.label}: ${step.note}`);
      continue;
    }
    if (step.key === 'branch' && branchGone(io, pr.headRefName)) {
      io.log(
        `merge:pr: ${pr.headRefName} is already gone on GitHub (deleted with the merge).`,
      );
      continue;
    }
    if (step.key === 'merge') {
      let hold;
      try {
        hold = holdNow(io, pr, accepted);
      } catch (error) {
        hold = `the review findings couldn't be read again (${error instanceof Error ? error.message : error}).`;
      }
      if (hold) {
        io.error(
          `merge:pr: ${hold}\nNothing was merged; stopped before the merge.`,
        );
        return 1;
      }
      if (accepted.length > 0) {
        // The person confirms in a dialog (io.confirm: "Accept", "Cancel", or null for none).
        const answer = io.confirm?.(acceptDialog(pr, accepted));
        if (answer !== 'Accept') {
          io.error(
            `merge:pr: --accept ${answer === 'Cancel' ? 'was cancelled in the dialog' : "needs the person's confirmation in a macOS dialog, and none could be shown"}.\nNothing was merged; stopped before the merge.`,
          );
          return 1;
        }
        // The record first: no acceptance merges without its trace on the PR.
        try {
          io.gh([
            'pr',
            'comment',
            String(pr.number),
            '--body',
            acceptRecord(accepted),
          ]);
        } catch (error) {
          io.error(
            `merge:pr: the --accept record couldn't be posted (${error instanceof Error ? error.message : error}).\nNothing was merged; stopped before the merge.`,
          );
          return 1;
        }
        io.log(`merge:pr: recorded the acceptance on PR #${pr.number}.`);
      }
    }
    io.log(`merge:pr: ${step.label} …`);
    const status = io.run(step.cmd, step.args, { cwd: step.cwd });
    if (status !== 0 && step.key === 'branch') {
      // The PR is merged by now; a branch left on GitHub only clutters it, so the board, the
      // slot and sync:main still run, and the final report lists it.
      io.error(
        `merge:pr: ${step.label} failed (exit ${status}); going on without it.`,
      );
      warnings.push(
        `${step.label} failed: run \`${stepLine(step)}\` yourself.`,
      );
      continue;
    }
    if (status !== 0 && step.key === 'merge' && accepted.length > 0) {
      // The record went up before the merge: say right after it that no merge followed.
      try {
        io.gh([
          'pr',
          'comment',
          String(pr.number),
          '--body',
          acceptNotMerged(status),
        ]);
      } catch (error) {
        io.error(
          `merge:pr: the note that the merge failed couldn't be posted under the --accept record (${error instanceof Error ? error.message : error}).`,
        );
      }
    }
    if (status !== 0) {
      const merged = steps.findIndex((s) => s.key === 'merge') < index;
      io.error(
        [
          `merge:pr: ${step.label} failed (exit ${status}). ${merged ? `PR #${pr.number} IS merged;` : 'Nothing was merged;'} stopped here.`,
          ...(merged
            ? [
                'Still to do, once the cause is fixed:',
                ...warnings.map((warning) => `  ${warning}`),
                ...remainingLines(steps, index - 1),
              ]
            : []),
          ...(merged ? ['', ...note] : []),
        ].join('\n'),
      );
      return 1;
    }
  }
  io.log(`merge:pr: PR #${pr.number} merged.`);
  for (const warning of warnings) io.log(`merge:pr: still to do: ${warning}`);
  cleanUp(io);
  io.log('');
  for (const line of note) io.log(line);
  io.log('');
  io.log('Add to .claude/handover/handover.md:');
  io.log(handoverLine({ pr, slot }));
  for (const line of AFTER_MERGE) io.log(line);
  if (options.next) {
    io.log('');
    // The merge is done whatever the preparation says: it reports, and the exit stays 0.
    prepareNext(
      { which: options.next, base: pr.baseRefName, exclude: pr.number },
      queueIo(io),
    );
  }
  return 0;
}

/** `pnpm merge:pr --prepare <N>`: only the queue's preparation of one PR's slot. */
export function prepareOnly(number, io) {
  return prepareNext({ which: number }, queueIo(io));
}

/** The io prepareNext reads (scripts/merge-pr-next.mjs): merge:pr's own, with dirtyIn. */
function queueIo(io) {
  return { ...io, dirtyIn: (where, dir) => dirtyIn(io, where, dir) };
}
