# @openfolia/docx

The Word import's converter (#1011): a Word document (`.docx`, the entries of its archive by path)
as an import bundle in the documented format (`@openfolia/content-model`, "Import format"), for a
target configuration. The API's `docx` importer (`backend/api`, "Imports") runs it on an uploaded
file.

```ts
const conversion = await convertDocx(files, config, { fileName }); // { document, assets }
const bundle = { files: bundleFiles(conversion) }; // import.json and assets/<sha256>
```

- **The parser** is [mammoth](https://github.com/mwilliamson/mammoth.js) (BSD-2-Clause), read
  for its document model (paragraphs with their style and numbering, runs with their formatting,
  links, images, tables with merged cells, notes); the HTML it could write is never made. It gets
  the archive's entries as the caller unpacked and checked them (`readZip` in the API), so it
  opens no archive of its own, and every part it reads as text is checked first with the strict
  XML reader (`@openfolia/xml`, `DOCX_XML_LIMITS`: no DTD, no entity, at most 64 elements deep,
  2,000,000 nodes). External files (a linked image) are never read: `externalFileAccess` is off.
- **One rule for the structure.** The document's top heading level (the smallest it uses, usually
  Heading 1) starts a module per heading, titled by it; deeper headings are sections in it, at
  most `MAX_SECTION_DEPTH` (5) deep, a deeper one a bold paragraph. What comes before the first
  such heading is a module of its own, named after the file. The modules make one manual in their
  order, titled by the first Title paragraph before any content, else the file name. A heading is
  a paragraph styled `heading 1` … `heading 9` (Word's built-in names, in any language) or with the
  style ID `Heading1` ….
- **IDs** are the file name's slug (`grosse-2` for `Größe 2.docx`), then the heading's
  (`grosse-2-installation`), `-2`, `-3` for a repeat, `part-<n>` for a heading with no Latin
  letters; the manual's is the file name's. Block IDs are numbered per kind (`p-1`, `section-1`,
  `list-1`, `item-1`, `table-1`, `image-1`). The same file gives the same bundle, so importing it
  again updates (with "Update existing") what the first import made.
- **Mapped:** paragraphs; bold, italic, subscript and superscript; line breaks; bulleted and
  numbered lists, nested up to `MAX_LIST_DEPTH` (5); tables, their merged cells (`colspan`,
  `rowspan`) and a repeated header row, laid out to a full grid (a ragged row is filled up with
  empty cells, a row left with no cell of its own is removed); PNG and JPEG images as assets,
  described by their alternative text, else by their heading; `http:`, `https:` and `mailto:`
  links. The modules are in the source language, of the first configured module type.
- **Kept as text, and reported** (`DocxReportCode`): underline, strike-through, highlight and
  capitals (`formatting`); links into the document (`internal-link`) or to another kind of
  address (`link`). **Dropped, and reported:** page and column breaks (`page-break`), footnotes
  and endnotes (`footnote`), comments (`comment`), images of another type (`image-type`) or not in
  the file (`image-missing`), an empty list item (`empty-item`), and what the parser does not know
  (`unknown-element`). **Changed, and reported:** an image without alternative text
  (`image-alt`), a table in a table cell flattened into it (`nested-table`), a header row that
  cannot be one (`table-header`), a table past the content model's caps dropped
  (`table-too-large`), a section or list past its depth (`section-depth`, `list-depth`). Entries of
  the same code, module and message are counted into one, at most `MAX_REPORT_ENTRIES`.
- **Refused:** a file that is no Word document, holds XML that is malformed, not UTF-8 or has a
  DTD, is a `DocxRefusedError` with its `reason` (`not-a-docx`, `malformed`, `dtd-forbidden`); one
  past the XML limits too, with `limit` set (`too-deep`, `too-large`, `too-many-nodes`,
  `too-many-attributes`).
- **Isolated.** `convertDocxIsolated(files, config, source, { maxMemoryMb, timeoutMs,
maxDocumentBytes })` runs the conversion and `bundleFiles` in a child process of its own (V8
  serialisation over IPC, no file or network of its own), as `@openfolia/dita` does: past its heap
  or time it is killed, a `ConversionLimitError` (`memory`, `timeout`, or `size` for an
  `import.json` past `maxDocumentBytes`); a refusal comes back as the `DocxRefusedError` it was.
  From the TypeScript sources (tests) the child runs them with Node's type transform and
  `source-hooks.mjs`.

## Tests

The Word files are made from their XML by `src/fixtures.ts` (`@openfolia/docx/fixtures`) (no binary fixtures):
`docxFixtures()` holds one per mapped element, a malformed one and a zip bomb, and
`node packages/docx/src/fixtures.ts <folder>` writes them out to try by hand. `convert.spec.ts`
converts each and validates the bundle against a configuration; `hostile.spec.ts` covers a DTD, an
entity bomb, nesting past the limit, a part that is not UTF-8, linked and out-of-archive images and
spans past the caps; `isolated.spec.ts` the child process and its bounds. The zip bomb is refused
before this package sees it: the API's tests (`docx-imports.e2e.spec.ts`) cover it.
