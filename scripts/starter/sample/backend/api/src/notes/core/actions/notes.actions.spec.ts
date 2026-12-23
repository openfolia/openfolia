import { actorWith } from '../../../../tests/fakes/actors.js';
import { FakeAuditLog } from '../../../../tests/fakes/fake-audit-log.js';
import {
  FakeNoteEvents,
  FakeNoteStore,
} from '../../../../tests/fakes/fake-note-store.js';
import { FakeUnitOfWork } from '../../../../tests/fakes/fake-unit-of-work.js';
import type { Actor } from '../../../access/core/actor.js';
import type { Permission } from '../../../access/core/permissions.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnprocessableProblems,
} from '../../../base/core/errors.js';
import type { NoteLimits } from '../note-limits.js';
import { CreateNoteAction } from './create-note.action.js';
import { DeleteNoteAction } from './delete-note.action.js';
import { EditNoteAction } from './edit-note.action.js';
import { GetNoteAction } from './get-note.action.js';
import { ListNotesAction } from './list-notes.action.js';

const user = (id: string, permissions: Permission[]): Actor => ({
  ...actorWith(permissions),
  id,
});
const writer = user('writer', ['notes.read', 'notes.write']);
const other = user('other-writer', ['notes.read', 'notes.write']);
const reader = user('reader', ['notes.read']);
const nobody = user('nobody', []);

function setUp(maxLength = 20) {
  const store = new FakeNoteStore();
  const events = new FakeNoteEvents();
  const audit = new FakeAuditLog();
  const unit = new FakeUnitOfWork();
  const limits: NoteLimits = { maxLength };
  return {
    store,
    events,
    audit,
    unit,
    list: new ListNotesAction(store),
    get: new GetNoteAction(store),
    create: new CreateNoteAction(store, events, audit, unit, limits),
    edit: new EditNoteAction(store, events, audit, unit, limits),
    delete: new DeleteNoteAction(store, events, audit, unit),
  };
}

type Setup = ReturnType<typeof setUp>;
const write = (s: Setup, title = 'Shopping', body = 'Milk.', actor = writer) =>
  s.create.handle({ actor, title, body });

describe('CreateNoteAction', () => {
  it('writes a note at version 1, with its audit event and its webhook row, in one transaction', async () => {
    const s = setUp();
    const note = await write(s);
    expect(note).toMatchObject({
      title: 'Shopping',
      body: 'Milk.',
      author: { kind: 'user', id: 'writer' },
      updatedBy: { kind: 'user', id: 'writer' },
      version: 1,
    });
    expect(s.store.notes).toEqual([note]);
    expect(s.unit.committed).toBe(1);
    // The audit event names the note, never its title or text.
    expect(s.audit.events).toMatchObject([
      {
        action: 'note.create',
        actor: { kind: 'user', id: 'writer' },
        subject: { type: 'note', id: note.id },
        data: {},
      },
    ]);
    expect(s.events.events).toEqual([
      {
        topic: 'note.created',
        key: note.id,
        payload: {
          noteId: note.id,
          title: 'Shopping',
          author: { kind: 'user', id: 'writer' },
          createdAt: note.createdAt.toISOString(),
        },
      },
    ]);
  });

  it('refuses a body longer than the setting: 422 note-too-long at the body, nothing written', async () => {
    const s = setUp(5);
    // Characters, as Postgres counts them: five emoji are five, not ten.
    await expect(write(s, 'Five', '😀😀😀😀😀')).resolves.toBeDefined();
    const refused = await write(s, 'Six', 'abcdef').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(UnprocessableProblems);
    expect(refused).toMatchObject({
      code: 'note-too-long',
      problems: [{ pointer: '/data/attributes/body', meta: { max: 5 } }],
    });
    expect(s.store.notes).toHaveLength(1);
  });

  it('needs notes.write', async () => {
    const s = setUp();
    await expect(write(s, 'x', '', reader)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(s.store.notes).toEqual([]);
  });
});

describe('GetNoteAction and ListNotesAction', () => {
  it('reads a note, 404 for one that is not there', async () => {
    const s = setUp();
    const note = await write(s);
    await expect(
      s.get.handle({ actor: reader, noteId: note.id }),
    ).resolves.toEqual(note);
    await expect(
      s.get.handle({
        actor: reader,
        noteId: '00000000-0000-7000-8000-000000000000',
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('lists a page, the most recently changed first, and only the caller’s with mine', async () => {
    const s = setUp();
    const first = await write(s, 'First');
    await new Promise((resolve) => setTimeout(resolve, 2));
    const second = await write(s, 'Second', '', other);
    const page = await s.list.handle({
      actor: reader,
      mine: false,
      page: { number: 1, size: 1 },
    });
    expect(page).toEqual({ total: 2, items: [second] });
    expect(
      await s.list.handle({
        actor: writer,
        mine: true,
        page: { number: 1, size: 10 },
      }),
    ).toEqual({ total: 1, items: [first] });
  });

  it('needs notes.read', async () => {
    const s = setUp();
    await expect(
      s.list.handle({
        actor: nobody,
        mine: false,
        page: { number: 1, size: 1 },
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('EditNoteAction', () => {
  it('changes what is given, one version up; tells the author when someone else edits', async () => {
    const s = setUp();
    const note = await write(s);
    const edited = await s.edit.handle({
      actor: other,
      noteId: note.id,
      version: 1,
      change: { title: 'Groceries' },
    });
    expect(edited).toMatchObject({
      title: 'Groceries',
      body: 'Milk.',
      version: 2,
      author: { kind: 'user', id: 'writer' },
      updatedBy: { kind: 'user', id: 'other-writer' },
    });
    expect(s.audit.events.at(-1)).toMatchObject({
      action: 'note.edit',
      subject: { type: 'note', id: note.id },
      data: { version: 2, changed: ['title'] },
    });
    expect(s.events.events.at(-1)).toEqual({
      topic: 'note.changed',
      key: `${note.id}/2`,
      payload: {
        noteId: note.id,
        title: 'Groceries',
        author: { kind: 'user', id: 'writer' },
        actor: { kind: 'user', id: 'other-writer' },
        change: 'edit',
        version: 2,
      },
    });
  });

  it('tells nobody when the author edits their own note', async () => {
    const s = setUp();
    const note = await write(s);
    await s.edit.handle({
      actor: writer,
      noteId: note.id,
      version: 1,
      change: { body: 'Milk and bread.' },
    });
    expect(s.events.events.map((e) => e.topic)).toEqual(['note.created']);
  });

  it('refuses a stale version: 409 note-version-conflict with the current one, nothing changed', async () => {
    const s = setUp();
    const note = await write(s);
    await s.edit.handle({
      actor: writer,
      noteId: note.id,
      version: 1,
      change: { body: 'Bread.' },
    });
    const refused = await s.edit
      .handle({
        actor: other,
        noteId: note.id,
        version: 1,
        change: { body: 'Eggs.' },
      })
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ConflictError);
    expect(refused).toMatchObject({
      code: 'note-version-conflict',
      meta: { version: 2 },
    });
    expect(s.store.notes[0]).toMatchObject({ body: 'Bread.', version: 2 });
  });

  it('changes nothing, and audits nothing, when what is given is the same', async () => {
    const s = setUp();
    const note = await write(s);
    const same = await s.edit.handle({
      actor: other,
      noteId: note.id,
      version: 1,
      change: { title: 'Shopping', body: 'Milk.' },
    });
    expect(same).toEqual(note);
    expect(s.audit.events.map((e) => e.action)).toEqual(['note.create']);
    expect(s.events.events).toHaveLength(1);
  });

  it('refuses a body too long, another resource ID, and a note that is not there', async () => {
    const s = setUp(5);
    const note = await write(s, 'Short', 'abc');
    await expect(
      s.edit.handle({
        actor: writer,
        noteId: note.id,
        version: 1,
        change: { body: 'abcdef' },
      }),
    ).rejects.toMatchObject({ code: 'note-too-long' });
    await expect(
      s.edit.handle({
        actor: writer,
        noteId: note.id,
        resourceId: 'another',
        version: 1,
        change: { title: 'x' },
      }),
    ).rejects.toMatchObject({ code: 'id-mismatch' });
    await expect(
      s.edit.handle({
        actor: writer,
        noteId: '00000000-0000-7000-8000-000000000000',
        version: 1,
        change: { title: 'x' },
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      s.edit.handle({
        actor: reader,
        noteId: note.id,
        version: 1,
        change: { title: 'x' },
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('DeleteNoteAction', () => {
  it('removes the note with its audit event; tells the author when someone else deletes it', async () => {
    const s = setUp();
    const note = await write(s);
    await s.delete.handle({ actor: other, noteId: note.id });
    expect(s.store.notes).toEqual([]);
    expect(s.audit.events.at(-1)).toMatchObject({
      action: 'note.delete',
      subject: { type: 'note', id: note.id },
      data: { version: 1 },
    });
    expect(s.events.events.at(-1)).toMatchObject({
      topic: 'note.changed',
      key: `${note.id}/deleted`,
      payload: {
        change: 'delete',
        actor: { kind: 'user', id: 'other-writer' },
      },
    });
    await expect(
      s.delete.handle({ actor: other, noteId: note.id }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('tells nobody when the author deletes their own note, and needs notes.write', async () => {
    const s = setUp();
    const note = await write(s);
    await expect(
      s.delete.handle({ actor: reader, noteId: note.id }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await s.delete.handle({ actor: writer, noteId: note.id });
    expect(s.events.events.map((e) => e.topic)).toEqual(['note.created']);
  });
});
