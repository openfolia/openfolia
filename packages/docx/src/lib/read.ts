import { readXml, XmlReadError, type XmlLimits } from '@openfolia/xml';
import mammoth from 'mammoth';

/**
 * How deep and how large an XML part of a Word file may be, checked before
 * the parser reads it: a document nests about 15 elements deep for an
 * image in a table cell, so 64 leaves room for tables in tables and text
 * boxes, and nothing a person writes reaches it.
 */
export const DOCX_XML_LIMITS: XmlLimits = {
  maxLength: 64 * 1024 * 1024,
  maxDepth: 64,
  maxNodes: 2_000_000,
  maxAttributes: 64,
};

/** Why a Word file is refused: what it is not, or which limit it passed. */
export type DocxRefusalReason =
  | 'not-a-docx'
  | 'malformed'
  | 'dtd-forbidden'
  | 'too-deep'
  | 'too-large'
  | 'too-many-nodes'
  | 'too-many-attributes';

/**
 * A Word file the import refuses: `limit` when it is past a limit (too
 * deep, too large), else it is no Word document the import can read.
 */
export class DocxRefusedError extends Error {
  override readonly name = 'DocxRefusedError';

  constructor(
    readonly reason: DocxRefusalReason,
    message: string,
  ) {
    super(message);
  }

  /** Past a limit (the file is too complex), not malformed. */
  get limit(): boolean {
    return this.reason.startsWith('too-');
  }
}

/** A node of the document the parser reads (its own model; only what the import uses is typed). */
export interface WordNode {
  readonly type: string;
  readonly children?: readonly WordNode[];
  readonly [key: string]: unknown;
}

/** What the parser read: the document's body and what it said about the file. */
export interface WordDocument {
  readonly children: readonly WordNode[];
  /** The parser's warnings (an element it does not know, …), each once. */
  readonly warnings: readonly string[];
}

const UTF8 = new TextDecoder('utf-8', { fatal: true });

/**
 * The parser's view of the file: the archive's entries, as unpacked and
 * checked already (`readZip` in the API), so it reads exactly those bytes
 * and opens no archive of its own. Every part read as text is checked
 * with the strict XML reader first (`DOCX_XML_LIMITS`: no DTD, no entity,
 * bounded depth and size), and a refusal is kept in `refused`, whatever
 * the parser makes of the error.
 */
function archiveOf(files: ReadonlyMap<string, Uint8Array>) {
  const state: { refused: DocxRefusedError | undefined } = {
    refused: undefined,
  };
  const entry = (name: string): Uint8Array => {
    const bytes = files.get(name);
    if (!bytes) throw new Error(`${name} is not in the file.`);
    return bytes;
  };
  return {
    state,
    file: {
      exists: (name: string) => files.has(name),
      read: async (name: string, encoding?: string) => {
        const bytes = entry(name);
        if (encoding === undefined) return bytes;
        if (encoding === 'base64') return Buffer.from(bytes).toString('base64');
        let text: string;
        try {
          text = UTF8.decode(bytes);
        } catch {
          state.refused ??= new DocxRefusedError(
            'malformed',
            `${name} is not UTF-8.`,
          );
          throw state.refused;
        }
        try {
          readXml(text, DOCX_XML_LIMITS);
        } catch (error) {
          if (!(error instanceof XmlReadError)) throw error;
          state.refused ??= new DocxRefusedError(
            error.reason === 'not-well-formed' ||
              error.reason === 'unsupported-encoding'
              ? 'malformed'
              : error.reason,
            `${name}: ${error.message}`,
          );
          throw state.refused;
        }
        return text;
      },
    },
  };
}

/**
 * Reads a Word document (`.docx`, unpacked) with the parser (mammoth,
 * BSD-2-Clause) into its document model: paragraphs with their style and
 * numbering, runs with their formatting, links, images, tables with merged
 * cells, notes. Nothing is fetched or read from disk (external images are
 * left unread), and the HTML the parser could write is never made. A file
 * that is no Word document, or holds XML the strict reader refuses, is a
 * `DocxRefusedError`.
 */
export async function readWord(
  files: ReadonlyMap<string, Uint8Array>,
): Promise<WordDocument> {
  if (!files.has('[Content_Types].xml')) {
    throw new DocxRefusedError(
      'not-a-docx',
      'The archive has no [Content_Types].xml: it is no Word document.',
    );
  }
  const { state, file } = archiveOf(files);
  let document: { children: WordNode[] } | undefined;
  let messages: readonly { type: string; message: string }[];
  try {
    const result = await mammoth.convertToHtml(
      // The parser takes an opened archive as `file` (lib/unzip.js); its types name only paths and buffers.
      { file } as unknown as Parameters<typeof mammoth.convertToHtml>[0],
      {
        externalFileAccess: false,
        transformDocument: (read: { children: WordNode[] }) => {
          document = read;
          // Nothing to write: the import maps the document itself.
          return { ...read, children: [] };
        },
      },
    );
    messages = result.messages;
  } catch (error) {
    if (state.refused) throw state.refused;
    // The parser failing on the file is the file's doing, not the server's.
    const message = String((error as Error)?.message ?? error).slice(0, 500);
    throw new DocxRefusedError(
      /^Could not find main document part/.test(message)
        ? 'not-a-docx'
        : 'malformed',
      `The file cannot be read as a Word document: ${message}`,
    );
  }
  if (state.refused) throw state.refused;
  if (!document) {
    throw new DocxRefusedError(
      'not-a-docx',
      'The file holds no Word document.',
    );
  }
  return {
    children: document.children,
    warnings: [
      ...new Set(
        messages.filter((m) => m.type === 'warning').map((m) => m.message),
      ),
    ],
  };
}
