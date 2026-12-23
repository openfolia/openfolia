#!/usr/bin/env node
// PreToolUse hook (.claude/settings.json): blocks the clear matches .claude/hooks/guard-rules.mjs
// decides, with exit code 2 and the reason on stderr (Claude reads it). It fails open: on any
// error of its own it exits 0, so a broken hook never stops a session; only a stack overflow
// (a command nested deep on purpose) blocks.
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TOO_BIG, decide } from './guard-rules.mjs';
import { agentWorktrees } from './worktrees.mjs';

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 3000,
  }).trim();
}

/**
 * Whether the repository at `root` has live agent worktrees (a stale `prunable` entry, or one
 * whose folder is gone, doesn't count); `fallback` when git can't tell.
 */
function worktreesIn(root, fallback) {
  try {
    return (
      agentWorktrees(git(root, ['worktree', 'list', '--porcelain']), existsSync)
        .length > 0
    );
  } catch {
    return fallback;
  }
}

/** The nearest directory of `file` that exists (a new file's folder may not yet). */
function existingDir(file) {
  let dir = file;
  while (!existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return dir;
}

/** What the --accept and GUI rules look for in a file (guard-rules.mjs MERGE_NAME, ACCEPT_TEXT, GUI_TEXT). */
const SCANNED =
  /merge[:-]pr|accept(?![a-z])|system\s+events|osascript|cliclick|automator|shortcuts\s+run|cgevent|axuielement/gi;

/** The words of SCANNED a big file holds, read 1 MB at a time (with an overlap). */
function scanned(file) {
  const found = new Set();
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    let tail = '';
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      const text = tail + buffer.toString('latin1', 0, read);
      for (const match of text.matchAll(SCANNED)) found.add(match[0]);
      tail = text.slice(-32);
    }
  } finally {
    closeSync(fd);
  }
  // After a NUL, as TOO_BIG: guard-rules.mjs tells it from a file read in full.
  return `\u0000(scanned)\n${[...found].join('\n')}`;
}

/** `fn` with its answers kept per argument (one git call per directory per tool call). */
function memo(fn) {
  const seen = new Map();
  return (arg) => {
    if (!seen.has(arg)) seen.set(arg, fn(arg));
    return seen.get(arg);
  };
}

const ctx = {
  cwd: process.cwd(),
  home: os.homedir(),
  isMainCheckout: memo((dir) => {
    try {
      const [gitDir, commonDir] = git(existingDir(dir), [
        'rev-parse',
        '--absolute-git-dir',
        '--git-common-dir',
      ]).split('\n');
      return (
        path.resolve(existingDir(dir), gitDir) ===
        path.resolve(existingDir(dir), commonDir)
      );
    } catch {
      return false;
    }
  }),
  // The hook's own repository: this file sits in <repo>/.claude/hooks, whatever the cwd.
  // Unknown (git failed) is null.
  projectWorktreesActive() {
    const root = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '..',
      '..',
    );
    return worktreesIn(root, null);
  },
  worktreeBranch(worktree) {
    try {
      return git(worktree, ['branch', '--show-current']) || null;
    } catch {
      return null;
    }
  },
  agentWorktreesActive: memo((dir) => worktreesIn(existingDir(dir), false)),
  realpath(file) {
    try {
      return realpathSync(file);
    } catch {
      return null;
    }
  },
  projectRoot: (() => {
    try {
      return realpathSync(
        path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'),
      );
    } catch {
      return undefined;
    }
  })(),
  /**
   * A file's text (a script a command runs), or null when there is none. One past 8 MB (a
   * binary, say) is scanned in chunks for the words the guard looks for, which stand in for
   * it; one past 256 MB is TOO_BIG (guard-rules.mjs refuses running it).
   */
  readFile(file) {
    try {
      const stat = statSync(file);
      if (!stat.isFile()) return null;
      if (stat.size <= 8 * 1024 * 1024) return readFileSync(file, 'utf8');
      if (stat.size > 256 * 1024 * 1024) return TOO_BIG;
      return scanned(file);
    } catch {
      return null;
    }
  },
};

try {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const input = JSON.parse(raw);
  if (typeof input.cwd === 'string' && input.cwd) ctx.cwd = input.cwd;
  const decision = decide(input, ctx);
  if (decision.block) {
    process.stderr.write(`${decision.reason}\n`);
    process.exit(2);
  }
} catch (error) {
  // Fail open: the guard's own failure never blocks a tool call, except a command nested so
  // deep that reading it overflows the stack: a shape made to get past the guard.
  if (error instanceof RangeError) {
    process.stderr.write(
      'Blocked: the command is nested too deep for the guard to read. Write it plainly.\n',
    );
    process.exit(2);
  }
}
process.exit(0);
