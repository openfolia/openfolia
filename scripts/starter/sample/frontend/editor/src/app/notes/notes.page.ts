import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucidePlus } from '@ng-icons/lucide';
import { firstValueFrom } from 'rxjs';

import { ZardAlertDialogService } from '@openfolia/ui/alert-dialog';
import { ZardButtonComponent } from '@openfolia/ui/button';
import {
  DatePipe,
  injectTranslate,
  RelativeTimePipe,
  translated,
} from '@openfolia/ui/i18n';
import { ListFrameComponent, ListRowDirective } from '@openfolia/ui/list-frame';
import {
  SegmentedComponent,
  type SegmentedOption,
} from '@openfolia/ui/segmented';
import { PageHeaderComponent } from '@openfolia/ui/shell';
import { ToastService } from '@openfolia/ui/toast';

import { ApiClient, pageQuery, toApiError, type ApiError } from '../api';
import { injectPersonName } from '../history/history-model';
import { apiErrorText } from '../i18n';
import { GuardDirective } from '../permissions/guard.directive';
import { MeService } from '../permissions/me';
import { PermissionService } from '../permissions/permission.service';
import { PersonNameComponent } from '../session/person-name.component';
import { injectQueryState } from '../view-state';
import { NoteSheetComponent } from './note-sheet.component';
import {
  excerpt,
  NOTE_PAGE_SIZES,
  NOTES_PARAMS,
  type NoteDraft,
  type NoteItem,
  type NotesDoc,
  saveFailure,
  type SaveFailure,
} from './notes-model';

/** Space kept below the list: the page's bottom padding. */
const BELOW_FRAME_PX = 32;

/**
 * Notes (`/notes`), the sample of a component of its own: short plain-text notes, the most
 * recently changed first, paged, with "Only mine" (`filter[author]=me`). A note opens in a sheet
 * (`?note=`, so a link or a notification opens it too): to edit for `notes.write`, to read for
 * `notes.read` only. A save names the version it was made to; when someone saved the note
 * meanwhile the sheet says so and offers the current version. Delete asks first.
 */
@Component({
  selector: 'of-notes-page',
  imports: [
    TranslocoPipe,
    NgIcon,
    DatePipe,
    RelativeTimePipe,
    PageHeaderComponent,
    ListFrameComponent,
    ListRowDirective,
    SegmentedComponent,
    ZardButtonComponent,
    GuardDirective,
    PersonNameComponent,
    NoteSheetComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  viewProviders: [provideIcons({ lucidePlus })],
  host: { class: 'flex min-w-0 flex-col gap-4' },
  template: `
    <of-page-header [title]="'editor.notes.title' | transloco">
      <button
        z-button
        type="button"
        data-slot="new-note"
        [ofGuard]="{ permission: 'notes.write' }"
        (click)="openNew()"
      >
        <ng-icon
          name="lucidePlus"
          data-icon="inline-start"
          aria-hidden="true"
        />
        {{ 'editor.notes.actions.new' | transloco }}
      </button>
    </of-page-header>

    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <p class="text-muted-foreground m-0 max-w-prose text-sm break-words">
        {{ 'editor.notes.intro' | transloco }}
      </p>
      <of-segmented
        data-slot="notes-filter"
        [label]="'editor.notes.filter.label' | transloco"
        [options]="filterOptions()"
        [value]="view.get('author')() ?? 'all'"
        (valueChange)="setAuthor($event)"
      />
    </div>

    <of-list-frame
      #frame
      class="min-w-0"
      [label]="'editor.notes.list' | transloco"
      [items]="doc()?.data ?? []"
      [page]="doc()?.meta?.page ?? null"
      [loading]="loading()"
      [error]="frameError()"
      [offset]="offset()"
      [pageSizes]="pageSizes"
      [skeletonRows]="6"
      [emptyTitle]="
        (mine() ? 'editor.notes.empty.mineTitle' : 'editor.notes.empty.title')
          | transloco
      "
      [emptyDescription]="
        (mine()
          ? 'editor.notes.empty.mineDescription'
          : 'editor.notes.empty.description'
        ) | transloco
      "
      (pageChange)="view.set({ page: $event })"
      (pageSizeChange)="view.set({ size: $event, page: 1 })"
      (retry)="reload()"
    >
      @if (canWrite()) {
        <button
          ofListEmpty
          z-button
          zType="outline"
          zSize="sm"
          type="button"
          (click)="openNew()"
        >
          <ng-icon name="lucidePlus" aria-hidden="true" />
          {{ 'editor.notes.actions.new' | transloco }}
        </button>
      }
      <ng-template ofListRow let-item>
        @let note = asNote(item);
        @let chosen = note.id === view.get('note')();
        <!-- The whole row opens the note; the title is its name, the rest its description. -->
        <button
          type="button"
          class="hover:bg-muted focus-visible:ring-ring/50 -mx-2 -my-1.5 flex w-[calc(100%+1rem)] min-w-0 flex-col gap-1 rounded-md px-2 py-1.5 text-start transition-colors duration-150 outline-none focus-visible:ring-[3px] motion-reduce:transition-none"
          data-slot="note-row"
          [class.bg-muted]="chosen"
          [attr.aria-current]="chosen ? 'true' : null"
          [attr.aria-describedby]="'note-meta-' + note.id"
          (click)="open(note.id)"
        >
          <span
            class="text-foreground text-sm font-medium break-words [overflow-wrap:anywhere]"
            >{{ note.attributes.title }}</span
          >
          @if (excerptOf(note); as text) {
            <span
              class="text-muted-foreground block w-full truncate text-sm"
              data-slot="note-excerpt"
              >{{ text }}</span
            >
          }
          <span
            [id]="'note-meta-' + note.id"
            class="text-muted-foreground text-xs"
          >
            {{
              (note.attributes.version > 1
                ? 'editor.notes.row.edited'
                : 'editor.notes.row.written'
              ) | transloco
            }}
            <of-person-name
              [who]="note.attributes.updatedBy"
              [name]="
                nameOf(
                  note.attributes.updatedBy.kind,
                  note.attributes.updatedBy.id
                )
              "
            />&nbsp;·
            <time
              [attr.datetime]="note.attributes.updatedAt"
              [attr.title]="note.attributes.updatedAt | ofDate: dateFormat"
              >{{ note.attributes.updatedAt | ofRelativeTime }}</time
            >
          </span>
        </button>
      </ng-template>
    </of-list-frame>

    <of-note-sheet
      [open]="sheetOpen()"
      [note]="current()"
      [loading]="reading() && !current()"
      [refreshing]="reading()"
      [loadError]="readError()"
      [canWrite]="canWrite()"
      [busy]="busy()"
      [failure]="failure()"
      [failureText]="failureText()"
      (openChange)="$event || close()"
      (save)="save($event)"
      (remove)="remove()"
      (reload)="read(view.get('note')() ?? '')"
    />
  `,
})
export class NotesPage {
  private readonly api = inject(ApiClient);
  private readonly me = inject(MeService);
  private readonly permissions = inject(PermissionService);
  private readonly toast = inject(ToastService);
  private readonly dialogs = inject(ZardAlertDialogService);
  private readonly t = injectTranslate();
  protected readonly nameOf = injectPersonName();

  /** The filter, the page and the open note live in the address. */
  protected readonly view = injectQueryState(NOTES_PARAMS);
  protected readonly pageSizes = NOTE_PAGE_SIZES;
  protected readonly dateFormat: Intl.DateTimeFormatOptions = {
    dateStyle: 'medium',
    timeStyle: 'short',
  };

  protected readonly doc = signal<NotesDoc | null>(null);
  protected readonly loading = signal(true);
  private readonly listFailure = signal<ApiError | null>(null);
  private readonly reloads = signal(0);
  private runs = 0;

  /** The open note as last read; null while a new one is written. */
  protected readonly current = signal<NoteItem | null>(null);
  /** A new note is being written. */
  private readonly writing = signal(false);
  /** The open note is being read. */
  protected readonly reading = signal(false);
  private readonly readFailure = signal<ApiError | null>(null);
  private reads = 0;
  protected readonly busy = signal<'save' | 'delete' | null>(null);
  protected readonly failure = signal<SaveFailure | null>(null);

  protected readonly offset = signal('16rem');
  private readonly frame = viewChild('frame', { read: ElementRef });

  protected readonly canWrite = computed(
    () =>
      this.permissions.state({ permission: 'notes.write' }).kind === 'enabled',
  );
  protected readonly mine = computed(() => this.view.get('author')() === 'me');
  /** Who is signed in: a demo user switch reads the list again ("Only mine" is someone else's). */
  private readonly who = computed(() => this.me.me().id);
  protected readonly sheetOpen = computed(
    () => this.writing() || this.view.get('note')() !== undefined,
  );

  protected readonly filterOptions = computed((): SegmentedOption[] => [
    { value: 'all', label: this.t('editor.notes.filter.all') },
    { value: 'me', label: this.t('editor.notes.filter.mine') },
  ]);

  protected readonly frameError = computed(() =>
    this.errorOf(this.listFailure()),
  );
  protected readonly readError = computed(() =>
    this.errorOf(this.readFailure()),
  );
  protected readonly failureText = computed(() => {
    const f = this.failure();
    if (f?.kind !== 'other') return '';
    const text = apiErrorText(f.error);
    return this.t(text.key, text.params);
  });

  constructor() {
    // The list follows the filter, the page and who is signed in (a demo user switch).
    effect(() => {
      const query = {
        who: this.who(),
        mine: this.mine(),
        page: this.view.get('page')(),
        size: this.view.get('size')(),
      };
      this.reloads();
      untracked(() => void this.load(query));
    });
    // The note the address names opens: from the list at once when it is there, then read
    // fresh, as a link or a notification may name one on another page.
    effect(() => {
      const id = this.view.get('note')();
      untracked(() => {
        this.failure.set(null);
        if (id === undefined) return;
        this.writing.set(false);
        this.current.set(this.doc()?.data.find((n) => n.id === id) ?? null);
        void this.read(id);
      });
    });

    // The list fills the height left below it; the pagination stays in view.
    const destroyRef = inject(DestroyRef);
    const measure = () => {
      const el = this.frame()?.nativeElement as HTMLElement | undefined;
      if (!el) return;
      const top = Math.round(el.getBoundingClientRect().top);
      this.offset.set(`${Math.max(0, top) + BELOW_FRAME_PX}px`);
    };
    afterRenderEffect(() => {
      this.frame();
      this.doc();
      measure();
    });
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    destroyRef.onDestroy(() => window.removeEventListener('resize', onResize));
  }

  protected asNote(item: unknown): NoteItem {
    return item as NoteItem;
  }

  protected excerptOf(note: NoteItem): string {
    return excerpt(note.attributes.body);
  }

  protected setAuthor(value: string): void {
    this.view.set({ author: value === 'me' ? 'me' : undefined, page: 1 });
  }

  protected reload(): void {
    this.reloads.update((n) => n + 1);
  }

  protected open(id: string): void {
    this.view.set({ note: id });
  }

  protected openNew(): void {
    this.stopReading();
    this.view.set({ note: undefined });
    this.current.set(null);
    this.failure.set(null);
    this.writing.set(true);
  }

  protected close(): void {
    this.stopReading();
    this.writing.set(false);
    this.failure.set(null);
    this.view.set({ note: undefined });
  }

  /**
   * Forgets the read of the note that was open: its answer, when it comes, is dropped (it would
   * turn a new note into that one), and its failure goes, so the next sheet starts clean.
   */
  private stopReading(): void {
    this.reads++;
    this.reading.set(false);
    this.readFailure.set(null);
  }

  /** Reads the open note (again: after a conflict, its current version). */
  protected async read(id: string): Promise<void> {
    if (!id) return;
    const run = ++this.reads;
    this.reading.set(true);
    this.readFailure.set(null);
    try {
      const { data } = await firstValueFrom(
        this.api.get('/notes/{noteId}', { path: { noteId: id } }),
      );
      if (run !== this.reads) return;
      this.current.set(data);
      this.failure.set(null);
    } catch (error) {
      if (run !== this.reads) return;
      this.current.set(null);
      this.readFailure.set(toApiError(error));
    } finally {
      if (run === this.reads) this.reading.set(false);
    }
  }

  protected async save(draft: NoteDraft): Promise<void> {
    const note = this.current();
    this.busy.set('save');
    this.failure.set(null);
    try {
      if (note) {
        // The version this edit was made to: someone else's save since is a 409, never lost.
        await firstValueFrom(
          this.api.patch(
            '/notes/{noteId}',
            { path: { noteId: note.id } },
            {
              data: { type: 'Note', id: note.id, attributes: draft },
              meta: { version: note.attributes.version },
            },
          ),
        );
      } else {
        await firstValueFrom(
          this.api.post('/notes', {
            data: { type: 'Note', attributes: draft },
          }),
        );
      }
      this.toast.success(
        translated(note ? 'editor.notes.saved' : 'editor.notes.created', {
          title: draft.title,
        }),
      );
      // The newest first: a new or edited note is at the top of the first page.
      this.closeOn(1);
    } catch (error) {
      const failure = saveFailure(toApiError(error));
      if (failure.kind === 'gone') this.gone();
      else this.failure.set(failure);
    } finally {
      this.busy.set(null);
    }
  }

  protected remove(): void {
    const note = this.current();
    if (!note) return;
    const params = { title: note.attributes.title };
    this.dialogs.confirm({
      zTitle: this.t('editor.notes.delete.title'),
      zDescription: this.t('editor.notes.delete.description', params),
      zOkText: this.t('editor.notes.actions.delete'),
      zCancelText: this.t('editor.notes.actions.cancel'),
      zOkDestructive: true,
      zOnOk: () => void this.runRemove(note),
    });
  }

  private async runRemove(note: NoteItem): Promise<void> {
    this.busy.set('delete');
    try {
      await firstValueFrom(
        this.api.delete('/notes/{noteId}', { path: { noteId: note.id } }),
      );
      this.toast.success(
        translated('editor.notes.deleted', { title: note.attributes.title }),
      );
      // The last row of a later page: the page before it, once this one is empty.
      const page = this.view.get('page')();
      this.closeOn(this.doc()?.data.length === 1 && page > 1 ? page - 1 : page);
    } catch (error) {
      const failure = saveFailure(toApiError(error));
      if (failure.kind === 'gone') this.gone();
      else this.failure.set(failure);
    } finally {
      this.busy.set(null);
    }
  }

  /** After a write: the sheet closed and `page` of the list read again (one address change). */
  private closeOn(page: number): void {
    const same = page === this.view.get('page')();
    this.writing.set(false);
    this.view.set({ note: undefined, page });
    if (same) this.reload();
  }

  /** The note was deleted meanwhile: said once, the sheet closed and the list read again. */
  private gone(): void {
    this.toast.error(translated('editor.notes.gone'));
    this.closeOn(this.view.get('page')());
  }

  private errorOf(failure: ApiError | null) {
    if (!failure) return null;
    const text = apiErrorText(failure);
    return { kind: failure.kind, message: this.t(text.key, text.params) };
  }

  private async load(query: {
    who: string;
    mine: boolean;
    page: number;
    size: number;
  }): Promise<void> {
    const run = ++this.runs;
    this.loading.set(true);
    this.listFailure.set(null);
    try {
      const doc = await firstValueFrom(
        this.api.get('/notes', {
          query: {
            ...(query.mine ? { 'filter[author]': 'me' as const } : {}),
            ...pageQuery({ number: query.page, size: query.size }),
          },
        }),
      );
      if (run !== this.runs) return;
      this.doc.set(doc);
    } catch (error) {
      if (run !== this.runs) return;
      this.listFailure.set(toApiError(error));
    } finally {
      if (run === this.runs) this.loading.set(false);
    }
  }
}
