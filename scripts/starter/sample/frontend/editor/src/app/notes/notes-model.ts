import type { ApiError, Item, Response } from '../api';
import { idParam, intParam, oneOfParam } from '../view-state';

/** One note as `GET /notes` lists it. */
export type NoteItem = Item<'/notes'>;
/** One page of notes. */
export type NotesDoc = Response<'/notes'>;

/** Page sizes of the list. */
export const NOTE_PAGE_SIZES = [25, 50, 100] as const;
/** The longest title the API takes (after trimming). */
export const TITLE_MAX = 200;

/** A note's ID: a UUID, as the API makes them. Anything else in the address is dropped. */
const NOTE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The page's view in the address, so a reload, a copied link and Back show the same list:
 * `?author=me` (only one's own notes), the page and its size, and the open note (`?note=`, which
 * a notification about a note opens too).
 */
export const NOTES_PARAMS = {
  author: oneOfParam(['me'] as const),
  page: intParam(1),
  size: intParam(NOTE_PAGE_SIZES[0], { only: NOTE_PAGE_SIZES }),
  note: idParam(NOTE_ID),
};

/** What the sheet saves: the title and body as typed (the title trimmed). */
export interface NoteDraft {
  readonly title: string;
  readonly body: string;
}

/** The body on one line, for the list: runs of whitespace (line breaks too) become one space. */
export function excerpt(body: string): string {
  return body.replace(/\s+/g, ' ').trim();
}

/** Why the title cannot be saved (a translation key), or null: it needs a letter or more. */
export function titleProblem(title: string): string | null {
  return title.trim() === '' ? 'editor.notes.fields.titleRequired' : null;
}

/**
 * The texts of the two errors only notes meet, as whole keys (the translation check finds codes
 * with a text of their own here): someone saved the note meanwhile, and a body past the
 * server's limit.
 */
export const NOTE_ERROR_TEXTS = {
  'note-version-conflict': 'editor.notes.conflict.text',
  'note-too-long': 'editor.notes.fields.tooLong',
} as const;

/**
 * Why a save failed, as the sheet shows it:
 * - `conflict`: the note was saved by someone else since it was read (409, `meta.version` the
 *   version it is at now); nothing was written, and reading it again is the way on;
 * - `too-long`: the body is past the server's limit (422, `meta.max`), shown at the body field;
 * - `gone`: the note was deleted meanwhile (404);
 * - `other`: anything else, in the words every screen uses (`apiErrorText`).
 */
export type SaveFailure =
  | { readonly kind: 'conflict'; readonly version: number | null }
  | { readonly kind: 'too-long'; readonly max: number }
  | { readonly kind: 'gone' }
  | { readonly kind: 'other'; readonly error: ApiError };

export function saveFailure(error: ApiError): SaveFailure {
  const meta = error.errors[0]?.meta ?? {};
  const number = (value: unknown) => (typeof value === 'number' ? value : null);
  const max = number(meta['max']);
  switch (error.code) {
    case 'note-version-conflict':
      return { kind: 'conflict', version: number(meta['version']) };
    case 'note-too-long':
      // Without the limit there is nothing to say at the field: the general text says it.
      return max === null
        ? { kind: 'other', error }
        : { kind: 'too-long', max };
    case 'not-found':
      return { kind: 'gone' };
    default:
      return { kind: 'other', error };
  }
}
