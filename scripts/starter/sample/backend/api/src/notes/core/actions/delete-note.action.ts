import { Injectable } from '@nestjs/common';
import type { Actor } from '../../../access/core/actor.js';
import { ActorAction } from '../../../access/core/policy.js';
import { AuditLog } from '../../../audit/core/audit-log.js';
import { NotFoundError } from '../../../base/core/errors.js';
import { BOUNDED, UnitOfWork } from '../../../base/core/unit-of-work.js';
import { sameActor } from '../note.js';
import { NoteEvents, noteChanged } from '../note-events.js';
import { NoteStore } from '../note-store.js';

interface Input {
  readonly actor: Actor;
  readonly noteId: string;
}

/**
 * Deletes a note for good: anyone holding `notes.write`, whoever wrote it; 404 `not-found` when
 * there is none. In one transaction holding the note's row: the removal, its `note.delete` audit
 * event (the version deleted; never the text, which is gone) and, when the deleter is not its
 * author, a `note.changed` outbox row that tells the author.
 */
@Injectable()
export class DeleteNoteAction extends ActorAction<Input, void> {
  readonly policy = 'notes.write';

  constructor(
    private readonly store: NoteStore,
    private readonly events: NoteEvents,
    private readonly auditLog: AuditLog,
    private readonly unit: UnitOfWork,
  ) {
    super();
  }

  protected run({ actor, noteId }: Input): Promise<void> {
    return this.unit.run(async (tx) => {
      const current = await this.store.lock(tx, noteId);
      if (!current) throw new NotFoundError(`No note "${noteId}".`);
      await this.store.remove(tx, current.id);
      await this.auditLog.record(tx, actor, {
        action: 'note.delete',
        subject: { type: 'note', id: current.id },
        data: { version: current.version },
      });
      if (!sameActor(actor, current.author)) {
        await this.events.emit(tx, noteChanged(current, actor));
      }
    }, BOUNDED);
  }
}
