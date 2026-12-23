import { type PageRequest, paginate } from '../../src/base/core/paging.js';
import type { Transaction } from '../../src/base/core/unit-of-work.js';
import {
  type NewNote,
  type Note,
  type NoteActor,
  type NoteChange,
  type NoteFilter,
  sameActor,
} from '../../src/notes/core/note.js';
import {
  type NoteEvent,
  NoteEvents,
} from '../../src/notes/core/note-events.js';
import { NoteStore } from '../../src/notes/core/note-store.js';
import { fakeOf } from './fake-unit-of-work.js';

/**
 * Notes in memory, with `FakeUnitOfWork`: writes are kept only when their transaction commits.
 * `notes` holds them as stored, in the order they were written.
 */
export class FakeNoteStore extends NoteStore {
  readonly notes: Note[] = [];

  async insert(tx: Transaction, note: NewNote): Promise<Note> {
    const transaction = fakeOf(tx);
    const at = transaction.startedAt;
    const stored: Note = {
      ...note,
      createdAt: at,
      updatedAt: at,
      updatedBy: note.author,
      version: 1,
    };
    transaction.onCommit(() => this.notes.push(stored));
    return stored;
  }

  async find(id: string): Promise<Note | undefined> {
    return this.notes.find((n) => n.id === id);
  }

  async lock(tx: Transaction, id: string): Promise<Note | undefined> {
    fakeOf(tx);
    return this.find(id);
  }

  async update(
    tx: Transaction,
    id: string,
    change: NoteChange,
    by: NoteActor,
  ): Promise<Note> {
    const transaction = fakeOf(tx);
    const current = this.notes.find((n) => n.id === id);
    if (!current) throw new Error(`No note ${id} to update.`);
    const updated: Note = {
      ...current,
      ...change,
      updatedAt: transaction.startedAt,
      updatedBy: by,
      version: current.version + 1,
    };
    transaction.onCommit(() => {
      this.notes[this.notes.indexOf(current)] = updated;
    });
    return updated;
  }

  async remove(tx: Transaction, id: string): Promise<void> {
    const transaction = fakeOf(tx);
    const current = this.notes.find((n) => n.id === id);
    if (!current) throw new Error(`No note ${id} to remove.`);
    transaction.onCommit(() => {
      this.notes.splice(this.notes.indexOf(current), 1);
    });
  }

  async list(filter: NoteFilter, page: PageRequest) {
    const { author } = filter;
    const matching = this.notes
      .filter((n) => author === undefined || sameActor(n.author, author))
      .sort(
        (a, b) =>
          b.updatedAt.getTime() - a.updatedAt.getTime() ||
          b.id.localeCompare(a.id),
      );
    return paginate(matching, page);
  }
}

/** The notes' outbox rows in memory, kept only when their transaction commits. */
export class FakeNoteEvents extends NoteEvents {
  readonly events: NoteEvent[] = [];

  async emit(tx: Transaction, event: NoteEvent): Promise<boolean> {
    const transaction = fakeOf(tx);
    if (this.events.some((e) => e.topic === event.topic && e.key === event.key))
      return false;
    transaction.onCommit(() => this.events.push(event));
    return true;
  }
}
