import type { ConverterReportEntry } from '@openfolia/content-model';

/**
 * What the Word import dropped or simplified: one stable code per kind of
 * loss, so a screen or a person can sort by it. The package README lists
 * each with what happens to the content.
 */
export type DocxReportCode =
  | 'formatting'
  | 'page-break'
  | 'footnote'
  | 'comment'
  | 'internal-link'
  | 'link'
  | 'image-type'
  | 'image-missing'
  | 'image-alt'
  | 'nested-table'
  | 'table-header'
  | 'table-too-large'
  | 'section-depth'
  | 'list-depth'
  | 'empty-item'
  | 'unknown-element';

/** The most entries kept: past it, one more says how many were left out. */
export const MAX_REPORT_ENTRIES = 200;
/** The longest message an entry may carry (the import format's limit). */
const MAX_MESSAGE = 4000;
/** The longest `sourceId` (the import format's limit). */
const MAX_SOURCE_ID = 500;

interface Collected {
  readonly code: DocxReportCode;
  readonly source: string;
  readonly module: string | undefined;
  readonly message: string;
  count: number;
}

/** `text` on one line, at most `max` characters, never empty. */
export function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line || '-';
}

/**
 * The converter's report: entries of the same code, place and message are
 * one entry with a count, so a document with a thousand underlined words
 * reports them once per module, and the report stays within the import
 * format's bounds (`MAX_REPORT_ENTRIES`).
 */
export class DocxReport {
  private readonly entries = new Map<string, Collected>();

  /** `source`: where it was in the file (a heading's text, the file name), `module` the module it ended up in. */
  add(
    code: DocxReportCode,
    source: string,
    module: string | undefined,
    message: string,
  ): void {
    const key = `${code}\u0000${source}\u0000${module ?? ''}\u0000${message}`;
    const found = this.entries.get(key);
    if (found) {
      found.count++;
      return;
    }
    this.entries.set(key, { code, source, module, message, count: 1 });
  }

  /** How many times `code` was reported, counts included. */
  count(code: DocxReportCode): number {
    let n = 0;
    for (const entry of this.entries.values()) {
      if (entry.code === code) n += entry.count;
    }
    return n;
  }

  /** The entries in the import format, in the order first seen. */
  toEntries(): ConverterReportEntry[] {
    const all = [...this.entries.values()];
    const kept = all.slice(0, MAX_REPORT_ENTRIES);
    const entries: ConverterReportEntry[] = kept.map(
      ({ code, source, module, message, count }) => ({
        sourceId: oneLine(source, MAX_SOURCE_ID),
        message: oneLine(
          `[${code}] ${message}${count > 1 ? ` (${count} times)` : ''}`,
          MAX_MESSAGE,
        ),
        ...(module !== undefined && { module }),
      }),
    );
    if (all.length > kept.length) {
      entries.push({
        sourceId: kept[0]?.source ?? '-',
        message: `${all.length - kept.length} more kinds of loss were not listed.`,
      });
    }
    return entries;
  }
}
