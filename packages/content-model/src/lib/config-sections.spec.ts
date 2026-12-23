import { z } from 'zod';
import { sampleConfig } from '../fixtures/config.js';
import {
  composeProjectConfig,
  configSectionIssues,
  configSectionIssueSchemas,
  defineConfigSection,
  sortedRecord,
} from './config-sections.js';
import { ProjectConfig } from './config.js';

const note = defineConfigSection({
  key: 'note',
  schema: (object: typeof z.object) =>
    object({ text: z.string().min(1), tags: z.array(z.string()).default([]) })
      .optional()
      .describe('A note.'),
  print: (value) => ({
    text: value.text,
    ...(value.tags.length > 0 && { tags: value.tags }),
  }),
});

const section = (key: string, schema = z.string().optional()) =>
  defineConfigSection({ key, schema: () => schema, print: (v) => v });

describe('composing the configuration from its sections', () => {
  it('adds each section after the core’s, reads, prints and refuses it as its own', () => {
    const {
      ProjectConfig: Composed,
      StrictProjectConfig,
      parseConfig,
      printConfig,
      sections,
    } = composeProjectConfig([note]);
    expect(Object.keys(Composed.shape)).toEqual([
      ...Object.keys(ProjectConfig.shape),
      'note',
    ]);
    expect(sections).toEqual([note]);
    const config = Composed.parse({ ...sampleConfig, note: { text: 'Hi' } });
    expect(config.note).toEqual({ text: 'Hi', tags: [] });
    const printed = printConfig(config);
    expect(printed.endsWith('note:\n  text: Hi\n')).toBe(true);
    expect(parseConfig(printed)).toEqual(config);
    expect(() =>
      parseConfig(`${printed.replace('text: Hi', 'text: ""')}`),
    ).toThrow(
      'invalid configuration: note.text: Too small: expected string to have >=1 characters',
    );
    // Unknown keys in a section: dropped when reading, refused when stored.
    expect(
      Composed.parse({ ...sampleConfig, note: { text: 'Hi', x: 1 } }).note,
    ).toEqual({ text: 'Hi', tags: [] });
    expect(
      StrictProjectConfig.safeParse({
        ...sampleConfig,
        note: { text: 'Hi', x: 1 },
      }).success,
    ).toBe(false);
  });

  it('keeps an unknown section unknown: dropped when reading, refused when stored', () => {
    const { ProjectConfig: Composed, StrictProjectConfig } =
      composeProjectConfig([note]);
    expect('other' in Composed.parse({ ...sampleConfig, other: 1 })).toBe(
      false,
    );
    expect(
      StrictProjectConfig.safeParse({ ...sampleConfig, other: 1 }).success,
    ).toBe(false);
  });

  it('refuses a section that would take a core key, a key twice, a key that is no plain name, or one a configuration cannot leave out', () => {
    expect(() => composeProjectConfig([section('languages')])).toThrow(
      'The config section "languages" is a core section',
    );
    expect(() => composeProjectConfig([section('delivery')])).toThrow(
      'is a core section',
    );
    expect(() => composeProjectConfig([note, section('note')])).toThrow(
      'The config section "note" is registered twice',
    );
    for (const key of [
      '__proto__',
      'constructor',
      'toString',
      'hasOwnProperty',
      'Mapping',
      'my-section',
      'a.b',
      '',
      'x'.repeat(65),
    ]) {
      expect(() => composeProjectConfig([section(key)]), key).toThrow(
        'is not a plain name',
      );
    }
    expect(() =>
      composeProjectConfig([section('required', z.string() as never)]),
    ).toThrow('The config section "required" is not optional');
  });

  it('freezes what it composes', () => {
    const composed = composeProjectConfig([note]);
    expect(Object.isFrozen(composed)).toBe(true);
    expect(Object.isFrozen(composed.sections)).toBe(true);
    expect(Object.isFrozen(note)).toBe(true);
  });

  it('composes with no section as the core alone', () => {
    const { ProjectConfig: Composed } = composeProjectConfig([]);
    expect(z.toJSONSchema(Composed)).toEqual(z.toJSONSchema(ProjectConfig));
  });

  it('checks each section that has a check and that the configuration holds, in order', () => {
    const NoteIssues = z.array(z.string()).optional().describe('Its issues.');
    const checked = defineConfigSection({
      key: 'note',
      schema: note.schema,
      print: note.print,
      issues: {
        key: 'noteIssues',
        schema: NoteIssues,
        check: (value, config) =>
          value.tags.filter(
            (tag) => !config.audiences.some((a) => a.id === tag),
          ),
      },
    });
    const later = defineConfigSection({
      key: 'later',
      schema: () => z.string().optional(),
      print: (v) => v,
      issues: { key: 'laterIssues', schema: NoteIssues, check: () => [] },
    });
    const plain = defineConfigSection({
      key: 'plain',
      schema: () => z.string().optional(),
      print: (v) => v,
    });
    const sections = [later, plain, checked] as const;
    const { ProjectConfig: Composed } = composeProjectConfig(sections);
    expect(Object.isFrozen(checked.issues)).toBe(true);
    expect(configSectionIssueSchemas(sections)).toEqual({
      laterIssues: NoteIssues,
      noteIssues: NoteIssues,
    });
    expect(Object.keys(configSectionIssueSchemas([checked, later]))).toEqual([
      'noteIssues',
      'laterIssues',
    ]);

    expect(configSectionIssues(sections, Composed.parse(sampleConfig))).toEqual(
      {},
    );
    const both = Composed.parse({
      ...sampleConfig,
      later: 'x',
      plain: 'y',
      note: { text: 'Hi', tags: ['ghost', sampleConfig.audiences[0]?.id] },
    });
    const found = configSectionIssues(sections, both);
    expect(Object.keys(found)).toEqual(['laterIssues', 'noteIssues']);
    expect(found).toEqual({ laterIssues: [], noteIssues: ['ghost'] });
  });

  it('refuses two sections serving their issues under one key, or a key that is no plain name', () => {
    const issues = (key: string) => ({
      key,
      schema: z.array(z.string()).optional(),
      check: () => [],
    });
    const withIssues = (key: string, issueKey: string) =>
      defineConfigSection({ ...section(key), issues: issues(issueKey) });
    expect(() =>
      composeProjectConfig([
        withIssues('a', 'aIssues'),
        withIssues('b', 'aIssues'),
      ]),
    ).toThrow(
      'The config section "b" serves its issues under "aIssues", as another section does',
    );
    for (const key of ['__proto__', 'constructor', 'my-issues', '']) {
      expect(() => composeProjectConfig([withIssues('a', key)]), key).toThrow(
        'not a plain name',
      );
    }
  });

  it('sorts a record by key', () => {
    expect(Object.keys(sortedRecord({ b: 1, a: 2, c: 3 }))).toEqual([
      'a',
      'b',
      'c',
    ]);
  });
});
