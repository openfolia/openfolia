// The pure part of `pnpm starter:build` (starter-build.mjs): the manifest, which files go in, the
// rename, the unwiring of left-out components, the generated lists and the audit. No file system,
// no processes: every function takes text and returns text or findings, so the tests run on
// strings (scripts/__tests__/starter-plan.test.ts).
import path from 'node:path';
import { parseDocument } from 'yaml';

export const MANIFEST_FILE = 'scripts/starter.manifest.json';

/** `--name`: lower-case letters and digits, so it is valid in identifiers, scopes and file names. */
export const NAME_PATTERN = /^[a-z][a-z0-9]{1,29}$/;
/** `--env-prefix`: upper-case letters and digits. */
export const PREFIX_PATTERN = /^[A-Z][A-Z0-9]{1,15}$/;

export const USAGE = `Usage: pnpm starter:build <out-folder> [--kits core,documents] [--name starter] [--env-prefix APP] [--no-install]

Writes a starter repository into <out-folder>, which must not exist or be empty and must lie
outside this repository: the kits' paths from ${MANIFEST_FILE}, renamed and unwired, with a README
and an .env.example of the settings that remain, then installs it, makes its baseline migration and
audits it.

  --kits        the kits to include (default and, for now, the only supported set: core,documents)
  --name        the starter's name: package scope @<name>/*, <name>.yaml, the display name (default: starter)
  --env-prefix  the prefix of its settings (<PREFIX>_*), headers (X-<Prefix>-*) and databases (default: APP)
  --no-install  stop after writing and auditing the files: no pnpm install, no baseline migration, no regenerated API types`;

/** Reads the command line. Throws with a message for the person on anything it does not take. */
export function parseArgs(argv) {
  const args = {
    out: null,
    kits: null,
    name: 'starter',
    envPrefix: 'APP',
    install: true,
  };
  const rest = argv.filter((a) => a !== '--');
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    const value = () => {
      const v = rest[i + 1];
      if (v === undefined || v.startsWith('--'))
        throw new Error(`${arg} needs a value`);
      i += 1;
      return v;
    };
    if (arg === '--kits')
      args.kits = value()
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);
    else if (arg === '--name') args.name = value();
    else if (arg === '--env-prefix') args.envPrefix = value();
    else if (arg === '--no-install') args.install = false;
    else if (arg === '--help' || arg === '-h') return { help: true };
    else if (arg.startsWith('-')) throw new Error(`unknown option ${arg}`);
    else if (args.out === null) args.out = arg;
    else throw new Error(`one out folder only (got ${args.out} and ${arg})`);
  }
  if (args.out === null) throw new Error('the out folder is missing');
  if (!NAME_PATTERN.test(args.name))
    throw new Error(
      `--name must be 2 to 30 lower-case letters and digits, starting with a letter (got "${args.name}")`,
    );
  if (!PREFIX_PATTERN.test(args.envPrefix))
    throw new Error(
      `--env-prefix must be 2 to 16 upper-case letters and digits, starting with a letter (got "${args.envPrefix}")`,
    );
  return args;
}

// ---------------------------------------------------------------------------------------------
// The manifest

const isStringArray = (v) =>
  Array.isArray(v) && v.every((s) => typeof s === 'string' && s !== '');

/** A repository-relative path: no leading slash, no `..`, no backslash, no empty segment. */
function isRelPath(p) {
  return (
    typeof p === 'string' &&
    p !== '' &&
    !p.startsWith('/') &&
    !p.includes('\\') &&
    p.split('/').every((s) => s !== '' && s !== '.' && s !== '..')
  );
}

/** Checks the manifest's shape; throws naming the first thing that is wrong. */
export function validateManifest(m) {
  const fail = (what) => {
    throw new Error(`${MANIFEST_FILE}: ${what}`);
  };
  if (!m || typeof m !== 'object') fail('not an object');
  if (!m.kits || typeof m.kits !== 'object') fail('"kits" is missing');
  const names = Object.keys(m.kits);
  for (const [name, kit] of Object.entries(m.kits)) {
    if (!/^[a-z][a-z-]*$/.test(name)) fail(`kit name "${name}"`);
    if (typeof kit.description !== 'string')
      fail(`kit ${name}: "description" is missing`);
    if (
      !Array.isArray(kit.paths) ||
      !kit.paths.every((p) => p === '.' || isRelPath(p))
    )
      fail(`kit ${name}: "paths" must be repository-relative paths`);
    for (const r of kit.requires ?? [])
      if (!names.includes(r)) fail(`kit ${name} requires unknown kit ${r}`);
    if (kit.terms !== undefined && !isStringArray(kit.terms))
      fail(`kit ${name}: "terms" must be words`);
    for (const e of kit.edits ?? []) validateEdit(e, `kit ${name}`, fail);
  }
  if (!isStringArray(m.defaultKits)) fail('"defaultKits" is missing');
  if (!Array.isArray(m.supportedKits) || !m.supportedKits.every(isStringArray))
    fail('"supportedKits" is missing');
  if (!Array.isArray(m.never?.paths) || !m.never.paths.every(isRelPath))
    fail('"never.paths" must be repository-relative paths');
  if (!(m.never.written ?? []).every((p) => m.never.paths.includes(p)))
    fail('"never.written" lists paths of "never.paths" only');
  for (const e of m.never.edits ?? []) validateEdit(e, 'never', fail);
  if (m.sample !== undefined) {
    if (!isRelPath(m.sample.source))
      fail('sample: "source" must be a repository-relative folder');
    if (ownerOf(m, `${m.sample.source}/x`) !== 'never')
      fail('sample: "source" must be in "never.paths"');
    for (const e of m.sample.edits ?? []) validateEdit(e, 'sample', fail);
  }
  if (!Array.isArray(m.composition) || !m.composition.every(isRelPath))
    fail('"composition" must be repository-relative files');
  if (!isStringArray(m.forbidden)) fail('"forbidden" must be words');
  if (!Array.isArray(m.allow ?? [])) fail('"allow" must be a list');
  for (const a of m.allow ?? [])
    if (
      !isRelPath(a.file) ||
      typeof a.line !== 'string' ||
      typeof a.why !== 'string'
    )
      fail('an "allow" entry needs file, line and why');
  for (const [to, from] of Object.entries(m.replace ?? {}))
    if (!isRelPath(to) || !isRelPath(from))
      fail(`"replace" ${to}: repository-relative paths only`);
  for (const key of ['regenerated', 'codeLists'])
    if (
      m[key] !== undefined &&
      (!Array.isArray(m[key]) || !m[key].every(isRelPath))
    )
      fail(`"${key}" must be repository-relative files`);
  if (
    m.regenerate !== undefined &&
    (!isStringArray(m.regenerate) ||
      !m.regenerate.every((t) => /^[a-z][\w-]*:[a-z][\w-]*$/.test(t)))
  )
    fail('"regenerate" must be Nx targets (project:target)');
  return m;
}

function validateEdit(e, where, fail) {
  if (!isRelPath(e?.file))
    fail(`${where}: an edit needs a repository-relative "file"`);
  const kinds = EDIT_KINDS.filter((k) => e[k] !== undefined);
  if (kinds.length !== 1)
    fail(
      `${where}: edit of ${e.file} needs exactly one of ${EDIT_KINDS.join(', ')}`,
    );
  if (e.remove !== undefined && !isStringArray(e.remove))
    fail(`${where}: edit of ${e.file}: "remove" is a list of exact texts`);
  if (e.removeKeys !== undefined && !isStringArray(e.removeKeys))
    fail(`${where}: edit of ${e.file}: "removeKeys" is a list of dotted keys`);
  if (
    e.removeItems !== undefined &&
    (!isPlainObject(e.removeItems) ||
      !Object.values(e.removeItems).every(isStringArray))
  )
    fail(
      `${where}: edit of ${e.file}: "removeItems" maps a dotted key to the values to remove`,
    );
  if (e.addKeys !== undefined && !isPlainObject(e.addKeys))
    fail(`${where}: edit of ${e.file}: "addKeys" maps dotted keys to values`);
  if (
    e.insert !== undefined &&
    (!Array.isArray(e.insert) ||
      !e.insert.every(
        (i) =>
          typeof i?.after === 'string' &&
          i.after !== '' &&
          typeof i.text === 'string' &&
          i.text !== '',
      ))
  )
    fail(
      `${where}: edit of ${e.file}: "insert" is a list of { after, text }, both texts`,
    );
}

const EDIT_KINDS = ['remove', 'removeKeys', 'removeItems', 'insert', 'addKeys'];

const isPlainObject = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The sample's files (`sample.source`, a folder no starter copies as it is), each with the path
 * it has in a starter: its path under that folder. A sample file takes a path of its own, never
 * one this repository has.
 */
export function sampleFiles(manifest, files) {
  if (manifest.sample === undefined) return [];
  const prefix = `${manifest.sample.source}/`;
  const tracked = new Set(files);
  return files
    .filter((f) => f.startsWith(prefix))
    .map((source) => {
      const file = source.slice(prefix.length);
      if (tracked.has(file))
        throw new Error(
          `sample: ${source} would replace ${file}, which this repository has`,
        );
      return { source, file };
    });
}

/**
 * The kits to build, with every kit they require. Only a set listed in `supportedKits` is built:
 * any other is refused as not yet supported.
 */
export function resolveKits(manifest, requested) {
  const wanted = requested ?? manifest.defaultKits;
  for (const k of wanted)
    if (!manifest.kits[k])
      throw new Error(
        `unknown kit "${k}" (kits: ${Object.keys(manifest.kits).join(', ')})`,
      );
  const all = new Set();
  const add = (k) => {
    if (all.has(k)) return;
    all.add(k);
    for (const r of manifest.kits[k].requires ?? []) add(r);
  };
  wanted.forEach(add);
  const key = (list) => [...list].sort().join(',');
  if (!manifest.supportedKits.some((s) => key(s) === key(all)))
    throw new Error(
      `the kits ${[...all].join(',')} are not yet supported: build ${manifest.supportedKits.map((s) => s.join(',')).join(' or ')}`,
    );
  return [...all];
}

/**
 * Which kit owns a repository path, or `never`: the longest matching path entry wins, so a kit
 * can claim a folder inside another kit's. `.` (the repository root) is the fallback owner.
 */
export function ownerOf(manifest, file) {
  let best = { owner: undefined, length: -1 };
  const consider = (owner, entry) => {
    if (entry === '.') {
      if (best.length < 0) best = { owner, length: 0 };
      return;
    }
    if (
      (file === entry || file.startsWith(entry + '/')) &&
      entry.length > best.length
    )
      best = { owner, length: entry.length };
  };
  for (const [name, kit] of Object.entries(manifest.kits))
    for (const p of kit.paths) consider(name, p);
  for (const p of manifest.never.paths) consider('never', p);
  return best.owner;
}

/** Whether a repository path goes into a starter of these kits. */
export function isKept(manifest, kits, file) {
  const owner = ownerOf(manifest, file);
  return owner !== undefined && owner !== 'never' && kits.includes(owner);
}

/**
 * The path entries (folders and files) left out of a starter of these kits that nothing in it
 * should name: not those its own tools write (`never.written`).
 */
export function leftOutEntries(manifest, kits) {
  const written = new Set(manifest.never.written ?? []);
  const out = manifest.never.paths.filter((p) => !written.has(p));
  for (const [name, kit] of Object.entries(manifest.kits))
    if (!kits.includes(name)) out.push(...kit.paths.filter((p) => p !== '.'));
  return out;
}

/**
 * The edits that apply to a starter of these kits: those of every left-out kit and of `never`,
 * then the sample's (which wire it in, so they run on what the others left).
 */
export function editsFor(manifest, kits) {
  const edits = [...(manifest.never.edits ?? [])];
  for (const [name, kit] of Object.entries(manifest.kits))
    if (!kits.includes(name)) edits.push(...(kit.edits ?? []));
  edits.push(...(manifest.sample?.edits ?? []));
  return edits;
}

// ---------------------------------------------------------------------------------------------
// The rename

const capital = (s) => s[0].toUpperCase() + s.slice(1);

/**
 * The rename of the product's and the working name, case by case. `openfolia` becomes the
 * starter's name (`@starter/…`, `starter.yaml`, "Starter"), its web addresses `example.com`;
 * `ccms` becomes the settings prefix (`APP_*`, `X-App-*`, `app_…`).
 */
export function renameRules({ name, envPrefix }) {
  const lower = envPrefix.toLowerCase();
  // "a" or "an" before the name, as the new name sounds (by its first letter): "an OpenFolia".
  const article = /^[aeiou]/i.test(name) ? 'an' : 'a';
  return [
    [
      /\b([Aa])n? (?=OpenFolia\b)/g,
      (_, a) => `${a === 'A' ? capital(article) : article} `,
    ],
    [/openfolia\.(com|org|dev|io)\b/g, 'example.com'],
    [/OPENFOLIA/g, name.toUpperCase()],
    [/OpenFolia|Openfolia/g, capital(name)],
    [/openfolia/gi, name],
    [/CCMS/g, envPrefix],
    [/Ccms/g, capital(lower)],
    [/ccms/gi, lower],
  ];
}

export function renameText(text, rules) {
  let out = text;
  for (const [pattern, to] of rules) out = out.replace(pattern, to);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Specifiers

const STATEMENT =
  /^(?:import|export)\b[^;'"]*?\bfrom\s+(['"])([^'"]+)\1\s*;?[ \t]*\n/gms;
const SIDE_EFFECT = /^import\s+(['"])([^'"]+)\1\s*;?[ \t]*\n/gm;
const ANY_SPECIFIER =
  /\bfrom\s+(['"])([^'"\n]+)\1|\bimport\s*\(\s*(['"])([^'"\n]+)\3\s*\)|\brequire\s*\(\s*(['"])([^'"\n]+)\5\s*\)|^\s*import\s+(['"])([^'"\n]+)\7/gm;

/**
 * Resolves an import specifier of `file` to a repository path: a relative one against the file's
 * folder, a workspace package (`@scope/name[/sub]`) to the package's folder. Anything else (a
 * dependency from the registry, a Node built-in) gives undefined.
 */
export function resolveSpecifier(file, specifier, packages) {
  if (specifier.startsWith('.')) {
    const target = path.posix.normalize(
      path.posix.join(path.posix.dirname(file), specifier),
    );
    return target.startsWith('..') ? undefined : target;
  }
  const match = /^(@[^/]+\/[^/]+)(?:\/(.*))?$/.exec(specifier);
  if (!match || !packages.has(match[1])) return undefined;
  return packages.get(match[1]);
}

/** Every import, export-from, dynamic import and require specifier of a source text. */
export function specifiersOf(text) {
  return [...text.matchAll(ANY_SPECIFIER)].map(
    (m) => m[2] ?? m[4] ?? m[6] ?? m[8],
  );
}

function bindingsOf(statement) {
  const head = statement.replace(/\bfrom\s+['"][^'"]+['"][\s\S]*$/, '');
  if (/^export\b/.test(head)) {
    const braces = /\{([^}]*)\}/.exec(head);
    return braces
      ? braces[1]
          .split(',')
          .map((b) =>
            b
              .trim()
              .split(/\s+as\s+/)
              .pop(),
          )
          .filter(Boolean)
      : [];
  }
  const names = [];
  const star = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(head);
  if (star) names.push(star[1]);
  const braces = /\{([^}]*)\}/.exec(head);
  if (braces)
    names.push(
      ...braces[1]
        .split(',')
        .map((b) =>
          b
            .replace(/^\s*type\s+/, '')
            .trim()
            .split(/\s+as\s+/)
            .pop()
            .trim(),
        )
        .filter(Boolean),
    );
  const deflt = /^import\s+(?:type\s+)?([A-Za-z_$][\w$]*)\s*(?:,|\s+from)/.exec(
    head,
  );
  if (deflt) names.push(deflt[1]);
  return names;
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------------------------------------------------------------------------------------------
// Kit regions

/**
 * A line that is only a kit marker: `<!-- kit:name -->` (Markdown), `{/* kit:name *\/}` (MDX),
 * `# kit:name` (shell, YAML, Dockerfile) or `// kit:name` (code); the closing one has
 * `/kit:name`.
 */
const MARKER =
  /^[ \t]*(?:<!--[ \t]*(\/?)kit:([a-z][a-z-]*)[ \t]*-->|\{\/\*[ \t]*(\/?)kit:([a-z][a-z-]*)[ \t]*\*\/\}|#[ \t]*(\/?)kit:([a-z][a-z-]*)|\/\/[ \t]*(\/?)kit:([a-z][a-z-]*))[ \t]*$/;

/**
 * Drops the regions of the kits a starter leaves out (`isDropped(kit)`) and the marker lines of
 * those it keeps. A region names a kit of the manifest (`kits`), is closed by the same name and
 * holds no other region: anything else is an error, so a broken marker never drops too much or
 * too little.
 */
export function dropKitRegions(file, text, { kits, isDropped }) {
  if (!text.includes('kit:')) return text;
  const lines = text.split('\n');
  const out = [];
  let open = null;
  lines.forEach((line, i) => {
    const m = MARKER.exec(line);
    if (!m) {
      if (open === null || !isDropped(open.name)) out.push(line);
      return;
    }
    const closing = (m[1] ?? m[3] ?? m[5] ?? m[7]) === '/';
    const name = m[2] ?? m[4] ?? m[6] ?? m[8];
    const where = `${file}:${i + 1}`;
    if (!kits.includes(name))
      throw new Error(`${where}: kit marker of unknown kit "${name}"`);
    if (closing) {
      if (open === null)
        throw new Error(`${where}: /kit:${name} closes no region`);
      if (open.name !== name)
        throw new Error(
          `${where}: /kit:${name} closes the region kit:${open.name} of line ${open.line}`,
        );
      open = null;
    } else {
      if (open !== null)
        throw new Error(
          `${where}: kit:${name} inside the region kit:${open.name} of line ${open.line}`,
        );
      open = { name, line: i + 1 };
    }
  });
  if (open !== null)
    throw new Error(`${file}:${open.line}: kit:${open.name} is never closed`);
  return out.join('\n');
}

/**
 * Removes a left-out component from a composition file (`app.module.ts`, `src/permissions.ts`, …):
 * every import or export-from statement of a path the starter leaves out, then each name it
 * bound where the file lists it, as an element of its own line (`  Name,`, `  ...Name,`), as an
 * object entry of one line (`  key: { tables: name },`) or inside a list on one line
 * (`[a, Name, b]`). A name still used after that is an error: the composition does more with it
 * than list it, and the manifest needs a decision rather than a guess.
 */
export function unwireComposition(file, text, { isLeftOut, packages }) {
  const dropped = [];
  const drop = (statement, specifier) => {
    const target = resolveSpecifier(file, specifier, packages);
    if (target === undefined || !isLeftOut(target)) return statement;
    dropped.push(...bindingsOf(statement));
    return '';
  };
  let out = text.replace(STATEMENT, (statement, _q, specifier) =>
    drop(statement, specifier),
  );
  out = out.replace(SIDE_EFFECT, (statement, _q, specifier) =>
    drop(statement, specifier),
  );
  for (const name of dropped) {
    const n = escape(name);
    out = out
      .replace(new RegExp(`^[ \\t]*(?:\\.\\.\\.)?${n},?[ \\t]*\\n`, 'gm'), '')
      .replace(
        new RegExp(
          `^[ \\t]*(?:'[^'\\n]*'|"[^"\\n]*"|[\\w$]+)\\s*:[^\\n]*\\b${n}\\b[^\\n]*,[ \\t]*\\n`,
          'gm',
        ),
        '',
      )
      .replace(new RegExp(`(\\[[^\\]\\n]*?)\\b${n}\\b\\s*,\\s*`, 'g'), '$1')
      .replace(new RegExp(`\\s*,\\s*\\b${n}\\b(?=[^\\[\\n]*\\])`, 'g'), '')
      .replace(new RegExp(`\\[\\s*\\b${n}\\b\\s*\\]`, 'g'), '[]');
    if (new RegExp(`\\b${n}\\b`).test(out))
      throw new Error(
        `${file}: "${name}" comes from a left-out path and is used for more than a list entry`,
      );
  }
  return { text: out, dropped };
}

// ---------------------------------------------------------------------------------------------
// Edits the manifest names

const getIn = (obj, keys) =>
  keys.reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);

/**
 * Applies one manifest edit to a file's text: `remove` (exact texts, each found exactly once),
 * `insert` (`text` right after `after`, an exact text found exactly once), `removeKeys` and
 * `addKeys` (dotted keys of a JSON file; an added key must be new), or `removeItems` (values of
 * a JSON list at a dotted key). A YAML file takes kit regions instead, which keep its comments in
 * place. Anything not found is an error, so an edit that no longer matches the source shows up
 * at once.
 */
export function applyEdit(text, edit) {
  const fail = (what) => {
    throw new Error(`edit of ${edit.file}: ${what}`);
  };
  const once = (out, snippet) => {
    const count = out.split(snippet).length - 1;
    if (count !== 1)
      fail(`expected the text once, found it ${count} times:\n${snippet}`);
  };
  if (edit.remove) {
    let out = text;
    for (const snippet of edit.remove) {
      once(out, snippet);
      out = out.replace(snippet, () => '');
    }
    return out;
  }
  if (edit.insert) {
    let out = text;
    for (const { after, text: added } of edit.insert) {
      once(out, after);
      out = out.replace(after, () => after + added);
    }
    return out;
  }
  const json = JSON.parse(text);
  for (const [key, value] of Object.entries(edit.addKeys ?? {})) {
    const keys = key.split('.');
    const parent = getIn(json, keys.slice(0, -1));
    if (!isPlainObject(parent))
      fail(`no object at ${keys.slice(0, -1).join('.')}`);
    if (Object.hasOwn(parent, keys.at(-1))) fail(`${key} is there already`);
    parent[keys.at(-1)] = value;
  }
  for (const key of edit.removeKeys ?? []) {
    const keys = key.split('.');
    const parent = getIn(json, keys.slice(0, -1));
    if (!parent || !Object.hasOwn(parent, keys.at(-1))) fail(`no key ${key}`);
    delete parent[keys.at(-1)];
  }
  for (const [key, values] of Object.entries(edit.removeItems ?? {})) {
    const keys = key.split('.');
    const list = getIn(json, keys);
    if (!Array.isArray(list)) fail(`no list at ${key}`);
    for (const v of values) {
      const at = list.indexOf(v);
      if (at < 0) fail(`no "${v}" in ${key}`);
      list.splice(at, 1);
    }
  }
  return JSON.stringify(json, null, 2) + '\n';
}

// ---------------------------------------------------------------------------------------------
// Lists made from what remains

const DEPENDENCY_KEYS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];

/** A package.json without its dependencies on left-out workspace packages. */
export function filterPackageJson(text, isLeftOutPackage) {
  const json = JSON.parse(text);
  let changed = false;
  for (const key of DEPENDENCY_KEYS)
    for (const dep of Object.keys(json[key] ?? {}))
      if (isLeftOutPackage(dep)) {
        delete json[key][dep];
        changed = true;
      }
  return changed ? JSON.stringify(json, null, 2) + '\n' : text;
}

/** A tsconfig without its references to left-out projects (`references[].path`). */
export function filterTsconfig(file, text, isLeftOut) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return text; // A tsconfig with comments: the audit still reads its paths.
  }
  if (!Array.isArray(json.references)) return text;
  const kept = json.references.filter((r) => {
    const target = path.posix.normalize(
      path.posix.join(path.posix.dirname(file), r.path),
    );
    return !isLeftOut(target);
  });
  if (kept.length === json.references.length) return text;
  json.references = kept;
  return JSON.stringify(json, null, 2) + '\n';
}

/**
 * `.env.example` with only the settings something in the starter still reads. A setting is its
 * comment lines and its `NAME=` line; it goes when `isRead(name)` is false. A note (comment lines
 * ending in a blank line) goes when every setting after it, up to the next note, went.
 */
/**
 * Whether a setting is read, given the words of the starter's code: named there, or `X_FILE` with
 * `X` named (the images' entrypoint, deploy/docker/node-entrypoint.sh, reads each setting it lists
 * from the file `X_FILE` names).
 */
export function isSettingRead(words, name) {
  return (
    words.has(name) ||
    (name.endsWith('_FILE') && words.has(name.slice(0, -'_FILE'.length)))
  );
}

/**
 * The quoted kebab-case words of a source's code (`'a-code'`, `"a-code"`), its comments left out:
 * the error codes it may raise. Not a word in backticks, which in a string is prose naming a code.
 */
export function quotedWordsOf(text) {
  // Only a comment that starts its line: `/*` inside a string ('image/*') starts none.
  const code = text
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
  return (code.match(/['"][a-z][a-z0-9-]+['"]/g) ?? []).map((q) =>
    q.slice(1, -1),
  );
}

export function filterEnvExample(text, isRead) {
  const tokens = [];
  let buffer = [];
  for (const line of text.replace(/\n$/, '').split('\n')) {
    const setting = /^([A-Z][A-Z0-9_]*)=/.exec(line);
    if (setting) {
      tokens.push({
        kind: 'setting',
        name: setting[1],
        lines: [...buffer, line],
      });
      buffer = [];
    } else if (line.trim() === '') {
      if (buffer.length > 0) tokens.push({ kind: 'note', lines: buffer });
      tokens.push({ kind: 'blank', lines: [''] });
      buffer = [];
    } else buffer.push(line);
  }
  if (buffer.length > 0) tokens.push({ kind: 'note', lines: buffer });
  const keep = tokens.map((t) => t.kind !== 'setting' || isRead(t.name));
  tokens.forEach((t, i) => {
    if (t.kind !== 'note') return;
    const after = [];
    for (let j = i + 1; j < tokens.length && tokens[j].kind !== 'note'; j += 1)
      if (tokens[j].kind === 'setting') after.push(j);
    if (after.length > 0 && after.every((j) => !keep[j])) keep[i] = false;
  });
  return (
    tokens
      .filter((_, i) => keep[i])
      .flatMap((t) => t.lines)
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/^\n+/, '')
      .replace(/\n+$/, '') + '\n'
  );
}

/** `error-codes.yaml` with only the codes the starter's source still raises, and those codes. */
export function filterErrorCodes(text, isRaised) {
  const doc = parseDocument(text);
  for (const item of [...doc.contents.items]) {
    const code = String(item.key.value ?? item.key);
    if (!isRaised(code)) doc.delete(code);
  }
  return {
    text: doc.toString({ lineWidth: 0 }),
    codes: new Set(doc.contents.items.map((i) => String(i.key.value ?? i.key))),
  };
}

/** A list of error codes one per line (`  'code': REASON,`) without the codes the starter has not. */
export function filterCodeList(text, isKnown) {
  return text.replace(
    /^[ \t]*'([a-z0-9-]+)':[ \t]*[A-Z_]+,[ \t]*\n/gm,
    (line, code) => (isKnown(code) ? line : ''),
  );
}

/**
 * `scripts/images.json` without the images whose folder the starter leaves out. Each image is an
 * object of its own lines (`    {` … `    }`), so the rest of the file keeps its formatting.
 */
export function filterImageList(text, isLeftOut) {
  const kept = text.replace(/^ {4}\{\n[\s\S]*?^ {4}\},?\n/gm, (block) => {
    const where = /"path":\s*"([^"]+)"/.exec(block);
    if (!where) throw new Error(`scripts/images.json: an image without a path`);
    return isLeftOut(where[1]) ? '' : block;
  });
  // The last image keeps no comma.
  return kept.replace(/\},(\n {2}\])/, '}$1');
}

// ---------------------------------------------------------------------------------------------
// Docs links

const DOCS_CONTENT = 'frontend/docs/content/docs/';
const DOCS_PUBLIC = 'frontend/docs/public/';

/**
 * The addresses the docs site serves from a list of repository files: a page per MDX file of its
 * content (`a/b.mdx` at `/a/b`, `a/b.de.mdx` at `/de/a/b`, `a/index.mdx` at `/a`) and each file
 * of its `public/` folder. The pages it generates at build (the API and the references) are not
 * among them.
 */
export function docsAddresses(files) {
  const out = new Set();
  for (const file of files) {
    if (file.startsWith(DOCS_PUBLIC))
      out.add(`/${file.slice(DOCS_PUBLIC.length)}`);
    if (!file.startsWith(DOCS_CONTENT) || !file.endsWith('.mdx')) continue;
    let page = file.slice(DOCS_CONTENT.length, -'.mdx'.length);
    const german = page.endsWith('.de');
    if (german) page = page.slice(0, -'.de'.length);
    page = page === 'index' ? '' : page.replace(/\/index$/, '');
    out.add(`${german ? '/de' : ''}/${page}`.replace(/\/$/, '') || '/');
  }
  return out;
}

/** The site-internal addresses a docs file links to: Markdown links and `href`/`src` values. */
export function docsLinksOf(text) {
  const links = [];
  const re = /\]\((\/[^)\s#?]*)|\b(?:href|src)=["'](\/[^"'#?\s]*)/g;
  for (const m of text.matchAll(re)) {
    const link = (m[1] ?? m[2]).replace(/\/$/, '') || '/';
    if (!link.startsWith('//')) links.push(link);
  }
  return links;
}

/**
 * A docs file's links to an address the repository's docs serve (`source`) but the starter's do
 * not (`kept`): a page or an image a left-out kit took with it. Addresses generated at build are in
 * neither, so they are never findings.
 */
export function docsLinkFindings(file, text, { source, kept }) {
  const findings = [];
  text.split('\n').forEach((line, i) => {
    for (const link of docsLinksOf(line))
      if (source.has(link) && !kept.has(link))
        findings.push({
          file,
          kind: 'link',
          detail: `line ${i + 1}: links to ${link}, which the starter has not`,
        });
  });
  return findings;
}

// ---------------------------------------------------------------------------------------------
// The audit

const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const IGNORE_FILE = /(^|\/)\.[a-z]+ignore$/;
const PROSE_FILE = /\.(?:mdx?|txt)$/;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|#|<!--|\{\/\*)/;

/**
 * The forbidden words of a starter of these kits: the product's and working names (anywhere, any
 * case, also inside a word) and the terms of every left-out kit (as a word of their own).
 */
export function forbiddenPatterns(manifest, kits, extra = []) {
  const patterns = manifest.forbidden.map((w) => ({
    word: w,
    re: new RegExp(escape(w), 'i'),
  }));
  for (const w of extra)
    patterns.push({ word: w, re: new RegExp(escape(w), 'i') });
  for (const [name, kit] of Object.entries(manifest.kits))
    if (!kits.includes(name))
      for (const w of kit.terms ?? [])
        patterns.push({
          word: w,
          re: new RegExp(`(?<![A-Za-z])${escape(w)}(?![A-Za-z])`, 'i'),
        });
  return patterns;
}

/**
 * Audits one written file of the starter. Findings:
 * - `term`: a forbidden word in its path or text (unless the manifest's `allow` lists the line);
 * - `import`: an import of a left-out path or package;
 * - `path`: a left-out path named in its text (a script, a config, a doc pointing at it).
 */
export function auditFile(
  file,
  text,
  { patterns, allow, leftOut, packages, isLeftOut },
) {
  const findings = [];
  for (const { word, re } of patterns)
    if (re.test(file))
      findings.push({
        file,
        kind: 'term',
        detail: `"${word}" in the file name`,
      });
  if (text === null) return findings; // A binary file: its name only.
  // A folder of one segment (`changelog`) is a path only with its slash. Only what runs counts:
  // not an ignore file (it may name paths that are not there), prose, or a comment line.
  const pathPatterns =
    IGNORE_FILE.test(file) || PROSE_FILE.test(file)
      ? []
      : leftOut.map((entry) => ({
          entry,
          re: new RegExp(
            `(?<![\\w/.-])${escape(entry)}${entry.includes('/') || entry.includes('.') ? '(?![\\w-])' : '/'}`,
          ),
        }));
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    for (const { word, re } of patterns)
      if (
        re.test(line) &&
        !allow.some((a) => a.file === file && line.includes(a.line))
      )
        findings.push({
          file,
          kind: 'term',
          detail: `line ${i + 1}: "${word}": ${line.trim().slice(0, 160)}`,
        });
    if (COMMENT_LINE.test(line)) return;
    for (const { entry, re } of pathPatterns)
      if (line.includes(entry) && re.test(line))
        findings.push({
          file,
          kind: 'path',
          detail: `line ${i + 1}: names left-out ${entry}`,
        });
  });
  if (CODE_FILE.test(file))
    for (const specifier of specifiersOf(text)) {
      const target = resolveSpecifier(file, specifier, packages);
      if (target !== undefined && isLeftOut(target))
        findings.push({
          file,
          kind: 'import',
          detail: `imports ${specifier} (left out)`,
        });
    }
  return findings;
}
