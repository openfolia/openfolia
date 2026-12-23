import { z } from 'zod';
import {
  hasControl,
  isChangeSetId,
  newChangeSetId,
} from '../../change-sets/core/change-set.js';

/** Who wrote or last changed a note, as the audit log names actors. */
export interface NoteActor {
  readonly kind: 'user' | 'service';
  readonly id: string;
}

/** A note's title: one line, 1 to 200 characters after trimming. */
export const NoteTitle = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((s) => !hasControl(s), 'one line of text');

/**
 * A note's body: plain text, tabs and line breaks allowed, no other control characters. Its
 * longest length is a setting (`CCMS_NOTES_MAX_LENGTH`), checked by the actions: a body past it is
 * 422 `note-too-long`, which tells the client the limit, where a schema could only say "invalid".
 */
export const NoteBody = z
  .string()
  .refine((s) => !hasControl(s, '\t\n\r'), 'no control characters');

/**
 * A short note anyone holding `notes.read` reads and anyone holding `notes.write` writes, edits
 * and deletes. Operational state in Postgres, never Git.
 */
export interface Note {
  /** A UUID version 7, made by the server. */
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly author: NoteActor;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** Who changed it last: its author until someone edits it. */
  readonly updatedBy: NoteActor;
  /**
   * How many times it was saved: 1 when written, one more per edit. A client sends back the
   * version it edited; another one is 409 `note-version-conflict` (optimistic concurrency).
   */
  readonly version: number;
}

/** A note as it is written: no times, no version, no one who changed it but its author. */
export type NewNote = Pick<Note, 'id' | 'title' | 'body' | 'author'>;

/** What an edit changes: a new title, a new body, or both. */
export interface NoteChange {
  readonly title?: string;
  readonly body?: string;
}

/** Which notes to list; every field optional. */
export interface NoteFilter {
  /** Only this actor's notes. */
  readonly author?: NoteActor;
}

/** A note's ID: a UUID version 7, made by the server (its time leads). */
export const newNoteId = (): string => newChangeSetId();
export const isNoteId = isChangeSetId;

/**
 * A text's length in characters, as Postgres's `char_length` counts them (code points), so the
 * limit means the same in the API and in the database.
 */
export const lengthOf = (text: string): number => [...text].length;

/** Whether `a` and `b` are the same actor: the kind counts, a service never stands in for a user. */
export const sameActor = (a: NoteActor, b: NoteActor): boolean =>
  a.kind === b.kind && a.id === b.id;
