import {
  assetRefOf,
  type Block,
  IMPORT_ASSETS_FOLDER,
  IMPORT_DOCUMENT_PATH,
  type ImportDocument,
  type Inline,
  isLinkHref,
  type Item,
  type List,
  type Mark,
  MAX_LIST_DEPTH,
  MAX_SECTION_DEPTH,
  type Module,
  normalizeInline,
  type ProjectConfig,
  type Section,
  type TableCell,
  tableTooLarge,
} from '@openfolia/content-model';
import { DocxReport, type DocxReportCode, oneLine } from './report.js';
import { readWord, type WordNode } from './read.js';

/** The source system the import names in the bundle and in each module's `meta.source`. */
export const DOCX_SOURCE_SYSTEM = 'Word document';

/** The longest title the import gives a module or a manual (a heading's text, cut). */
export const MAX_TITLE_CHARS = 200;
/** The longest module ID (the content model's). */
const MAX_MODULE_ID = 100;
/** The longest part of a module ID the file name gives, so a heading's slug has room. */
const MAX_FILE_SLUG = 60;
/** The most columns or rows a cell spans (the content model's). */
const MAX_SPAN = 100;

export interface DocxConversion {
  /** `import.json`, the documented import format. */
  readonly document: ImportDocument;
  /** The images the modules show, by `sha256:<hash>`. */
  readonly assets: ReadonlyMap<string, Uint8Array>;
}

/** What the conversion takes besides the file: its name, as uploaded. */
export interface DocxSource {
  readonly fileName?: string;
}

/**
 * `text` as a slug: letters without their diacritics (ß as ss), lowercase, every run
 * of anything else one `-`, none at either end. Empty when nothing is left.
 */
export function slug(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** `text` cut to `max` characters of a slug, never ending in `-`. */
const cut = (text: string, max: number) =>
  text.slice(0, max).replace(/-+$/, '');

/** The heading level of a paragraph (1 to 9) by its style, or none. */
function headingLevel(paragraph: WordNode): number | undefined {
  const name =
    typeof paragraph['styleName'] === 'string' ? paragraph['styleName'] : '';
  const id =
    typeof paragraph['styleId'] === 'string' ? paragraph['styleId'] : '';
  const match = /^heading ([1-9])$/i.exec(name) ?? /^heading([1-9])$/i.exec(id);
  return match ? Number(match[1]) : undefined;
}

/** Whether a paragraph has the document's title style. */
const isTitle = (paragraph: WordNode) =>
  /^title$/i.test(String(paragraph['styleName'] ?? '')) ||
  /^title$/i.test(String(paragraph['styleId'] ?? ''));

/** A paragraph's list level and kind, when it is numbered or bulleted. */
function numberingOf(
  paragraph: WordNode,
): { depth: number; ordered: boolean } | undefined {
  const numbering = paragraph['numbering'] as
    { level?: unknown; isOrdered?: unknown } | null | undefined;
  if (!numbering) return undefined;
  const level = Number(numbering.level);
  return {
    depth: Number.isInteger(level) && level >= 0 ? level + 1 : 1,
    ordered: numbering.isOrdered === true,
  };
}

/** Whether `bytes` are a PNG or a JPEG image, the types an image block takes. */
function imageType(bytes: Uint8Array): 'png' | 'jpeg' | undefined {
  if (
    bytes.length > 16 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'png';
  }
  if (
    bytes.length > 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'jpeg';
  }
  return undefined;
}

/** The text of inline content, on one line. */
function plainText(content: readonly Inline[]): string {
  return content
    .map((node) =>
      node.type === 'text' ? node.text : node.type === 'hardBreak' ? ' ' : '',
    )
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Inline content as a title: one line, so a line break is a space. */
const asTitle = (content: readonly Inline[]): Inline[] =>
  normalizeInline(
    content.map((node): Inline =>
      node.type === 'hardBreak' ? { type: 'text', text: ' ' } : node,
    ),
  );

/** Inline content without whitespace or line breaks at either end. */
function trimInline(content: Inline[]): Inline[] {
  const out = normalizeInline(content);
  // One pass from each end, never a copy per blank node: thousands of them stay cheap.
  const blank = (node: Inline | undefined) =>
    node?.type === 'hardBreak' ||
    (node?.type === 'text' && node.text.trim() === '');
  let start = 0;
  let end = out.length;
  while (start < end && blank(out[start])) start++;
  while (end > start && blank(out[end - 1])) end--;
  const kept = out.slice(start, end);
  const first = kept[0];
  if (first?.type === 'text')
    kept[0] = { ...first, text: first.text.trimStart() };
  const last = kept.at(-1);
  if (last?.type === 'text')
    kept[kept.length - 1] = { ...last, text: last.text.trimEnd() };
  return kept;
}

/** Block IDs of one module, numbered per kind in document order: the same file always gives the same IDs. */
class BlockIds {
  private readonly counters = new Map<string, number>();

  take(kind: string): string {
    const n = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, n);
    return `${kind}-${n}`;
  }
}

/** A module being made, from a top-level heading (or the content before the first). */
interface Draft {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly blocks: Block[];
  readonly ids: BlockIds;
  /** The content before the first heading: left out when there is none. */
  readonly intro: boolean;
}

/** Where a loss happened, for the report, and the text an image without one is described by. */
interface Place {
  readonly draft: Draft;
  /** The nearest heading's text (the module's title before any). */
  readonly heading: string;
}

/** A paragraph's text and the images it holds (an image is a block of its own after it). */
interface Converted {
  readonly content: Inline[];
  readonly images: Block[];
}

/**
 * Blocks written into one container (a module, a section, a table cell),
 * with the lists open there: a numbered paragraph continues the list of the
 * one before it, one level deeper nests a list in its last item.
 */
class Writer {
  private lists: { ordered: boolean; list: List }[] = [];

  constructor(
    readonly blocks: Block[],
    private readonly ids: BlockIds,
  ) {}

  add(...blocks: Block[]): void {
    this.lists = [];
    this.blocks.push(...blocks);
  }

  /** A list item at `depth` (from 1, at most the deepest list there may be). */
  item(
    depth: number,
    ordered: boolean,
    content: Inline[],
    blocks: Block[],
  ): void {
    const level = Math.min(depth, this.lists.length + 1);
    this.lists.length = Math.min(this.lists.length, level);
    let open = this.lists[level - 1];
    if (open && open.ordered !== ordered) {
      this.lists.length = level - 1;
      open = undefined;
    }
    if (!open) {
      const list: List = {
        type: 'list',
        id: this.ids.take('list'),
        ordered,
        items: [],
      };
      const parent = this.lists[level - 2]?.list.items.at(-1);
      if (parent) parent.blocks.push(list);
      else this.blocks.push(list);
      open = { ordered, list };
      this.lists.push(open);
    }
    const item: Item = { id: this.ids.take('item'), content, blocks };
    open.list.items.push(item);
  }
}

/**
 * Turns a Word document's model (`readWord`) into an import bundle, by one
 * rule: each heading of the document's top level (the smallest heading
 * level it uses, usually Heading 1) starts a module titled by it; deeper
 * headings are sections in it, nested as deep as the content model allows;
 * what comes before the first such heading is a module of its own, named
 * after the file. The modules make one manual in their order, titled by
 * the document's Title paragraph, else the file name. Everything else is
 * kept as text, and what is dropped or simplified is in the report.
 */
class Converter {
  readonly report = new DocxReport();
  readonly assets = new Map<string, Uint8Array>();
  private readonly drafts: Draft[] = [];
  private readonly moduleIds = new Set<string>();
  /** The next `-<n>` to try per base ID: many headings of one name stay linear. */
  private readonly nextSuffix = new Map<string, number>();
  private readonly fileLabel: string;
  private readonly fileSlug: string;
  private manualTitle: string | undefined;
  private topLevel = 1;

  private draft: Draft | undefined;
  private body: Writer | undefined;
  /** The sections open in the current module, outermost first, with their heading levels. */
  private sections: {
    level: number;
    section: Section;
    writer: Writer;
    heading: string;
  }[] = [];

  constructor(
    private readonly config: ProjectConfig,
    source: DocxSource,
  ) {
    this.fileLabel = oneLine(source.fileName ?? 'document.docx', 200);
    this.fileSlug =
      cut(slug(this.fileLabel.replace(/\.docx$/i, '')), MAX_FILE_SLUG) ||
      'document';
  }

  async convert(
    children: readonly WordNode[],
    warnings: readonly string[],
  ): Promise<DocxConversion> {
    const levels = children
      .filter((n) => n.type === 'paragraph')
      .map(headingLevel)
      .filter((l): l is number => l !== undefined);
    // A loop, not Math.min(...levels): a document of many headings must not overflow the stack.
    if (levels.length > 0)
      this.topLevel = levels.reduce((a, b) => Math.min(a, b));
    for (const warning of warnings) {
      // Images are read and checked here, with a report entry of their own.
      if (/^Image of type /.test(warning)) continue;
      this.report.add('unknown-element', this.fileLabel, undefined, warning);
    }
    for (const node of children) await this.bodyNode(node);
    return this.result();
  }

  private result(): DocxConversion {
    const lang = this.config.languages.source;
    const type = this.config.moduleTypes[0]?.id ?? 'topic';
    const modules: Module[] = this.drafts
      .filter((d) => !d.intro || d.blocks.length > 0)
      .map((d) => ({
        schemaVersion: 1,
        id: d.id,
        meta: {
          title: d.title,
          type,
          lang,
          facets: {},
          source: { system: DOCX_SOURCE_SYSTEM, id: d.source },
        },
        blocks: d.blocks,
      }));
    const title =
      this.manualTitle ??
      (oneLine(this.fileLabel.replace(/\.docx$/i, ''), MAX_TITLE_CHARS) ||
        'Document');
    const document = {
      formatVersion: 1,
      source: { system: DOCX_SOURCE_SYSTEM, description: this.fileLabel },
      modules,
      manuals:
        modules.length === 0
          ? []
          : [
              {
                schemaVersion: 1,
                id: this.fileSlug,
                title,
                variants: [{}],
                entries: modules.map((m) => ({ module: m.id })),
              },
            ],
      // An entry names its module only when the module is in the bundle (an empty intro is not).
      report: this.report
        .toEntries()
        .map((entry) =>
          entry.module === undefined ||
          modules.some((m) => m.id === entry.module)
            ? entry
            : { sourceId: entry.sourceId, message: entry.message },
        ),
    } as ImportDocument;
    return { document, assets: this.assets };
  }

  /** The module content goes into now: the one open, else the one before the first heading. */
  private current(): { draft: Draft; writer: Writer; place: Place } {
    if (!this.draft || !this.body)
      this.open(
        this.manualTitle ?? this.fileLabel.replace(/\.docx$/i, ''),
        true,
      );
    const draft = this.draft as Draft;
    const top = this.sections.at(-1);
    return {
      draft,
      writer: top?.writer ?? (this.body as Writer),
      place: { draft, heading: top?.heading ?? draft.title },
    };
  }

  /** Opens a module titled `title`; `intro`: the content before the first heading, named after the file. */
  private open(title: string, intro = false): void {
    const name = oneLine(title, MAX_TITLE_CHARS);
    const base = intro
      ? this.fileSlug
      : cut(
          `${this.fileSlug}-${slug(name) || `part-${this.drafts.length + 1}`}`,
          // Room for a `-<n>` of a repeated heading.
          MAX_MODULE_ID - 8,
        );
    let id = base;
    let n = this.nextSuffix.get(base) ?? 2;
    while (this.moduleIds.has(id)) id = `${base}-${n++}`;
    this.nextSuffix.set(base, n);
    this.moduleIds.add(id);
    const draft: Draft = {
      id,
      title: name || this.fileLabel,
      source: oneLine(
        intro ? this.fileLabel : `${this.fileLabel}#${name}`,
        500,
      ),
      blocks: [],
      ids: new BlockIds(),
      intro,
    };
    this.drafts.push(draft);
    this.draft = draft;
    this.body = new Writer(draft.blocks, draft.ids);
    this.sections = [];
  }

  private async bodyNode(node: WordNode): Promise<void> {
    if (node.type === 'table') {
      const { draft, writer, place } = this.current();
      const table = await this.table(node, draft.ids, place);
      if (table) writer.add(table);
      return;
    }
    if (node.type !== 'paragraph') {
      // Content outside a paragraph (rare): its text, as one.
      const { writer, place } = this.current();
      const { content, images } = await this.inline([node], place);
      if (content.length > 0)
        writer.add({
          type: 'paragraph',
          id: place.draft.ids.take('p'),
          content,
        });
      if (images.length > 0) writer.add(...images);
      return;
    }
    const level = headingLevel(node);
    if (
      isTitle(node) &&
      this.manualTitle === undefined &&
      this.drafts.length === 0
    ) {
      const text = plainTextOf(node).slice(0, MAX_TITLE_CHARS).trim();
      if (text !== '') {
        this.manualTitle = text;
        return;
      }
    }
    if (level !== undefined && level <= this.topLevel) {
      const text = plainTextOf(node);
      if (text === '') return;
      this.open(text);
      const { writer, place } = this.current();
      const { images } = await this.inline(node.children ?? [], place);
      if (images.length > 0) writer.add(...images);
      return;
    }
    if (level !== undefined) {
      await this.heading(node, level);
      return;
    }
    const { draft, writer, place } = this.current();
    await this.paragraph(node, writer, draft.ids, place);
  }

  /** A heading below the top level: a section, closing those of its level and deeper. */
  private async heading(node: WordNode, level: number): Promise<void> {
    const here = this.current();
    const { content, images } = await this.inline(
      node.children ?? [],
      here.place,
    );
    const title = asTitle(content);
    // An empty heading (Enter pressed in one) opens no section, so it closes none either.
    if (title.length === 0) {
      if (images.length > 0) here.writer.add(...images);
      return;
    }
    while ((this.sections.at(-1)?.level ?? 0) >= level) this.sections.pop();
    const { draft, writer, place } = this.current();
    if (this.sections.length >= MAX_SECTION_DEPTH) {
      this.lose(
        'section-depth',
        place,
        `A heading nested deeper than ${MAX_SECTION_DEPTH} levels below its module's became a bold paragraph.`,
      );
      writer.add({
        type: 'paragraph',
        id: draft.ids.take('p'),
        content: withMark(title, { type: 'strong' }),
      });
      if (images.length > 0) writer.add(...images);
      return;
    }
    const section: Section = {
      type: 'section',
      id: draft.ids.take('section'),
      title,
      blocks: [],
    };
    writer.add(section);
    const inner = new Writer(section.blocks, draft.ids);
    this.sections.push({
      level,
      section,
      writer: inner,
      heading: plainText(title),
    });
    if (images.length > 0) inner.add(...images);
  }

  /** A paragraph (or a list item, when numbered) into `writer`. */
  private async paragraph(
    node: WordNode,
    writer: Writer,
    ids: BlockIds,
    place: Place,
  ): Promise<void> {
    const { content, images } = await this.inline(node.children ?? [], place);
    const numbering = numberingOf(node);
    if (numbering) {
      if (content.length === 0) {
        if (images.length > 0) writer.add(...images);
        else this.lose('empty-item', place, 'An empty list item was left out.');
        return;
      }
      let depth = numbering.depth;
      if (depth > MAX_LIST_DEPTH) {
        this.lose(
          'list-depth',
          place,
          `A list item nested deeper than ${MAX_LIST_DEPTH} levels was put on the deepest level.`,
        );
        depth = MAX_LIST_DEPTH;
      }
      writer.item(depth, numbering.ordered, content, images);
      return;
    }
    if (content.length > 0)
      writer.add({ type: 'paragraph', id: ids.take('p'), content });
    if (images.length > 0) writer.add(...images);
  }

  private lose(code: DocxReportCode, place: Place, message: string): void {
    this.report.add(code, place.draft.source, place.draft.id, message);
  }

  /** A paragraph's runs as inline content, its images apart. */
  private async inline(
    nodes: readonly WordNode[],
    place: Place,
  ): Promise<Converted> {
    const content: Inline[] = [];
    const images: Block[] = [];
    const walk = async (
      list: readonly WordNode[],
      marks: readonly Mark[],
    ): Promise<void> => {
      for (const node of list) {
        switch (node.type) {
          case 'text': {
            const text = String(node['value'] ?? '').replace(/[\r\n\t]+/g, ' ');
            if (text !== '')
              content.push(
                marks.length > 0
                  ? { type: 'text', text, marks: [...marks] }
                  : { type: 'text', text },
              );
            break;
          }
          case 'tab':
            content.push(
              marks.length > 0
                ? { type: 'text', text: ' ', marks: [...marks] }
                : { type: 'text', text: ' ' },
            );
            break;
          case 'checkbox':
            content.push({
              type: 'text',
              text: node['checked'] === true ? '☒' : '☐',
            });
            break;
          case 'break':
            if (node['breakType'] === 'line')
              content.push({ type: 'hardBreak' });
            else
              this.lose(
                'page-break',
                place,
                `A ${node['breakType'] === 'column' ? 'column' : 'page'} break was dropped: the page design lays out the pages.`,
              );
            break;
          case 'run':
            await walk(node.children ?? [], this.runMarks(node, marks, place));
            break;
          case 'hyperlink':
            await walk(node.children ?? [], this.linkMarks(node, marks, place));
            break;
          case 'image': {
            const image = await this.image(node, place);
            if (image) images.push(image);
            break;
          }
          case 'noteReference':
            this.lose(
              'footnote',
              place,
              `A ${node['noteType'] === 'endnote' ? 'endnote' : 'footnote'} was dropped: notes are not imported.`,
            );
            break;
          case 'commentReference':
            this.lose(
              'comment',
              place,
              'A comment was dropped: comments are not imported.',
            );
            break;
          case 'paragraph':
            // A paragraph in a paragraph (a text box): its text on a line of its own.
            if (content.length > 0) content.push({ type: 'hardBreak' });
            await walk(node.children ?? [], marks);
            break;
          default:
            if (node.children) await walk(node.children, marks);
        }
      }
    };
    await walk(nodes, []);
    return { content: trimInline(content), images };
  }

  /** The marks of a run's text: bold, italic, superscript and subscript; any other formatting is reported. */
  private runMarks(
    run: WordNode,
    outer: readonly Mark[],
    place: Place,
  ): Mark[] {
    const marks = [...outer];
    const add = (mark: Mark) => {
      if (!marks.some((m) => m.type === mark.type)) marks.push(mark);
    };
    if (run['isBold'] === true) add({ type: 'strong' });
    if (run['isItalic'] === true) add({ type: 'emphasis' });
    if (run['verticalAlignment'] === 'superscript') add({ type: 'sup' });
    if (run['verticalAlignment'] === 'subscript') add({ type: 'sub' });
    if (hasText(run)) {
      const linked = marks.some((m) => m.type === 'link');
      if (run['isUnderline'] === true && !linked)
        this.lose(
          'formatting',
          place,
          'Underlined text was kept without its underline.',
        );
      if (run['isStrikethrough'] === true)
        this.lose(
          'formatting',
          place,
          'Struck-through text was kept without its line.',
        );
      if (run['highlight'])
        this.lose(
          'formatting',
          place,
          'Highlighted text was kept without its highlight.',
        );
      if (run['isAllCaps'] === true || run['isSmallCaps'] === true)
        this.lose(
          'formatting',
          place,
          'Text in capitals by formatting was kept as typed.',
        );
    }
    return marks;
  }

  /** The marks of a link's text: a link to an `http(s):` or `mailto:` address; any other is kept as text and reported. */
  private linkMarks(
    link: WordNode,
    outer: readonly Mark[],
    place: Place,
  ): Mark[] {
    const href = typeof link['href'] === 'string' ? link['href'].trim() : '';
    if (outer.some((m) => m.type === 'link')) return [...outer];
    if (href !== '' && isLinkHref(href))
      return [...outer, { type: 'link', href }];
    if (hasText(link)) {
      if (href === '' && typeof link['anchor'] === 'string') {
        this.lose(
          'internal-link',
          place,
          'A link to a place in the document was kept as plain text.',
        );
      } else {
        this.lose(
          'link',
          place,
          `A link to "${oneLine(href, 100)}" was kept as plain text: only http, https and mailto links are kept.`,
        );
      }
    }
    return [...outer];
  }

  /** An image as a block, its file an asset; one of another type than PNG or JPEG, or not in the file, is reported. */
  private async image(
    node: WordNode,
    place: Place,
  ): Promise<Block | undefined> {
    let bytes: Uint8Array;
    try {
      const read = node['readAsArrayBuffer'] as () => Promise<
        ArrayBuffer | Uint8Array
      >;
      const data = await read();
      bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    } catch {
      this.lose(
        'image-missing',
        place,
        'An image linked to a file outside the document, or missing from it, was dropped.',
      );
      return undefined;
    }
    if (!imageType(bytes)) {
      const type =
        typeof node['contentType'] === 'string'
          ? node['contentType']
          : 'unknown';
      this.lose(
        'image-type',
        place,
        `An image of type ${oneLine(type, 100)} was dropped: only PNG and JPEG images are imported.`,
      );
      return undefined;
    }
    const asset = await assetRefOf(bytes);
    this.assets.set(asset, bytes);
    const described =
      typeof node['altText'] === 'string'
        ? node['altText'].replace(/\s+/g, ' ').trim()
        : '';
    if (described === '') {
      this.lose(
        'image-alt',
        place,
        'An image without alternative text was described by its heading; write a description in review.',
      );
    }
    return {
      type: 'image',
      id: place.draft.ids.take('image'),
      asset,
      alt: oneLine(described || place.heading || place.draft.title, 1000),
    };
  }

  /** A table, its merged cells kept, laid out to a full grid; one in a table cell is flattened. */
  private async table(
    node: WordNode,
    ids: BlockIds,
    place: Place,
  ): Promise<Block | undefined> {
    const source = (node.children ?? []).filter((r) => r.type === 'tableRow');
    const rows: { header: boolean; cells: TableCell[] }[] = [];
    for (const row of source) {
      const cells: TableCell[] = [];
      for (const cell of (row.children ?? []).filter(
        (c) => c.type === 'tableCell',
      )) {
        const blocks: Block[] = [];
        await this.cell(
          cell.children ?? [],
          new Writer(blocks, ids),
          ids,
          place,
        );
        cells.push({
          colspan: span(cell['colSpan']),
          rowspan: span(cell['rowSpan']),
          blocks,
        });
      }
      rows.push({ header: row['isHeader'] === true, cells });
    }
    const width = layOut(rows.map((r) => r.cells));
    const kept = rows.filter((r) => r.cells.length > 0);
    if (width === 0 || kept.length === 0) return undefined;
    const tooLarge = tableTooLarge(width, kept.length);
    if (tooLarge) {
      this.lose('table-too-large', place, `A table was dropped: ${tooLarge}.`);
      return undefined;
    }
    let header = kept[0]?.header === true;
    if (header && !(kept[0]?.cells ?? []).every(simpleHeaderCell)) {
      this.lose(
        'table-header',
        place,
        'A header row with more than one paragraph in a cell, or a cell spanning rows, became an ordinary row.',
      );
      header = false;
    }
    return {
      type: 'table',
      id: ids.take('table'),
      columns: Array.from({ length: width }, () => ({ width: 1 })),
      header,
      rows: kept.map((r) => ({
        cells: r.cells.map((c) => ({
          ...((c.colspan ?? 1) > 1 && { colspan: c.colspan }),
          ...((c.rowspan ?? 1) > 1 && { rowspan: c.rowspan }),
          blocks: c.blocks,
        })),
      })),
    };
  }

  /** A table cell's content: paragraphs and lists (a heading is a paragraph there), a table in it flattened. */
  private async cell(
    nodes: readonly WordNode[],
    writer: Writer,
    ids: BlockIds,
    place: Place,
  ): Promise<void> {
    for (const node of nodes) {
      if (node.type === 'table') {
        this.lose(
          'nested-table',
          place,
          'A table in a table cell was flattened: its cells became paragraphs of the outer cell.',
        );
        for (const row of node.children ?? []) {
          for (const cell of row.children ?? []) {
            await this.cell(cell.children ?? [], writer, ids, place);
          }
        }
      } else if (node.type === 'paragraph') {
        await this.paragraph(node, writer, ids, place);
      } else {
        const { content, images } = await this.inline([node], place);
        if (content.length > 0)
          writer.add({ type: 'paragraph', id: ids.take('p'), content });
        if (images.length > 0) writer.add(...images);
      }
    }
  }
}

/** A cell's span: a whole number from 1 to `MAX_SPAN`. */
function span(value: unknown): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 1 ? Math.min(n, MAX_SPAN) : 1;
}

const simpleHeaderCell = (cell: TableCell) =>
  (cell.rowspan ?? 1) === 1 &&
  (cell.blocks.length === 0 ||
    (cell.blocks.length === 1 && cell.blocks[0]?.type === 'paragraph'));

/**
 * Lays a table's rows out on a grid as the content model reads it (each
 * cell in the first free column, spans counted from the rows above), fixing
 * what Word allows and the model does not: a span past the last row or
 * over another cell is cut, a row left with no cell of its own (every
 * column spanned from above) is removed with the spans over it shortened,
 * and every row is filled up with empty cells to the widest row's columns.
 * Changes `rows` in place; the table's width in columns.
 */
function layOut(rows: TableCell[][]): number {
  // A row whose every cell is spanned from above holds none: the spans crossing it lose it.
  const removedBefore: number[] = [0];
  for (const [r, cells] of rows.entries()) {
    removedBefore[r + 1] =
      (removedBefore[r] ?? 0) + (cells.length === 0 ? 1 : 0);
  }
  for (const [r, cells] of rows.entries()) {
    for (const cell of cells) {
      const rowspan = Math.min(cell.rowspan ?? 1, rows.length - r);
      const crossed =
        (removedBefore[r + rowspan] ?? 0) - (removedBefore[r + 1] ?? 0);
      cell.rowspan = Math.max(1, rowspan - crossed);
    }
  }
  const kept = rows.filter((cells) => cells.length > 0);
  // Each row's columns taken, by spans from above and by its cells.
  const carried: number[] = [];
  const filled: number[] = [];
  let width = 0;
  for (const [r, cells] of kept.entries()) {
    const occupied = carried.map((n) => n > 0);
    let col = 0;
    for (const cell of cells) {
      while (occupied[col]) col++;
      let colspan = 0;
      while (colspan < (cell.colspan ?? 1) && !occupied[col + colspan])
        colspan++;
      cell.colspan = colspan;
      const rowspan = Math.min(cell.rowspan ?? 1, kept.length - r);
      cell.rowspan = rowspan;
      for (let c = col; c < col + colspan; c++) {
        occupied[c] = true;
        carried[c] = Math.max(carried[c] ?? 0, rowspan);
      }
      col += colspan;
    }
    filled.push(occupied.filter(Boolean).length);
    width = Math.max(width, occupied.length);
    for (let c = 0; c < carried.length; c++)
      carried[c] = Math.max(0, (carried[c] ?? 0) - 1);
  }
  // Past the caps the table is dropped: no grid of that size is filled in.
  if (tableTooLarge(width, kept.length)) return width;
  for (const [r, cells] of kept.entries()) {
    for (let n = filled[r] ?? 0; n < width; n++) cells.push({ blocks: [] });
  }
  return width;
}

/** Whether a node holds any text. */
function hasText(node: WordNode): boolean {
  if (node.type === 'text') return String(node['value'] ?? '').trim() !== '';
  return (node.children ?? []).some(hasText);
}

/** A heading paragraph's text, on one line. */
function plainTextOf(node: WordNode): string {
  const parts: string[] = [];
  const walk = (n: WordNode) => {
    if (n.type === 'text') parts.push(String(n['value'] ?? ''));
    else if (n.type === 'tab' || n.type === 'break') parts.push(' ');
    for (const child of n.children ?? []) walk(child);
  };
  walk(node);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

/** Inline content with `mark` on every text. */
function withMark(content: readonly Inline[], mark: Mark): Inline[] {
  return normalizeInline(
    content.map((node): Inline =>
      node.type === 'text' &&
      !(node.marks ?? []).some((m) => m.type === mark.type)
        ? { ...node, marks: [...(node.marks ?? []), mark] }
        : node,
    ),
  );
}

/**
 * A Word document (the entries of its archive, by path, unpacked and
 * checked by the caller) as an import bundle for `config`: its modules in
 * the source language and of the first configured module type, one manual
 * assembling them, the images as assets and what was dropped in the report.
 * Pure and deterministic: the same file gives the same bundle. A file that
 * is no Word document is a `DocxRefusedError`.
 */
export async function convertDocx(
  files: ReadonlyMap<string, Uint8Array>,
  config: ProjectConfig,
  source: DocxSource = {},
): Promise<DocxConversion> {
  const word = await readWord(files);
  return new Converter(config, source).convert(word.children, word.warnings);
}

/** A bundle's `import.json` past the largest an import reads (`bundleFiles`' `maxDocumentBytes`). */
export class DocumentTooLargeError extends Error {
  override readonly name = 'DocumentTooLargeError';

  constructor(readonly max: number) {
    super(`The import document is larger than ${max} bytes.`);
  }
}

/**
 * The bundle of a conversion: `import.json` and `assets/<sha256>`, as the
 * import reads it. With `maxDocumentBytes`, a larger `import.json` is a
 * `DocumentTooLargeError`, refused before it is encoded.
 */
export function bundleFiles(
  conversion: DocxConversion,
  { maxDocumentBytes }: { maxDocumentBytes?: number } = {},
): Map<string, Uint8Array> {
  const json = JSON.stringify(conversion.document);
  // A character is at least one byte: past the bound in characters, past it in bytes.
  if (maxDocumentBytes !== undefined && json.length > maxDocumentBytes) {
    throw new DocumentTooLargeError(maxDocumentBytes);
  }
  const document = new TextEncoder().encode(json);
  if (maxDocumentBytes !== undefined && document.length > maxDocumentBytes) {
    throw new DocumentTooLargeError(maxDocumentBytes);
  }
  const files = new Map<string, Uint8Array>([[IMPORT_DOCUMENT_PATH, document]]);
  for (const [ref, bytes] of conversion.assets) {
    files.set(`${IMPORT_ASSETS_FOLDER}${ref.slice('sha256:'.length)}`, bytes);
  }
  return files;
}
