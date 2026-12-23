import { z } from 'zod';
import {
  pagedDocument,
  resourceObject,
  singleDocument,
} from '../../base/api/json-api.js';
import { type Note, NoteBody, NoteTitle } from '../core/note.js';

const Who = z
  .object({ kind: z.enum(['user', 'service']), id: z.string() })
  .meta({ id: 'NoteActor' });

const TITLE =
  'One line of plain text, 1 to 200 characters after trimming; no control characters.';
const BODY =
  'Plain text; tabs and line breaks allowed, no other control characters. At most `CCMS_NOTES_MAX_LENGTH` characters (default 20,000): a longer one is 422 `note-too-long` (`meta.max`).';

/** A note's attributes: all of it stored. */
export const NoteAttributes = z
  .object({
    title: z.string().describe('One line, 1 to 200 characters.'),
    body: z.string().describe('Plain text; may be empty.'),
    author: Who.describe('Who wrote it.'),
    createdAt: z.iso.datetime({ offset: true }),
    updatedAt: z.iso
      .datetime({ offset: true })
      .describe('When it was last saved: `createdAt` until it is edited.'),
    updatedBy: Who.describe(
      'Who saved it last: its author until someone edits it.',
    ),
    version: z
      .int()
      .min(1)
      .describe(
        'How many times it was saved: 1 when written, one more per edit. Send it back in `meta.version` with the next edit.',
      ),
  })
  .meta({ id: 'NoteAttributes' });

export const NoteResource = resourceObject('Note', {
  attributes: NoteAttributes,
}).meta({ id: 'NoteResource' });

export const NoteDocument = singleDocument(NoteResource).meta({
  id: 'NoteDocument',
});

export const NotePageDocument = pagedDocument(NoteResource).meta({
  id: 'NotePageDocument',
});

export function toNoteResource(note: Note): z.infer<typeof NoteResource> {
  return {
    type: 'Note',
    id: note.id,
    attributes: {
      title: note.title,
      body: note.body,
      author: note.author,
      createdAt: note.createdAt.toISOString(),
      updatedAt: note.updatedAt.toISOString(),
      updatedBy: note.updatedBy,
      version: note.version,
    },
  };
}

/** `POST /notes`: a title and, optionally, a body (empty when left out). */
export const CreateNoteDocument = z
  .strictObject({
    data: z.strictObject({
      type: z.literal('Note'),
      attributes: z.strictObject({
        title: NoteTitle.describe(TITLE),
        body: NoteBody.optional().describe(`${BODY} Empty when left out.`),
      }),
    }),
  })
  .meta({ id: 'CreateNoteDocument' });
export type CreateNoteDocument = z.output<typeof CreateNoteDocument>;

/**
 * `PATCH /notes/{noteId}`: a new title, a new body or both, and the version they were made to
 * (`meta.version`, as the working copies' saves send theirs).
 */
export const EditNoteDocument = z
  .strictObject({
    data: z.strictObject({
      type: z.literal('Note'),
      id: z.string().describe('The note’s ID, as in the path.'),
      attributes: z
        .strictObject({
          title: NoteTitle.optional().describe(TITLE),
          body: NoteBody.optional().describe(BODY),
        })
        .refine((a) => a.title !== undefined || a.body !== undefined, {
          message: 'give `title`, `body` or both',
        }),
    }),
    meta: z.strictObject({
      version: z
        .int()
        .min(1)
        .max(2 ** 31 - 1)
        .describe(
          'The version this edit is based on: the `version` last read. Another one is 409 `note-version-conflict` (`meta.version`: the current one).',
        ),
    }),
  })
  .meta({ id: 'EditNoteDocument' });
export type EditNoteDocument = z.output<typeof EditNoteDocument>;

/** `filter[author]`: only `me`, the caller's own notes. */
export const AuthorFilter = z.literal('me');
