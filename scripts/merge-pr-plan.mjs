// What `pnpm merge:pr <N>` (scripts/merge-pr.mjs) decides, as plain functions a test can pin:
// the checks a PR must pass before the coordinator merges it, and the steps after them.
// scripts/merge-pr-flow.mjs runs them through injected gh/git callers.
import { readKitConfig } from '../.claude/hooks/kit-config.mjs';
import { BASE_BRANCH } from '../.claude/hooks/subagent-rules.mjs';

const { mainBranch } = readKitConfig();

/** The fields `gh pr view --json` reads. */
export const PR_FIELDS =
  'number,title,body,state,isDraft,mergeable,headRefOid,headRefName,baseRefName,closingIssuesReferences,isCrossRepository,comments,reviews,commits,url,author';

const USAGE =
  'Usage: pnpm merge:pr <PR number> --reviewed <SHA> [--checked <SHA>] [--next <PR|auto>] [--dry-run]\n' +
  '                      [--no-merge-check <reason>] [--accept <comment URL> <reason>]…\n' +
  '       pnpm merge:pr --prepare <PR number>\n' +
  '  --reviewed  the head commit the last clean /code-review and /security-review rounds read\n' +
  '  --checked   the commit the last `pnpm check` ran on (default: the one the PR body names)\n' +
  '  --next      after the merge, prepare the next PR (auto: the oldest ready one with a slot):\n' +
  '              merge the base into its idle slot and start its checks there; never pushes\n' +
  '  --prepare   only that preparation, for one PR (after a merge made elsewhere)\n' +
  '  --dry-run   run every check that only reads, then print the steps instead of running them\n' +
  '  --no-merge-check <reason>\n' +
  "              merge without the head's green check run (kit.config.json mergeCheckRun; an\n" +
  '              emergency only); the reason goes into the merge commit\n' +
  '  --accept <comment URL> <reason>\n' +
  "              the person's own, repeatable: treat that held comment of the shared login as\n" +
  '              answered for this run; one PR comment records each URL and reason before the\n' +
  '              merge, once you press Accept in the macOS dialog it shows (macOS only). The\n' +
  '              guard refuses it to every Claude tool call.\n' +
  'Run --dry-run first: it lists what changed since `pnpm check`, so you can ask for a re-run.\n' +
  'It holds a PR with an unresolved review thread; any comment or review summary by another\n' +
  'author (anyone but gh\'s own login and the PR\'s author) unless it is wholly a "no findings"\n' +
  'or a short approval ("LGTM", "looks good", "approved"); your own that read like a security\n' +
  'finding; each until a later PR comment by another author links it by its URL (a review: names\n' +
  'its id) and says "fixed in <sha>", "resolved in <sha>", "fixed by <sha|#PR|URL>", "not\n' +
  'applicable", "doesn\'t apply", "false positive" or "by design", raising no finding itself (an\n' +
  'acknowledgement like "will fix" or "+1" answers nothing); and a review requesting changes\n' +
  'until its author approves. A comment of the shared login is also answered by a later one of\n' +
  'its own that links it and says "fixed in <sha>" of one of the PR\'s own commits made after it\n' +
  "(checked with git), or by the person's --accept.";

const SHA = /^[0-9a-f]{7,40}$/i;

/** The options that take one value: `--name <value>` or `--name=<value>`. */
const VALUE_OPTIONS = [
  '--prepare',
  '--reviewed',
  '--checked',
  '--next',
  '--no-merge-check',
];

const PR_NUMBER = /^#?(\d+)$/;

/** A PR comment's link, as GitHub's "Copy link" gives it. */
const COMMENT_URL = /^https:\/\/\S+#issuecomment-\d+$/;

/** A reason of one line of plain text: no control or line-separator characters. */
const oneLine = (reason) =>
  Boolean(reason) &&
  !reason.startsWith('--') &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(reason);

/**
 * The arguments read left to right, each option taking its own value words, so no value (a
 * reason that starts with `--accept=`) is read as an option: `{ values, accept, plain, dryRun }`
 * (`values`: each VALUE_OPTIONS option given, by name; `accept`: every
 * `--accept <comment URL> <reason>` as `{ url, reason }`), or `{ error }`: an option given
 * twice, an --accept URL that isn't a comment link, its reason missing or not one line, or the
 * `--accept=` spelling (its reason would have no word of its own).
 */
function readArgs(argv) {
  const values = {};
  const accept = [];
  const plain = [];
  let dryRun = false;
  for (let at = 0; at < argv.length; at++) {
    const arg = argv[at];
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg.startsWith('--accept=')) {
      return { error: 'merge:pr: write --accept <comment URL> "<reason>".' };
    }
    if (arg !== '--accept') {
      const name = VALUE_OPTIONS.find(
        (option) => arg === option || arg.startsWith(`${option}=`),
      );
      if (!name) plain.push(arg);
      else if (name in values)
        return { error: `merge:pr: ${name} is given twice.` };
      else
        values[name] =
          arg === name ? (argv[++at] ?? '') : arg.slice(name.length + 1);
      continue;
    }
    const url = argv[at + 1] ?? '';
    const reason = argv[at + 2]?.trim() ?? '';
    if (!COMMENT_URL.test(url)) {
      return {
        error: `merge:pr: --accept takes a PR comment's URL (…#issuecomment-<id>), then the reason.`,
      };
    }
    if (!oneLine(reason)) {
      return {
        error: `merge:pr: --accept ${url} needs the reason, one line: why this comment needs no answer.`,
      };
    }
    if (accept.some((item) => item.url === url)) {
      return { error: `merge:pr: --accept ${url} is given twice.` };
    }
    accept.push({ url, reason });
    at += 2;
  }
  return { values, accept, plain, dryRun };
}

/**
 * `{ number, reviewed, checked, next, dryRun, noMergeCheck, accept }` from the arguments (`next`: another PR's
 * number, 'auto' or null), `{ prepare }` for `--prepare <N>` alone, or `{ error }` (with the
 * usage).
 */
export function parseMergeArgs(argv) {
  const read = readArgs(argv);
  if (read.error) return { error: `${read.error}\n${USAGE}` };
  const { values, accept, plain, dryRun } = read;
  if ('--prepare' in values) {
    const value = PR_NUMBER.exec(values['--prepare'])?.[1];
    if (
      !value ||
      Object.keys(values).length > 1 ||
      plain.length > 0 ||
      accept.length > 0 ||
      dryRun
    ) {
      return {
        error: `merge:pr: --prepare takes one PR number and nothing else.\n${USAGE}`,
      };
    }
    return { prepare: Number(value) };
  }
  const reviewed = values['--reviewed'] ?? null;
  const checked = values['--checked'] ?? null;
  const next = values['--next'] ?? null;
  const number = PR_NUMBER.exec(plain[0] ?? '')?.[1];
  if (!number || plain.length > 1) return { error: USAGE };
  let nextPr = null;
  if (next !== null) {
    const nextNumber = PR_NUMBER.exec(next)?.[1];
    nextPr = next === 'auto' ? 'auto' : nextNumber ? Number(nextNumber) : null;
    if (nextPr === null || nextPr === Number(number)) {
      return {
        error: `merge:pr: --next takes another PR's number, or auto.\n${USAGE}`,
      };
    }
  }
  if (!reviewed || !SHA.test(reviewed)) {
    return {
      error: `merge:pr: --reviewed <SHA> (7–40 hex characters) is required: the head the last clean review rounds read. A head that moved since is reviewed again before it merges.\n${USAGE}`,
    };
  }
  if (checked !== null && !SHA.test(checked)) {
    return {
      error: `merge:pr: --checked takes a SHA (7–40 hex characters).\n${USAGE}`,
    };
  }
  const reason = values['--no-merge-check']?.trim() ?? null;
  // One line of plain text: no control or line-separator characters reach the history.
  if ('--no-merge-check' in values && !oneLine(reason)) {
    return {
      error: `merge:pr: --no-merge-check takes the reason, one line, for the merge commit.\n${USAGE}`,
    };
  }
  return {
    number: Number(number),
    reviewed: reviewed.toLowerCase(),
    checked: checked?.toLowerCase() ?? null,
    next: nextPr,
    dryRun,
    noMergeCheck: reason,
    accept,
  };
}

/** The app whose check runs count: GitHub Actions, never another app posting the same name. */
export const CHECK_RUN_APP = 'github-actions';

/**
 * Why the head's check runs named `name` hold the merge, or null when they are green.
 * `runs`: GitHub's latest check run of each check suite on the head (`check_runs` of the
 * commit's check-runs, `filter=latest`), so a re-run replaces its own suite's run and nothing
 * else. Only GitHub Actions' runs on exactly this head count, and every one of them must be
 * green: a second workflow with a job of that name cannot stand in for a red or running one.
 * A workflow that has nothing to do for a change ends its run green too, so none at all means
 * the workflow never ran. `complete`: the listing held every run (else it holds the merge).
 */
export function checkRunProblem({ pr, runs, name, complete = true }) {
  const n = `PR #${pr.number}`;
  const head = String(pr.headRefOid).slice(0, 8);
  const override =
    'For an emergency only: --no-merge-check "<reason>" merges without it, the reason in the merge commit.';
  if (!complete) {
    return `GitHub listed only some of ${n}'s \`${name}\` check runs on ${head}: run this again, or look at them on GitHub. ${override}`;
  }
  const ours = (runs ?? []).filter(
    (r) =>
      r?.name === name &&
      r?.app?.slug === CHECK_RUN_APP &&
      r?.head_sha === pr.headRefOid,
  );
  if (ours.length === 0) {
    return `${n}'s head ${head} has no \`${name}\` check run: its workflow did not run for it. Push the head again or start the workflow by hand, then run this again. ${override}`;
  }
  const running = ours.find((r) => r.status !== 'completed');
  if (running) {
    return `${n}'s \`${name}\` check run on ${head} is ${running.status} (${running.html_url ?? 'no link'}): wait for it, then run this again. ${override}`;
  }
  const red = ours.find((r) => r.conclusion !== 'success');
  if (red?.conclusion === 'cancelled') {
    return `${n}'s \`${name}\` check run on ${head} was cancelled (${red.html_url ?? 'no link'}): re-run it, then run this again. ${override}`;
  }
  if (red) {
    return `${n}'s \`${name}\` check run on ${head} ended ${red.conclusion} (${red.html_url ?? 'no link'}): back to its agent. ${override}`;
  }
  return null;
}

/**
 * The files a PR changes that would make its check run its own: the workflows, their actions
 * and the kit's config. (merge:pr's own code is never the PR's: it runs only in the main
 * checkout, on the base; `checkoutProblem`.)
 */
export const SELF_CHECKED =
  /^(?:\.github\/(?:workflows|actions)\/|kit\.config\.json$)/;

/**
 * Why a PR's green check run cannot vouch for it, or null: a pull request runs its own copy of
 * the workflows, so one that changes them (or kit.config.json) could turn its own check green.
 * Such a PR merges once a person has read those changes, with --no-merge-check "<reason>".
 */
export function selfCheckedProblem({ pr, files, name }) {
  const own = files.filter((file) => SELF_CHECKED.test(file));
  if (own.length === 0) return null;
  return `PR #${pr.number} changes ${own.join(', ')}: its \`${name}\` check run is its own copy's, so it cannot vouch for these changes. Review them, then merge with --no-merge-check "<reason>" (say they were reviewed).`;
}

/**
 * Why merge:pr may not run from here, or null. It runs only in the main checkout (its git dir
 * is the common one, not a worktree's) and only that checkout's own code (`codeRoot`, the
 * folder the running script belongs to): a slot's copy would be its PR's, gate included.
 * All paths real (symbolic links resolved).
 */
export function checkoutProblem({ gitDir, commonDir, root, codeRoot }) {
  if (gitDir !== commonDir) {
    return `merge:pr runs only in the main checkout (${root}), never in a worktree: a slot's copy of it is its PR's. cd there and run it again.`;
  }
  if (codeRoot !== root) {
    return `merge:pr runs only its main checkout's own scripts (${root}/scripts), not ${codeRoot}'s.`;
  }
  return null;
}

/** Why this PR may not merge as it stands on GitHub, or null. */
export function prProblem(pr, reviewed) {
  const n = `PR #${pr.number}`;
  if (pr.state !== 'OPEN')
    return `${n} is ${String(pr.state).toLowerCase()}, not open.`;
  if (pr.isDraft)
    return `${n} is a draft: mark it ready only once its review rounds are clean.`;
  if (pr.mergeable === 'CONFLICTING') {
    return `${n} has conflicts with ${pr.baseRefName}: back to its agent, which merges the base, resolves them and reviews that fix itself.`;
  }
  if (pr.mergeable !== 'MERGEABLE') {
    return `GitHub hasn't worked out whether ${n} merges cleanly yet (mergeable: ${pr.mergeable}): run this again in a minute.`;
  }
  if (!String(pr.headRefOid).toLowerCase().startsWith(reviewed)) {
    return `${n}'s head is ${pr.headRefOid}, not the reviewed ${reviewed}: the commits since were never reviewed. Back to its agent for a review round on them, then merge that head.`;
  }
  return null;
}

/** The slot whose branch is `branch` (one per branch; agent-slot never makes two). */
export function slotForBranch(slots, branch) {
  return slots.find((slot) => slot?.branch === branch) ?? null;
}

/** What to say when the PR's head doesn't contain the latest base. */
export function behindBaseMessage({ pr, slot }) {
  const where = slot
    ? `In its slot "${slot.name}" (${slot.worktree}): git fetch origin && git merge origin/${pr.baseRefName}, then pnpm install and pnpm check on that head, push it, and review the merge diff.`
    : `Its branch ${pr.headRefName} has no slot here: merge origin/${pr.baseRefName} into it in a worktree (pnpm slot create <name> --branch ${pr.headRefName}), then pnpm install, pnpm check, push.`;
  return `PR #${pr.number}'s head doesn't contain the latest origin/${pr.baseRefName}: the checks ran on an older base. ${where}`;
}

/** Why the slot's worktree can't vouch for the PR head, or null (`slotHead`: its HEAD). */
export function slotHeadProblem({ pr, slot, slotHead }) {
  if (slotHead === pr.headRefOid) return null;
  return `The slot "${slot.name}" (${slot.worktree}) is at ${slotHead ?? 'an unknown commit'}, not the PR head ${pr.headRefOid}: commits that are only local, or a head pushed from elsewhere. Settle it with the agent before merging.`;
}

/** The merge commit's subject, as the history names merges: `Merge pull request #N: <title>`. */
export function mergeSubject(pr) {
  return `Merge pull request #${pr.number}: ${String(pr.title).trim()}`;
}

/** The issues the PR closes (its "Closes #N" lines, as GitHub links them). */
export function closedIssues(pr) {
  return (pr.closingIssuesReferences ?? [])
    .map((issue) => issue.number)
    .filter(Boolean);
}

/**
 * Whether a PR's head branch is one merge:pr never deletes: the main branch, the repository's default
 * branch (`defaultBranch`, null when unknown) or a base branch (`sprint-*`, the guard's
 * BASE_BRANCH): a `sprint-3` → `main` PR leaves `sprint-3` where it is.
 */
export function keepsHeadBranch(branch, defaultBranch) {
  return (
    BASE_BRANCH.test(branch) ||
    (Boolean(defaultBranch) && branch === defaultBranch)
  );
}

/**
 * The steps that change something, in order, each `{ key, label, cmd, args, cwd }`, or
 * `{ key, label, note }` for one that can't run and says why. `board`: GH_PROJECT_OWNER and
 * GH_PROJECT_NUMBER are set. `syncMain`: the main checkout is on the PR's base, and `mainDirty`
 * dirtyReason's answer for it (local changes: the merge goes ahead, the sync becomes a note), or
 * null. `defaultBranch`: the repository's default branch, or null when unknown.
 * `noMergeCheck`: the reason given for merging without the required check run, or null.
 */
export function mergeSteps({
  pr,
  root,
  slot,
  board,
  syncMain,
  mainDirty = null,
  defaultBranch = null,
  noMergeCheck = null,
}) {
  const base = pr.baseRefName;
  const issues = closedIssues(pr);
  const steps = [
    {
      key: 'merge',
      label: `merge PR #${pr.number} at ${pr.headRefOid.slice(0, 8)}`,
      cmd: 'gh',
      args: [
        'pr',
        'merge',
        String(pr.number),
        '--merge',
        '--match-head-commit',
        pr.headRefOid,
        '--subject',
        mergeSubject(pr),
        // Said in the history, not only in a terminal: merged without the required check run.
        ...(noMergeCheck
          ? [
              '--body',
              `Merged without the required check run (--no-merge-check): ${noMergeCheck}`,
            ]
          : []),
      ],
      cwd: root,
    },
  ];
  // Never `gh pr merge --delete-branch`: it removes clean worktrees. A fork's
  // branch is not origin's to delete. Whether GitHub still has it is asked after the merge (a
  // repository that deletes merged branches has already done it then): the flow skips it then.
  if (!pr.isCrossRepository && keepsHeadBranch(pr.headRefName, defaultBranch)) {
    steps.push({
      key: 'branch',
      label: 'branch',
      note: `${pr.headRefName} is a base branch (${mainBranch}, sprint-*, or the default): left on GitHub.`,
    });
  } else if (!pr.isCrossRepository) {
    steps.push({
      key: 'branch',
      label: `delete ${pr.headRefName} on GitHub (unless GitHub already did)`,
      cmd: 'git',
      args: ['push', 'origin', '--delete', pr.headRefName],
      cwd: root,
    });
  }
  if (issues.length === 0) {
    steps.push({
      key: 'board',
      label: 'board',
      note: 'the PR closes no issue: set the board yourself.',
    });
  } else if (!board) {
    steps.push({
      key: 'board',
      label: 'board',
      note: `GH_PROJECT_OWNER / GH_PROJECT_NUMBER aren't set (pnpm setup:board writes them): set ${issues.map((i) => `#${i}`).join(' ')} to Done yourself.`,
    });
  } else {
    // Adds an issue that isn't on the board yet, then sets it.
    steps.push({
      key: 'board',
      label: `board: ${issues.map((i) => `#${i}`).join(' ')} → Done`,
      cmd: 'bash',
      args: ['scripts/set-project-status.sh', 'Done', ...issues.map(String)],
      cwd: root,
    });
  }
  if (slot) {
    steps.push({
      key: 'slot',
      label: `remove the slot "${slot.name}"`,
      cmd: 'node',
      args: ['scripts/agent-slot.mjs', 'remove', slot.name],
      cwd: root,
    });
  }
  steps.push(
    syncMain && mainDirty
      ? {
          key: 'sync',
          label: 'sync',
          note: `not run: ${mainDirty} Then run pnpm sync:main (it fast-forwards to origin/${base}, then check:changed).`,
        }
      : syncMain
        ? {
            key: 'sync',
            label: `sync the main checkout to origin/${base} (then check:changed)`,
            cmd: 'node',
            args: ['scripts/sync-main.mjs', '--base', base],
            cwd: root,
          }
        : {
            key: 'sync',
            label: 'sync',
            note: `the main checkout isn't on ${base}: run pnpm check on origin/${base} in a worktree of it.`,
          },
  );
  return steps;
}

/** A step as one line to run by hand. */
export function stepLine(step) {
  if (step.note) return `${step.label}: ${step.note}`;
  const words = [step.cmd, ...step.args].map((word) =>
    /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`,
  );
  return `${step.cwd ? `(cd '${step.cwd}' && ` : '('}${words.join(' ')})`;
}

/** What is left to do after the step at `index` stopped the run, as lines. */
export function remainingLines(steps, index) {
  return steps.slice(index + 1).map((step) => `  ${stepLine(step)}`);
}

/** The reminders after a merge. */
export const AFTER_MERGE = [
  'Now: check every other open PR is still conflict-free (gh pr list), and notify the person.',
];
