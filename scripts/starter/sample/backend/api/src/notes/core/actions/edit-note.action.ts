import { Injectable } from '@nestjs/common';
import type { Actor } from '../../../access/core/actor.js';
import { ActorAction } from '../../../access/core/policy.js';
import { AuditLog } from '../../../audit/core/audit-log.js';
import { ConflictError, NotFoundError } from '../../../base/core/errors.js';
import { BOUNDED, UnitOfWork } from '../../../base/core/unit-of-work.js';
import { type Note, type NoteChange, sameActor } from '../note.js';
import { NoteEvents, noteChanged } from '../note-events.js';
import { checkBodyLength, NoteLimits } from '../note-limits.js';
import { NoteStore } from '../note-store.js';

interface Input {
  readonly actor: Actor;
  readonly noteId: string;
  /** The ID the request's resource object names: must be `noteId`. */
  readonly resourceId?: string;
  /** The version the client edited: the note's current one, or the edit is refused. */
  readonly version: number;
  readonly change: NoteChange;
}

/**
 * Changes a note's title, body or both: anyone holding `notes.write`, whoever wrote it.
 *
 * Optimistic concurrency: the client sends the `version` it read; when the note has been saved
 * since, the edit is 409 `note-version-conflict` (`meta.version`: the current one), so nobody
 * overwrites a change they never saw. A body longer than `CCMS_NOTES_MAX_LENGTH` is 422
 * `note-too-long`. What is the same already changes nothing; an edit that changes nothing at all
 * is no new version and is not audited.
 *
 * In one transaction holding the note's row: the note, one version up; its `note.edit` audit event
 * (the new version and the names of the fields changed, never their text); and, when the editor
 * is not its author, a `note.changed` outbox row that tells the author.
 */
@Injectable()
export class EditNoteAction extends ActorAction<Input, Note> {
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

  protected run({
    actor,
    noteId,
    resourceId,
    version,
    change,
  }: Input): Promise<Note> {
    if (resourceId !== undefined && resourceId !== noteId) {
      throw new ConflictError(
        'id-mismatch',
        'The resource object’s `id` is not the note in the path.',
      );
    }
    if (change.body !== undefined) checkBodyLength(change.body, this.limits);
    return this.unit.run(async (tx) => {
      const current = await this.store.lock(tx, noteId);
      if (!current) throw new NotFoundError(`No note "${noteId}".`);
      if (current.version !== version) {
        throw new ConflictError(
          'note-version-conflict',
          `The note is at version ${current.version}, not ${version}: it was changed meanwhile. Read it again.`,
          { version: current.version },
        );
      }
      const changed = (['title', 'body'] as const).filter(
        (field) =>
          change[field] !== undefined && change[field] !== current[field],
      );
      if (changed.length === 0) return current;
      const edited = await this.store.update(
        tx,
        current.id,
        Object.fromEntries(changed.map((field) => [field, change[field]])),
        { kind: actor.kind, id: actor.id },
      );
      await this.auditLog.record(tx, actor, {
        action: 'note.edit',
        subject: { type: 'note', id: current.id },
        data: { version: edited.version, changed },
      });
      if (!sameActor(actor, current.author)) {
        await this.events.emit(tx, noteChanged(current, actor, edited));
      }
      return edited;
    }, BOUNDED);
  }
}
