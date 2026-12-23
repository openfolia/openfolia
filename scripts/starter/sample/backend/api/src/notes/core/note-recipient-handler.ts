import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { allows, ANYWHERE } from '../../access/core/allows.js';
import {
  NotificationRecipientHandler,
  type People,
  type Recipients,
} from '../../notifications/core/notification-recipient-handler.js';
import type { OutboxEvent } from '../../outbox/core/outbox-feed.js';
import { NOTE_NOTIFICATION_KINDS } from '../notes.notification-kinds.js';

const Who = z.object({
  kind: z.enum(['user', 'service']),
  id: z.string().min(1).max(200),
});

/** `note.changed`'s outbox payload, as the edit and delete actions write it (`noteChanged`). */
const NoteChanged = z.object({
  noteId: z.uuid(),
  title: z.string().min(1).max(200),
  author: Who,
  actor: Who,
  change: z.enum(['edit', 'delete']),
  version: z.int().min(1).optional(),
});

/**
 * Who hears of the notes' notification kinds (`notes.notification-kinds.ts`): `note.changed`, the
 * note's author, when a person who may still read notes (`notes.read`). It opens the note. The
 * fan-out never tells the person who caused it (`cause`), so an author editing their own note
 * hears nothing (the actions write no row then either).
 */
@Injectable()
export class NoteRecipientHandler extends NotificationRecipientHandler {
  readonly group = NOTE_NOTIFICATION_KINDS.group;

  async recipients(
    event: OutboxEvent,
    people: People,
  ): Promise<Recipients | undefined> {
    if (event.topic !== 'note.changed') return undefined;
    const parsed = NoteChanged.safeParse(event.payload);
    if (!parsed.success) return undefined;
    const p = parsed.data;
    const author =
      p.author.kind === 'user'
        ? (await people()).find((person) => person.id === p.author.id)
        : undefined;
    const tell = author !== undefined && allows(author, 'notes.read', ANYWHERE);
    return {
      subject: { type: 'note', id: p.noteId },
      cause: p.actor,
      to: tell
        ? [
            {
              recipient: p.author.id,
              payload: {
                noteId: p.noteId,
                title: p.title,
                by: p.actor,
                change: p.change,
                ...(p.version !== undefined && { version: p.version }),
              },
            },
          ]
        : [],
    };
  }
}
