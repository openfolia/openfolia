// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import {
  applyEdit,
  auditFile,
  docsAddresses,
  docsLinkFindings,
  docsLinksOf,
  dropKitRegions,
  editsFor,
  filterCodeList,
  filterEnvExample,
  isSettingRead,
  quotedWordsOf,
  filterErrorCodes,
  filterImageList,
  forbiddenPatterns,
  isKept,
  leftOutEntries,
  MANIFEST_FILE,
  ownerOf,
  parseArgs,
  renameRules,
  renameText,
  resolveKits,
  resolveSpecifier,
  sampleFiles,
  unwireComposition,
  validateManifest,
} from '@/scripts/starter-plan.mjs';

const root = join(import.meta.dirname, '..', '..');
const manifest = validateManifest(
  JSON.parse(readFileSync(join(root, MANIFEST_FILE), 'utf8')),
);

// A small manifest of three kits, for the rules that do not depend on this repository's.
const small = validateManifest({
  defaultKits: ['core', 'documents'],
  supportedKits: [['core', 'documents']],
  kits: {
    core: { description: 'core', paths: ['.'] },
    documents: {
      description: 'documents',
      requires: ['core'],
      paths: ['src/manuals', 'packages/render'],
    },
    techdoc: {
      description: 'techdoc',
      requires: ['documents'],
      terms: ['dita'],
      paths: ['src/dita', 'src/manuals/dita-view.ts'],
      edits: [{ file: 'a.json', removeKeys: ['x'] }],
    },
  },
  never: {
    paths: ['CHANGELOG.md', 'scripts/demo'],
    written: ['CHANGELOG.md'],
    edits: [{ file: 'package.json', remove: ['"demo": "x",\n'] }],
  },
  composition: [],
  forbidden: ['productname'],
  allow: [],
  replace: {},
});

describe('starter-plan: the arguments', () => {
  it('takes the out folder, the kits, the name and the prefix, with their defaults', () => {
    expect(parseArgs(['/tmp/out'])).toEqual({
      out: '/tmp/out',
      kits: null,
      name: 'starter',
      envPrefix: 'APP',
      install: true,
    });
    expect(
      parseArgs([
        '--',
        '/tmp/out',
        '--kits',
        'core, documents',
        '--name',
        'acme',
        '--env-prefix',
        'ACME',
        '--no-install',
      ]),
    ).toEqual({
      out: '/tmp/out',
      kits: ['core', 'documents'],
      name: 'acme',
      envPrefix: 'ACME',
      install: false,
    });
    expect(parseArgs(['--help'])).toEqual({ help: true });
  });

  it('refuses a missing or second folder, an unknown option and names that do not fit', () => {
    expect(() => parseArgs([])).toThrow(/out folder is missing/);
    expect(() => parseArgs(['a', 'b'])).toThrow(/one out folder only/);
    expect(() => parseArgs(['a', '--force'])).toThrow(/unknown option/);
    expect(() => parseArgs(['a', '--kits'])).toThrow(/needs a value/);
    for (const name of ['A', 'x', '1abc', 'my-app', 'a/b', '../x'])
      expect(() => parseArgs(['a', '--name', name])).toThrow(/--name/);
    for (const prefix of ['app', 'A', 'MY_APP', '1A'])
      expect(() => parseArgs(['a', '--env-prefix', prefix])).toThrow(
        /--env-prefix/,
      );
  });
});

describe('starter-plan: the manifest', () => {
  it('is valid, its default kits are supported, and every path it names exists', () => {
    expect(manifest.defaultKits).toEqual(['core', 'documents']);
    const tracked = new Set(
      execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
        .split('\0')
        .filter(Boolean),
    );
    const exists = (p: string) =>
      p === '.' ||
      tracked.has(p) ||
      [...tracked].some((f) => f.startsWith(`${p}/`));
    const paths = [
      ...Object.values(
        manifest.kits as Record<string, { paths: string[] }>,
      ).flatMap((k) => k.paths),
      ...manifest.never.paths,
    ];
    expect(paths.filter((p) => !exists(p))).toEqual([]);
    for (const edit of [
      ...editsFor(manifest, ['core']),
      ...editsFor(manifest, []),
    ])
      expect(tracked.has(edit.file), edit.file).toBe(true);
  });

  it('refuses a manifest without kits, a bad path and an edit of two kinds', () => {
    expect(() => validateManifest({})).toThrow();
    expect(() =>
      validateManifest({
        ...small,
        kits: { core: { description: 'c', paths: ['../x'] } },
      }),
    ).toThrow();
    expect(() =>
      validateManifest({
        ...small,
        never: {
          ...small.never,
          edits: [{ file: 'a.json', remove: ['x'], removeKeys: ['y'] }],
        },
      }),
    ).toThrow(/exactly one of/);
  });

  it('builds the supported kits with what they require, and refuses the rest', () => {
    expect(resolveKits(small, null).sort()).toEqual(['core', 'documents']);
    expect(resolveKits(small, ['documents']).sort()).toEqual([
      'core',
      'documents',
    ]);
    expect(() => resolveKits(small, ['core'])).toThrow(/not yet supported/);
    expect(() => resolveKits(small, ['techdoc'])).toThrow(/not yet supported/);
    expect(() => resolveKits(small, ['nope'])).toThrow(/unknown kit "nope"/);
    expect(() => resolveKits(manifest, ['core'])).toThrow(/not yet supported/);
  });

  it('gives a path to the kit of its longest entry, and leaves out the rest', () => {
    expect(ownerOf(small, 'README.md')).toBe('core');
    expect(ownerOf(small, 'src/manuals/a.ts')).toBe('documents');
    expect(ownerOf(small, 'src/manuals/dita-view.ts')).toBe('techdoc');
    expect(ownerOf(small, 'src/manualsx/a.ts')).toBe('core');
    expect(ownerOf(small, 'scripts/demo/x.mjs')).toBe('never');
    const kits = ['core', 'documents'];
    expect(isKept(small, kits, 'src/manuals/a.ts')).toBe(true);
    expect(isKept(small, kits, 'src/dita/a.ts')).toBe(false);
    expect(isKept(small, kits, 'CHANGELOG.md')).toBe(false);
    // What the starter's own tools write again is never a finding; the rest is.
    expect(leftOutEntries(small, kits)).toEqual([
      'scripts/demo',
      'src/dita',
      'src/manuals/dita-view.ts',
    ]);
    expect(editsFor(small, kits).map((e: { file: string }) => e.file)).toEqual([
      'package.json',
      'a.json',
    ]);
  });
});

describe('starter-plan: the rename', () => {
  const rules = renameRules({ name: 'acme', envPrefix: 'ACME' });
  it('renames the product and the working name in every case, its addresses to example.com', () => {
    expect(
      renameText(
        [
          'OpenFolia at https://docs.openfolia.com',
          '@openfolia/api, openfolia.yaml, OPENFOLIA_IMAGES',
          'CCMS_DATABASE_URL, X-Ccms-Request, ccms_test',
        ].join('\n'),
        rules,
      ),
    ).toBe(
      [
        'Acme at https://docs.example.com',
        '@acme/api, acme.yaml, ACME_IMAGES',
        'ACME_DATABASE_URL, X-Acme-Request, acme_test',
      ].join('\n'),
    );
  });

  it('puts "a" or "an" before the new name as it sounds', () => {
    const text = 'runs an OpenFolia image. An OpenFolia runs. a banana';
    expect(renameText(text, rules)).toBe(
      'runs an Acme image. An Acme runs. a banana',
    );
    expect(
      renameText(text, renameRules({ name: 'starter', envPrefix: 'APP' })),
    ).toBe('runs a Starter image. A Starter runs. a banana');
  });
});

describe('starter-plan: kit regions', () => {
  const regions = {
    kits: ['core', 'documents', 'techdoc', 'never'],
    isDropped: (kit: string) => !['core', 'documents'].includes(kit),
  };
  it('drops the regions of a left-out kit and the markers of a kept one, in each syntax', () => {
    const text = [
      'a',
      '<!-- kit:techdoc -->',
      'dita',
      '<!-- /kit:techdoc -->',
      '{/* kit:documents */}',
      'b',
      '{/* /kit:documents */}',
      '  # kit:never',
      '  sandbox',
      '  # /kit:never',
      '// kit:techdoc',
      'x',
      '// /kit:techdoc',
      'c',
    ].join('\n');
    expect(dropKitRegions('f', text, regions)).toBe('a\nb\nc');
    expect(dropKitRegions('f', 'no markers', regions)).toBe('no markers');
    // A marker is a line of its own: one inside a sentence is text.
    expect(dropKitRegions('f', 'see <!-- kit:techdoc --> x', regions)).toBe(
      'see <!-- kit:techdoc --> x',
    );
  });

  it('stops at a region never closed, nested, closed by another name, closing nothing or of no kit', () => {
    const run = (lines: string[]) => () =>
      dropKitRegions('f.md', lines.join('\n'), regions);
    expect(run(['<!-- kit:techdoc -->', 'x'])).toThrow(
      'f.md:1: kit:techdoc is never closed',
    );
    expect(
      run([
        '<!-- kit:techdoc -->',
        '<!-- kit:never -->',
        '<!-- /kit:never -->',
        '<!-- /kit:techdoc -->',
      ]),
    ).toThrow(/f\.md:2: kit:never inside the region kit:techdoc of line 1/);
    expect(run(['<!-- kit:techdoc -->', '<!-- /kit:never -->'])).toThrow(
      /closes the region kit:techdoc/,
    );
    expect(run(['<!-- /kit:techdoc -->'])).toThrow(/closes no region/);
    expect(run(['<!-- kit:portal -->', '<!-- /kit:portal -->'])).toThrow(
      /unknown kit "portal"/,
    );
  });

  it('holds in every file of this repository: each region is closed, flat and of a kit', () => {
    const files = execFileSync('git', ['grep', '-lz', '-e', 'kit:'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter(Boolean);
    expect(files.length).toBeGreaterThan(0);
    const kits = [...Object.keys(manifest.kits), 'never'];
    for (const file of files)
      expect(() =>
        dropKitRegions(file, readFileSync(join(root, file), 'utf8'), {
          kits,
          isDropped: () => true,
        }),
      ).not.toThrow();
  });
});

describe('starter-plan: unwiring a composition file', () => {
  const packages = new Map([['@x/dita', 'packages/dita']]);
  const isLeftOut = (p: string) =>
    p === 'src/dita' || p.startsWith('src/dita/') || p === 'packages/dita';
  it('drops the imports of left-out paths and the names they bound from the lists', () => {
    const text = [
      "import { ManualsModule } from './manuals/manuals.module';",
      "import { DitaModule } from './dita/dita.module';",
      "import { ditaTables } from '@x/dita';",
      'export const MODULES = [',
      '  ManualsModule,',
      '  DitaModule,',
      '];',
      'export const TABLES = {',
      '  manuals: manualsTables,',
      '  dita: { tables: ditaTables },',
      '};',
      'export const INLINE = [ManualsModule, DitaModule];',
      '',
    ].join('\n');
    const { text: out, dropped } = unwireComposition('src/app.ts', text, {
      isLeftOut,
      packages,
    });
    expect(dropped).toEqual(['DitaModule', 'ditaTables']);
    expect(out).toBe(
      [
        "import { ManualsModule } from './manuals/manuals.module';",
        'export const MODULES = [',
        '  ManualsModule,',
        '];',
        'export const TABLES = {',
        '  manuals: manualsTables,',
        '};',
        'export const INLINE = [ManualsModule];',
        '',
      ].join('\n'),
    );
  });

  it('stops when a dropped name is used for more than a list entry', () => {
    const text = [
      "import { DitaModule } from './dita/dita.module';",
      'DitaModule.configure();',
      '',
    ].join('\n');
    expect(() =>
      unwireComposition('src/app.ts', text, { isLeftOut, packages }),
    ).toThrow(/"DitaModule" .* used for more than a list entry/);
  });

  it('resolves relative and workspace specifiers, and nothing else', () => {
    expect(resolveSpecifier('src/a/b.ts', '../dita/x', packages)).toBe(
      'src/dita/x',
    );
    expect(resolveSpecifier('src/a.ts', '@x/dita/config', packages)).toBe(
      'packages/dita',
    );
    expect(resolveSpecifier('src/a.ts', 'zod', packages)).toBeUndefined();
    expect(resolveSpecifier('a.ts', '../../etc', packages)).toBeUndefined();
  });
});

describe('starter-plan: edits', () => {
  it('removes an exact text found once, and refuses one found never or twice', () => {
    const edit = { file: 'a', remove: ['b\n'] };
    expect(applyEdit('a\nb\nc\n', edit)).toBe('a\nc\n');
    expect(() => applyEdit('a\nc\n', edit)).toThrow(/found it 0 times/);
    expect(() => applyEdit('b\nb\n', edit)).toThrow(/found it 2 times/);
  });

  it('removes JSON keys and list items, and YAML keys with their comments kept', () => {
    expect(
      applyEdit('{"a": {"b": 1, "c": 2}, "l": ["x", "y"]}', {
        file: 'f.json',
        removeKeys: ['a.b'],
      }),
    ).toBe(
      '{\n  "a": {\n    "c": 2\n  },\n  "l": [\n    "x",\n    "y"\n  ]\n}\n',
    );
    expect(
      applyEdit('{"l": ["x", "y"]}', {
        file: 'f.json',
        removeItems: { l: ['x'] },
      }),
    ).toBe('{\n  "l": [\n    "y"\n  ]\n}\n');
    expect(() =>
      applyEdit('{}', { file: 'f.json', removeKeys: ['nope'] }),
    ).toThrow(/no key nope/);
  });

  it('inserts a text right after an exact text found once, and refuses one found never or twice', () => {
    const edit = {
      file: 'f.ts',
      insert: [
        { after: 'a,\n', text: 'x,\n' },
        { after: 'x,\n', text: 'y,\n' },
      ],
    };
    expect(applyEdit('[\na,\nb,\n]\n', edit)).toBe('[\na,\nx,\ny,\nb,\n]\n');
    expect(() => applyEdit('[\nb,\n]\n', edit)).toThrow(/found it 0 times/);
    expect(() => applyEdit('a,\na,\n', edit)).toThrow(/found it 2 times/);
  });

  it('adds new JSON keys at the end, and refuses one there already or under no object', () => {
    expect(
      applyEdit('{"a": {"b": 1}, "l": ["x"]}', {
        file: 'f.json',
        addKeys: { 'a.c': { d: 'e' }, top: 2 },
      }),
    ).toBe(
      '{\n  "a": {\n    "b": 1,\n    "c": {\n      "d": "e"\n    }\n  },\n  "l": [\n    "x"\n  ],\n  "top": 2\n}\n',
    );
    expect(() =>
      applyEdit('{"a": {"b": 1}}', { file: 'f.json', addKeys: { 'a.b': 2 } }),
    ).toThrow(/a\.b is there already/);
    expect(() =>
      applyEdit('{}', { file: 'f.json', addKeys: { 'n.b': 2 } }),
    ).toThrow(/no object at n/);
  });

  it("runs the sample's edits after those of the left-out kits, for every set of kits", () => {
    const withSample = validateManifest({
      ...small,
      never: { ...small.never, paths: [...small.never.paths, 'sample'] },
      sample: {
        source: 'sample',
        edits: [{ file: 'a.json', addKeys: { notes: 1 } }],
      },
    });
    expect(editsFor(withSample, ['core', 'documents']).at(-1)).toEqual({
      file: 'a.json',
      addKeys: { notes: 1 },
    });
    expect(editsFor(withSample, ['core', 'documents', 'techdoc'])).toEqual([
      ...small.never.edits!,
      { file: 'a.json', addKeys: { notes: 1 } },
    ]);
  });
});

describe('starter-plan: the CI of this repository and of a starter', () => {
  it('keeps the generator and its workflow out of every starter', () => {
    const kitsOf = resolveKits(manifest, undefined);
    for (const file of [
      'scripts/starter-build.mjs',
      '.github/workflows/starter.yml',
    ])
      expect(isKept(manifest, kitsOf, file), file).toBe(false);
  });

  it('runs the starter job here by hand only, and names the starter’s own job in its kit.config.json', () => {
    const workflow = (file: string) =>
      parseYaml(readFileSync(join(root, file), 'utf8'));
    const jobOf = (file: string) =>
      Object.values(
        workflow(file).jobs as Record<string, { name?: string }>,
      ).map((job) => job.name);
    // Here: started by hand before an extraction, and no merge waits for it.
    expect(Object.keys(workflow('.github/workflows/starter.yml').on)).toEqual([
      'workflow_dispatch',
    ]);
    const config = JSON.parse(
      readFileSync(join(root, 'kit.config.json'), 'utf8'),
    );
    expect(config.mergeCheckRun).toBeNull();
    // The starter's kit.config.json gets its value from the sample's edit.
    const edits: { file: string; insert?: { text: string }[] }[] =
      manifest.sample.edits ?? [];
    const inserted = edits
      .filter((edit) => edit.file === 'kit.config.json')
      .flatMap((edit) => (edit.insert ?? []).map((one) => one.text))
      .join('');
    const name = /"mergeCheckRun": "([^"]+)"/.exec(inserted)?.[1];
    expect(
      jobOf(`${manifest.sample.source}/.github/workflows/check.yml`),
    ).toEqual([name]);
  });
});

describe('starter-plan: the sample', () => {
  const withSample = (sample: unknown, never = small.never) =>
    validateManifest({ ...small, never, sample });
  const never = { ...small.never, paths: [...small.never.paths, 'sample'] };

  it('takes its files under its source at the paths they have in a starter', () => {
    const m = withSample({ source: 'sample', edits: [] }, never);
    expect(
      sampleFiles(m, ['src/a.ts', 'sample/src/notes/n.ts', 'samples/x.ts']),
    ).toEqual([{ source: 'sample/src/notes/n.ts', file: 'src/notes/n.ts' }]);
    expect(sampleFiles(small, ['sample/x.ts'])).toEqual([]);
  });

  it('refuses a sample file at a path this repository has', () => {
    const m = withSample({ source: 'sample', edits: [] }, never);
    expect(() => sampleFiles(m, ['src/a.ts', 'sample/src/a.ts'])).toThrow(
      /would replace src\/a\.ts/,
    );
  });

  // The anchors are this repository's text: a change here that breaks one fails this check, not
  // only the next starter build.
  it.each(manifest.supportedKits.map((set) => [set.join(',')]))(
    'applies every edit of the kits %s and the sample to this repository',
    (set) => {
      const kits = resolveKits(manifest, set.split(','));
      const regionKits = {
        kits: [...Object.keys(manifest.kits), 'never'],
        isDropped: (kit: string) => !kits.includes(kit),
      };
      const texts = new Map<string, string>();
      for (const edit of editsFor(manifest, kits)) {
        if (!isKept(manifest, kits, edit.file)) continue;
        const source = manifest.replace?.[edit.file] ?? edit.file;
        const text =
          texts.get(edit.file) ??
          dropKitRegions(
            edit.file,
            readFileSync(join(root, source), 'utf8'),
            regionKits,
          );
        texts.set(edit.file, applyEdit(text, edit));
      }
      // A sample edit of a file this starter leaves out would be skipped without a word.
      for (const edit of manifest.sample?.edits ?? [])
        expect(isKept(manifest, kits, edit.file), edit.file).toBe(true);
      // The starter's kit.config.json, after every edit (the sample's too): its merge gate names
      // its own check job (a left-over key of this repository's would win in JSON.parse).
      const config = texts.get('kit.config.json') ?? '';
      const check = parseYaml(
        readFileSync(
          join(root, manifest.sample.source, '.github/workflows/check.yml'),
          'utf8',
        ),
      );
      expect(config.match(/"mergeCheckRun"/g)).toHaveLength(1);
      expect(JSON.parse(config).mergeCheckRun).toBe(check.jobs.check.name);
    },
  );

  it('refuses a source a starter would copy, and an edit of no kind or a malformed one', () => {
    expect(() => withSample({ source: 'sample', edits: [] })).toThrow(
      /must be in "never.paths"/,
    );
    expect(() =>
      withSample({ source: 'sample', edits: [{ file: 'a.ts' }] }, never),
    ).toThrow(/exactly one of/);
    expect(() =>
      withSample(
        {
          source: 'sample',
          edits: [{ file: 'a.ts', insert: [{ after: 'x' }] }],
        },
        never,
      ),
    ).toThrow(/"insert" is a list of/);
    expect(() =>
      withSample(
        { source: 'sample', edits: [{ file: 'a.json', addKeys: ['x'] }] },
        never,
      ),
    ).toThrow(/"addKeys" maps/);
  });
});

describe('starter-plan: lists made from what remains', () => {
  it('keeps the settings something reads, and a note only while one of its settings stays', () => {
    const text = [
      '# The database.',
      '',
      '# Its address.',
      'CCMS_DATABASE_URL=',
      '',
      '# Imports.',
      '',
      '# The largest upload.',
      'CCMS_IMPORT_MAX_BYTES=',
      '',
    ].join('\n');
    expect(
      filterEnvExample(text, (name: string) => name.includes('DATABASE')),
    ).toBe('# The database.\n\n# Its address.\nCCMS_DATABASE_URL=\n');
  });

  it('reads a setting named in the code, and its _FILE while the setting itself is named', () => {
    const words = new Set(['CCMS_DATABASE_URL', 'CCMS_MAIL_CA_FILE']);
    expect(isSettingRead(words, 'CCMS_DATABASE_URL')).toBe(true);
    expect(isSettingRead(words, 'CCMS_DATABASE_URL_FILE')).toBe(true);
    expect(isSettingRead(words, 'CCMS_MAIL_CA_FILE')).toBe(true);
    expect(isSettingRead(words, 'CCMS_API_TOKEN_FILE')).toBe(false);
    expect(isSettingRead(words, 'CCMS_API_TOKEN')).toBe(false);
  });

  it('finds the codes a source raises in its code, never in its comments or its prose', () => {
    expect(
      quotedWordsOf(
        "/**\n * so 'missing-asset'\n */\n// 'gone-code'\nthrow new E('kept-code', \"other-code\");\nd = 'e.g. `prose-code`';\ntype = 'image/*'; e('after-glob'); x = '*/';",
      ),
    ).toEqual(['kept-code', 'other-code', 'after-glob']);
  });

  it('keeps the error codes raised, and the code lists of those', () => {
    const { text, codes } = filterErrorCodes(
      'kept:\n  status: 400\ngone:\n  status: 422\n',
      (code: string) => code === 'kept',
    );
    expect(text).toBe('kept:\n  status: 400\n');
    expect([...codes]).toEqual(['kept']);
    expect(
      filterCodeList(
        "const A = {\n  'kept': X,\n  'gone': Y,\n};\n",
        (c: string) => codes.has(c),
      ),
    ).toBe("const A = {\n  'kept': X,\n};\n");
  });

  it('keeps the images whose folder stays, the last without its comma', () => {
    const text = readFileSync(join(root, 'scripts', 'images.json'), 'utf8');
    const out = filterImageList(
      text,
      (p: string) => !['backend/api', 'frontend/editor'].includes(p),
    );
    expect(JSON.parse(out).images.map((i: { name: string }) => i.name)).toEqual(
      ['api', 'backup', 'editor'],
    );
    expect(filterImageList(text, () => false)).toBe(text);
  });
});

describe('starter-plan: docs links', () => {
  const c = 'frontend/docs/content/docs/';
  it('knows the pages and public files the docs serve, in both languages', () => {
    expect(
      [
        ...docsAddresses([
          `${c}index.mdx`,
          `${c}index.de.mdx`,
          `${c}guide/portal/index.mdx`,
          `${c}guide/portal/build.de.mdx`,
          `${c}guide/meta.json`,
          'frontend/docs/public/images/a.webp',
          'README.md',
        ]),
      ].sort(),
    ).toEqual([
      '/',
      '/de',
      '/de/guide/portal/build',
      '/guide/portal',
      '/images/a.webp',
    ]);
  });

  it('finds the links of Markdown and of a card, without their anchors and slashes', () => {
    expect(
      docsLinksOf(
        'see [x](/guide/a#b) and [y](/de/guide/c/) <Card href="/guide/d" /> <img src="/images/e.png" /> [z](https://x.org/a) [w](//cdn)',
      ),
    ).toEqual(['/guide/a', '/de/guide/c', '/guide/d', '/images/e.png']);
  });

  it('finds a link to a page the starter left out, never one to a generated page', () => {
    const source = new Set(['/guide/a', '/guide/portal', '/images/p.webp']);
    const kept = new Set(['/guide/a']);
    expect(
      docsLinkFindings(
        'x.mdx',
        '[a](/guide/a)\n[p](/guide/portal/)\n![i](/images/p.webp)\n[api](/reference/settings)',
        { source, kept },
      ).map((f: { detail: string }) => f.detail),
    ).toEqual([
      'line 2: links to /guide/portal, which the starter has not',
      'line 3: links to /images/p.webp, which the starter has not',
    ]);
  });
});

describe('starter-plan: the audit', () => {
  const kits = ['core', 'documents'];
  const context = {
    patterns: forbiddenPatterns(small, kits, ['secretword']),
    allow: [{ file: 'NOTICE', line: 'productname', why: 'a licence' }],
    leftOut: leftOutEntries(small, kits),
    packages: new Map([['@x/dita', 'src/dita']]),
    isLeftOut: (p: string) => p === 'src/dita' || p.startsWith('src/dita/'),
  };
  const kinds = (file: string, text: string | null) =>
    auditFile(file, text, context).map(
      (f: { kind: string; detail: string }) => `${f.kind}: ${f.detail}`,
    );

  it('finds the product name in any case and inside a word, file names included', () => {
    expect(kinds('docs/ProductName-notes.md', 'about PRODUCTNAMEs')).toEqual([
      'term: "productname" in the file name',
      'term: line 1: "productname": about PRODUCTNAMEs',
    ]);
    expect(kinds('a.txt', 'a SecretWord')).toHaveLength(1);
    expect(kinds('NOTICE', 'productname')).toEqual([]);
    expect(kinds('logo-productname.png', null)).toEqual([
      'term: "productname" in the file name',
    ]);
  });

  it("finds a left-out kit's terms as words of their own only", () => {
    expect(kinds('a.ts', 'const x = "DITA";')).toHaveLength(1);
    expect(kinds('a.ts', 'const x = "dita-map";')).toHaveLength(1);
    expect(kinds('a.ts', 'const editable = "Editas";')).toHaveLength(0);
  });

  it('finds imports of left-out paths and packages, and left-out paths named in code', () => {
    expect(
      kinds(
        'src/app.ts',
        "import { X } from './dita/x';\nimport('@x/dita');\nconst y = 1;\n",
      ).filter((k: string) => !k.startsWith('term')),
    ).toEqual([
      'import: imports ./dita/x (left out)',
      'import: imports @x/dita (left out)',
    ]);
    expect(kinds('tools/run.sh', 'node scripts/demo/bake.mjs')).toEqual([
      'path: line 1: names left-out scripts/demo',
    ]);
    // Not in prose, an ignore file or a comment line; a one-segment folder only with its slash.
    expect(kinds('README.md', 'see scripts/demo/bake.mjs')).toEqual([]);
    expect(kinds('.prettierignore', 'scripts/demo/')).toEqual([]);
    expect(kinds('a.sh', '# scripts/demo/bake.mjs')).toEqual([]);
    expect(kinds('a.sh', 'cat CHANGELOG.md')).toEqual([]);
  });
});
