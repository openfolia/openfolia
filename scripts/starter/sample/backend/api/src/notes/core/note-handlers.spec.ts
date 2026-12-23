import { actorWith } from '../../../tests/fakes/actors.js';
import type { Actor } from '../../access/core/actor.js';
import type { Permission } from '../../access/core/permissions.js';
import type { OutboxEvent } from '../../outbox/core/outbox-feed.js';
import type { WebhookEventHandler } from '../../webhooks/core/webhook-event-handler.js';
import { idempotencyKey } from '../../webhooks/core/webhook-events.js';
import { NoteRecipientHandler } from './note-recipient-handler.js';
import { NoteWebhookHandler } from './note-webhook-handler.js';

const user = (id: string, permissions: Permission[]): Actor => ({
  ...actorWith(permissions),
  id,
});
const author = user('note-author', ['notes.read', 'notes.write']);
const editor = user('note-editor', ['notes.read', 'notes.write']);
const blind = user('note-blind', ['content.read']);

const noteId = '01900000-0000-7000-8000-000000000001';
const row = (topic: string, payload: Record<string, unknown>): OutboxEvent =>
  ({
    id: 1,
    topic,
    key: noteId,
    payload,
    createdAt: new Date('2026-01-01T00:00:00Z'),
  }) as unknown as OutboxEvent;

const changed = (overrides: Record<string, unknown> = {}) =>
  row('note.changed', {
    noteId,
    title: 'Shopping',
    author: { kind: 'user', id: author.id },
    actor: { kind: 'user', id: editor.id },
    change: 'edit',
    version: 2,
    ...overrides,
  });

describe('NoteRecipientHandler', () => {
  const handler = new NoteRecipientHandler();
  const people =
    (...actors: Actor[]) =>
    () =>
      Promise.resolve(actors);

  it('tells the author, naming the editor as the cause, and opens the note', async () => {
    expect(await handler.recipients(changed(), people(author, editor))).toEqual(
      {
        subject: { type: 'note', id: noteId },
        cause: { kind: 'user', id: editor.id },
        to: [
          {
            recipient: author.id,
            payload: {
              noteId,
              title: 'Shopping',
              by: { kind: 'user', id: editor.id },
              change: 'edit',
              version: 2,
            },
          },
        ],
      },
    );
  });

  it('tells nobody when the author may no longer read notes, is gone, or is a service', async () => {
    const noLonger = { ...blind, id: author.id };
    expect((await handler.recipients(changed(), people(noLonger)))?.to).toEqual(
      [],
    );
    expect((await handler.recipients(changed(), people(editor)))?.to).toEqual(
      [],
    );
    expect(
      (
        await handler.recipients(
          changed({ author: { kind: 'service', id: 'robot' } }),
          people(author),
        )
      )?.to,
    ).toEqual([]);
  });

  it('passes over a payload that is not what its topic writes', async () => {
    expect(
      await handler.recipients(changed({ change: 'rename' }), people(author)),
    ).toBeUndefined();
    expect(
      await handler.recipients(row('note.created', {}), people(author)),
    ).toBeUndefined();
  });
});

describe('NoteWebhookHandler', () => {
  // As the webhooks call it: through the port.
  const handler: WebhookEventHandler = new NoteWebhookHandler();
  const created = row('note.created', {
    noteId,
    title: 'Shopping',
    author: { kind: 'user', id: author.id },
    createdAt: '2026-01-01T00:00:00.000Z',
  });

  it('tells an owner holding notes.read of a new note, never its body', async () => {
    expect(
      await handler.build(created, author, new Set(['note.created']), null),
    ).toEqual([
      {
        type: 'note.created',
        idempotencyKey: idempotencyKey('note.created', noteId),
        data: {
          noteId,
          title: 'Shopping',
          author: { kind: 'user', id: author.id },
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      },
    ]);
  });

  it('tells an owner without notes.read nothing, and passes over a malformed payload', async () => {
    expect(
      await handler.build(created, blind, new Set(['note.created']), null),
    ).toEqual([]);
    expect(
      await handler.build(
        row('note.created', { noteId }),
        author,
        new Set(['note.created']),
        null,
      ),
    ).toBeUndefined();
  });

  it('lets only a holder of notes.read cover any owner', () => {
    expect(handler.coversAnyOwner(author, 'note.created')).toBe(true);
    expect(handler.coversAnyOwner(blind, 'note.created')).toBe(false);
  });
});
