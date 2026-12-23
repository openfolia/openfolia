import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import type { PageRequest, Paginated } from '../../base/core/paging.js';
import type { Transaction } from '../../base/core/unit-of-work.js';
import { Database } from '../../database/database.js';
import { drizzleOf } from '../../database/drizzle-unit-of-work.js';
import {
  isNoteId,
  type NewNote,
  type Note,
  type NoteActor,
  type NoteChange,
  type NoteFilter,
} from '../core/note.js';
import { NoteStore } from '../core/note-store.js';
import { notes } from './notes.tables.js';

type Row = typeof notes.$inferSelect;

/** `NoteStore` over the `notes` table. */
@Injectable()
export class DrizzleNoteStore extends NoteStore {
  constructor(private readonly database: Database) {
    super();
  }

  async insert(tx: Transaction, note: NewNote): Promise<Note> {
    const [row] = await drizzleOf(tx)
      .insert(notes)
      .values({
        id: note.id,
        title: note.title,
        body: note.body,
        authorKind: note.author.kind,
        authorId: note.author.id,
        // The transaction's time, as the audit event's `at`.
        createdAt: sql`now()`,
        updatedAt: sql`now()`,
        updatedByKind: note.author.kind,
        updatedById: note.author.id,
        version: 1,
      })
      .returning();
    if (!row) throw new Error(`The note ${note.id} was not stored.`);
    return toNote(row);
  }

  async find(id: string): Promise<Note | undefined> {
    // Postgres would refuse a malformed UUID with an error, not "none".
    if (!isNoteId(id)) return undefined;
    const [row] = await this.database.db
      .select()
      .from(notes)
      .where(eq(notes.id, id));
    return row && toNote(row);
  }

  async lock(tx: Transaction, id: string): Promise<Note | undefined> {
    if (!isNoteId(id)) return undefined;
    const [row] = await drizzleOf(tx)
      .select()
      .from(notes)
      .where(eq(notes.id, id))
      .for('update');
    return row && toNote(row);
  }

  async update(
    tx: Transaction,
    id: string,
    change: NoteChange,
    by: NoteActor,
  ): Promise<Note> {
    const [row] = await drizzleOf(tx)
      .update(notes)
      .set({
        ...(change.title !== undefined && { title: change.title }),
        ...(change.body !== undefined && { body: change.body }),
        updatedAt: sql`now()`,
        updatedByKind: by.kind,
        updatedById: by.id,
        version: sql`${notes.version} + 1`,
      })
      .where(eq(notes.id, id))
      .returning();
    if (!row) throw new Error(`No note ${id} to update.`);
    return toNote(row);
  }

  async remove(tx: Transaction, id: string): Promise<void> {
    const removed = await drizzleOf(tx)
      .delete(notes)
      .where(eq(notes.id, id))
      .returning({ id: notes.id });
    if (removed.length === 0) throw new Error(`No note ${id} to remove.`);
  }

  async list(filter: NoteFilter, page: PageRequest): Promise<Paginated<Note>> {
    const where = filter.author
      ? and(
          eq(notes.authorKind, filter.author.kind),
          eq(notes.authorId, filter.author.id),
        )
      : undefined;
    // One snapshot, so the page and the total agree.
    const [rows, [counted]] = await this.database.db.transaction(
      async (tx) => [
        await tx
          .select()
          .from(notes)
          .where(where)
          .orderBy(desc(notes.updatedAt), desc(notes.id))
          .limit(page.size)
          .offset((page.number - 1) * page.size),
        await tx.select({ total: count() }).from(notes).where(where),
      ],
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    return { total: counted?.total ?? 0, items: rows.map(toNote) };
  }
}

function toNote(row: Row): Note {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    author: { kind: row.authorKind as NoteActor['kind'], id: row.authorId },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    updatedBy: {
      kind: row.updatedByKind as NoteActor['kind'],
      id: row.updatedById,
    },
    version: row.version,
  };
}
