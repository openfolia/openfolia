import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Notes: a title and a plain-text body, by an author, edited by anyone holding `notes.write`.
 * Operational state: never in Git. The formats are `core/note.ts`'s, held here too, so no code
 * path stores one the API would refuse.
 */
export const notes = pgTable(
  'notes',
  {
    /** A UUID version 7, made by the server (its time leads). */
    id: uuid('id').primaryKey(),
    title: text('title').notNull(),
    /** Plain text; its longest length is a setting (`CCMS_NOTES_MAX_LENGTH`), at most 1,000,000. */
    body: text('body').notNull(),
    authorKind: text('author_kind').notNull(),
    authorId: text('author_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    /** Who changed it last: its author until someone edits it. */
    updatedByKind: text('updated_by_kind').notNull(),
    updatedById: text('updated_by_id').notNull(),
    /** 1 when written, one more per edit: what a client's edit must name (optimistic concurrency). */
    version: integer('version').notNull(),
  },
  (t) => [
    // One line: no control characters (C0, DEL, C1), as `NoteTitle` checks.
    check(
      'notes_title',
      sql`char_length(${t.title}) between 1 and 200 and ${t.title} = btrim(${t.title}) and ${t.title} !~ '[\\x01-\\x1f\\x7f-\\x9f]'`,
    ),
    check('notes_body', sql`char_length(${t.body}) <= 1000000`),
    check('notes_author_kind', sql`${t.authorKind} in ('user', 'service')`),
    check('notes_author_id', sql`char_length(${t.authorId}) between 1 and 200`),
    check(
      'notes_updated_by_kind',
      sql`${t.updatedByKind} in ('user', 'service')`,
    ),
    check(
      'notes_updated_by_id',
      sql`char_length(${t.updatedById}) between 1 and 200`,
    ),
    check('notes_version', sql`${t.version} >= 1`),
    check('notes_times', sql`${t.updatedAt} >= ${t.createdAt}`),
    // The list: the most recently changed first.
    index('notes_updated_idx').on(t.updatedAt, t.id),
    // `filter[author]=me`.
    index('notes_author_idx').on(t.authorKind, t.authorId),
  ],
);
