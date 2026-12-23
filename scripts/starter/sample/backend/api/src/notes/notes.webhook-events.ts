import { defineWebhookEvents } from '../webhooks/core/webhook-event-registry.js';

/** The notes component's webhook events (`src/webhook-events.ts` registers them). */
export const NOTE_WEBHOOK_EVENTS = defineWebhookEvents('notes', [
  {
    type: 'note.created',
    topic: 'note.created',
    description: 'A note was written: its ID, title, author and time.',
  },
]);
