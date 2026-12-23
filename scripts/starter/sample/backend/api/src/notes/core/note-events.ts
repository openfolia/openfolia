import type { Transaction } from '../../base/core/unit-of-work.js';
import type { Note, NoteActor } from './note.js';

/**
 * `note.created`, for webhooks (`notes.webhook-events.ts`): what a subscriber is told of a new
 * note. Never its body.
 */
export interface NoteCreatedEvent {
  readonly topic: 'note.created';
  /** The note's ID: written once per note. */
  readonly key: string;
  readonly payload: {
    readonly noteId: string;
    readonly title: string;
    readonly author: NoteActor;
    readonly createdAt: string;
  };
}

/**
 * `note.changed`, for notifications (`notes.notification-kinds.ts`): someone other than its
 * author edited (`change: 'edit'`, with the new version) or deleted it. Never its body.
 */
export interface NoteChangedEvent {
  readonly topic: 'note.changed';
  /** `<noteId>/<version>` for an edit, `<noteId>/deleted` for a delete: written once each. */
  readonly key: string;
  readonly payload: {
    readonly noteId: string;
    readonly title: string;
    readonly author: NoteActor;
    /** Who changed it: never told of it. */
    readonly actor: NoteActor;
    readonly change: 'edit' | 'delete';
    readonly version?: number;
  };
}

export type NoteEvent = NoteCreatedEvent | NoteChangedEvent;

/**
 * Port: the notes' outbox rows, written in the transaction that writes the note and its audit
 * event, for webhooks and notifications to read in order (`src/outbox/`).
 */
export abstract class NoteEvents {
  /** Writes `event` inside `tx`; false (nothing written) when its key is in use. */
  abstract emit(tx: Transaction, event: NoteEvent): Promise<boolean>;
}

/** The `note.created` row of `note`. */
export const noteCreated = (note: Note): NoteCreatedEvent => ({
  topic: 'note.created',
  key: note.id,
  payload: {
    noteId: note.id,
    title: note.title,
    author: note.author,
    createdAt: note.createdAt.toISOString(),
  },
});

/** The `note.changed` row of `note` as `actor` edited it (`after`) or deleted it. */
export const noteChanged = (
  note: Note,
  actor: NoteActor,
  after?: Note,
): NoteChangedEvent => ({
  topic: 'note.changed',
  key: after ? `${note.id}/${after.version}` : `${note.id}/deleted`,
  payload: {
    noteId: note.id,
    title: (after ?? note).title,
    author: note.author,
    actor: { kind: actor.kind, id: actor.id },
    change: after ? 'edit' : 'delete',
    ...(after && { version: after.version }),
  },
});
