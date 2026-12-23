import { type Block, validateImport } from '@openfolia/content-model';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  docxFiles,
  docxFixtures,
  image,
  li,
  p,
  PNG,
  run,
  table,
  tc,
  tr,
} from '../fixtures.js';
import { testConfig } from '../testing/config.js';
import { bundleFiles, convertDocx, type DocxConversion } from './convert.js';

const config = testConfig;

const fixtures = docxFixtures();
const unzip = (name: string) =>
  new Map(Object.entries(unzipSync(fixtures[name] as Uint8Array)));
const convert = (name: string) =>
  convertDocx(unzip(name), config, { fileName: name });
const blocks = (c: DocxConversion, i = 0) =>
  c.document.modules[i]?.blocks ?? [];
const messages = (c: DocxConversion) => c.document.report.map((r) => r.message);

/** The bundle checks out against the configuration: no error anywhere. */
async function expectValid(c: DocxConversion) {
  const result = await validateImport({ files: bundleFiles(c) }, config);
  const errors = [
    ...result.issues,
    ...result.items.flatMap((i) => i.issues),
  ].filter((i) => i.severity === 'error');
  expect(errors).toEqual([]);
}

describe('convertDocx', () => {
  it('makes a module per top-level heading, deeper headings sections, and a manual of them', async () => {
    const c = await convert('headings.docx');
    expect(c.document.modules.map((m) => [m.id, m.meta.title])).toEqual([
      ['headings', 'Pump manual'],
      ['headings-installation', 'Installation'],
      ['headings-operation', 'Operation'],
    ]);
    expect(c.document.modules[1]?.meta).toMatchObject({
      type: 'concept',
      lang: 'en',
      source: { system: 'Word document', id: 'headings.docx#Installation' },
    });
    const [intro, section] = blocks(c, 1) as [Block, Block];
    expect(intro).toMatchObject({ type: 'paragraph' });
    expect(section).toMatchObject({
      type: 'section',
      title: [{ type: 'text', text: 'Tools' }],
      blocks: [
        { type: 'paragraph' },
        { type: 'section', title: [{ type: 'text', text: 'Small tools' }] },
      ],
    });
    expect(c.document.manuals).toEqual([
      {
        schemaVersion: 1,
        id: 'headings',
        title: 'Pump manual',
        variants: [{}],
        entries: [
          { module: 'headings' },
          { module: 'headings-installation' },
          { module: 'headings-operation' },
        ],
      },
    ]);
    await expectValid(c);
  });

  it('keeps paragraphs and leaves empty ones out', async () => {
    const c = await convert('paragraphs.docx');
    expect(blocks(c)).toEqual([
      {
        type: 'paragraph',
        id: 'p-1',
        content: [{ type: 'text', text: 'First paragraph.' }],
      },
      {
        type: 'paragraph',
        id: 'p-2',
        content: [{ type: 'text', text: 'Second paragraph.' }],
      },
    ]);
    // No heading: one module, named after the file.
    expect(c.document.modules[0]?.meta.title).toBe('paragraphs');
    await expectValid(c);
  });

  it('keeps bold, italic, subscript and superscript; reports underline', async () => {
    const c = await convert('formatting.docx');
    expect(blocks(c)[0]).toMatchObject({
      content: [
        { text: 'Bold', marks: [{ type: 'strong' }] },
        { text: ' and ' },
        { text: 'italic', marks: [{ type: 'emphasis' }] },
        { text: ', H' },
        { text: '2', marks: [{ type: 'sub' }] },
        { text: 'O, m' },
        { text: '2', marks: [{ type: 'sup' }] },
        { text: ' and underlined.' },
      ],
    });
    expect(messages(c)).toEqual([
      '[formatting] Underlined text was kept without its underline.',
    ]);
    await expectValid(c);
  });

  it('keeps bulleted and numbered lists, nested ones in their item', async () => {
    const c = await convert('lists.docx');
    expect(blocks(c)).toMatchObject([
      {
        type: 'list',
        ordered: false,
        items: [
          {
            content: [{ text: 'Bullet one' }],
            blocks: [
              {
                type: 'list',
                ordered: false,
                items: [{ content: [{ text: 'Nested bullet' }] }],
              },
            ],
          },
          { content: [{ text: 'Bullet two' }], blocks: [] },
        ],
      },
      { type: 'paragraph' },
      { type: 'list', ordered: true, items: [{}, {}] },
    ]);
    await expectValid(c);
  });

  it('keeps tables with their header row and merged cells', async () => {
    const c = await convert('tables.docx');
    const [t] = blocks(c);
    expect(t).toMatchObject({
      type: 'table',
      header: true,
      columns: [{ width: 1 }, { width: 1 }, { width: 1 }],
    });
    const rows = (t as Extract<Block, { type: 'table' }>).rows;
    expect(
      rows.map((r) =>
        r.cells.map((cell) => [cell.colspan ?? 1, cell.rowspan ?? 1]),
      ),
    ).toEqual([
      [
        [1, 1],
        [1, 1],
        [1, 1],
      ],
      [
        [2, 1],
        [1, 1],
      ],
      [
        [1, 2],
        [1, 1],
        [1, 1],
      ],
      [
        [1, 1],
        [1, 1],
      ],
    ]);
    await expectValid(c);
  });

  it('keeps PNG and JPEG images as assets, describes one without text, drops another type', async () => {
    const c = await convert('images.docx');
    expect(blocks(c)).toMatchObject([
      { type: 'image', alt: 'The pump from the front' },
      { type: 'image', alt: 'Images' },
    ]);
    expect([...c.assets.values()]).toEqual([PNG]);
    expect(messages(c)).toEqual([
      '[image-alt] An image without alternative text was described by its heading; write a description in review.',
      '[image-type] An image of type image/x-emf was dropped: only PNG and JPEG images are imported.',
    ]);
    await expectValid(c);
  });

  it('keeps web links; a link into the document or to a file is text', async () => {
    const c = await convert('links.docx');
    expect(blocks(c)[0]).toMatchObject({
      content: [
        { text: 'See ' },
        {
          text: 'the site',
          marks: [{ type: 'link', href: 'https://example.com/pump' }],
        },
        { text: ', the start and a file.' },
      ],
    });
    expect(messages(c)).toEqual([
      '[internal-link] A link to a place in the document was kept as plain text.',
      '[link] A link to "file:///c:/notes.txt" was kept as plain text: only http, https and mailto links are kept.',
    ]);
    await expectValid(c);
  });

  it('reports footnotes and page breaks, keeping the text around them', async () => {
    const c = await convert('dropped.docx');
    expect(blocks(c)).toMatchObject([
      { content: [{ text: 'A note and a break.' }] },
    ]);
    expect(c.document.report).toEqual([
      {
        sourceId: 'dropped.docx',
        message: '[footnote] A footnote was dropped: notes are not imported.',
        module: 'dropped',
      },
      {
        sourceId: 'dropped.docx',
        message:
          '[page-break] A page break was dropped: the page design lays out the pages.',
        module: 'dropped',
      },
    ]);
  });

  it('gives the same bundle for the same file', async () => {
    const a = bundleFiles(await convert('headings.docx'));
    const b = bundleFiles(await convert('headings.docx'));
    expect(a).toEqual(b);
  });

  it('counts a loss repeated in a module once', async () => {
    const underlined = run('u', '<w:u w:val="single"/>');
    const c = await convertDocx(
      docxFiles({
        body: `<w:p>${underlined}${run(' ')}${underlined}</w:p>${p('x')}<w:p>${underlined}</w:p>`,
      }),
      config,
      { fileName: 'u.docx' },
    );
    expect(messages(c)).toEqual([
      '[formatting] Underlined text was kept without its underline. (3 times)',
    ]);
  });

  it('nests headings at most as deep as sections may be, the rest bold paragraphs', async () => {
    const body = [1, 2, 3, 4, 5, 6, 7, 8]
      .map((n) => p(`Level ${n}`, `Heading${n}`) + p(`Text ${n}`))
      .join('');
    const c = await convertDocx(docxFiles({ body }), config, {
      fileName: 'deep.docx',
    });
    expect(c.document.modules).toHaveLength(1);
    let depth = 0;
    let level: readonly Block[] = blocks(c);
    for (;;) {
      const section = level.find((b) => b.type === 'section');
      if (!section || section.type !== 'section') break;
      depth++;
      level = section.blocks;
    }
    expect(depth).toBe(5);
    expect(level).toMatchObject([
      { type: 'paragraph', content: [{ text: 'Text 6' }] },
      {
        type: 'paragraph',
        content: [{ text: 'Level 7', marks: [{ type: 'strong' }] }],
      },
      { type: 'paragraph' },
      {
        type: 'paragraph',
        content: [{ text: 'Level 8', marks: [{ type: 'strong' }] }],
      },
      { type: 'paragraph' },
    ]);
    expect(messages(c)).toEqual([
      expect.stringMatching(/^\[section-depth\] .* \(2 times\)$/),
    ]);
    await expectValid(c);
  });

  it('flattens a table in a table cell, and lays a ragged table out to a full grid', async () => {
    const inner = table(tr(tc('Inner a') + tc('Inner b')));
    const c = await convertDocx(
      docxFiles({
        body: table(
          tr(tc('One') + `<w:tc>${inner}</w:tc>` + tc('Three')) +
            tr(tc('Short')) +
            // Every column merged from above: a row with no cell of its own.
            tr(
              tc('Down', '<w:vMerge w:val="restart"/>') +
                tc(
                  'Across',
                  '<w:gridSpan w:val="2"/><w:vMerge w:val="restart"/>',
                ),
            ) +
            tr(
              tc('', '<w:vMerge/>') +
                tc('', '<w:gridSpan w:val="2"/><w:vMerge/>'),
            ),
        ),
      }),
      config,
      { fileName: 't.docx' },
    );
    const t = blocks(c)[0] as Extract<Block, { type: 'table' }>;
    expect(t.rows[0]?.cells[1]?.blocks).toMatchObject([
      { content: [{ text: 'Inner a' }] },
      { content: [{ text: 'Inner b' }] },
    ]);
    expect(t.rows[1]?.cells).toHaveLength(3);
    // The last row held no cell of its own: it is gone, and the spans over it with it.
    expect(t.rows).toHaveLength(3);
    expect(t.rows[2]?.cells.map((cell) => cell.rowspan ?? 1)).toEqual([1, 1]);
    expect(messages(c)).toEqual([
      '[nested-table] A table in a table cell was flattened: its cells became paragraphs of the outer cell.',
    ]);
    await expectValid(c);
  });

  it('keeps a list and an image in a table cell', async () => {
    const c = await convertDocx(
      docxFiles({
        body: table(
          tr(
            `<w:tc>${li('One', 1)}${li('Two', 1)}${image('a.png', 'A')}</w:tc>`,
          ),
        ),
        media: { 'a.png': PNG },
      }),
      config,
      { fileName: 'cell.docx' },
    );
    const t = blocks(c)[0] as Extract<Block, { type: 'table' }>;
    expect(t.rows[0]?.cells[0]?.blocks).toMatchObject([
      { type: 'list', items: [{}, {}] },
      { type: 'image', alt: 'A' },
    ]);
    await expectValid(c);
  });

  it('names modules after the file and their heading, unique ones', async () => {
    const c = await convertDocx(
      docxFiles({
        body:
          p('Setup', 'Heading1') +
          p('a') +
          p('Setup', 'Heading1') +
          p('b') +
          p('日本', 'Heading1') +
          p('c'),
      }),
      config,
      { fileName: 'Bedienungsanleitung Größe 2.docx' },
    );
    expect(c.document.modules.map((m) => m.id)).toEqual([
      'bedienungsanleitung-grosse-2-setup',
      'bedienungsanleitung-grosse-2-setup-2',
      'bedienungsanleitung-grosse-2-part-3',
    ]);
    expect(c.document.manuals[0]?.id).toBe('bedienungsanleitung-grosse-2');
  });

  it('opens no section for an empty heading, nor closes one: the bundle stays valid', async () => {
    const c = await convertDocx(
      docxFiles({
        body:
          p('One', 'Heading1') +
          p('Sub', 'Heading2') +
          p('x') +
          '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr></w:p>' +
          p('after') +
          `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>${image('pump.png', 'Pump').slice(5, -6)}</w:p>` +
          p('last'),
        media: { 'pump.png': PNG },
      }),
      config,
      { fileName: 'm.docx' },
    );
    await expectValid(c);
    expect(blocks(c)).toMatchObject([
      {
        type: 'section',
        blocks: [
          { content: [{ text: 'x' }] },
          { content: [{ text: 'after' }] },
          { type: 'image' },
          { content: [{ text: 'last' }] },
        ],
      },
    ]);
  });

  it('names no module in the report that the bundle leaves out', async () => {
    const c = await convertDocx(
      docxFiles({
        body:
          '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' +
          p('One', 'Heading1') +
          p('x'),
      }),
      config,
      { fileName: 'm.docx' },
    );
    expect(c.document.modules.map((m) => m.id)).toEqual(['m-one']);
    expect(c.document.report).toHaveLength(1);
    expect(c.document.report[0]?.module).toBeUndefined();
  });
});
