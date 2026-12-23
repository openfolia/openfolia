import { strToU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { testConfig } from '../testing/config.js';
import { docxFiles, docxFixtures, p, run, table, tc, tr } from '../fixtures.js';
import { convertDocx } from './convert.js';
import { DocxRefusedError } from './read.js';

const W =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const documentXml = (inner: string, prolog = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>${prolog}<w:document ${W}><w:body>${inner}</w:body></w:document>`;
const refusal = (files: Map<string, Uint8Array>) =>
  convertDocx(files, testConfig, { fileName: 'x.docx' }).catch(
    (e: unknown) => e,
  );

describe('convertDocx on hostile files', () => {
  it('refuses a malformed document', async () => {
    const files = new Map(
      Object.entries(unzipSync(docxFixtures()['malformed.docx'] as Uint8Array)),
    );
    const error = await refusal(files);
    expect(error).toBeInstanceOf(DocxRefusedError);
    expect(error).toMatchObject({ reason: 'malformed', limit: false });
  });

  it('refuses a DTD before the parser sees it: no entity is expanded or fetched', async () => {
    const xxe = documentXml(
      '<w:p><w:r><w:t>&xxe;</w:t></w:r></w:p>',
      '<!DOCTYPE w:document [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>',
    );
    const error = await refusal(docxFiles({ body: '', documentXml: xxe }));
    expect(error).toMatchObject({ reason: 'dtd-forbidden' });
  });

  it('refuses an entity bomb in any part it reads', async () => {
    const files = docxFiles({ body: p('x') });
    files.set(
      'word/styles.xml',
      strToU8(
        `<?xml version="1.0"?><!DOCTYPE a [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><w:styles ${W}>&b;</w:styles>`,
      ),
    );
    expect(await refusal(files)).toMatchObject({ reason: 'dtd-forbidden' });
  });

  it('refuses nesting past the limit as too complex', async () => {
    // A table in a table cell, 25 deep: three elements a level.
    let body = p('core');
    for (let i = 0; i < 25; i++) body = table(tr(`<w:tc>${body}</w:tc>`));
    const error = await refusal(docxFiles({ body }));
    expect(error).toMatchObject({ reason: 'too-deep', limit: true });
  });

  it('refuses a part that is not UTF-8', async () => {
    const files = docxFiles({ body: p('x') });
    files.set('word/document.xml', Uint8Array.from([0x3c, 0xff, 0xfe, 0x3e]));
    expect(await refusal(files)).toMatchObject({ reason: 'malformed' });
  });

  it('refuses an archive that holds no Word document', async () => {
    expect(
      await refusal(new Map([['readme.txt', strToU8('hello')]])),
    ).toMatchObject({ reason: 'not-a-docx' });
    const files = docxFiles({ body: p('x') });
    files.delete('word/document.xml');
    expect(await refusal(files)).toMatchObject({ reason: 'not-a-docx' });
  });

  it('reads no file outside the archive: a linked image is dropped', async () => {
    const c = await convertDocx(
      docxFiles({
        body: `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:docPr id="1" name="p" descr="d"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:link="rOut"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
        relationships:
          '<Relationship Id="rOut" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="file:///etc/passwd" TargetMode="External"/>',
      }),
      testConfig,
      { fileName: 'x.docx' },
    );
    expect(c.assets.size).toBe(0);
    expect(c.document.report.map((r) => r.message)).toEqual([
      '[image-missing] An image linked to a file outside the document, or missing from it, was dropped.',
    ]);
  });

  it('reads no entry outside the archive’s own: a relationship out of it finds nothing', async () => {
    const c = await convertDocx(
      docxFiles({
        body: `<w:p><w:r><w:pict><v:imagedata xmlns:v="urn:schemas-microsoft-com:vml" r:id="rUp"/></w:pict></w:r></w:p>${p('After.')}`,
        relationships:
          '<Relationship Id="rUp" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../../../etc/passwd"/>',
      }),
      testConfig,
      { fileName: 'x.docx' },
    );
    expect(c.assets.size).toBe(0);
    expect(c.document.modules[0]?.blocks).toMatchObject([
      { content: [{ text: 'After.' }] },
    ]);
  });

  it('caps spans and keeps a wide merged cell within the grid', async () => {
    const c = await convertDocx(
      docxFiles({
        body: table(
          tr(tc('Wide', '<w:gridSpan w:val="100000"/>')) +
            tr(tc('a') + tc('b')),
        ),
      }),
      testConfig,
      { fileName: 'x.docx' },
    );
    const t = c.document.modules[0]?.blocks[0];
    expect(t).toMatchObject({ type: 'table' });
    if (t?.type !== 'table') return;
    expect(t.columns).toHaveLength(100);
    expect(t.rows[0]?.cells[0]?.colspan).toBe(100);
    expect(t.rows[1]?.cells).toHaveLength(100);
  });

  it('stays fast on blank runs, many headings and one heading name repeated', async () => {
    const started = Date.now();
    let blanks = '';
    for (let i = 0; i < 10_000; i++)
      blanks += i % 2 ? run(' ', '<w:b/>') : run(' ');
    const c = await convertDocx(
      docxFiles({
        body:
          p('Same', 'Heading1') +
          `<w:p>${blanks}${run('word')}</w:p>` +
          p('Same', 'Heading1').repeat(3_000) +
          '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr></w:p>'.repeat(
            150_000,
          ),
      }),
      testConfig,
      { fileName: 'x.docx' },
    );
    expect(c.document.modules).toHaveLength(3_001);
    expect(c.document.modules.at(-1)?.id).toBe('x-same-3001');
    expect(c.document.modules[0]?.blocks).toMatchObject([
      { content: [{ text: 'word' }] },
    ]);
    expect(Date.now() - started).toBeLessThan(30_000);
  }, 60_000);
});
