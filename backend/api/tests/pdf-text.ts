import { inflateSync } from 'node:zlib';

/**
 * What a reader notices of a PDF, for a test to pin without its bytes (which a font or a
 * Typst release may change): its pages, the fonts it uses (their names without the subset
 * prefix) and each page's text, whitespace collapsed so a line break moves nothing.
 *
 * shortcut: reads only what Typst writes (no object streams, Type0 fonts with a `ToUnicode`
 * map, `Tj`/`TJ` with hex strings); a PDF of another shape throws. Upgrade to a PDF library
 * once one is a dependency anyway.
 */
export interface PdfDigest {
  readonly pages: number;
  readonly fonts: readonly string[];
  readonly text: readonly string[];
}

interface PdfObject {
  readonly dict: string;
  readonly stream?: Buffer;
}

function objectsOf(bytes: Uint8Array): Map<number, PdfObject> {
  const buffer = Buffer.from(bytes);
  const text = buffer.toString('latin1');
  const objects = new Map<number, PdfObject>();
  const start = /(\d+) 0 obj\b/g;
  for (let m = start.exec(text); m; m = start.exec(text)) {
    const bodyAt = m.index + m[0].length;
    const end = text.indexOf('endobj', bodyAt);
    const body = text.slice(bodyAt, end);
    const streamAt = body.search(/stream\r?\n/);
    if (streamAt === -1) {
      objects.set(Number(m[1]), { dict: body });
      continue;
    }
    const dict = body.slice(0, streamAt);
    const dataAt = bodyAt + streamAt + (body[streamAt + 6] === '\r' ? 8 : 7);
    const raw = buffer.subarray(dataAt, text.indexOf('endstream', dataAt));
    objects.set(Number(m[1]), {
      dict,
      stream: /\/FlateDecode/.test(dict) ? inflateSync(raw) : raw,
    });
  }
  if (/\/Type\s*\/ObjStm/.test(text))
    throw new Error('A PDF with object streams is not read here.');
  return objects;
}

const utf16 = (hex: string) =>
  Buffer.from(hex, 'hex').swap16().toString('utf16le');

/** A `ToUnicode` map: each code (as hex) to its text. */
function unicodeMapOf(cmap: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const [, from, to] of block[1]!.matchAll(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g,
    ))
      map.set(from!.toLowerCase(), utf16(to!));
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
    for (const [, from, to, dst] of block[1]!.matchAll(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g,
    )) {
      const width = from!.length;
      const first = parseInt(dst!, 16);
      for (let c = parseInt(from!, 16); c <= parseInt(to!, 16); c++)
        map.set(
          c.toString(16).padStart(width, '0'),
          utf16(
            (first + c - parseInt(from!, 16))
              .toString(16)
              .padStart(dst!.length, '0'),
          ),
        );
    }
  return map;
}

const ESCAPES: Record<string, number> = {
  n: 10,
  r: 13,
  t: 9,
  b: 8,
  f: 12,
};

/** A string's bytes as hex: `<…>` as it is, `(…)` with its escapes read. */
function hexOf(token: string): string {
  if (token.startsWith('<')) return token.slice(1, -1);
  const bytes: number[] = [];
  const body = token.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c !== '\\') {
      bytes.push(c.charCodeAt(0));
      continue;
    }
    const next = body[++i]!;
    const octal = /^[0-7]{1,3}/.exec(body.slice(i))?.[0];
    if (octal) {
      bytes.push(parseInt(octal, 8));
      i += octal.length - 1;
    } else if (next in ESCAPES) bytes.push(ESCAPES[next]!);
    else if (next === '\n' || next === '\r') continue;
    else bytes.push(next.charCodeAt(0));
  }
  return Buffer.from(bytes).toString('hex');
}

const ref = (dict: string, key: string) =>
  Number(new RegExp(`/${key}\\s+(\\d+) 0 R`).exec(dict)?.[1]);

/** The PDF's pages, fonts and text per page (`PdfDigest`). */
export function pdfDigest(bytes: Uint8Array): PdfDigest {
  const objects = objectsOf(bytes);
  const get = (n: number) => {
    const found = objects.get(n);
    if (!found) throw new Error(`No object ${n} in the PDF.`);
    return found;
  };
  const tree = [...objects.values()].find((o) =>
    /\/Type\s*\/Pages\b/.test(o.dict),
  );
  const kids = /\/Kids\s*\[([^\]]*)\]/.exec(tree?.dict ?? '')?.[1] ?? '';
  const pages = [...kids.matchAll(/(\d+) 0 R/g)].map((m) => get(Number(m[1])));
  if (pages.some((p) => /\/Type\s*\/Pages\b/.test(p.dict)))
    throw new Error('A nested page tree is not read here.');
  const fonts = new Set<string>();
  const maps = new Map<number, Map<string, string>>();
  const text = pages.map((page) => {
    const resources = /\/Font\s*<<([^>]*)>>/.exec(page.dict)?.[1] ?? '';
    const fontOf = new Map<string, Map<string, string>>();
    for (const [, name, n] of resources.matchAll(/\/(\w+)\s+(\d+) 0 R/g)) {
      const font = get(Number(n));
      fonts.add(
        /\/BaseFont\s*\/(?:[A-Z]{6}\+)?([^\s/>]+)/.exec(font.dict)?.[1] ?? '?',
      );
      const cmap = ref(font.dict, 'ToUnicode');
      if (!maps.has(cmap))
        maps.set(
          cmap,
          unicodeMapOf(get(cmap).stream?.toString('latin1') ?? ''),
        );
      fontOf.set(name!, maps.get(cmap)!);
    }
    const contents =
      /\/Contents\s*(\[[^\]]*\]|\d+ 0 R)/.exec(page.dict)?.[1] ?? '';
    const stream = [...contents.matchAll(/(\d+) 0 R/g)]
      .map((m) => get(Number(m[1])).stream?.toString('latin1') ?? '')
      .join('\n');
    let font: Map<string, string> | undefined;
    const words: string[] = [];
    // Two-byte codes (`Identity-H`), as the hex of a hex string or of a literal one.
    const show = (hex: string) => {
      let s = '';
      for (let i = 0; i < hex.length; i += 4)
        s += font?.get(hex.slice(i, i + 4).toLowerCase()) ?? '�';
      words.push(s);
    };
    const STRING = String.raw`\((?:[^\\)]|\\[\s\S])*\)|<[0-9a-fA-F]*>`;
    const ops = new RegExp(
      String.raw`\/(\w+)\s+[\d.]+\s+Tf|\[((?:${STRING}|[^\]()<])*)\]\s*TJ|(${STRING})\s*Tj|\b(Td|TD|Tm|T\*|ET)\b`,
      'g',
    );
    // A font set, a string or an array shown, or a move: each a token of its own.
    for (const m of stream.matchAll(ops)) {
      if (m[1] !== undefined) font = fontOf.get(m[1]);
      else if (m[2] !== undefined)
        for (const part of m[2].matchAll(
          new RegExp(String.raw`(${STRING})|(-?[\d.]+)`, 'g'),
        )) {
          if (part[1] !== undefined) show(hexOf(part[1]));
          // A gap wider than a fifth of the font size reads as a space.
          else if (Number(part[2]) < -200) words.push(' ');
        }
      else if (m[3] !== undefined) show(hexOf(m[3]));
      else words.push(' ');
    }
    // Leader dots (a contents entry's) as one ellipsis: how many fit is the font's.
    return words
      .join('')
      .replace(/(?:\. ?){3,}/g, ' … ')
      .replace(/\s+/g, ' ')
      .trim();
  });
  return { pages: pages.length, fonts: [...fonts].sort(), text };
}
