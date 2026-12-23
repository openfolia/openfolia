#!/usr/bin/env node
// `pnpm starter:build <out-folder> [--kits core,documents] [--name starter] [--env-prefix APP]`:
// writes a starter repository from this one (scripts/starter.manifest.json says what goes in),
// installs it and audits it. The pure steps are in starter-plan.mjs; this file reads the
// repository, writes the out folder and runs pnpm. docs: CONTRIBUTING.md, "Generate a starter".
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  MANIFEST_FILE,
  USAGE,
  applyEdit,
  docsAddresses,
  docsLinkFindings,
  dropKitRegions,
  filterImageList,
  auditFile,
  editsFor,
  filterEnvExample,
  isSettingRead,
  quotedWordsOf,
  filterCodeList,
  filterErrorCodes,
  filterPackageJson,
  filterTsconfig,
  forbiddenPatterns,
  isKept,
  leftOutEntries,
  parseArgs,
  renameRules,
  renameText,
  resolveKits,
  sampleFiles,
  unwireComposition,
  validateManifest,
} from './starter-plan.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function fail(message, code = 1) {
  console.error(`starter:build: ${message}`);
  process.exit(code);
}

function run(command, args, cwd, { quiet = false } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
    stdio: quiet ? 'pipe' : ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, NX_DAEMON: 'false', NX_NO_CLOUD: 'true' },
  });
  if (result.status !== 0)
    fail(
      `${command} ${args.join(' ')} failed in ${cwd}${quiet ? `:\n${result.stderr}` : ''}`,
    );
  return result.stdout ?? '';
}

/** Is `child` the folder `parent` or inside it (both real paths)? */
const isInside = (child, parent) =>
  child === parent || child.startsWith(parent + path.sep);

/**
 * The out folder, made: absolute, outside this repository (checked on real paths, before and
 * after it is made, so a link cannot put it inside), and new or empty.
 */
function prepareOut(out) {
  const target = path.resolve(out);
  // The native real path spells each name as the disk does (a case-insensitive disk takes any).
  const real = (p) => realpathSync.native(p);
  // This checkout and, from a worktree, the main one (the folder of the common .git).
  const commonGit = run('git', ['rev-parse', '--git-common-dir'], ROOT, {
    quiet: true,
  }).trim();
  const common = real(path.resolve(ROOT, commonGit));
  // The main checkout holds its `.git`; a bare repository's folder is no checkout.
  const repos = [
    real(ROOT),
    ...(path.basename(common) === '.git' ? [path.dirname(common)] : []),
  ];
  const insideRepo = (p) => repos.some((repo) => isInside(p, repo));
  let existing = target;
  while (!existsSync(existing)) existing = path.dirname(existing);
  if (insideRepo(real(existing)) || insideRepo(target))
    fail(
      `the out folder ${target} is inside this repository; choose a folder outside it`,
    );
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink())
    fail(`the out folder ${target} is a link; give a real folder`);
  if (stat && !stat.isDirectory()) fail(`the out folder ${target} is a file`);
  if (stat && readdirSync(target).length > 0)
    fail(`the out folder ${target} is not empty`);
  mkdirSync(target, { recursive: true });
  const made = real(target);
  if (insideRepo(made))
    fail(`the out folder ${target} resolves into this repository (${made})`);
  if (readdirSync(made).length > 0)
    fail(`the out folder ${target} is not empty`);
  return made;
}

/**
 * Writes one file of the starter: never over an existing file or through a link (`wx`), executable
 * when its source is (`source`, a path of this repository), as Git keeps it.
 */
function writeNew(outRoot, rel, content, source) {
  const file = path.join(outRoot, rel);
  if (!isInside(file, outRoot) || rel.split('/').includes('..'))
    fail(`refusing to write outside the out folder: ${rel}`);
  mkdirSync(path.dirname(file), { recursive: true });
  if (!isInside(realpathSync.native(path.dirname(file)), outRoot))
    fail(`refusing to write through a link: ${rel}`);
  const mode =
    source === undefined
      ? 0
      : (lstatSync(path.join(ROOT, source), { throwIfNoEntry: false })?.mode ??
        0);
  const executable = (mode & 0o111) !== 0;
  const fd = openSync(file, 'wx', executable ? 0o755 : 0o644);
  try {
    writeSync(fd, content);
  } finally {
    closeSync(fd);
  }
}

const isBinary = (buffer) => buffer.subarray(0, 8000).includes(0);

/**
 * Whether a path an import resolves to is left out: this repository has a file or folder there
 * (an import names `x.js` for `x.ts`, so files are compared without their extension) and the
 * starter has none.
 */
function leftOutTest(all, keptFiles) {
  const stem = (f) => f.replace(/\.(?:[cm]?[jt]sx?|json)$/, '');
  const index = (list) => {
    const stems = new Set();
    const dirs = new Set();
    for (const f of list) {
      stems.add(stem(f));
      for (let d = path.posix.dirname(f); d !== '.'; d = path.posix.dirname(d))
        dirs.add(d);
    }
    return (t) => stems.has(stem(t)) || dirs.has(t);
  };
  const inRepo = index(all);
  const inStarter = index(keptFiles);
  return (target) => inRepo(target) && !inStarter(target);
}

/** This repository's tracked files (the working tree's content of each), refusing links. */
function sourceFiles() {
  const listed = run('git', ['ls-files', '-z', '--cached'], ROOT, {
    quiet: true,
  })
    .split('\0')
    .filter(Boolean);
  const files = [];
  for (const file of listed) {
    const stat = lstatSync(path.join(ROOT, file), { throwIfNoEntry: false });
    if (stat === undefined) continue; // Deleted in the working tree.
    if (stat.isSymbolicLink())
      fail(`${file} is a link: the starter copies regular files only`);
    if (stat.isFile()) files.push(file);
  }
  return files;
}

/** Workspace package names and their folders, from every package.json in the repository. */
function workspacePackages(files) {
  const packages = new Map();
  for (const file of files.filter(
    (f) => f.endsWith('/package.json') && !f.includes('node_modules'),
  )) {
    const name = JSON.parse(readFileSync(path.join(ROOT, file), 'utf8')).name;
    if (typeof name === 'string') packages.set(name, path.posix.dirname(file));
  }
  return packages;
}

/** Extra forbidden words kept out of the repository: one per line, in `docs/internal/` (git-ignored). */
function extraForbiddenWords() {
  const common = path.resolve(
    ROOT,
    run('git', ['rev-parse', '--git-common-dir'], ROOT, { quiet: true }).trim(),
  );
  for (const base of [ROOT, path.dirname(common)]) {
    const file = path.join(base, 'docs/internal/starter-forbidden-words.txt');
    if (existsSync(file))
      return readFileSync(file, 'utf8')
        .split('\n')
        .map((w) => w.trim())
        .filter((w) => w !== '' && !w.startsWith('#'));
  }
  return [];
}

/** Every file under the out folder, refusing anything that is not a regular file or a folder. */
function walkOut(outRoot, skip = new Set()) {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      const rel = path.relative(outRoot, full).split(path.sep).join('/');
      if (skip.has(rel)) continue;
      const stat = lstatSync(full);
      if (stat.isSymbolicLink())
        fail(`audit: ${rel} is a link; the starter holds regular files only`);
      if (stat.isDirectory()) walk(full);
      else if (stat.isFile()) files.push(rel);
      else fail(`audit: ${rel} is not a regular file`);
    }
  };
  walk(outRoot);
  return files;
}

/**
 * The starter's first migration: a baseline of its components with tables, made by its own
 * `api:db-baseline`, so its tables are the starter's code's (the sample's among them). Returns
 * the files written.
 */
function writeBaseline(outRoot, components) {
  // Private (mkdtemp, 0700) and empty, which the baseline command takes as its out folder. The
  // command checks it is not the migrations folder, which must therefore be there (empty yet).
  const baselineDir = mkdtempSync(path.join(tmpdir(), 'starter-baseline-'));
  mkdirSync(path.join(outRoot, 'backend/api/migrations'), { recursive: true });
  const files = [
    '0000_baseline.sql',
    'meta/_journal.json',
    'meta/0000_snapshot.json',
  ];
  try {
    run(
      'pnpm',
      [
        'nx',
        'run',
        'api:db-baseline',
        '--output-style=static',
        '--',
        '--out',
        baselineDir,
        '--components',
        components.join(','),
      ],
      outRoot,
    );
    for (const rel of files)
      writeNew(
        outRoot,
        `backend/api/migrations/${rel}`,
        readFileSync(path.join(baselineDir, rel), 'utf8'),
      );
  } finally {
    rmSync(baselineDir, { recursive: true, force: true });
  }
  return files.map((rel) => `backend/api/migrations/${rel}`);
}

function audit(outRoot, files, context) {
  const findings = [];
  for (const rel of files) {
    const buffer = readFileSync(path.join(outRoot, rel));
    findings.push(
      ...auditFile(
        rel,
        isBinary(buffer) ? null : buffer.toString('utf8'),
        context,
      ),
    );
  }
  return findings;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    fail(`${error.message}\n\n${USAGE}`, 2);
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const manifest = validateManifest(
    JSON.parse(readFileSync(path.join(ROOT, MANIFEST_FILE), 'utf8')),
  );
  let kits;
  try {
    kits = resolveKits(manifest, args.kits);
  } catch (error) {
    fail(error.message, 2);
  }
  const outRoot = prepareOut(args.out);
  console.log(`starter:build: kits ${kits.join(', ')} into ${outRoot}`);

  const files = sourceFiles();
  const packages = workspacePackages(files);
  const kept = (file) => isKept(manifest, kits, file);
  const isLeftOut = leftOutTest(files, files.filter(kept));
  const leftOutPackages = new Set(
    [...packages].filter(([, dir]) => isLeftOut(dir)).map(([name]) => name),
  );
  const edits = editsFor(manifest, kits);
  const replaced = new Map(Object.entries(manifest.replace ?? {}));

  // 1. Each kept file's text, edited and unwired (still with this repository's names).
  // `never`: a region no starter has (the public demo's sandbox, say), as its paths.
  const regionKits = {
    kits: [...Object.keys(manifest.kits), 'never'],
    isDropped: (kit) => !kits.includes(kit),
  };
  const texts = new Map();
  const binaries = new Map();
  for (const file of files.filter(kept)) {
    const source = replaced.get(file) ?? file;
    const buffer = readFileSync(path.join(ROOT, source));
    if (isBinary(buffer)) {
      binaries.set(file, buffer);
      continue;
    }
    let text = dropKitRegions(file, buffer.toString('utf8'), regionKits);
    for (const edit of edits.filter((e) => e.file === file))
      text = applyEdit(text, edit);
    if (manifest.composition.includes(file))
      text = unwireComposition(file, text, { isLeftOut, packages }).text;
    if (path.posix.basename(file) === 'package.json')
      text = filterPackageJson(text, (dep) => leftOutPackages.has(dep));
    if (/(^|\/)tsconfig[^/]*\.json$/.test(file))
      text = filterTsconfig(file, text, isLeftOut);
    if (file === 'scripts/images.json') text = filterImageList(text, isLeftOut);
    texts.set(file, text);
  }
  // The sample component, at its own paths: the edits above wired it in.
  let sample;
  try {
    sample = sampleFiles(manifest, files);
  } catch (error) {
    fail(error.message);
  }
  for (const { source, file } of sample) {
    if (!kept(file))
      fail(`sample: ${source} would go to ${file}, a left-out path`);
    const buffer = readFileSync(path.join(ROOT, source));
    if (isBinary(buffer)) binaries.set(file, buffer);
    else texts.set(file, buffer.toString('utf8'));
  }
  // A kit's edit of a file another kit leaves out is moot; the sample's is a mistake.
  for (const edit of manifest.sample?.edits ?? [])
    if (!kept(edit.file))
      fail(`sample: the manifest edits ${edit.file}, a left-out path`);
  for (const edit of edits)
    if (kept(edit.file) && !texts.has(edit.file))
      fail(
        `the manifest edits ${edit.file}, which is not a text file of the starter`,
      );
  for (const file of manifest.composition)
    if (!texts.has(file))
      fail(`composition file ${file} is not in the starter`);

  // 2. The lists made from what remains: settings something still reads, error codes something raises.
  const code = [...texts].filter(
    ([f]) =>
      /\.(?:[cm]?[jt]sx?|ya?ml|sh)$/.test(f) &&
      !f.startsWith('frontend/docs/content/') &&
      f !== '.env.example' &&
      // Made again from the trimmed API after the install: what they name now reads nothing.
      !(manifest.regenerated ?? []).includes(f),
  );
  const words = new Set(
    code.flatMap(([, t]) => t.match(/\b[A-Z][A-Z0-9_]{2,}\b/g) ?? []),
  );
  if (texts.has('.env.example'))
    texts.set(
      '.env.example',
      filterEnvExample(texts.get('.env.example'), (name) =>
        isSettingRead(words, name),
      ),
    );
  // Where backend/api/tests/error-codes.spec.ts looks for the codes raised: the API's source.
  const sources = code.filter(
    ([f]) =>
      f.startsWith('backend/api/src/') &&
      /\.[cm]?[jt]s$/.test(f) &&
      !/\.spec\.[jt]s$/.test(f),
  );
  const raised = new Set(sources.flatMap(([, t]) => quotedWordsOf(t)));
  const errorCodes = 'backend/api/error-codes.yaml';
  if (texts.has(errorCodes)) {
    const filtered = filterErrorCodes(texts.get(errorCodes), (c) =>
      raised.has(c),
    );
    texts.set(errorCodes, filtered.text);
    for (const file of manifest.codeLists ?? [])
      if (texts.has(file))
        texts.set(
          file,
          filterCodeList(texts.get(file), (c) => filtered.codes.has(c)),
        );
  }

  // 3. Renamed and written.
  const rules = renameRules(args);
  const vars = {
    NAME: args.name,
    DISPLAY: args.name[0].toUpperCase() + args.name.slice(1),
    PREFIX: args.envPrefix,
    KITS: kits.join(', '),
  };
  for (const [file, text] of texts) {
    let out = renameText(text, rules);
    if (replaced.has(file))
      out = out.replace(
        /\{\{(NAME|DISPLAY|PREFIX|KITS)\}\}/g,
        (_, k) => vars[k],
      );
    writeNew(outRoot, renameText(file, rules), out, file);
  }
  for (const [file, buffer] of binaries)
    writeNew(outRoot, renameText(file, rules), buffer, file);

  // 4. The components with tables, whose baseline migration the starter makes itself once
  // installed (step 6): the sample's tables are only there.
  const components = [...texts.keys()]
    .map((f) => /^backend\/api\/src\/([a-z-]+)\/\1\.schema\.ts$/.exec(f)?.[1])
    .filter(Boolean);

  // 5. The audit of what was written. A left-out path the starter has again (the migrations,
  // written fresh) is no finding; the files made again after the install are audited then.
  const leftOut = leftOutEntries(manifest, kits).filter(
    (entry) => !existsSync(path.join(outRoot, entry)),
  );
  const regenerated = manifest.regenerated ?? [];
  const context = {
    patterns: forbiddenPatterns(manifest, kits, extraForbiddenWords()),
    allow: manifest.allow ?? [],
    leftOut,
    packages: new Map([...packages].map(([n, d]) => [renameText(n, rules), d])),
    isLeftOut,
  };
  const report = (findings) => {
    if (findings.length === 0) return;
    for (const f of findings)
      console.error(`  ${f.kind}\t${f.file}: ${f.detail}`);
    fail(
      `the audit found ${findings.length} problem${findings.length === 1 ? '' : 's'} in ${outRoot} (left there to look at)`,
    );
  };
  const written = walkOut(outRoot, new Set(regenerated));
  // Every link of the docs to a page or an image the starter left out.
  const addresses = {
    source: docsAddresses(files),
    kept: docsAddresses(written),
  };
  const linkFindings = written
    .filter(
      (f) =>
        f.startsWith('frontend/docs/') && /\.(?:mdx?|[cm]?[jt]sx?)$/.test(f),
    )
    .flatMap((f) =>
      docsLinkFindings(
        f,
        readFileSync(path.join(outRoot, f), 'utf8'),
        addresses,
      ),
    );
  report([...audit(outRoot, written, context), ...linkFindings]);
  if (!args.install) {
    console.log(
      `starter:build: written and audited, except what the install makes again: ${regenerated.join(', ')} and the baseline migration`,
    );
    return;
  }
  console.log('starter:build: written and audited');

  // 6. Installed, with what is generated from the trimmed API made again (the baseline migration
  // first: backend/api README, "Database"), and audited again.
  run('git', ['init', '-q'], outRoot);
  run('pnpm', ['install', '--no-frozen-lockfile', '--prefer-offline'], outRoot);
  const migrations = writeBaseline(outRoot, components);
  for (const target of manifest.regenerate ?? [])
    run('pnpm', ['nx', 'run', target, '--output-style=static'], outRoot);
  report(audit(outRoot, [...regenerated, ...migrations], context));
  console.log(`starter:build: done. Next: cd ${outRoot} && pnpm check`);
}

main();
