import { Injectable } from '@nestjs/common';
import type { Actor } from '../../../access/core/actor.js';
import { ActorAction } from '../../../access/core/policy.js';
import { AuditLog } from '../../../audit/core/audit-log.js';
import { UnitOfWork } from '../../../base/core/unit-of-work.js';
import { newNoteId, type Note } from '../note.js';
import { NoteEvents, noteCreated } from '../note-events.js';
import { checkBodyLength, NoteLimits } from '../note-limits.js';
import { NoteStore } from '../note-store.js';

interface Input {
  readonly actor: Actor;
  readonly title: string;
  readonly body: string;
}

/**
 * Writes a new note, by the actor, at version 1. A body longer than `CCMS_NOTES_MAX_LENGTH` is
 * 422 `note-too-long`. In one transaction: the note, its `note.create` audit event (its ID only,
 * never its text) and its `note.created` outbox row for webhooks. Needs `notes.write`.
 */
@Injectable()
export class CreateNoteAction extends ActorAction<Input, Note> {
  readonly policy = 'notes.write';

  constructor(
    private readonly store: NoteStore,
    private readonly events: NoteEvents,
    private readonly auditLog: AuditLog,
    private readonly unit: UnitOfWork,
    private readonly limits: NoteLimits,
  ) {
    super();
  }

  protected run({ actor, title, body }: Input): Promise<Note> {
    checkBodyLength(body, this.limits);
    const id = newNoteId();
    return this.unit.run(async (tx) => {
      const note = await this.store.insert(tx, {
        id,
        title,
        body,
        author: { kind: actor.kind, id: actor.id },
      });
      await this.auditLog.record(tx, actor, {
        action: 'note.create',
        subject: { type: 'note', id },
      });
      await this.events.emit(tx, noteCreated(note));
      return note;
    });
  }
}
