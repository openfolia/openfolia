import { Injectable } from '@nestjs/common';
import type { Transaction } from '../../base/core/unit-of-work.js';
import { outbox } from '../../change-sets/repos/outbox.tables.js';
import { drizzleOf } from '../../database/drizzle-unit-of-work.js';
import { type NoteEvent, NoteEvents } from '../core/note-events.js';

/** `NoteEvents` over the `outbox` table (keyed per topic, so each row once). */
@Injectable()
export class OutboxNoteEvents extends NoteEvents {
  async emit(tx: Transaction, event: NoteEvent): Promise<boolean> {
    const inserted = await drizzleOf(tx)
      .insert(outbox)
      .values({ topic: event.topic, key: event.key, payload: event.payload })
      .onConflictDoNothing({ target: [outbox.topic, outbox.key] })
      .returning({ id: outbox.id });
    return inserted.length > 0;
  }
}
