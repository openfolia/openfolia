import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Actor } from '../../access/core/actor.js';
import {
  allows,
  allowsUnrestricted,
  ANYWHERE,
} from '../../access/core/allows.js';
import type { OutboxEvent } from '../../outbox/core/outbox-feed.js';
import {
  type OutgoingEvent,
  WebhookEventHandler,
} from '../../webhooks/core/webhook-event-handler.js';
import { idempotencyKey } from '../../webhooks/core/webhook-events.js';
import { NOTE_WEBHOOK_EVENTS } from '../notes.webhook-events.js';

const Who = z.object({
  kind: z.enum(['user', 'service']),
  id: z.string().min(1).max(200),
});

/** `note.created`'s outbox payload, as `CreateNoteAction` writes it (`noteCreated`). */
const NoteCreated = z.object({
  noteId: z.uuid(),
  title: z.string().min(1).max(200),
  author: Who,
  createdAt: z.iso.datetime({ offset: true }),
});

/**
 * The notes' webhook event (`notes.webhook-events.ts`), `note.created`: the note's ID, title,
 * author and time (never its body), to an owner holding `notes.read` (and `content.read`, which
 * `WebhookEventBuilder` asks of every event's owner), keyed over the note. Notes
 * name no content of an audience, so the subscriber's audience limit does not apply.
 *
 * Who covers any owner of a subscriber to it: whoever also holds `notes.read` restricting nothing
 * (it is global, so holding it at all).
 */
@Injectable()
export class NoteWebhookHandler extends WebhookEventHandler {
  readonly group = NOTE_WEBHOOK_EVENTS.group;

  async build(
    event: OutboxEvent,
    owner: Actor,
  ): Promise<OutgoingEvent[] | undefined> {
    if (event.topic !== 'note.created') return [];
    const parsed = NoteCreated.safeParse(event.payload);
    if (!parsed.success) return undefined;
    if (!allows(owner, 'notes.read', ANYWHERE)) return [];
    const p = parsed.data;
    return [
      {
        type: 'note.created',
        idempotencyKey: idempotencyKey('note.created', p.noteId),
        data: {
          noteId: p.noteId,
          title: p.title,
          author: p.author,
          createdAt: p.createdAt,
        },
      },
    ];
  }

  coversAnyOwner(actor: Actor): boolean {
    return allowsUnrestricted(actor, 'notes.read');
  }
}
