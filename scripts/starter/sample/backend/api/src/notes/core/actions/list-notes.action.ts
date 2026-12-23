import { Injectable } from '@nestjs/common';
import type { Actor } from '../../../access/core/actor.js';
import { ActorAction } from '../../../access/core/policy.js';
import type { PageRequest, Paginated } from '../../../base/core/paging.js';
import type { Note } from '../note.js';
import { NoteStore } from '../note-store.js';

interface Input {
  readonly actor: Actor;
  /** Only the actor's own notes (`filter[author]=me`). */
  readonly mine: boolean;
  readonly page: PageRequest;
}

/** One page of the notes, the most recently changed first; needs `notes.read`. */
@Injectable()
export class ListNotesAction extends ActorAction<Input, Paginated<Note>> {
  readonly policy = 'notes.read';

  constructor(private readonly store: NoteStore) {
    super();
  }

  protected run({ actor, mine, page }: Input): Promise<Paginated<Note>> {
    return this.store.list(
      mine ? { author: { kind: actor.kind, id: actor.id } } : {},
      page,
    );
  }
}
