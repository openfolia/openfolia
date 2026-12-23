import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, eq, sql } from 'drizzle-orm';
import type { Actor } from '../src/access/core/actor.js';
import type { Permission } from '../src/access/core/permissions.js';
import { Seed, seedAccess } from '../src/access/repos/seed.js';
import { AuditEventPageDocument } from '../src/audit/api/audit-event.resources.js';
import { ErrorDocument } from '../src/base/api/json-api.js';
import { outbox } from '../src/change-sets/repos/outbox.tables.js';
import {
  NoteDocument,
  NotePageDocument,
} from '../src/notes/api/note.resources.js';
import { notes } from '../src/notes/repos/notes.tables.js';
import { NotificationPageDocument } from '../src/notifications/api/notification.resources.js';
import { NotificationsConsumer } from '../src/notifications/api/notifications-consumer.js';
import { WebhookWithSecretDocument } from '../src/webhooks/api/webhook.resources.js';
import { WebhooksConsumer } from '../src/webhooks/api/webhooks-consumer.js';
import { idempotencyKey } from '../src/webhooks/core/webhook-events.js';
import { webhooks } from '../src/webhooks/repos/webhooks.tables.js';
import { actorWith } from './fakes/actors.js';
import { createTestApp, type TestApp } from './test-app.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const user = (id: string, permissions: Permission[]): Actor => ({
  ...actorWith(permissions),
  id,
});
/** Writes notes and subscribes to webhooks (which need `content.read` for any event). */
const writer = user('notes-writer', [
  'content.read',
  'notes.read',
  'notes.write',
  'webhook.manage',
]);
const editor = user('notes-editor', ['notes.read', 'notes.write']);
const reader = user('notes-reader', ['notes.read']);
/** Holds no notes permission at all. */
const outsider = user('notes-outsider', ['content.read']);
/** Reads the audit log. */
const admin = user('notes-admin', ['admin.roles']);

let t: TestApp;
let receiver: Server;
let base: string;
const received: { path: string; body: string }[] = [];
const errors = (body: unknown) => ErrorDocument.parse(body).errors;
const missing = '00000000-0000-7000-8000-000000000000';

beforeAll(async () => {
  receiver = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    req.on('end', () => {
      received.push({ path: req.url ?? '', body });
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((resolve) =>
    receiver.listen(0, '127.0.0.1', resolve),
  );
  base = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
  t = await createTestApp({
    CCMS_WEBHOOKS_ALLOW_HTTP: 'true',
    CCMS_WEBHOOKS_ALLOW_PRIVATE: 'true',
    CCMS_WEBHOOKS_TIMEOUT_MS: '2000',
    CCMS_NOTES_MAX_LENGTH: '50',
  });
  const actors = [writer, editor, reader, outsider, admin];
  const roleId = (a: Actor, r: { id: string }) => `${a.id}-${r.id}`;
  await seedAccess(
    t.database,
    Seed.parse({
      roles: actors.flatMap((a) =>
        a.roles.map((r) => ({ ...r, id: roleId(a, r) })),
      ),
      users: actors.map((a) => ({
        id: a.id,
        name: a.id,
        roles: a.roles.map((r) => roleId(a, r)),
      })),
    }),
  );
});
afterAll(async () => {
  await t?.close();
  await new Promise<void>((resolve) => receiver.close(() => resolve()));
});
afterEach(async () => {
  if (!t) return;
  t.actAs(undefined);
  received.length = 0;
  await t.database.db.delete(webhooks);
  await t.database.db.delete(notes);
});

const write = async (title: string, body?: string, actor = writer) => {
  t.actAs(actor);
  const res = await t.post('/notes').send(
    JSON.stringify({
      data: {
        type: 'Note',
        attributes: { title, ...(body !== undefined && { body }) },
      },
    }),
  );
  expect(res.status).toBe(201);
  return NoteDocument.parse(res.body).data;
};

const edit = (
  actor: Actor,
  id: string,
  version: number,
  attributes: { title?: string; body?: string },
) => {
  t.actAs(actor);
  return t.patch(`/notes/${id}`).send(
    JSON.stringify({
      data: { type: 'Note', id, attributes },
      meta: { version },
    }),
  );
};

describe('notes', () => {
  it('writes, reads, edits and deletes a note, each change audited by ID only', async () => {
    const note = await write('Shopping', 'Milk.');
    expect(note.attributes).toMatchObject({
      title: 'Shopping',
      body: 'Milk.',
      author: { kind: 'user', id: writer.id },
      updatedBy: { kind: 'user', id: writer.id },
      version: 1,
    });

    t.actAs(reader);
    const read = await t.get(`/notes/${note.id}`);
    expect(read.status).toBe(200);
    expect(NoteDocument.parse(read.body).data).toEqual(note);

    const edited = await edit(editor, note.id, 1, { title: 'Groceries' });
    expect(edited.status).toBe(200);
    expect(NoteDocument.parse(edited.body).data.attributes).toMatchObject({
      title: 'Groceries',
      body: 'Milk.',
      version: 2,
      updatedBy: { kind: 'user', id: editor.id },
    });

    t.actAs(editor);
    expect((await t.delete(`/notes/${note.id}`)).status).toBe(204);
    t.actAs(reader);
    const gone = await t.get(`/notes/${note.id}`);
    expect(gone.status).toBe(404);
    expect(errors(gone.body)[0]?.code).toBe('not-found');

    t.actAs(admin);
    const audit = await t.get(`/audit-events?filter[subject]=note/${note.id}`);
    expect(audit.status).toBe(200);
    const events = AuditEventPageDocument.parse(audit.body).data.map(
      (e) => e.attributes,
    );
    expect(events.map((e) => [e.action, e.actor.id]).sort()).toEqual([
      ['note.create', writer.id],
      ['note.delete', editor.id],
      ['note.edit', editor.id],
    ]);
    // Never the title or the text.
    expect(JSON.stringify(events)).not.toMatch(/Shopping|Groceries|Milk/);
  });

  it('lists notes a page at a time, the most recently changed first, and only the caller’s with filter[author]=me', async () => {
    const first = await write('First');
    const second = await write('Second', undefined, editor);
    const third = await write('Third');

    t.actAs(reader);
    const page = await t.get('/notes?page[size]=2');
    expect(page.status).toBe(200);
    const listed = NotePageDocument.parse(page.body);
    expect(listed.data.map((n) => n.id)).toEqual([third.id, second.id]);
    expect(listed.meta.page.total).toBe(3);
    expect(listed.links.next).toBeDefined();
    const next = NotePageDocument.parse(
      (await t.get('/notes?page[size]=2&page[number]=2')).body,
    );
    expect(next.data.map((n) => n.id)).toEqual([first.id]);

    t.actAs(writer);
    const mine = NotePageDocument.parse(
      (await t.get('/notes?filter[author]=me')).body,
    );
    expect(mine.data.map((n) => n.id)).toEqual([third.id, first.id]);

    const unknown = await t.get('/notes?filter[author]=someone');
    expect(unknown.status).toBe(400);
  });

  it('needs notes.read to read and notes.write to write: 403 otherwise', async () => {
    const note = await write('Private');
    t.actAs(outsider);
    expect((await t.get('/notes')).status).toBe(403);
    expect((await t.get(`/notes/${note.id}`)).status).toBe(403);

    t.actAs(reader);
    const refused = await t
      .post('/notes')
      .send(
        JSON.stringify({ data: { type: 'Note', attributes: { title: 'x' } } }),
      );
    expect(refused.status).toBe(403);
    expect((await edit(reader, note.id, 1, { title: 'x' })).status).toBe(403);
    t.actAs(reader);
    expect((await t.delete(`/notes/${note.id}`)).status).toBe(403);
  });

  it('answers 404 for a note that is not there, a malformed ID too', async () => {
    t.actAs(writer);
    expect((await t.get(`/notes/${missing}`)).status).toBe(404);
    expect((await edit(writer, missing, 1, { title: 'x' })).status).toBe(404);
    t.actAs(writer);
    expect((await t.delete(`/notes/${missing}`)).status).toBe(404);
    const malformed = await t.get('/notes/not-a-uuid');
    expect(malformed.status).toBe(404);
    expect(errors(malformed.body)[0]?.code).toBe('not-found');
  });

  it('refuses an edit to a version that is not the current one: 409 note-version-conflict', async () => {
    const note = await write('Shared', 'One.');
    expect((await edit(writer, note.id, 1, { body: 'Two.' })).status).toBe(200);
    const stale = await edit(editor, note.id, 1, { body: 'Three.' });
    expect(stale.status).toBe(409);
    expect(errors(stale.body)[0]).toMatchObject({
      code: 'note-version-conflict',
      meta: { version: 2 },
    });
    t.actAs(reader);
    expect(
      NoteDocument.parse((await t.get(`/notes/${note.id}`)).body).data
        .attributes,
    ).toMatchObject({ body: 'Two.', version: 2 });
  });

  it('refuses a body longer than CCMS_NOTES_MAX_LENGTH: 422 note-too-long at the body', async () => {
    t.actAs(writer);
    const res = await t.post('/notes').send(
      JSON.stringify({
        data: {
          type: 'Note',
          attributes: { title: 'Long', body: 'x'.repeat(51) },
        },
      }),
    );
    expect(res.status).toBe(422);
    expect(errors(res.body)[0]).toMatchObject({
      code: 'note-too-long',
      source: { pointer: '/data/attributes/body' },
      meta: { max: 50 },
    });
    const note = await write('Short', 'x'.repeat(50));
    const longer = await edit(writer, note.id, 1, { body: 'x'.repeat(51) });
    expect(longer.status).toBe(422);
    expect(errors(longer.body)[0]?.code).toBe('note-too-long');
  });

  it('sends note.created to a subscriber, with no body', async () => {
    t.actAs(writer);
    const subscribed = await t.post('/webhooks').send(
      JSON.stringify({
        data: {
          type: 'Webhook',
          attributes: { url: `${base}/notes`, events: ['note.created'] },
        },
      }),
    );
    expect(subscribed.status).toBe(201);
    WebhookWithSecretDocument.parse(subscribed.body);

    const note = await write('Hook', 'Secret text.');
    const [row] = await t.database.db
      .select()
      .from(outbox)
      .where(and(eq(outbox.topic, 'note.created'), eq(outbox.key, note.id)));
    expect(row).toBeDefined();

    expect((await t.app.get(WebhooksConsumer).runOnce())?.deliveries).toBe(1);
    for (let round = 0; round < 6 && received.length === 0; round++) {
      await t.database.db.execute(
        sql`update webhooks set next_attempt_at = null`,
      );
      await t.database.db.execute(
        sql`update pgboss.job set start_after = now() where name = 'webhook.deliver' and state in ('created', 'retry')`,
      );
      await t.runJobs();
    }
    const bodies = received
      .filter((r) => r.path === '/notes')
      .map((r) => JSON.parse(r.body) as Record<string, unknown>);
    expect(bodies).toMatchObject([
      {
        type: 'note.created',
        idempotencyKey: idempotencyKey('note.created', note.id),
        data: {
          noteId: note.id,
          title: 'Hook',
          author: { kind: 'user', id: writer.id },
          createdAt: note.attributes.createdAt,
        },
      },
    ]);
    expect(received[0]?.body).not.toContain('Secret text.');
  });

  it('tells the author when someone else changes their note, and never the person who changed it', async () => {
    const note = await write('Watched');
    // The author's own edit tells nobody.
    expect((await edit(writer, note.id, 1, { body: 'Mine.' })).status).toBe(
      200,
    );
    expect((await edit(editor, note.id, 2, { body: 'Theirs.' })).status).toBe(
      200,
    );
    await t.app.get(NotificationsConsumer).runOnce();

    const inbox = async (actor: Actor) => {
      t.actAs(actor);
      const res = await t.get('/me/notifications');
      expect(res.status).toBe(200);
      return NotificationPageDocument.parse(res.body).data.filter(
        (n) => n.attributes.subject.id === note.id,
      );
    };
    const told = await inbox(writer);
    expect(told.map((n) => n.attributes)).toMatchObject([
      {
        kind: 'note.changed',
        subject: { type: 'note', id: note.id },
        payload: {
          noteId: note.id,
          title: 'Watched',
          by: { kind: 'user', id: editor.id },
          change: 'edit',
          version: 3,
        },
      },
    ]);
    expect(await inbox(editor)).toEqual([]);
  });
});
