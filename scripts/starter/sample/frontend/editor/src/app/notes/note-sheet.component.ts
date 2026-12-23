import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideRefreshCw, lucideTriangleAlert } from '@ng-icons/lucide';

import { ZardButtonComponent } from '@openfolia/ui/button';
import { DatePipe, RelativeTimePipe } from '@openfolia/ui/i18n';
import { ZardInputComponent } from '@openfolia/ui/input';
import { ZardSheetImports } from '@openfolia/ui/sheet';
import { ZardSkeletonComponent } from '@openfolia/ui/skeleton';
import { FadeInDirective, RefreshingDirective } from '@openfolia/ui/smooth';
import { ErrorStateComponent } from '@openfolia/ui/states';
import { ZardTextareaComponent } from '@openfolia/ui/textarea';

import type { ApiErrorKind } from '../api';
import { injectPersonName } from '../history/history-model';
import { PersonNameComponent } from '../session/person-name.component';
import {
  NOTE_ERROR_TEXTS,
  type NoteDraft,
  type NoteItem,
  type SaveFailure,
  TITLE_MAX,
  titleProblem,
} from './notes-model';

/**
 * One note in a sheet from the side: a new one (`note` null), one to edit, or one to read (without
 * `canWrite`). It holds the draft and checks the title; the page reads, saves and deletes, and
 * hands back why a save failed (`failure`): someone saved the note meanwhile (a notice with
 * "Load current version"), a body past the server's limit (at the body field), or anything else
 * (under the fields). A note handed in anew (another one, or a newer version) starts the draft
 * again.
 */
@Component({
  selector: 'of-note-sheet',
  imports: [
    TranslocoPipe,
    NgIcon,
    DatePipe,
    RelativeTimePipe,
    ErrorStateComponent,
    FadeInDirective,
    RefreshingDirective,
    PersonNameComponent,
    ZardButtonComponent,
    ZardInputComponent,
    ZardSheetImports,
    ZardSkeletonComponent,
    ZardTextareaComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  viewProviders: [provideIcons({ lucideRefreshCw, lucideTriangleAlert })],
  template: `
    <z-sheet
      zSide="right"
      zSize="lg"
      class="overflow-y-auto"
      data-slot="note-sheet"
      [zCloseOnNavigation]="false"
      [(zVisible)]="open"
    >
      <z-sheet-header class="pe-12">
        <z-sheet-title>{{ heading() | transloco }}</z-sheet-title>
        <z-sheet-description>
          @if (note(); as n) {
            <span data-slot="note-saved-by">
              {{ 'editor.notes.sheet.savedBy' | transloco }}
              <of-person-name
                class="text-foreground"
                [who]="n.attributes.updatedBy"
                [name]="
                  nameOf(n.attributes.updatedBy.kind, n.attributes.updatedBy.id)
                "
              />&nbsp;·
              <time
                [attr.datetime]="n.attributes.updatedAt"
                [attr.title]="n.attributes.updatedAt | ofDate: dateFormat"
                >{{ n.attributes.updatedAt | ofRelativeTime }}</time
              >
            </span>
          } @else if (!loading() && !loadError()) {
            {{ 'editor.notes.sheet.newDescription' | transloco }}
          }
        </z-sheet-description>
      </z-sheet-header>

      <div class="flex min-w-0 flex-col gap-5 px-4 pb-2">
        @if (loading()) {
          <!-- Read from the address (a link, a notification): placeholders in the fields' places. -->
          <div
            ofFadeIn="delayed"
            class="flex flex-col gap-5"
            aria-hidden="true"
            data-slot="note-loading"
          >
            <z-skeleton class="h-9 w-full" />
            <z-skeleton class="h-72 w-full" />
          </div>
        } @else if (loadError(); as failure) {
          <of-error-state
            [kind]="failure.kind"
            [message]="failure.message"
            (retry)="reload.emit()"
          />
        } @else if (canWrite()) {
          <form
            id="note-form"
            ofFadeIn
            class="flex flex-col gap-5"
            novalidate
            [ofRefreshing]="busy() !== null"
            (submit)="submit($event)"
          >
            <div class="flex flex-col gap-1.5">
              <label class="text-sm font-medium" for="note-title">{{
                'editor.notes.fields.title' | transloco
              }}</label>
              <input
                id="note-title"
                z-input
                autocomplete="off"
                required
                [attr.maxlength]="titleMax"
                [attr.aria-invalid]="shownTitleProblem() ? 'true' : null"
                [attr.aria-describedby]="
                  shownTitleProblem() ? 'note-title-problem' : null
                "
                [value]="title()"
                (input)="title.set($any($event.target).value)"
              />
              @if (shownTitleProblem(); as problem) {
                <p
                  id="note-title-problem"
                  class="text-destructive animate-in fade-in-0 m-0 text-xs duration-200 motion-reduce:animate-none"
                >
                  {{ problem | transloco }}
                </p>
              }
            </div>

            <div class="flex flex-col gap-1.5">
              <label class="text-sm font-medium" for="note-body">{{
                'editor.notes.fields.body' | transloco
              }}</label>
              <textarea
                id="note-body"
                z-textarea
                rows="14"
                class="max-h-[60dvh] min-h-48 resize-y leading-relaxed"
                [attr.aria-invalid]="tooLong() ? 'true' : null"
                aria-describedby="note-body-hint"
                [value]="body()"
                (input)="body.set($any($event.target).value)"
              ></textarea>
              <!-- The hint and the count keep their line; the limit replaces the hint once the
                   server refused the length, until the text is shorter. -->
              <p
                id="note-body-hint"
                class="m-0 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs"
              >
                @if (tooLong(); as max) {
                  <span
                    class="text-destructive min-w-0 break-words"
                    data-slot="note-too-long"
                    >{{
                      tooLongText
                        | transloco: { max: max, count: body().length }
                    }}</span
                  >
                } @else {
                  <span class="text-muted-foreground min-w-0 break-words">{{
                    'editor.notes.fields.bodyHint' | transloco
                  }}</span>
                }
                <span
                  class="text-muted-foreground ms-auto tabular-nums"
                  [class.text-destructive]="!!tooLong()"
                  >{{
                    'editor.notes.fields.count'
                      | transloco: { count: body().length }
                  }}</span
                >
              </p>
            </div>
          </form>
        } @else if (note(); as n) {
          <!-- Read-only: the note as text, its line breaks kept. -->
          <article ofFadeIn class="flex min-w-0 flex-col gap-3">
            <h3
              class="m-0 text-lg/7 font-medium break-words [overflow-wrap:anywhere]"
            >
              {{ n.attributes.title }}
            </h3>
            @if (n.attributes.body) {
              <!-- As text content: the template's own spaces would show in pre-wrap. -->
              <p
                class="m-0 text-sm/6 break-words whitespace-pre-wrap [overflow-wrap:anywhere]"
                [textContent]="n.attributes.body"
              ></p>
            } @else {
              <p class="text-muted-foreground m-0 text-sm">
                {{ 'editor.notes.sheet.noText' | transloco }}
              </p>
            }
            <p
              class="text-muted-foreground border-border m-0 border-t pt-3 text-xs"
            >
              {{ 'editor.notes.sheet.readOnly' | transloco }}
            </p>
          </article>
        }

        @if (failure(); as f) {
          @if (f.kind === 'conflict') {
            <section
              class="border-warning/40 bg-warning-muted animate-in fade-in-0 flex min-w-0 flex-col gap-3 rounded-xl border p-4 duration-300 motion-reduce:animate-none"
              role="alert"
              aria-labelledby="note-conflict-title"
              data-slot="note-conflict"
            >
              <h3
                id="note-conflict-title"
                class="text-foreground m-0 flex items-center gap-2 text-sm font-medium"
              >
                <ng-icon
                  name="lucideTriangleAlert"
                  class="text-warning shrink-0"
                  aria-hidden="true"
                />
                {{ 'editor.notes.conflict.title' | transloco }}
              </h3>
              <p class="text-foreground m-0 text-sm break-words">
                {{ conflictText | transloco }}
              </p>
              <div>
                <button
                  z-button
                  zType="outline"
                  type="button"
                  [zLoading]="refreshing()"
                  (click)="reload.emit()"
                >
                  <ng-icon
                    name="lucideRefreshCw"
                    data-icon="inline-start"
                    aria-hidden="true"
                  />
                  {{ 'editor.notes.conflict.reload' | transloco }}
                </button>
              </div>
            </section>
          } @else if (f.kind === 'other') {
            <p
              class="text-destructive m-0 text-sm break-words"
              role="alert"
              data-slot="note-error"
            >
              {{ failureText() }}
            </p>
          }
        }
      </div>

      <z-sheet-footer
        class="border-border flex-row flex-wrap items-center gap-2 border-t"
      >
        @if (canWrite() && !loadError()) {
          @if (note()) {
            <button
              z-button
              zType="destructive"
              type="button"
              data-slot="note-delete"
              [zDisabled]="busy() !== null || loading()"
              [zLoading]="busy() === 'delete'"
              (click)="remove.emit()"
            >
              {{ 'editor.notes.actions.delete' | transloco }}
            </button>
          }
          <span class="ms-auto flex flex-wrap items-center gap-2">
            <button z-button zType="ghost" type="button" z-sheet-close>
              {{ 'editor.notes.actions.cancel' | transloco }}
            </button>
            <button
              z-button
              type="submit"
              form="note-form"
              [zDisabled]="busy() !== null || loading()"
              [zLoading]="busy() === 'save'"
            >
              {{ 'editor.notes.actions.save' | transloco }}
            </button>
          </span>
        } @else {
          <button
            z-button
            zType="outline"
            type="button"
            class="ms-auto"
            z-sheet-close
          >
            {{ 'editor.notes.actions.close' | transloco }}
          </button>
        }
      </z-sheet-footer>
    </z-sheet>
  `,
})
export class NoteSheetComponent {
  readonly open = model(false);
  /** The note shown; null for a new one. */
  readonly note = input<NoteItem | null>(null);
  /** The note is being read (opened from the address): placeholders. */
  readonly loading = input(false);
  /** The note shown is being read again ("Load current version" waits). */
  readonly refreshing = input(false);
  /** Why the note could not be read, translated; null when it was. */
  readonly loadError = input<{ kind: ApiErrorKind; message: string } | null>(
    null,
  );
  /** `notes.write`: the fields and the actions; without it the note is shown as text. */
  readonly canWrite = input(false);
  /** What is under way: the save or the delete button waits, and the fields are dimmed. */
  readonly busy = input<'save' | 'delete' | null>(null);
  /** Why the last save failed; null when it did not. */
  readonly failure = input<SaveFailure | null>(null);
  /** The failure in words, for `other` (the page translates it, as every screen does). */
  readonly failureText = input('');

  readonly save = output<NoteDraft>();
  readonly remove = output<void>();
  /** Read the note again: after a conflict, or a failed read. */
  readonly reload = output<void>();

  protected readonly nameOf = injectPersonName();
  protected readonly titleMax = TITLE_MAX;
  protected readonly conflictText = NOTE_ERROR_TEXTS['note-version-conflict'];
  protected readonly tooLongText = NOTE_ERROR_TEXTS['note-too-long'];
  protected readonly dateFormat: Intl.DateTimeFormatOptions = {
    dateStyle: 'medium',
    timeStyle: 'short',
  };

  protected readonly title = signal('');
  protected readonly body = signal('');
  /** A save was tried: the title's problem shows from then on. */
  private readonly submitted = signal(false);

  protected readonly heading = computed(() => {
    if (this.loading() || this.loadError()) return 'editor.notes.sheet.title';
    if (!this.note()) return 'editor.notes.sheet.newTitle';
    return this.canWrite()
      ? 'editor.notes.sheet.editTitle'
      : 'editor.notes.sheet.title';
  });

  protected readonly shownTitleProblem = computed(() =>
    this.submitted() ? titleProblem(this.title()) : null,
  );

  /** The server's limit, while the body is still past it (it refused this length). */
  protected readonly tooLong = computed(() => {
    const f = this.failure();
    if (f?.kind !== 'too-long') return null;
    return this.body().length > f.max ? f.max : null;
  });

  /** Which note at which version the draft started from: a list read again changes neither. */
  private readonly noteKey = computed(() => {
    const note = this.note();
    return note ? `${note.id}@${note.attributes.version}` : '';
  });

  constructor() {
    // Every opening, another note or a newer version of it (read again after a conflict) starts
    // the draft from what the note says.
    effect(() => {
      const open = this.open();
      this.noteKey();
      if (!open) return;
      untracked(() => {
        const note = this.note();
        this.title.set(note?.attributes.title ?? '');
        this.body.set(note?.attributes.body ?? '');
        this.submitted.set(false);
      });
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.submitted.set(true);
    if (titleProblem(this.title()) || this.busy() !== null) return;
    this.save.emit({ title: this.title().trim(), body: this.body() });
  }
}
