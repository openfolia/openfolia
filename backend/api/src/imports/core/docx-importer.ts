import type { ImportBundle } from '@openfolia/content-model';
import {
  ConversionLimitError,
  convertDocxIsolated,
  DocxRefusedError,
} from '@openfolia/docx';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { UnprocessableError } from '../../base/core/errors.js';
import { looksLikeZip, readZip } from '../../base/core/zip-archive.js';
import {
  ConversionSettings,
  type ImportContext,
  Importer,
  type ImportFile,
  type ImportLimits,
} from './importer.js';

/** The Word importer's ID. */
export const DOCX_IMPORTER = 'docx';

const DocxOptions = z.strictObject({});
type DocxOptions = z.infer<typeof DocxOptions>;

/**
 * A Word document (#1011): a `.docx` file, unpacked safely (`readZip`,
 * every importer's limits: entries, size, depth, the compression ratio of a
 * zip bomb) and converted by `@openfolia/docx` into the import format, in a
 * child process of its own whose heap and time are bounded
 * (`ConversionSettings`), every XML part checked by the strict reader
 * before the parser reads it. Its top-level headings become modules,
 * deeper ones sections, and the modules a manual; what it drops is in the
 * bundle's report. It takes no options.
 */
@Injectable()
export class DocxImporter extends Importer<DocxOptions> {
  readonly id = DOCX_IMPORTER;
  readonly label = 'Word document';
  readonly description =
    'A Word document (.docx): its top-level headings become modules, deeper headings sections, all in one manual; text, lists, tables, images and links are kept, and the report lists what was dropped.';
  readonly options = DocxOptions;

  constructor(private readonly settings: ConversionSettings) {
    super();
  }

  async toBundle(
    file: ImportFile,
    _options: DocxOptions,
    limits: ImportLimits,
    context: ImportContext,
  ): Promise<ImportBundle> {
    // Decided from the bytes, never from a name or a Content-Type: an older .doc, or a .docx with a password, is no ZIP.
    if (!looksLikeZip(file.bytes)) {
      throw new UnprocessableError(
        'invalid-docx',
        'The file is no Word document (.docx); a .doc file or one with a password cannot be read.',
        { reason: 'not-a-zip' },
      );
    }
    const files = await readZip(file.bytes, limits);
    try {
      return {
        files: await convertDocxIsolated(
          files,
          context.config,
          file.fileName === undefined ? {} : { fileName: file.fileName },
          this.settings,
        ),
      };
    } catch (error) {
      if (error instanceof DocxRefusedError) {
        throw error.limit
          ? new UnprocessableError(
              'import-too-large',
              'The Word document nests deeper or holds more than an import reads; split it into several files.',
              { reason: error.reason },
            )
          : new UnprocessableError('invalid-docx', error.message, {
              reason: error.reason,
            });
      }
      // Past the conversion's memory, time or what a string may hold: the file is too large, not the server broken.
      if (error instanceof ConversionLimitError) {
        throw new UnprocessableError(
          'import-too-large',
          'The Word document converts to more than an import may hold or take; split it into several files.',
          { reason: error.reason },
        );
      }
      throw error;
    }
  }
}
