import type { ProjectConfig } from '@openfolia/content-model';
import {
  ConversionLimitError,
  convertDocxIsolated,
  DocxRefusedError,
} from '@openfolia/docx';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { UnprocessableError } from '../../base/core/errors.js';
import { DocxImporter } from './docx-importer.js';

vi.mock('@openfolia/docx', async (original) => ({
  ...(await original<typeof import('@openfolia/docx')>()),
  convertDocxIsolated: vi.fn(),
}));

const settings = {
  maxMemoryMb: 256,
  timeoutMs: 5_000,
  maxDocumentBytes: 1_000_000,
};
const limits = { maxFiles: 10, maxUnpackedBytes: 1024 * 1024, maxPathDepth: 3 };
const run = (
  bytes = zipSync({ 'word/document.xml': strToU8('<w:document/>') }),
  within = limits,
) =>
  new DocxImporter(settings).toBundle(
    { bytes, fileName: 'manual.docx' },
    {},
    within,
    { config: {} as ProjectConfig },
  );
const refusal = () => run().catch((e: unknown) => e);

describe('DocxImporter', () => {
  it('converts the unpacked file in a process of its own, within the settings', async () => {
    vi.mocked(convertDocxIsolated).mockResolvedValueOnce(new Map());
    await run();
    expect(convertDocxIsolated).toHaveBeenLastCalledWith(
      new Map([['word/document.xml', strToU8('<w:document/>')]]),
      {},
      { fileName: 'manual.docx' },
      settings,
    );
  });

  it('refuses a file that is no ZIP (a .doc, a .docx with a password) as invalid-docx', async () => {
    const error = await run(strToU8('ÐÏ\u0011à not a zip')).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(UnprocessableError);
    expect(error).toMatchObject({
      code: 'invalid-docx',
      meta: { reason: 'not-a-zip' },
    });
  });

  it('refuses a zip bomb before converting anything', async () => {
    vi.mocked(convertDocxIsolated).mockClear();
    const bomb = zipSync({
      'word/document.xml': [new Uint8Array(4 * 1024 * 1024), { level: 9 }],
    });
    const error = await run(bomb, {
      ...limits,
      maxUnpackedBytes: 64 * 1024 * 1024,
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: 'invalid-archive',
      meta: { reason: 'too-compressed' },
    });
    expect(convertDocxIsolated).not.toHaveBeenCalled();
  });

  it.each(['malformed', 'not-a-docx', 'dtd-forbidden'] as const)(
    'refuses a %s file as invalid-docx',
    async (reason) => {
      vi.mocked(convertDocxIsolated).mockRejectedValueOnce(
        new DocxRefusedError(reason, 'no'),
      );
      expect(await refusal()).toMatchObject({
        code: 'invalid-docx',
        meta: { reason },
      });
    },
  );

  it.each(['too-deep', 'too-many-nodes'] as const)(
    'refuses a file past the XML limits (%s) as import-too-large',
    async (reason) => {
      vi.mocked(convertDocxIsolated).mockRejectedValueOnce(
        new DocxRefusedError(reason, 'deep'),
      );
      expect(await refusal()).toMatchObject({
        code: 'import-too-large',
        meta: { reason },
      });
    },
  );

  it.each(['memory', 'timeout', 'size'] as const)(
    'refuses a conversion past its %s as a 422, never a 500',
    async (reason) => {
      vi.mocked(convertDocxIsolated).mockRejectedValueOnce(
        new ConversionLimitError(reason, 'past'),
      );
      expect(await refusal()).toMatchObject({
        code: 'import-too-large',
        meta: { reason },
      });
    },
  );

  it('lets another failure through: a bug, not a bad file', async () => {
    vi.mocked(convertDocxIsolated).mockRejectedValueOnce(new Error('bug'));
    await expect(run()).rejects.not.toBeInstanceOf(UnprocessableError);
  });
});
