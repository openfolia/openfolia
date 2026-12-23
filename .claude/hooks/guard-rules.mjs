// What the PreToolUse guard (.claude/hooks/pre-tool-use.mjs) blocks, as a pure function so
// scripts/__tests__/claude-hooks.test.ts can pin every case. Each rule is a project rule a
// session could break by accident; the reason tells Claude what to do instead.
//
// Threat model: the guard prevents mistakes agents make in good faith, and catches the obvious
// tricks (a wrapper in front, a string handed to a shell, a glob for a file name). It is not a
// sandbox against a determined adversary: a script file that runs another, or a name built at
// run time, gets around it, and the real layers are auto mode's classifier (or the person's
// prompts) and the review loop. Within that, when it can't tell what a command does, its default
// is to read more (every word that could be a command is checked as one) or to block, never to
// allow. The pre-tool-use.mjs wrapper itself fails open on an error of its own, so a broken
// hook never stops a session.
//
// Known limits (deliberately not covered, so a review can skip them): a name built at run time
// (`node "scripts/$X.mjs"`, `pnpm "$S"`); code that assembles a command from fragments
// (`['sync', 'main'].join(':')`, a string decoded or concatenated before it runs); a script or
// file written now and run in a later tool call (each call is read on its own); anything that
// takes deliberate obfuscation to get past a rule (an alias, a function, a copy of a script
// under another name, a symlink to a blocked file). Fixing one of these needs a sandbox, not
// another pattern here.
//
// Long on purpose (one file, one decision function): the rules share the command parsing and
// the ctx, and the tests pin each by its case; splitting it is its own change.
import path from 'node:path';

import {
  COORDINATOR,
  UNKNOWN_OPTION,
  coordinatorScript,
  runsNothing,
} from './coordinator-scripts.mjs';
import { guardConfig } from './kit-config.mjs';
import { managerOptionIsFlag, packageScript } from './package-scripts.mjs';
import { simpleCommands } from './shell-words.mjs';
import { subagentFileReason, subagentReason } from './subagent-rules.mjs';

/** The project's main branch (kit.config.json), named in a reason; no rule reads it. */
const { mainBranch } = guardConfig();

/**
 * @typedef {object} GuardContext
 * @property {string} cwd The directory the tool runs in.
 * @property {(dir: string) => boolean} isMainCheckout Whether `dir` is inside the main checkout
 *   (not a linked worktree) of a repository.
 * @property {(dir: string) => boolean} agentWorktreesActive Whether the repository at `dir`
 *   has agent worktrees under .claude/worktrees/ (parallel agents are working).
 * @property {() => boolean | null} [projectWorktreesActive] Whether the hook's own repository
 *   (resolved from the hook's project root, not from the command's directory) has agent
 *   worktrees; null or missing when that can't be told.
 * @property {(worktree: string) => string | null} [worktreeBranch] The branch checked out in a
 *   worktree (`git branch --show-current`), or null (detached, or unknown): the one branch a
 *   subagent working there may push.
 * @property {string} [home] For `~` in paths.
 * @property {(file: string) => string | null} [readFile] A file's text (null: none, or too
 *   big): the script files a command runs, read for merge:pr's --accept.
 * @property {(file: string) => string | null} [realpath] A file's real path (null: none).
 * @property {string} [projectRoot] The hook's own repository (its main checkout), real path.
 */

/** Env files that never hold secrets: the templates that list the variable names. */
const SAFE_ENV_FILES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
]);

/** `.env`, `.env.local`, `.env.production.local`, …: the person's own secrets. */
export function isSecretEnvFile(file) {
  const base = path.basename(String(file));
  return /^\.env(\.[\w.-]+)?$/.test(base) && !SAFE_ENV_FILES.has(base);
}

const WORKTREE = /^(.*\/\.claude\/worktrees\/[^/]+)(\/|$)/;

/** The agent worktree (`…/.claude/worktrees/<name>`) a path is in, or null. */
export function worktreeOf(file) {
  return WORKTREE.exec(file)?.[1] ?? null;
}

const REASONS = {
  secretEnv:
    'Blocked: never read or print .env / .env.local (secrets). Use .env.example for the variable names.',
  printEnv:
    'Blocked: printing the whole environment can show secrets. Print the one non-secret variable you need (echo "$NAME").',
  slotEnv:
    "Blocked: a worktree's .env / .env.local is the slot's own, written by the slot tool (`pnpm slot create <name>`, scripts/agent-slot.mjs), never by hand. If a value in it is wrong, say so to the coordinator; a new variable goes into .env.example.",
  pkill:
    "Blocked: never `pkill -f` (it kills other sessions' servers, and the person's own). Stop your own server by its port: kill $(lsof -tiTCP:<port> -sTCP:LISTEN).",
  unknownDir:
    "Blocked: can't tell which checkout this runs in (a cd, pushd, env -C, git -C or --git-dir to a path built from a variable, `~`, `-` or a command substitution), and agents are working in .claude/worktrees/, so a git checkout/switch/merge/pull may hit the person's main checkout. Use a literal path.",
  mainCheckoutGit: `Blocked: agents are working in .claude/worktrees/, so the main checkout is the person's own: no git checkout/switch/merge/pull there. To bring it up to origin/${mainBranch}, run \`pnpm sync:main\` (a fast-forward only, refusing local changes, then \`pnpm check:changed\` on what it brought in; \`--base <branch>\` for another base). Otherwise work in your worktree (\`pnpm slot create <name>\`); to check a base branch, use a worktree of it.`,
  heredocBody:
    'Blocked: a PR or issue text never goes through a here-document. Write it with the Write tool to <your worktree>/.factory-tmp/<name>.md (git-ignored), then pass `--body-file <that file>`.',
  pipedShell:
    "Blocked: piping into a shell: the guard can't read what it runs (only an echo/printf of literal text, or a here-document, is read). Write the commands out instead.",
  tooDeep:
    'Blocked: strings handed to a shell are nested too deep to read (bash -c inside bash -c, …, past 8 levels). Run the inner command directly.',
  accept:
    'Blocked: --accept is the person\'s: they run it themselves, `! pnpm merge:pr … --accept <URL> "<reason>"` in the prompt or in their own terminal, and confirm it in the dialog it shows. Ask the person; never offer to run it. (Any command that runs something and names merge:pr and the --accept option, or runs a script file or package script that does, counts.)',
  pty: "Blocked: merge:pr beside a pseudo-terminal tool (script, expect, unbuffer, socat, tmux, screen, a pty module): its --accept confirmation is the person's. Run merge:pr on its own.",
  gui: "Blocked: GUI scripting (osascript, cliclick, shortcuts, automator, swift, `System Events`, CGEvent, AXUIElement) is refused to every Claude tool call: it could press the person's own confirmations, such as merge:pr's --accept dialog. If you need it, ask the person.",
  unreadable:
    "Blocked: this runs a file (or a package.json script) the guard can't read in full (too big to read or scan, or a package.json that isn't JSON), so it can't tell whether it runs merge:pr's --accept or GUI scripting. Run it yourself, or ask the person.",
  runnerOption:
    "Blocked: a package runner (npx, pnpm exec, npm exec, …) with an option before its command that the guard doesn't know takes no value, so it can't tell which file runs. Put the option after the command, or run the command directly.",
  loadVar:
    'Blocked: an env assignment in front that makes an interpreter load code or modules from elsewhere (RUBYOPT, PERL5OPT, PYTHONPATH, PYTHONSTARTUP, NODE_PATH, LD_PRELOAD, DYLD_*, …; on a line naming merge:pr or --accept, any *OPT*, *PATH* or *STARTUP* variable, except PLAYWRIGHT_BROWSERS_PATH, NX_DAEMON and SKIP_POST_MERGE_CHECK). Run the command without it.',
  coordinatorCopy:
    "Blocked: a file named like merge:pr's or sync:main's (merge-pr*.mjs, sync-main*.mjs) that isn't the repository's own scripts/ copy. Run the repository's own: pnpm merge:pr / pnpm sync:main.",
  otherPackage:
    "Blocked: a package script that may run in another package (--filter, --workspace, -r, yarn workspace, a directory or workspace option after the script name, an npm_config_*/PNPM_*/YARN_*/BUN_* assignment or a wrapper's change of directory in front, …): the guard reads only the package.json of the directory the command runs in (or the one -C/--dir/--prefix/--cwd names before the script). cd into that package and run the script there.",
  mergeUnreadable:
    "Blocked: this merge:pr command has words the guard can't read as written (a `$`, a backtick, a glob or brace character, or arguments fed by another command such as xargs), so it can't tell whether it passes --accept. Write its arguments out literally.",
};

/** merge:pr by any of its names: the npm script, its files (scripts/merge-pr*.mjs). */
const MERGE_NAME = /merge[:-]pr/i;
/**
 * merge:pr's person-only option as its own word (`--accept`, `--accept=…`), in any spelling the
 * guard reads; the bare word ("-t accept", a slot named merge-accept) is no option.
 */
const ACCEPT = /(?<![\w-])--accept(?![\w-])/i;
/**
 * The word in a file's or package script's text (a wrapper that names merge:pr): any accept
 * (not "accepted"), since code can build the option from pieces (`'-' + '-accept'`).
 */
const ACCEPT_TEXT = /accept(?![a-z])/i;
/** Package-manager options that name the directory whose package.json runs. */
const DIR_OPTION = /^(?:-C|--dir|--prefix|--cwd)$/;
const DIR_OPTION_VALUE = /^(?:(?:--dir|--prefix|--cwd)=|-C=?)(.+)$/;
/**
 * Package-manager options (and yarn's `workspace`) that pick other packages' package.json, which
 * the guard can't name; pnpm's `-w` (the workspace root) is found instead (scriptDir).
 */
const OTHER_PACKAGE =
  /^(?:--filter|--filter-prod|-F|--workspace|--workspaces|-ws|-r|--recursive|--include-workspace-root|workspace|--userconfig|--globalconfig)(?:=|$)|^-F.|^-w./;
/**
 * A directory or workspace option after the script name (before a `--`): npm reads its own
 * options there too, so it may pick another package.json. Refused, not resolved.
 */
const PACKAGE_OPTION_AFTER =
  /^(?:-C|--dir|--prefix|--cwd|--filter|--filter-prod|-F|--workspace|--workspaces|--workspace-root|--include-workspace-root|-w|-ws|-r|--recursive)(?:=|$)|^-[CFw]./;
/**
 * In front of a package-script run: a package manager's own settings (`npm_config_prefix=…`,
 * `PNPM_…`, yarn's and bun's), or a wrapper's change of directory (`env -C`, `sudo -D`,
 * `--chdir`), which can pick another package.json than the one the guard reads.
 */
const PACKAGE_PREFIX = {
  test: (word) =>
    MANAGER_SETTING.test(word) ||
    /^(?:-C|-D|--chdir)(?:=|$)|^-[CD]./.test(word),
};
/** A package manager's own setting (`npm_config_prefix=…`, `PNPM_…`), in any case. */
const MANAGER_SETTING = /^(?:npm_config_|pnpm_|yarn_|bun_)\w*(?:=|$)/i;

/**
 * The directory whose package.json a package manager's options (`before`, the words between
 * the manager and its script) run a script of: `dir`, or the one `-C`/`--dir`/`--prefix`/`--cwd`
 * names, or pnpm's workspace root for `-w`/`--workspace-root` (the nearest folder up with a
 * pnpm-workspace.yaml); null when it picks packages the guard can't name (OTHER_PACKAGE, npm's
 * `-w <name>`) or the root isn't found.
 */
function scriptDir(manager, before, dir, ctx) {
  let at = dir;
  for (let i = 0; i < before.length; i++) {
    const word = before[i];
    const glued = DIR_OPTION_VALUE.exec(word);
    if (DIR_OPTION.test(word) && before[i + 1] !== undefined)
      at = resolvePath(at, before[++i], ctx);
    else if (glued) at = resolvePath(at, glued[1], ctx);
    else if (OTHER_PACKAGE.test(word)) return null;
    else if (word === '-w' || word === '--workspace-root') {
      // npm's -w names a workspace; pnpm's is the root (package-scripts.mjs OWN).
      if (manager !== 'pnpm' || !ctx.readFile) return null;
      let root = at;
      while (ctx.readFile(path.join(root, 'pnpm-workspace.yaml')) == null) {
        if (path.dirname(root) === root) return null;
        root = path.dirname(root);
      }
      at = root;
    }
  }
  return at;
}
/** Wrapper options that change the directory, the user or how the rest is split. */
const MOVING_OPTIONS = new Set(['-C', '-D', '--chdir', '-S', '--split-string']);

/**
 * Whether a package script's prefix keeps the directory and user the guard reads: no sudo or
 * doas, none of MOVING_OPTIONS, and env with no option but `-u NAME` (a bundle such as
 * `env -iC dir` is not plain). Other wrappers' options (`nice -n5`, `caffeinate -i`,
 * `timeout --foreground`) and words (`xargs`, `do`) change neither.
 */
function plainPrefix(prefix) {
  let wrapper = null;
  for (let i = 0; i < prefix.length; i++) {
    const word = prefix[i];
    if (word === 'sudo' || word === 'doas') return false;
    if (WRAPPERS.has(word)) wrapper = word;
    else if (word.startsWith('-') && MOVING_OPTIONS.has(word)) return false;
    // env changes the directory or splits its words by options (bundled too: `-iC dir`):
    // only `-u NAME`/`--unset NAME` is read exactly.
    else if (wrapper === 'env' && word.startsWith('-')) {
      if (word !== '-u' && word !== '--unset') return false;
      i++;
    }
  }
  return true;
}

/** Subcommands that run a script in every package, per manager (`pnpm m` is pnpm's `multi`). */
const CROSS_PACKAGE = {
  pnpm: new Set(['recursive', 'multi', 'm']),
  yarn: new Set(['workspaces']),
};
/** The words after which a manager's next word is a script's name (package-scripts.mjs RUN). */
const RUN_WORDS = new Set(['run', 'run-script', 'rum', 'urn']);
/** Characters the shell expands: the word as written isn't what the command gets. */
const EXPANDS = /[$`*?[\]{}\\]/;
/**
 * pre-tool-use.mjs's readFile text for a file too big to read or scan: running it is refused
 * (fail closed).
 */
export const TOO_BIG = '\u0000(too big for the guard to read)';

/** Tools that give a command a pseudo-terminal, or type into one (python's `pty` by text). */
const PTY_TOOLS = new Set(
  'script expect unbuffer socat tmux screen zpty empty pty osascript cliclick'.split(
    ' ',
  ),
);
const PTY_TEXT = /\bpty\b|openpty|forkpty|node-pty/i;
/**
 * GUI scripting: what can press a dialog's button for the person. The tools by name where a
 * command may run them (Shortcuts, Automator, and Swift, which reaches the event and
 * accessibility APIs); in text, also what code calls them by: Quartz events and event taps
 * (CGEvent*, kCGEvent*), the accessibility API (AXUIElement*), `shortcuts run`. The bare word
 * "shortcuts" (the docs generate keyboard-shortcut pages) and "swift" are no text to go by.
 * GUI_TOOLS count as any word's last segment; GUI_NAMES (common words: the editor has a
 * shortcuts/ folder) as the bare word anywhere, and by last segment only as the command run
 * (`/usr/bin/shortcuts`, `./bin/swift`: guiReason).
 */
const GUI_TOOLS = new Set(['osascript', 'cliclick']);
const GUI_NAMES = new Set(['shortcuts', 'automator', 'swift']);
/** Whether a word of a command that may run something names a GUI scripting tool. */
const guiWord = (word) =>
  GUI_TOOLS.has(path.basename(word)) || GUI_NAMES.has(word);
const GUI_TEXT =
  /system\s+events|\bosascript\b|\bcliclick\b|\bautomator\b|\bshortcuts\s+run\b|CGEvent|AXUIElement/i;
/** The repository's own coordinator scripts: scripts/ of the main checkout or a slot. */
const OWN_COORDINATOR =
  /^(?:\/\.claude\/worktrees\/[^/]+)?\/scripts\/(?:merge-pr|sync-main)(?:-[\w.-]*)?\.mjs$/;

/**
 * Whether `file` (absolute) is the repository's own copy of a coordinator script, by its real
 * path under ctx.projectRoot (fail closed: unknown is not).
 */
function ownCoordinatorFile(file, ctx) {
  const real = ctx.realpath?.(file);
  const root = ctx.projectRoot;
  return (
    typeof real === 'string' &&
    typeof root === 'string' &&
    real.startsWith(`${root}/`) &&
    OWN_COORDINATOR.test(real.slice(root.length))
  );
}

/** The words of the commands on a line that may run something (runsNothing: not a reader). */
function runningWords(commands) {
  return allCommands(commands).flatMap((c) => {
    if (c.subshell) return [];
    const words = stripPrefix(c.words);
    const prefix = c.words.slice(0, c.words.length - words.length);
    return runsNothing(words, prefix) && !c.inner?.length ? [] : c.words;
  });
}

/**
 * merge:pr beside a pseudo-terminal tool on the line (any word of a command that may run
 * something: `xargs script …`, `find -exec tmux …`, `pnpm exec expect …`): its --accept
 * confirmation is the person's.
 */
function ptyReason(commands, command) {
  const text = lineText(commands, command);
  if (!MERGE_NAME.test(text)) return null;
  const pty =
    PTY_TEXT.test(text) ||
    runningWords(commands).some((word) => PTY_TOOLS.has(path.basename(word)));
  return pty ? REASONS.pty : null;
}

/**
 * GUI scripting, on any line: osascript or cliclick where a command may run it, or
 * `System Events` in a command that runs something (it can click merge:pr's --accept dialog).
 * merge:pr's own osascript is no Bash tool call, so this never meets it.
 */
function guiReason(commands, command) {
  const words = runningWords(commands);
  if (words.length === 0) return null;
  // In command position, GUI_NAMES count by basename too (`./bin/swift`).
  const runsGuiName = allCommands(commands).some((c) => {
    const [name] = stripPrefix(c.words);
    return name !== undefined && GUI_NAMES.has(path.basename(name));
  });
  return words.some(guiWord) ||
    runsGuiName ||
    GUI_TEXT.test(lineText(commands, command))
    ? REASONS.gui
    : null;
}

/**
 * A line that runs a package script and also exports settings for it: `export`, `declare -x`
 * or `typeset -x` of a package manager's setting (or of a name the guard can't read), `set`
 * with `-a`/`-k` (bundled too) or `-o allexport`/`-o keyword`, or `source`/`.` of a file. An
 * npm_config_* or PNPM_* set so can pick another package.json, so the line is refused rather
 * than read. Other exports (`export CI=1`) and options (`set -euo pipefail`) pass.
 */
function packageLineReason(commands) {
  const lines = allCommands(commands).map((c) => stripPrefix(c.words));
  const runsScript = lines.some(
    (w) => w.length > 0 && packageScript(path.basename(w[0]), w.slice(1)),
  );
  if (!runsScript) return null;
  // The names exported (before any `=`): a manager's setting, or one the shell expands.
  const setting = (words) =>
    words.some((w) => {
      const name = w.split('=')[0];
      return (
        !w.startsWith('-') && (MANAGER_SETTING.test(name) || EXPANDS.test(name))
      );
    });
  const exports = lines.some(([name, ...rest]) => {
    if (name === 'source' || name === '.') return true;
    if (name === 'export') return setting(rest);
    // zsh reads an option's name in any case and with underscores (`ALL_EXPORT`).
    const exporting = (w) =>
      !/^\w+$/.test(w ?? '') ||
      /^(?:no)?(?:allexport|keyword)$/.test(w.toLowerCase().replace(/_/g, ''));
    if (name === 'set')
      return rest.some(
        (w, i) =>
          /^[-+]\w*[ak]/.test(w) ||
          (/^[-+]\w*o$/.test(w) && exporting(rest[i + 1])),
      );
    if (name === 'setopt') return rest.some(exporting);
    if (name === 'declare' || name === 'typeset')
      return rest.some((w) => /^-\w*x/.test(w)) && setting(rest);
    return false;
  });
  return exports ? REASONS.otherPackage : null;
}

/** A line's text as written and as the shell gets it (quotes removed, `$'…'` decoded). */
function lineText(commands, command) {
  const words = allCommands(commands).flatMap((c) => c.words);
  // zsh drops the backslash of an escape bash keeps (`$'mer\ge:pr'`): both readings count.
  return [
    command,
    command.replace(/\\/g, ''),
    ...words,
    ...words.map((w) => w.replace(/\\/g, '')),
  ].join('\n');
}

/** Commands that run the script file named among their operands (`source` reads it in). */
const FILE_RUNNERS = new Set(
  'sh bash zsh dash ksh mksh fish node nodejs bun deno tsx ts-node vite-node python python3 perl ruby php source .'.split(
    ' ',
  ),
);

/**
 * merge:pr's --accept is the person's alone (scripts/merge-pr-plan.mjs): a Bash call that runs
 * something and whose text names merge:pr (or one of its files) and the --accept option (ACCEPT),
 * nested strings and variables included, is refused, in every session. The person types it
 * with `!`, which runs no tool call and so no PreToolUse hook.
 */
function acceptLineReason(commands, command) {
  const text = lineText(commands, command);
  // Only on a line of plain words (paths, names, options: `-t accept`, a slot named
  // merge-accept) is the option needed as its own word. A word with anything else in it (a
  // space, a quote, a `+`, a parenthesis, …) may be code that builds the option from pieces
  // (`python3 -c "…'-'+'-accept'…"`), so there any accept counts.
  const plain = allCommands(commands).every((c) =>
    c.words.every((word) => /^[\w./:@=,-]*$/.test(word)),
  );
  const accepts = plain ? ACCEPT.test(text) : ACCEPT_TEXT.test(text);
  if (!MERGE_NAME.test(text) || !accepts) return null;
  const runs = allCommands(commands).some((c) => {
    if (c.subshell) return false;
    if (c.inner?.length || c.tooDeep || c.pipedShell) return true;
    const words = stripPrefix(c.words);
    return !runsNothing(words, c.words.slice(0, c.words.length - words.length));
  });
  return runs ? REASONS.accept : null;
}

/**
 * One command that runs merge:pr: refused when a word of it says accept once the shell has
 * removed its quotes (`--acc""ept`), and, outside a subagent (whom the merge rule refuses
 * anyway), when the guard can't read its words as the script gets them (EXPANDS, or arguments
 * from the command in front: `xargs pnpm merge:pr …`).
 */
function mergeArgsReason(words, prefix, later, subagent) {
  const target = coordinatorScript(words, prefix);
  const merge =
    target === 'merge:pr' ||
    (target === UNKNOWN_OPTION && MERGE_NAME.test(words.join(' ')));
  if (!merge) return null;
  const all = [...prefix, ...words];
  if (all.some((word) => ACCEPT.test(word))) return REASONS.accept;
  // One of the coordinator's settings in front whose value starts with the home directory
  // reads as written (`PLAYWRIGHT_BROWSERS_PATH=$HOME/…`); every other `$` stays unreadable.
  const read = [
    ...prefix.map((word) =>
      MERGE_LINE_VARS.test(word)
        ? word.replace(/^(\w+=)(?:\$HOME|\$\{HOME\})(?=\/|$)/, '$1')
        : word,
    ),
    ...words,
  ];
  if (!subagent && (later || read.some((word) => EXPANDS.test(word))))
    return REASONS.mergeUnreadable;
  return null;
}

/** Runner options whose value is a file the runner loads as code. */
const LOAD_FILE_OPTIONS = new Set([
  '--require',
  '-r',
  '--import',
  '--loader',
  '--experimental-loader',
  '--preload',
  '--rcfile',
  '--init-file',
]);
/** Env variables that name a file a shell or Node loads as code. */
const LOAD_FILE_VARS = /^(BASH_ENV|ENV|ZDOTDIR|NODE_OPTIONS)=([\s\S]*)$/;

/** Variables that make an interpreter or the loader take code from elsewhere: refused in front. */
const LOAD_VARS =
  /^(RUBYOPT|RUBYLIB|PERL5OPT|PERL5LIB|PERLLIB|PERL5DB|PYTHONPATH|PYTHONSTARTUP|PYTHONHOME|PYTHONUSERBASE|PYTHONINSPECT|NODE_PATH|NODE_REPL_EXTERNAL_MODULE|LD_PRELOAD|LD_LIBRARY_PATH|LD_AUDIT|DYLD_\w+|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|PROMPT_COMMAND|BASH_FUNC_\w+)=/;
/**
 * On a line naming merge:pr or --accept, any variable of these shapes in front is refused too,
 * except exactly the coordinator's own (MERGE_LINE_VARS).
 */
const LOAD_SHAPED_VAR = /^\w*(OPT|PATH|STARTUP)\w*=/i;
/** The settings the coordinator's merge line carries, allowed in front of merge:pr. */
const MERGE_LINE_VARS =
  /^(?:PLAYWRIGHT_BROWSERS_PATH|NX_DAEMON|SKIP_POST_MERGE_CHECK)=/;
/** npx's flags known to take no value (anything else before the command is refused). */
const RUNNER_NO_VALUE = new Set([
  '-y',
  '--yes',
  '--no',
  '--no-install',
  '-q',
  '--quiet',
  '-s',
  '--silent',
  '--prefer-offline',
  '--offline',
]);
const MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/**
 * The manager options known to take no value, per manager (npm's `-w` and bun's `-r` take
 * one, so they aren't shared). Any other option before exec/x/dlx is refused.
 */
const MANAGER_NO_VALUE = {
  pnpm: new Set([
    '-r',
    '--recursive',
    '-w',
    '--workspace-root',
    '--parallel',
    '-s',
    '--silent',
  ]),
};
/** The subcommands that run a package's bin. */
const EXEC = ['exec', 'x', 'dlx'];
/** Manager options known to take the next word as their value (the rest, see MANAGER_NO_VALUE). */
const MANAGER_VALUE = new Set([
  '--filter',
  '-F',
  '-C',
  '--dir',
  '--prefix',
  '--cwd',
  '--workspace',
  '--reporter',
  '--loglevel',
]);
/** Runner options known to take the next word as their value: the package to install. */
const RUNNER_VALUE = new Set(['-p', '--package']);
const RUNNERS = new Set(['npx', 'pnpx', 'bunx']);

/**
 * Where a package runner's command starts in `words` (past `npx`, or `pnpm exec`, and the
 * runner's flags), `-1` when an option the guard doesn't know comes first (its value could be
 * the command: fail closed), or null when the words run no package runner. A manager with
 * options before `exec|x|dlx` (`pnpm -C dir exec …`) is one too.
 */
function runnerCommandStart(words) {
  const name = path.basename(words[0] ?? '');
  let i;
  if (RUNNERS.has(name)) i = 1;
  else if (MANAGERS.has(name)) {
    // The manager's own options, read past (a value option takes the next word).
    const noValue = MANAGER_NO_VALUE[name] ?? new Set();
    const execIn = (from, to) =>
      words.slice(from, to).some((word) => EXEC.includes(word));
    let k = 1;
    for (; k < words.length && words[k].startsWith('-'); k++) {
      const option = words[k].split('=')[0];
      if (MANAGER_VALUE.has(option) && !words[k].includes('=')) k++;
      else if (!noValue.has(option) && !MANAGER_VALUE.has(option)) {
        // An option it doesn't know: its value might be the subcommand (fail closed).
        return execIn(k + 1) ? -1 : null;
      }
    }
    if (!EXEC.includes(words[k])) {
      // A value option took exec/x/dlx as its value: maybe it takes none (fail closed).
      return execIn(1, k) ? -1 : null;
    }
    i = k + 1;
  } else return null;
  for (; i < words.length && words[i].startsWith('-'); i++) {
    if (words[i] === '--') return i + 1;
    // A shell string (`-c '…'`): shell-words.mjs reads it as commands of its own.
    if (/^(-c|--call|--shell-mode)(=|$)/.test(words[i])) return words.length;
    // Only asks (`npx --version`): runs no command.
    if (/^(-v|--version|-h|--help)$/.test(words[i])) return words.length;
    const option = words[i].split('=')[0];
    if (RUNNER_VALUE.has(option)) {
      if (!words[i].includes('=')) i++;
    } else if (!RUNNER_NO_VALUE.has(option)) return -1;
  }
  return i;
}

/**
 * The files a command loads or runs as code: its own path (`./x.sh`), each operand of a
 * FILE_RUNNERS command (behind a package runner too: `pnpm exec bash x.sh`), the value of a
 * load option (`--require=x.cjs`, `--import x.mjs`, `--rcfile x`), and the files a BASH_ENV,
 * ENV, ZDOTDIR or NODE_OPTIONS assignment in front names. Null when a package runner's
 * command can't be told (runnerCommandStart: an option it doesn't know before it).
 */
function codeFiles(words, prefix) {
  const files = [];
  for (const word of prefix) {
    const match = LOAD_FILE_VARS.exec(word);
    if (!match) continue;
    if (match[1] === 'NODE_OPTIONS') {
      const loaded = codeFiles(['node', ...match[2].split(/\s+/)], []);
      if (loaded === null) return null;
      files.push(...loaded);
    } else files.push(match[2]);
  }
  let rest = words;
  for (
    let start = runnerCommandStart(rest);
    start !== null;
    start = runnerCommandStart(rest)
  ) {
    if (start === -1) return null;
    rest = rest.slice(start);
  }
  if (rest.length === 0) return files;
  if (rest[0].includes('/')) files.push(rest[0]);
  if (!FILE_RUNNERS.has(path.basename(rest[0]))) return files;
  for (let i = 1; i < rest.length; i++) {
    const word = rest[i];
    const eq = word.indexOf('=');
    const option = eq > 0 ? word.slice(0, eq) : word;
    if (LOAD_FILE_OPTIONS.has(option))
      files.push(eq > 0 ? word.slice(eq + 1) : (rest[++i] ?? ''));
    else if (!word.startsWith('-')) files.push(word);
  }
  return files;
}

/**
 * A wrapper written to get past mergeArgsReason: a file the command loads or runs as code
 * (codeFiles), or the package.json script a package manager runs (one level, from the
 * directory it runs in), that names merge:pr, when it or the command line says accept (a
 * w.sh holding `pnpm merge:pr "$@"`, run with --accept after it). A file whose real path is one
 * of merge:pr's own (a symlink to it too) is merge:pr itself: the line's accept counts. A file
 * of such a name that isn't the repository's own scripts/ copy (ownCoordinatorFile, by real
 * path) is refused, and so is a file that scripts the GUI (GUI_TEXT) or is too big to read or
 * scan (TOO_BIG).
 */
function acceptScriptReason(words, prefix, dir, ctx) {
  if (words.length === 0) return null;
  const line = [...prefix, ...words];
  const runs = !runsNothing(words, prefix);
  if (runs && prefix.some((word) => LOAD_VARS.test(word)))
    return REASONS.loadVar;
  if (
    runs &&
    line.some((word) => MERGE_NAME.test(word) || ACCEPT.test(word)) &&
    prefix.some(
      (word) => LOAD_SHAPED_VAR.test(word) && !MERGE_LINE_VARS.test(word),
    )
  )
    return REASONS.loadVar;
  const loaded = codeFiles(words, prefix);
  if (loaded === null) return REASONS.runnerOption;
  const lineAccepts = line.some((word) => ACCEPT.test(word));
  // A file or package script that names merge:pr can build the option from a bare word it is
  // given (`bash w.sh accept`, `"--$1"`): there any accept on the line counts.
  const lineSaysAccept = line.some((word) => ACCEPT_TEXT.test(word));
  /** Why a file's (or package script's) text refuses the command, or null. */
  const textReason = (text) => {
    if (text === TOO_BIG) return REASONS.unreadable;
    if (typeof text !== 'string') return null;
    if (GUI_TEXT.test(text)) return REASONS.gui;
    return MERGE_NAME.test(text) && (lineSaysAccept || ACCEPT_TEXT.test(text))
      ? REASONS.accept
      : null;
  };
  for (const operand of loaded) {
    const file = resolvePath(dir, operand, ctx);
    const real = ctx.realpath?.(file) ?? file;
    if (
      COORDINATOR.file(path.basename(file)) ||
      COORDINATOR.file(path.basename(real))
    ) {
      if (!ownCoordinatorFile(file, ctx)) return REASONS.coordinatorCopy;
      if (lineAccepts) return REASONS.accept;
    } else {
      const reason = textReason(ctx.readFile?.(file));
      if (reason) return reason;
    }
  }
  const run = packageScript(path.basename(words[0]), words.slice(1));
  const manager = path.basename(words[0]);
  // A package script the guard can't pin to one package.json is refused, not parsed further:
  // an option before its name the tables don't know exactly (an abbreviation too), any
  // option in front (a wrapper's: `env -iC dir`, `sudo -D dir`), npm settings in front, and
  // for npm, which reads its own options after the name too, any it doesn't know as a flag.
  if (run?.unknown) return REASONS.otherPackage;
  if (
    run?.script &&
    (prefix.some((word) => PACKAGE_PREFIX.test(word)) || !plainPrefix(prefix))
  )
    return REASONS.otherPackage;
  // The manager's words before the script's name (not the name itself).
  const before = run?.script
    ? words.slice(1, words.length - run.args.length - 1)
    : [];
  // A subcommand that runs a script in every package (`pnpm recursive|multi|m run w`, `yarn
  // workspaces foreach … run w`), unless the script of that name was asked for by `run`.
  const crossPackage =
    Boolean(run?.script) &&
    !RUN_WORDS.has(before.at(-1)) &&
    (CROSS_PACKAGE[manager]?.has(run.script) ?? false);
  const end = run?.script ? run.args.indexOf('--') : -1;
  const after = !run?.script ? [] : end < 0 ? run.args : run.args.slice(0, end);
  /**
   * Options after a script's name that may pick another package.json: npm reads its own there
   * (any it doesn't know as a flag is refused); for the others, a directory or workspace option
   * after a script asked for by `run` or named in package.json (a tool's own `-w`, `pnpm tsc
   * -w`, `pnpm add -w x`, is not the manager's).
   */
  const afterReason = (scripts) =>
    (manager === 'npm' &&
      after.some(
        (word) => word.startsWith('-') && !managerOptionIsFlag(manager, word),
      )) ||
    ((RUN_WORDS.has(before.at(-1)) || Object.hasOwn(scripts, run.script)) &&
      after.some((word) => PACKAGE_OPTION_AFTER.test(word)))
      ? REASONS.otherPackage
      : null;
  const runDir = run?.script ? scriptDir(manager, before, dir, ctx) : dir;
  if (runDir === null) return REASONS.otherPackage;
  if (run?.script && ctx.readFile) {
    const text = ctx.readFile(path.join(runDir, 'package.json')) ?? '';
    // Too big to read in full (TOO_BIG or scanned words, both after a NUL), or not JSON: refused.
    if (text.startsWith('\u0000')) return REASONS.unreadable;
    let scripts;
    try {
      scripts = text.trim() === '' ? {} : JSON.parse(text)?.scripts;
    } catch {
      return REASONS.unreadable;
    }
    const reason =
      afterReason(scripts && typeof scripts === 'object' ? scripts : {}) ??
      textReason(scripts?.[run.script]);
    if (reason) return reason;
  } else if (run?.script) {
    const reason = afterReason({});
    if (reason) return reason;
  }
  return crossPackage ? REASONS.otherPackage : null;
}

/** Words that read a file's content (or copy it somewhere else). */
const READERS = new Set(
  (
    'cat less more head tail grep egrep fgrep rg ag ack awk gawk sed cut sort uniq bat batcat ' +
    'strings xxd od hexdump diff cmp base64 jq yq nl tac paste column fold fmt pr view vi vim ' +
    'nvim nano emacs code open tr dotenv cp scp rsync source .'
  ).split(' '),
);
/** Interpreters: a path inside their script text counts too (`python3 -c "open('.env')"`). */
const INTERPRETERS = new Set(
  'python python3 node ruby perl php deno bun sh bash zsh'.split(' '),
);
/**
 * Words that run the rest of the command as a command, with the options that take a value (the
 * next word, unless given as `--opt=value`). Their other options, and numbers or durations
 * (`timeout 600`, `nice -n 5`, `taskset 0x3`, `chrt 10`), are skipped too (stripPrefix).
 */
const WRAPPERS = new Map(
  Object.entries({
    sudo: '-u -g -h -p -C -D -r -t -U -T --user --group --host --prompt --chdir --role --type --other-user --close-from',
    doas: '-u -C',
    command: '',
    exec: '-a',
    builtin: '',
    time: '-f -o --format --output',
    nohup: '',
    nice: '-n --adjustment',
    ionice: '-c -n -p -P -u --class --classdata --pid --pgid --uid',
    chrt: '-T -P -D --sched-runtime --sched-period --sched-deadline',
    taskset: '-c --cpu-list',
    stdbuf: '-i -o -e --input --output --error',
    caffeinate: '-t -w',
    timeout: '-s -k --signal --kill-after',
    setsid: '',
    unbuffer: '',
    env: '-u -C -S --unset --chdir --split-string',
  }).map(([name, options]) => [
    name,
    new Set(options.split(' ').filter(Boolean)),
  ]),
);

/** A wrapper's numeric argument: a number, a duration, a CPU mask or list (never a command). */
const NUMERIC_ARG =
  /^(\+|-)?(\d+(\.\d+)?[smhd]?|0x[0-9a-f]+|\d+(-\d+)?(,\d+(-\d+)?)*)$/i;

/**
 * Command names the rules below read themselves (whose later words are their own arguments),
 * and plain commands that never run a word they're given. A command named by anything else
 * (`xargs`, `parallel`, a wrapper with an option the table doesn't know, a script) has every
 * later word that names a GUARDED command read as a command from there too (fail closed).
 */
const PLAIN_COMMANDS = new Set(
  (
    'git gh node deno python python3 ruby perl php echo printf cat head tail less ' +
    'more grep egrep fgrep rg ag ack ls wc diff cmp sed awk jq yq sort uniq cut tr mkdir rmdir ' +
    'touch rm cp mv ln chmod chown test [ true false pwd which type file stat basename dirname ' +
    'realpath readlink date sleep kill lsof ps tee cd export unset set read printenv base64 ' +
    'shasum md5 sha256sum open code curl'
  ).split(' '),
);
/** Commands a rule here guards: a word naming one, past an unknown first word, is read too. */
const GUARDED = new Set(
  'git gh npm npx pnpm pnpx yarn bun bunx node nodejs deno tsx ts-node vite-node pkill'.split(
    ' ',
  ),
);

/**
 * The guard's decision for one tool call: `{ block: false }` or `{ block: true, reason }`.
 * @param {{ tool_name?: string, tool_input?: Record<string, unknown>, agent_id?: string }} input
 * @param {GuardContext} ctx
 */
export function decide(input, ctx) {
  const tool = input?.tool_name ?? '';
  const args = input?.tool_input ?? {};
  // A subagent (the hook input names it): subagent-rules.mjs on top.
  const subagent = typeof input?.agent_id === 'string' && input.agent_id !== '';
  const reason =
    tool === 'Bash'
      ? bashReason(String(args.command ?? ''), ctx, subagent)
      : fileToolReason(tool, args, ctx, subagent);
  return reason ? { block: true, reason } : { block: false };
}

/** `file` resolved against `dir`, with `~/` expanded. */
export function resolvePath(dir, file, ctx) {
  const expanded =
    file.startsWith('~/') && ctx.home
      ? path.join(ctx.home, file.slice(2))
      : file;
  return path.resolve(dir, expanded);
}

/** The tools that write the file they name. */
const WRITE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];

function fileToolReason(tool, args, ctx, subagent) {
  const rawPath = String(
    args.file_path ?? args.notebook_path ?? args.path ?? '',
  );
  const file = rawPath ? resolvePath(ctx.cwd, rawPath, ctx) : '';
  if (tool === 'Read' && file && isSecretEnvFile(file))
    return REASONS.secretEnv;
  if (tool === 'Grep') {
    if (file && isSecretEnvFile(file)) return REASONS.secretEnv;
    const glob = String(args.glob ?? '');
    if (
      glob &&
      /^(\*\*\/)?\.env(\.\*|\*)?$|^(\*\*\/)?\.env\.[\w.-]+$/.test(glob) &&
      isSecretGlob(glob)
    ) {
      return REASONS.secretEnv;
    }
  }
  if (WRITE_TOOLS.includes(tool) && file) {
    return (
      envWriteReason([file]) ??
      (subagent ? subagentFileReason(file, ctx) : null)
    );
  }
  return null;
}

/** A glob that names a secret env file (`.env`, `.env*`, `.env.local`), not only safe ones. */
function isSecretGlob(glob) {
  const base = glob.replace(/^\*\*\//, '');
  if (base === '.env' || base === '.env*' || base === '.env.*') return true;
  return isSecretEnvFile(base);
}

/**
 * Writing a secret env file in a worktree (absolute paths): the slot tool writes the slot's own,
 * never a hand. (A subagent writes none anywhere: subagent-rules.mjs.)
 */
function envWriteReason(files) {
  return files.some((file) => isSecretEnvFile(file) && worktreeOf(file))
    ? REASONS.slotEnv
    : null;
}

/**
 * Every simple command in `commands`, with the ones nested in strings handed to a shell.
 * @param {import('./shell-words.mjs').SimpleCommand[]} commands
 * @returns {import('./shell-words.mjs').SimpleCommand[]}
 */
function allCommands(commands) {
  return commands.flatMap((c) => [c, ...allCommands(c.inner ?? [])]);
}

/**
 * A subagent's push line holds nothing but directory changes and the push itself
 * (`cd <worktree> && git push …`), decided on the parsed commands: anything else on it (an
 * `export`, `declare`, `set -a`, `source`, `eval`, `read`, `printf -v`, a bare `NAME=value`, a
 * wrapper or a nested shell) could set GIT_CONFIG_*, GIT_SSH_COMMAND, HOME or
 * XDG_CONFIG_HOME and redirect the push. A line naming git and push in any other shape fails
 * closed.
 */
function subagentPushLineReason(commands) {
  const all = allCommands(commands).filter((c) => !c.subshell);
  const pushes = all.filter((c) => {
    const names = c.words.map((w) => path.basename(w));
    // `echo … git push …` only prints words.
    if (names[0] === 'echo') return false;
    const at = names.indexOf('git');
    return at !== -1 && names.slice(at + 1).includes('push');
  });
  if (pushes.length === 0) return null;
  const plain = all.every((c) => {
    if (c.inner?.length || c.tooDeep || c.pipedShell) return false;
    const first = c.words[0] ?? '';
    if (['cd', 'pushd', 'popd'].includes(first)) return true;
    return first === 'git' && gitSubcommand(c.words.slice(1)).sub === 'push';
  });
  return plain && pushes.length === 1
    ? null
    : 'Blocked (subagent): a push runs alone after a cd: cd <your worktree> && git push [-u] origin <its branch>, with nothing else on the line (no variables, wrappers, eval or other commands).';
}

function bashReason(command, ctx, subagent = false) {
  const commands = simpleCommands(command);
  // merge:pr's --accept first, in every session; the other rules next, so their more specific
  // messages win; then the push-line rule.
  return (
    acceptLineReason(commands, command) ??
    guiReason(commands, command) ??
    packageLineReason(commands) ??
    ptyReason(commands, command) ??
    commandsReason(commands, ctx.cwd, command, ctx, subagent) ??
    (subagent ? subagentPushLineReason(commands) : null)
  );
}

/**
 * Where a command runs: `dir`, and whether it is `known`. A cd/pushd/popd (or env -C, git -C)
 * to a path built at run time (`$X`, a substitution, a backtick, `~` the hook can't expand,
 * `cd -`) makes it unknown: `dir` stays the last known one for the rules that only need a
 * base for relative paths, and the rules that depend on the checkout (the main-checkout git
 * rule, a subagent's push) block. `stack`: pushd's directory stack.
 * @typedef {{ dir: string, known: boolean, stack: { dir: string, known: boolean }[] }} Where
 */

/**
 * `target` resolved against `base`, or null when it can't be told: a `$`, backtick or `-`, a
 * `~` the hook can't expand (`~user`, no ctx.home), or a relative path from an unknown base.
 */
function dirTarget(base, known, target, ctx) {
  if (/[$`]/.test(target) || target === '-') return null;
  if (
    target.startsWith('~') &&
    (!ctx.home || !(target === '~' || target.startsWith('~/')))
  ) {
    return null;
  }
  const expanded = target === '~' ? ctx.home : target;
  if (!known && !path.isAbsolute(expanded) && !expanded.startsWith('~/'))
    return null;
  return resolvePath(base, expanded, ctx);
}

/** `where` moved to `target` (null: unknown from here on). */
function moved(where, target, ctx) {
  const dir = dirTarget(where.dir, where.known, target, ctx);
  return dir === null
    ? { ...where, known: false }
    : { ...where, dir, known: true };
}

/** Where a cd, pushd or popd (its words past the name) leaves the commands after it. */
function changeDir(where, name, args, ctx) {
  const operands = args.filter(
    (word) => !/^-[A-Za-z]+$/.test(word) || word === '-',
  );
  if (name === 'cd') {
    if (operands.length === 0) {
      return ctx.home
        ? { ...where, dir: ctx.home, known: true }
        : { ...where, known: false };
    }
    return moved(where, operands[0], ctx);
  }
  if (name === 'pushd') {
    // No operand swaps the top two; `+N`/`-N` rotate: the hook doesn't follow either.
    if (operands.length === 0 || /^[+-]\d+$/.test(operands[0]))
      return { ...where, known: false };
    const next = moved(where, operands[0], ctx);
    return {
      ...next,
      stack: [...where.stack, { dir: where.dir, known: where.known }],
    };
  }
  // popd
  const top = where.stack.at(-1);
  if (operands.length > 0 || !top) return { ...where, known: false };
  return { dir: top.dir, known: top.known, stack: where.stack.slice(0, -1) };
}

/**
 * The directory a command runs in when `env -C <dir>` / `--chdir` or `sudo -D <dir>` /
 * `--chdir` stand among its prefix words (as `where`, possibly unknown).
 */
function prefixDir(where, prefix, ctx) {
  let at = where;
  let wrapper = '';
  for (let i = 0; i < prefix.length; i++) {
    const word = prefix[i];
    if (word === 'env' || word === 'sudo') wrapper = word;
    const short = wrapper === 'env' ? '-C' : wrapper === 'sudo' ? '-D' : null;
    if (!short) continue;
    let target = null;
    if (word === short || word === '--chdir') target = prefix[++i] ?? '';
    else if (word.startsWith('--chdir='))
      target = word.slice('--chdir='.length);
    else if (word.startsWith(short) && word.length > 2) target = word.slice(2);
    if (target !== null) at = moved(at, target, ctx);
  }
  return at;
}

/**
 * The first rule a list of simple commands breaks, read from `start` (a cd/pushd/popd carries
 * to the commands after it). A command that hands a shell a string (`bash -c '…'`, `eval …`:
 * shell-words.mjs, `inner`) is checked itself, then its inner commands are, from the directory
 * it runs in; a `cd` inside them stays inside, as in the shell, and so does one inside a `( … )`
 * subshell (its directory and pushd stack come back at the `)`; a `{ …; }` group keeps them).
 * @param {Where | string} start
 */
function commandsReason(commands, start, command, ctx, subagent) {
  let where =
    typeof start === 'string' ? { dir: start, known: true, stack: [] } : start;
  /** Where each open subshell started. */
  const outer = [];
  for (const {
    words: allWords,
    redirects,
    inner,
    tooDeep,
    pipedShell,
    subshell,
  } of commands) {
    if (subshell === 'open') outer.push(where);
    // A `)` without its `(` (a `case` pattern) changes nothing.
    if (subshell === 'close' && outer.length > 0) where = outer.pop();
    if (subshell) continue;
    if (tooDeep) return REASONS.tooDeep;
    if (pipedShell) return REASONS.pipedShell;
    const stripped = stripPrefix(allWords);
    const first = stripped.length ? path.basename(stripped[0]) : '';
    const here = prefixDir(
      where,
      allWords.slice(0, allWords.length - stripped.length),
      ctx,
    );
    if (first === 'cd' || first === 'pushd' || first === 'popd') {
      where = changeDir(here, first, stripped.slice(1), ctx);
      continue;
    }
    for (const words of candidates(stripped)) {
      // What came before them (`FOO=bar`, `env`, `sudo`, an unknown command): the subagent
      // rules read it too.
      const prefix = allWords.slice(0, allWords.length - words.length);
      const later = words !== stripped;
      const reason = wordsReason(
        words,
        prefix,
        redirects,
        here,
        command,
        ctx,
        subagent,
        later,
      );
      if (reason) return reason;
    }
    const reason = inner
      ? commandsReason(inner, here, command, ctx, subagent)
      : null;
    if (reason) return reason;
  }
  return null;
}

/**
 * The first rule one simple command's words (its prefix stripped) break, or null. `later`: the
 * words start at a later word of an unknown command (candidates), not where the command runs.
 */
function wordsReason(
  words,
  prefix,
  redirects,
  where,
  command,
  ctx,
  subagent,
  later = false,
) {
  const name = words.length ? path.basename(words[0]) : '';
  const rest = words.slice(1);
  const { dir } = where;
  const written = writtenPaths(name, rest, redirects).map((file) =>
    resolvePath(dir, file, ctx),
  );
  return (
    secretEnvReason(name, rest, redirects, dir, ctx) ??
    envWriteReason(written) ??
    pkillReason(name, rest) ??
    gitReason(name, rest, where, prefix, ctx) ??
    heredocBodyReason(name, rest, command) ??
    mergeArgsReason(words, prefix, later, subagent) ??
    (subagent
      ? subagentReason(words, where, ctx, prefix, later, written)
      : null) ??
    acceptScriptReason(words, prefix, dir, ctx)
  );
}

/**
 * Drops `FOO=bar` assignments and wrappers (`sudo -u x`, `env -i -u X FOO=bar`, `timeout -s KILL
 * 600`, `nice -n 5`, `stdbuf -oL`, `caffeinate -i`, …) in front, with their options and
 * numeric arguments. A wrapper with nothing after it stays (`env` alone prints the environment).
 */
function stripPrefix(words) {
  let i = 0;
  for (;;) {
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
    const valueOptions = WRAPPERS.get(words[i] ?? '');
    if (!valueOptions) return words.slice(i);
    let j = i + 1;
    while (j < words.length) {
      const word = words[j];
      if (word === '--') {
        j++;
        break;
      }
      if (word.startsWith('-') && word.length > 1 && !NUMERIC_ARG.test(word)) {
        j += valueOptions.has(word) ? 2 : 1;
      } else if (
        NUMERIC_ARG.test(word) ||
        (words[i] === 'env' && /^[A-Za-z_]\w*=/.test(word))
      ) {
        j++;
      } else {
        break;
      }
    }
    if (j >= words.length) return words.slice(i);
    i = j;
  }
}

/**
 * Every word list the rules read for one simple command: the command past its prefix, and,
 * when its first word isn't one the rules know (PLAIN_COMMANDS), the words from each later
 * word that names a GUARDED command (`foo --x git push …`, `xargs git push …`).
 */
function candidates(words) {
  const name = words.length ? path.basename(words[0]) : '';
  if (!words.length || PLAIN_COMMANDS.has(name)) return [words];
  const runner = name === 'npx' || name === 'bunx' || name === 'pnpx';
  const managerExec =
    ['npm', 'pnpm', 'yarn', 'bun'].includes(name) &&
    ['exec', 'x', 'dlx'].includes(words[1]);
  if (GUARDED.has(name) && !runner && !managerExec) return [words];
  const out = [words];
  for (let k = 1; k < words.length; k++) {
    const word = words[k];
    if (!word.endsWith('/') && GUARDED.has(path.basename(word))) {
      out.push(stripPrefix(words.slice(k)));
    }
  }
  return out;
}

function secretEnvReason(name, rest, redirects, dir, ctx) {
  if (
    name === 'printenv' ||
    (name === 'env' && rest.every((word) => word.startsWith('-')))
  ) {
    return REASONS.printEnv;
  }
  const isSecret = (word) => isSecretEnvFile(resolvePath(dir, word, ctx));
  if (
    redirects.some(
      ({ op, target }) =>
        op.startsWith('<') && op !== '<<' && op !== '<<<' && isSecret(target),
    )
  ) {
    return REASONS.secretEnv;
  }
  if (READERS.has(name)) {
    // cp/rsync/scp: only a source counts here (writing one is envWriteReason's).
    const operands = ['cp', 'scp', 'rsync'].includes(name)
      ? rest.filter((word) => !word.startsWith('-')).slice(0, -1)
      : rest;
    if (operands.some((word) => pathWords(word).some(isSecret)))
      return REASONS.secretEnv;
  }
  if (
    INTERPRETERS.has(name) &&
    rest.some((word) => scriptPaths(word).some(isSecret))
  ) {
    return REASONS.secretEnv;
  }
  return null;
}

/** A word as paths: itself, or the value of `--opt=value`. */
function pathWords(word) {
  const eq = word.indexOf('=');
  return eq > 0 && word.startsWith('-') ? [word.slice(eq + 1)] : [word];
}

/** Path-like pieces inside a script text. */
function scriptPaths(word) {
  return word.match(/[^\s'"`=:(),;[\]{}]+/g) ?? [];
}

/** Paths a command writes, moves or deletes (as written: relative ones are the caller's). */
export function writtenPaths(name, rest, redirects) {
  const files = redirects
    .filter(({ op }) => op.startsWith('>') || op === '<>')
    .map(({ target }) => target);
  const operands = rest.filter((word) => !word.startsWith('-'));
  if (name === 'sed' || name === 'perl') {
    if (
      rest.some(
        (word) => /^-[a-zA-Z]*i/.test(word) || word.startsWith('--in-place'),
      )
    ) {
      files.push(
        ...operands.slice(
          name === 'sed' && !rest.some((w) => w === '-e' || w === '-f') ? 1 : 0,
        ),
      );
    }
  } else if (['rm', 'unlink', 'truncate', 'tee', 'shred'].includes(name)) {
    files.push(...operands);
  } else if (['mv', 'cp', 'install', 'ln'].includes(name)) {
    // mv moves its sources too; cp/install/ln write only their destination.
    files.push(...(name === 'mv' ? operands : operands.slice(-1)));
  } else if (name === 'git' && ['mv', 'rm'].includes(gitSubcommand(rest).sub)) {
    files.push(
      ...gitSubcommand(rest).args.filter((word) => !word.startsWith('-')),
    );
  }
  return files;
}

function pkillReason(name, rest) {
  if (name !== 'pkill') return null;
  return rest.some((word) => word === '--full' || /^-[a-zA-Z0-9]*f/.test(word))
    ? REASONS.pkill
    : null;
}

/**
 * A git command's subcommand and its arguments, past global options: every `-C dir` in order
 * (`dirArgs`, each relative to the one before), and whether `--git-dir`/`--work-tree` aim it
 * at another repository (`otherRepo`).
 */
export function gitSubcommand(rest) {
  const dirArgs = [];
  let otherRepo = false;
  let i = 0;
  while (i < rest.length && rest[i].startsWith('-')) {
    if (rest[i] === '-C') dirArgs.push(rest[++i] ?? '');
    else if (/^-C./.test(rest[i])) dirArgs.push(rest[i].slice(2));
    else if (
      ['-c', '--git-dir', '--work-tree', '--namespace'].includes(rest[i])
    ) {
      otherRepo ||= rest[i] !== '-c' && rest[i] !== '--namespace';
      i++;
    } else if (/^--(git-dir|work-tree)=/.test(rest[i])) otherRepo = true;
    i++;
  }
  return { sub: rest[i] ?? '', args: rest.slice(i + 1), dirArgs, otherRepo };
}

/**
 * The directory a git command acts on, or null when it can't be told: its `-C` paths from
 * `where`, unknown with an unknown `where` or a path built at run time, and with
 * `--git-dir`/`--work-tree` (or GIT_DIR / GIT_WORK_TREE among its prefix words).
 * @param {string[]} rest git's words past its name
 * @param {Where} where
 * @param {string[]} prefix
 */
export function gitDir(rest, where, prefix, ctx) {
  const { dirArgs, otherRepo } = gitSubcommand(rest);
  if (otherRepo || prefix.some((word) => /^GIT_(DIR|WORK_TREE)=/.test(word)))
    return null;
  let at = where;
  for (const arg of dirArgs) at = moved(at, arg, ctx);
  return at.known ? at.dir : null;
}

function gitReason(name, rest, where, prefix, ctx) {
  if (name !== 'git') return null;
  const { sub } = gitSubcommand(rest);
  if (!['checkout', 'switch', 'merge', 'pull'].includes(sub)) return null;
  const dir = gitDir(rest, where, prefix, ctx);
  if (dir === null) {
    // Unknown: as if in the main checkout, while agents are working.
    const active =
      ctx.agentWorktreesActive(where.dir) ||
      ctx.projectWorktreesActive?.() === true;
    return active ? REASONS.unknownDir : null;
  }
  if (worktreeOf(dir)) return null;
  if (ctx.isMainCheckout(dir) && ctx.agentWorktreesActive(dir))
    return REASONS.mainCheckoutGit;
  return null;
}

/** A here-document operator (`<<EOF`, `<<-'EOF'`, `<< "EOF"`, `<<\EOF`), not a here-string. */
const HEREDOC = /(^|[^<])<<-?[ \t]*(?:'[^'\n]+'|"[^"\n]+"|\\?[A-Za-z_][\w.-]*)/;

/** `gh [-R <repo>] pr|issue create|edit|comment|review …`: a command that posts a text. */
export function postsGhText(rest) {
  const plain = [];
  for (let i = 0; i < rest.length && plain.length < 2; i++) {
    if (rest[i] === '-R' || rest[i] === '--repo') i++;
    else if (!rest[i].startsWith('-')) plain.push(rest[i]);
  }
  return (
    ['pr', 'issue'].includes(plain[0]) &&
    /^(create|edit|comment|review)$/.test(plain[1] ?? '')
  );
}

/**
 * A PR or issue text posted in a command that holds a here-document (`--body "$(cat <<'EOF'
 * …)"`, `--body-file - <<'EOF'`, or a file a `cat <<'EOF'` writes in the same call): bodies go
 * through a file written with the Write tool. Read on the whole command, so a here-document
 * anywhere in it beside such a post counts (fail closed); a commit message may still use one.
 */
function heredocBodyReason(name, rest, command) {
  if (name !== 'gh' || !postsGhText(rest)) return null;
  return HEREDOC.test(command) ? REASONS.heredocBody : null;
}
