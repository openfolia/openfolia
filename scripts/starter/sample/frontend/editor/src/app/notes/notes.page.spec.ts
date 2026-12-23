import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { ZardAlertDialogService } from '@openfolia/ui/alert-dialog';
import { provideZard } from '@openfolia/ui/core';
import { ToastService } from '@openfolia/ui/toast';

import { apiErrorInterceptor } from '../api/api-interceptors';
import { MeService } from '../permissions/me';
import { advance } from '../testing/fake-time';
import { NotesPage } from './notes.page';

const ID = '01936f5e-7c1a-7000-8000-000000000001';
const OTHER = '01936f5e-7c1a-7000-8000-000000000002';
const LONG_TITLE = `Handover ${'checklist'.repeat(20)}`;

const links = { self: '', first: '', last: '', prev: null, next: null };
const page = (total: number, perPage = 25) => ({
  currentPage: 1,
  lastPage: Math.max(1, Math.ceil(total / perPage)),
  perPage,
  total,
});
const jane = { kind: 'user' as const, id: 'jane' };
const note = (id: string, title: string, body: string, version = 1) => ({
  type: 'Note',
  id,
  attributes: {
    title,
    body,
    author: jane,
    createdAt: '2026-11-20T09:30:00.000Z',
    updatedAt: '2026-11-21T09:30:00.000Z',
    updatedBy: jane,
    version,
  },
});
const notes = {
  data: [
    note(ID, LONG_TITLE, 'Check the press.\nThen the line.', 3),
    note(OTHER, 'Supplier call', ''),
  ],
  meta: { page: page(2) },
  links,
};
const refusal = (status: number, code: string, meta?: object) => ({
  errors: [{ status: String(status), title: '', detail: '', code, meta }],
});

async function render(
  url = '/notes',
  permissions = ['notes.read', 'notes.write'],
) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: 'notes', component: NotesPage }]),
      provideHttpClient(withInterceptors([apiErrorInterceptor])),
      provideHttpClientTesting(),
      provideZard(),
    ],
  });
  TestBed.inject(MeService).set({
    id: 'jane',
    kind: 'user',
    name: 'Jane Doe',
    role: '',
    permissions: new Set(permissions),
  });
  const { RouterTestingHarness } = await import('@angular/router/testing');
  const harness = await RouterTestingHarness.create();
  // Fake time: a closing sheet is waited out on the fake clock (#562).
  vi.useFakeTimers();
  const http = TestBed.inject(HttpTestingController);
  void harness.navigateByUrl(url);
  const settle = async () => {
    for (let i = 0; i < 4; i++) await advance();
  };
  await settle();
  return { http, settle, el: () => harness.routeNativeElement as HTMLElement };
}

const listRequest = (http: HttpTestingController) =>
  http.expectOne((r) => r.url === '/api/notes');
const noteRequest = (http: HttpTestingController, id = ID) =>
  http.expectOne((r) => r.url === `/api/notes/${id}`);
const byText = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === text,
  );
const type = (selector: string, value: string) => {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    selector,
  );
  if (!field) throw new Error(`no ${selector}`);
  field.value = value;
  field.dispatchEvent(new Event('input'));
};
const submit = () =>
  document
    .querySelector('#note-form')
    ?.dispatchEvent(new Event('submit', { cancelable: true }));

/** Opens the first note from the list and answers its read. */
async function openFirst(
  http: HttpTestingController,
  settle: () => Promise<void>,
  el: () => HTMLElement,
) {
  listRequest(http).flush(notes);
  await settle();
  el().querySelector<HTMLButtonElement>('[data-slot="note-row"]')?.click();
  await settle();
  noteRequest(http).flush({ data: notes.data[0] });
  await settle();
}

describe('NotesPage', () => {
  afterEach(() => vi.useRealTimers());

  it('lists the notes: the title wrapping, the text on one line, who saved it last', async () => {
    const { http, settle, el } = await render();
    const req = listRequest(http);
    expect(req.request.params.get('page[size]')).toBe('25');
    expect(req.request.params.has('filter[author]')).toBe(false);
    req.flush(notes);
    await settle();

    const rows = [
      ...el().querySelectorAll<HTMLElement>('[data-slot="note-row"]'),
    ];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain(LONG_TITLE);
    expect(rows[0]?.querySelector('span')?.className).toContain(
      '[overflow-wrap:anywhere]',
    );
    expect(
      rows[0]?.querySelector('[data-slot="note-excerpt"]')?.textContent,
    ).toBe('Check the press. Then the line.');
    expect(rows[0]?.textContent).toContain('Edited by');
    expect(rows[0]?.textContent).toContain('Jane Doe');
    // A note without text has no excerpt line, and one never edited was written.
    expect(rows[1]?.querySelector('[data-slot="note-excerpt"]')).toBeNull();
    expect(rows[1]?.textContent).toContain('Written by');
    http.verify();
  });

  it('shows only one’s own notes with "Only mine", in the address, and says when there are none', async () => {
    const { http, settle, el } = await render();
    listRequest(http).flush(notes);
    await settle();
    el()
      .querySelector<HTMLInputElement>(
        '[data-slot="notes-filter"] input[value="me"]',
      )
      ?.dispatchEvent(new Event('change'));
    await settle();
    const req = listRequest(http);
    expect(req.request.params.get('filter[author]')).toBe('me');
    req.flush({ data: [], meta: { page: page(0) }, links });
    await settle();
    expect(TestBed.inject(Router).url).toBe('/notes?author=me');
    expect(el().textContent).toContain('You have not written a note yet');
  });

  it('writes a new note: a title is needed, then it is sent and the list read again', async () => {
    const { http, settle, el } = await render();
    listRequest(http).flush({ data: [], meta: { page: page(0) }, links });
    await settle();
    expect(el().textContent).toContain('No notes yet');

    el().querySelector<HTMLButtonElement>('[data-slot="new-note"]')?.click();
    await settle();
    expect(document.body.textContent).toContain('New note');
    submit();
    await settle();
    expect(document.body.textContent).toContain('Give the note a title.');

    type('#note-title', '  Shift handover ');
    type('#note-body', 'Press 2 is down.');
    submit();
    await settle();
    const req = http.expectOne(
      (r) => r.url === '/api/notes' && r.method === 'POST',
    );
    expect(req.request.body).toEqual({
      data: {
        type: 'Note',
        attributes: { title: 'Shift handover', body: 'Press 2 is down.' },
      },
    });
    req.flush({ data: note(ID, 'Shift handover', 'Press 2 is down.') });
    await settle();
    expect(TestBed.inject(ToastService).toasts()[0]).toMatchObject({
      kind: 'success',
      message: { key: 'editor.notes.created' },
    });
    listRequest(http).flush(notes);
  });

  it('opens a clean new note after a note that could not be read, or was still being read', async () => {
    const { http, settle, el } = await render(`/notes?note=${OTHER}`);
    listRequest(http).flush(notes);
    noteRequest(http, OTHER).flush(refusal(404, 'not-found'), {
      status: 404,
      statusText: 'Not Found',
    });
    await settle();
    el().querySelector<HTMLButtonElement>('[data-slot="new-note"]')?.click();
    await settle();
    expect(document.querySelector('#note-title')).not.toBeNull();

    // A read still running when "New note" is chosen: its answer must not take the sheet over.
    el().querySelector<HTMLButtonElement>('[data-slot="note-row"]')?.click();
    await settle();
    const late = noteRequest(http);
    el().querySelector<HTMLButtonElement>('[data-slot="new-note"]')?.click();
    await settle();
    late.flush({ data: notes.data[0] });
    await settle();
    type('#note-title', 'Fresh');
    submit();
    await settle();
    http
      .expectOne((r) => r.url === '/api/notes' && r.method === 'POST')
      .flush({ data: note(ID, 'Fresh', '') });
    await settle();
    listRequest(http).flush(notes);
  });

  it('saves an edit with the version it was made to, and on a conflict offers the current one', async () => {
    const { http, settle, el } = await render();
    await openFirst(http, settle, el);
    expect(TestBed.inject(Router).url).toBe(`/notes?note=${ID}`);
    expect(document.querySelector<HTMLInputElement>('#note-title')?.value).toBe(
      LONG_TITLE,
    );

    type('#note-body', 'Mine.');
    submit();
    await settle();
    const save = noteRequest(http);
    expect(save.request.method).toBe('PATCH');
    expect(save.request.body).toEqual({
      data: {
        type: 'Note',
        id: ID,
        attributes: { title: LONG_TITLE, body: 'Mine.' },
      },
      meta: { version: 3 },
    });
    save.flush(refusal(409, 'note-version-conflict', { version: 4 }), {
      status: 409,
      statusText: 'Conflict',
    });
    await settle();
    expect(
      document.querySelector('[data-slot="note-conflict"]')?.textContent,
    ).toContain('Someone else saved this note');
    // Nothing is lost by the refusal: the text typed is still there.
    expect(
      document.querySelector<HTMLTextAreaElement>('#note-body')?.value,
    ).toBe('Mine.');

    byText('Load current version')?.click();
    await settle();
    noteRequest(http).flush({
      data: note(ID, LONG_TITLE, 'Theirs.', 4),
    });
    await settle();
    expect(document.querySelector('[data-slot="note-conflict"]')).toBeNull();
    expect(
      document.querySelector<HTMLTextAreaElement>('#note-body')?.value,
    ).toBe('Theirs.');
  });

  it('says at the text field when the text is too long for the server', async () => {
    const { http, settle, el } = await render();
    await openFirst(http, settle, el);
    type('#note-body', 'x'.repeat(12));
    submit();
    await settle();
    noteRequest(http).flush(refusal(422, 'note-too-long', { max: 10 }), {
      status: 422,
      statusText: 'Unprocessable',
    });
    await settle();
    const body = document.querySelector<HTMLTextAreaElement>('#note-body');
    expect(body?.getAttribute('aria-invalid')).toBe('true');
    expect(
      document.querySelector('[data-slot="note-too-long"]')?.textContent,
    ).toContain('at most 10 characters, this one has 12');
    // Shortened: the limit makes way for the hint again.
    type('#note-body', 'x'.repeat(10));
    await settle();
    expect(document.querySelector('[data-slot="note-too-long"]')).toBeNull();
  });

  it('deletes a note after asking', async () => {
    const { http, settle, el } = await render();
    await openFirst(http, settle, el);
    const confirm = vi
      .spyOn(TestBed.inject(ZardAlertDialogService), 'confirm')
      .mockImplementation((config) => {
        (config.zOnOk as () => void)();
        return undefined as never;
      });
    document
      .querySelector<HTMLButtonElement>('[data-slot="note-delete"]')
      ?.click();
    await settle();
    expect(confirm.mock.calls[0]?.[0].zDescription).toContain(LONG_TITLE);
    const req = noteRequest(http);
    expect(req.request.method).toBe('DELETE');
    req.flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    expect(TestBed.inject(ToastService).toasts()[0]).toMatchObject({
      kind: 'success',
      message: { key: 'editor.notes.deleted' },
    });
    expect(TestBed.inject(Router).url).toBe('/notes');
    listRequest(http).flush(notes);
  });

  it('shows a note as text to someone who may only read notes', async () => {
    const { http, settle, el } = await render(`/notes?note=${OTHER}`, [
      'notes.read',
    ]);
    listRequest(http).flush(notes);
    noteRequest(http, OTHER).flush({
      data: note(OTHER, 'Supplier call', 'Call back on Monday.'),
    });
    await settle();
    expect(
      el().querySelector<HTMLElement>('[data-slot="new-note"]')?.hidden,
    ).toBe(true);
    expect(document.querySelector('#note-form')).toBeNull();
    expect(document.body.textContent).toContain('Call back on Monday.');
    expect(document.body.textContent).toContain(
      'You can read notes, but not write them.',
    );
    expect(document.querySelector('[data-slot="note-delete"]')).toBeNull();
  });
});
