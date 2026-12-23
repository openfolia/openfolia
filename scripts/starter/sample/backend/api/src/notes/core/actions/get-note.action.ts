import { Injectable } from '@nestjs/common';
import type { Actor } from '../../../access/core/actor.js';
import { ActorAction } from '../../../access/core/policy.js';
import { NotFoundError } from '../../../base/core/errors.js';
import type { Note } from '../note.js';
import { NoteStore } from '../note-store.js';

interface Input {
  readonly actor: Actor;
  readonly noteId: string;
}

/** One note; 404 `not-found` when there is none. Needs `notes.read`. */
@Injectable()
export class GetNoteAction extends ActorAction<Input, Note> {
  readonly policy = 'notes.read';

  constructor(private readonly store: NoteStore) {
    super();
  }

  protected async run({ noteId }: Input): Promise<Note> {
    const note = await this.store.find(noteId);
    if (!note) throw new NotFoundError(`No note "${noteId}".`);
    return note;
  }
}
