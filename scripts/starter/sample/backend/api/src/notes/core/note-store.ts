import type { PageRequest, Paginated } from '../../base/core/paging.js';
import type { Transaction } from '../../base/core/unit-of-work.js';
import type {
  NewNote,
  Note,
  NoteActor,
  NoteChange,
  NoteFilter,
} from './note.js';

/** Port: the notes (Postgres; never Git). */
export abstract class NoteStore {
  /** Records a new note inside `tx`, at version 1 and the transaction's time. */
  abstract insert(tx: Transaction, note: NewNote): Promise<Note>;

  /** The note `id`; undefined when there is none (or `id` is malformed). */
  abstract find(id: string): Promise<Note | undefined>;

  /**
   * The note `id`, read inside `tx` and locked until it ends (`SELECT … FOR UPDATE`), so no
   * concurrent transaction edits or deletes it meanwhile: the version a write checks is the one
   * it replaces.
   */
  abstract lock(tx: Transaction, id: string): Promise<Note | undefined>;

  /**
   * Applies `change` to the note `id` (locked by `lock` in the same `tx`) as `by` at the
   * transaction's time, one version up, and returns it as it now is.
   */
  abstract update(
    tx: Transaction,
    id: string,
    change: NoteChange,
    by: NoteActor,
  ): Promise<Note>;

  /** Removes the note `id` (locked by `lock` in the same `tx`). */
  abstract remove(tx: Transaction, id: string): Promise<void>;

  /** One page of the notes matching `filter`, the most recently changed first. */
  abstract list(
    filter: NoteFilter,
    page: PageRequest,
  ): Promise<Paginated<Note>>;
}
