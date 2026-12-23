import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { testConfig } from '../testing/config.js';
import { docxFiles, docxFixtures, p } from '../fixtures.js';
import { bundleFiles, convertDocx } from './convert.js';
import { ConversionLimitError, convertDocxIsolated } from './isolated.js';
import { DocxRefusedError } from './read.js';

const limits = { maxMemoryMb: 256, timeoutMs: 60_000 };
const fixture = (name: string) =>
  new Map(Object.entries(unzipSync(docxFixtures()[name] as Uint8Array)));

describe('convertDocxIsolated', () => {
  it('makes in its own process the bundle the conversion makes', async () => {
    const files = fixture('images.docx');
    const source = { fileName: 'images.docx' };
    const there = await convertDocxIsolated(files, testConfig, source, limits);
    const here = bundleFiles(await convertDocx(files, testConfig, source));
    expect(there).toEqual(here);
  }, 60_000);

  it('passes a refusal on as it is', async () => {
    const error = await convertDocxIsolated(
      fixture('malformed.docx'),
      testConfig,
      {},
      limits,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DocxRefusedError);
    expect(error).toMatchObject({ reason: 'malformed' });
  }, 60_000);

  it('refuses in the child an answer past the largest document', async () => {
    const body = p('"'.repeat(200_000));
    await expect(
      convertDocxIsolated(
        docxFiles({ body }),
        testConfig,
        {},
        {
          ...limits,
          maxDocumentBytes: 100_000,
        },
      ),
    ).rejects.toMatchObject({ reason: 'size' });
  }, 60_000);

  it('kills a conversion past its time', async () => {
    const body = p('x').repeat(50_000);
    const started = Date.now();
    const error = await convertDocxIsolated(
      docxFiles({ body }),
      testConfig,
      {},
      {
        ...limits,
        timeoutMs: 50,
      },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConversionLimitError);
    expect(error).toMatchObject({ reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 30_000);

  it('stops a conversion past its memory, the server unharmed', async () => {
    const body = p('some words in a paragraph').repeat(300_000);
    const error = await convertDocxIsolated(
      docxFiles({ body }),
      testConfig,
      {},
      {
        maxMemoryMb: 64,
        timeoutMs: 60_000,
      },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConversionLimitError);
    expect(error).toMatchObject({ reason: 'memory' });
  }, 60_000);
});
