// Word files for the tests, made from their XML here rather than kept as binary files: the parts
// a word processor writes (content types, relationships, styles, numbering, notes), a body, and
// images. `docxFixtures()` holds one file per element the import maps, a malformed one and a
// zip bomb. Run as a script, it writes them into a folder:
//
//   node packages/docx/src/fixtures.ts <folder>
//
// Exported as `@openfolia/docx/fixtures` for the package's tests, the API's and the editor's browser flows, so it
// imports nothing but fflate and Node.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strToU8, zipSync, type Zippable } from 'fflate';

const W =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const REL =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** A 1×1 PNG. */
export const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/ScW7mAAAAABJRU5ErkJggg==',
    'base64',
  ),
);
/** The first bytes of an EMF drawing: an image type the import does not take. */
export const EMF = Uint8Array.from([1, 0, 0, 0, 108, 0, 0, 0, 0, 0, 0, 0]);

export interface DocxParts {
  /** The body's XML, inside `<w:body>`. */
  readonly body: string;
  /** Files under `word/media/`, by name; each gets the relationship `rId-<name>`. */
  readonly media?: Readonly<Record<string, Uint8Array>>;
  /** More relationships of the document (`<Relationship …/>`). */
  readonly relationships?: string;
  /** The footnotes' XML, inside `<w:footnotes>`; none: no footnotes part. */
  readonly footnotes?: string;
  /** Replaces `word/document.xml` whole. */
  readonly documentXml?: string;
  /** More entries, by path. */
  readonly extra?: Readonly<Record<string, Uint8Array>>;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/></w:style>`).join('')}
  <w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/></w:style>
</w:styles>`;

const level = (ilvl: number, format: string) =>
  `<w:lvl w:ilvl="${ilvl}"><w:numFmt w:val="${format}"/></w:lvl>`;
const NUMBERING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${W}>
  <w:abstractNum w:abstractNumId="0">${[0, 1, 2, 3, 4, 5, 6].map((i) => level(i, 'bullet')).join('')}</w:abstractNum>
  <w:abstractNum w:abstractNumId="1">${[0, 1, 2].map((i) => level(i, 'decimal')).join('')}</w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

/** The entries of a Word file, by path, as a ZIP would unpack. */
export function docxFiles(parts: DocxParts): Map<string, Uint8Array> {
  const media = parts.media ?? {};
  const types = Object.keys(media)
    .map((name) => name.slice(name.lastIndexOf('.') + 1))
    .filter((ext, i, all) => all.indexOf(ext) === i)
    .map(
      (ext) =>
        `<Default Extension="${ext}" ContentType="${ext === 'png' ? 'image/png' : ext === 'emf' ? 'image/x-emf' : 'image/jpeg'}"/>`,
    )
    .join('');
  const files = new Map<string, Uint8Array>([
    [
      '[Content_Types].xml',
      strToU8(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${types}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
      ),
    ],
    [
      '_rels/.rels',
      strToU8(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
      ),
    ],
    [
      'word/_rels/document.xml.rels',
      strToU8(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rStyles" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rNumbering" Type="${REL}/numbering" Target="numbering.xml"/>${parts.footnotes !== undefined ? `<Relationship Id="rFootnotes" Type="${REL}/footnotes" Target="footnotes.xml"/>` : ''}${Object.keys(
          media,
        )
          .map(
            (name) =>
              `<Relationship Id="rId-${name}" Type="${REL}/image" Target="media/${name}"/>`,
          )
          .join('')}${parts.relationships ?? ''}</Relationships>`,
      ),
    ],
    [
      'word/document.xml',
      strToU8(
        parts.documentXml ??
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${parts.body}</w:body></w:document>`,
      ),
    ],
    ['word/styles.xml', strToU8(STYLES)],
    ['word/numbering.xml', strToU8(NUMBERING)],
  ]);
  if (parts.footnotes !== undefined) {
    files.set(
      'word/footnotes.xml',
      strToU8(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes ${W}>${parts.footnotes}</w:footnotes>`,
      ),
    );
  }
  for (const [name, bytes] of Object.entries(media)) {
    files.set(`word/media/${name}`, bytes);
  }
  for (const [path, bytes] of Object.entries(parts.extra ?? {})) {
    files.set(path, bytes);
  }
  return files;
}

/** A Word file: its entries in a ZIP. */
export function docxBytes(parts: DocxParts): Uint8Array {
  const zippable: Zippable = {};
  for (const [path, bytes] of docxFiles(parts)) zippable[path] = bytes;
  return zipSync(zippable);
}

const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A paragraph of plain text, with a style (`Heading1`, …) if given. */
export const p = (text: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${escape(text)}</w:t></w:r></w:p>`;
/** A run with run properties (`<w:b/>`, …). */
export const run = (text: string, properties = '') =>
  `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ''}<w:t xml:space="preserve">${escape(text)}</w:t></w:r>`;
/** A list item: `numId` 1 is bulleted, 2 numbered; `ilvl` from 0. */
export const li = (text: string, numId: 1 | 2, ilvl = 0) =>
  `<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>${run(text)}</w:p>`;
/** An inline image of `word/media/<name>`, described by `alt` (none: no description). */
export const image = (name: string, alt?: string) =>
  `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><wp:docPr id="1" name="Picture 1"${alt === undefined ? '' : ` descr="${escape(alt)}"`}/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId-${name}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
/** A table cell with properties (`<w:gridSpan w:val="2"/>`, `<w:vMerge w:val="restart"/>`, …). */
export const tc = (text: string, properties = '') =>
  `<w:tc>${properties ? `<w:tcPr>${properties}</w:tcPr>` : ''}${text === '' ? '<w:p/>' : p(text)}</w:tc>`;
/** A table row; `header`: repeated as the table's header row. */
export const tr = (cells: string, header = false) =>
  `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${cells}</w:tr>`;
export const table = (rows: string) => `<w:tbl>${rows}</w:tbl>`;

/** One Word file per element the import maps, a malformed one and a zip bomb (bytes, by file name). */
export function docxFixtures(): Record<string, Uint8Array> {
  return {
    'headings.docx': docxBytes({
      body:
        p('Pump manual', 'Title') +
        p('Read this first.') +
        p('Installation', 'Heading1') +
        p('Unpack the pump.') +
        p('Tools', 'Heading2') +
        p('A spanner.') +
        p('Small tools', 'Heading3') +
        p('A screwdriver.') +
        p('Operation', 'Heading1') +
        p('Switch it on.'),
    }),
    'paragraphs.docx': docxBytes({
      body: p('First paragraph.') + p('') + p('Second paragraph.'),
    }),
    'formatting.docx': docxBytes({
      body: `<w:p>${run('Bold', '<w:b/>')}${run(' and ')}${run('italic', '<w:i/>')}${run(', H')}${run('2', '<w:vertAlign w:val="subscript"/>')}${run('O, m')}${run('2', '<w:vertAlign w:val="superscript"/>')}${run(' and ')}${run('underlined', '<w:u w:val="single"/>')}${run('.')}</w:p>`,
    }),
    'lists.docx': docxBytes({
      body:
        li('Bullet one', 1) +
        li('Nested bullet', 1, 1) +
        li('Bullet two', 1) +
        p('Between the lists.') +
        li('Step one', 2) +
        li('Step two', 2),
    }),
    'tables.docx': docxBytes({
      body: table(
        tr(tc('Name') + tc('Value') + tc('Unit'), true) +
          tr(tc('Merged across', '<w:gridSpan w:val="2"/>') + tc('m')) +
          tr(
            tc('Merged down', '<w:vMerge w:val="restart"/>') +
              tc('1') +
              tc('kg'),
          ) +
          tr(tc('', '<w:vMerge/>') + tc('2') + tc('kg')),
      ),
    }),
    'images.docx': docxBytes({
      body:
        p('Images', 'Heading1') +
        image('pump.png', 'The pump from the front') +
        image('plain.png') +
        image('drawing.emf', 'A drawing'),
      media: { 'pump.png': PNG, 'plain.png': PNG, 'drawing.emf': EMF },
    }),
    'links.docx': docxBytes({
      body: `<w:p>${run('See ')}<w:hyperlink r:id="rLink">${run('the site')}</w:hyperlink>${run(', ')}<w:hyperlink w:anchor="_Toc1">${run('the start')}</w:hyperlink>${run(' and ')}<w:hyperlink r:id="rFile">${run('a file')}</w:hyperlink>${run('.')}</w:p>`,
      relationships: `<Relationship Id="rLink" Type="${REL}/hyperlink" Target="https://example.com/pump" TargetMode="External"/><Relationship Id="rFile" Type="${REL}/hyperlink" Target="file:///c:/notes.txt" TargetMode="External"/>`,
    }),
    'dropped.docx': docxBytes({
      body: `<w:p>${run('A note')}<w:r><w:footnoteReference w:id="1"/></w:r>${run(' and a break')}<w:r><w:br w:type="page"/></w:r>${run('.')}</w:p>`,
      footnotes: `<w:footnote w:id="1"><w:p>${run('The note.')}</w:p></w:footnote>`,
    }),
    'malformed.docx': docxBytes({
      body: '',
      documentXml: `<?xml version="1.0"?><w:document ${W}><w:body><w:p></w:body></w:document>`,
    }),
    'zip-bomb.docx': zipSync({
      ...Object.fromEntries(docxFiles({ body: p('Small.') })),
      // 16 MiB of one byte, deflated to some 16 KiB: far past the ratio an archive may have.
      'word/media/bomb.bin': [new Uint8Array(16 * 1024 * 1024), { level: 9 }],
    } as Zippable),
  };
}

/** Run as a script: writes the fixtures into the folder named. */
if (process.argv[1] === import.meta.filename) {
  const folder = process.argv[2];
  if (!folder) {
    console.error('usage: node packages/docx/src/fixtures.ts <folder>');
    process.exit(2);
  }
  mkdirSync(folder, { recursive: true });
  for (const [name, bytes] of Object.entries(docxFixtures())) {
    writeFileSync(join(folder, name), bytes);
  }
}
