import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  signal,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideChevronDown,
  lucideCircleCheck,
  lucideListX,
} from '@ng-icons/lucide';

import { ZardBadgeComponent } from '@openfolia/ui/badge';
import type { ZardBadgeTypeVariants } from '@openfolia/ui/badge';
import { CollapseComponent } from '@openfolia/ui/collapse';

import {
  DROPPED_CODES,
  droppedNotes,
  type DroppedKind,
  type ImportReport,
} from './import-model';

const BADGE: Record<DroppedKind, ZardBadgeTypeVariants> = {
  kept: 'info',
  dropped: 'warning',
  changed: 'secondary',
};

/**
 * What a Word import did not keep as it was (#1011): the converter's report as a list, each
 * note with what it is about in a word (its badge: kept as text, left out, changed to fit),
 * how often it happened and the module it is in. The list scrolls in its own frame; it is
 * never paginated, the converter caps it. With nothing in it, it says so.
 */
@Component({
  selector: 'of-import-dropped',
  imports: [TranslocoPipe, NgIcon, ZardBadgeComponent, CollapseComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  viewProviders: [
    provideIcons({ lucideChevronDown, lucideCircleCheck, lucideListX }),
  ],
  host: { class: 'block min-w-0' },
  template: `
    @if (notes().length === 0) {
      <p
        class="border-border text-muted-foreground m-0 flex min-w-0 items-start gap-2 rounded-lg border px-4 py-3 text-sm"
        data-slot="dropped-none"
      >
        <ng-icon
          name="lucideCircleCheck"
          class="text-success mt-0.5 size-4 shrink-0"
          aria-hidden="true"
        />
        <span class="min-w-0 break-words">{{
          'editor.admin.import.dropped.none' | transloco
        }}</span>
      </p>
    } @else {
      <section
        class="border-border flex min-w-0 flex-col rounded-lg border"
        data-slot="dropped"
        aria-labelledby="import-dropped-title"
      >
        <button
          type="button"
          class="hover:bg-muted/50 focus-visible:ring-ring/50 flex min-w-0 items-start gap-3 rounded-lg px-4 py-3 text-start transition-colors duration-150 outline-none focus-visible:ring-2 motion-reduce:transition-none"
          [attr.aria-expanded]="open()"
          aria-controls="import-dropped-list"
          (click)="open.set(!open())"
        >
          <ng-icon
            name="lucideListX"
            class="text-warning mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          <span class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span
              id="import-dropped-title"
              class="text-sm font-medium break-words"
              >{{
                'editor.admin.import.dropped.title'
                  | transloco: { count: total() }
              }}</span
            >
            <span class="text-muted-foreground text-sm break-words">{{
              'editor.admin.import.dropped.hint' | transloco
            }}</span>
          </span>
          <ng-icon
            name="lucideChevronDown"
            class="text-muted-foreground mt-0.5 size-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none"
            [class.rotate-180]="open()"
            aria-hidden="true"
          />
        </button>
        <of-collapse [open]="open()">
          <ul
            id="import-dropped-list"
            class="border-border divide-border m-0 max-h-[min(20rem,50dvh)] list-none divide-y overflow-y-auto overscroll-contain border-t p-0 text-sm"
            tabindex="0"
            [attr.aria-label]="'editor.admin.import.dropped.label' | transloco"
          >
            @for (note of notes(); track $index) {
              <li
                class="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2.5"
                data-slot="dropped-note"
              >
                @let code = codeOf(note.code);
                @if (note.code) {
                  <span z-badge [zType]="code.badge" data-slot="dropped-kind">{{
                    code.key ? (code.key | transloco) : note.code
                  }}</span>
                }
                <span
                  class="min-w-0 flex-1 basis-48 break-words [overflow-wrap:anywhere]"
                  >{{ note.text }}</span
                >
                @if (note.count > 1) {
                  <span
                    class="text-muted-foreground shrink-0 text-xs tabular-nums"
                    data-slot="dropped-count"
                    >{{
                      'editor.admin.import.dropped.times'
                        | transloco: { count: note.count }
                    }}</span
                  >
                }
                @if (note.module) {
                  <code
                    class="text-muted-foreground basis-full font-mono text-xs break-all"
                    data-slot="dropped-module"
                    >{{ note.module }}</code
                  >
                }
              </li>
            }
          </ul>
        </of-collapse>
      </section>
    }
  `,
})
export class ImportDroppedComponent {
  readonly report = input.required<ImportReport>();

  protected readonly open = signal(true);
  protected readonly notes = computed(() => droppedNotes(this.report()));
  /** Every time something was not kept as it was, counted notes as often as they say. */
  protected readonly total = computed(() =>
    this.notes().reduce((sum, n) => sum + n.count, 0),
  );

  protected codeOf(code: string | null): {
    key: string | null;
    badge: ZardBadgeTypeVariants;
  } {
    const known =
      code !== null && Object.hasOwn(DROPPED_CODES, code)
        ? DROPPED_CODES[code]
        : undefined;
    return known
      ? { key: known.key, badge: BADGE[known.kind] }
      : { key: null, badge: 'outline' };
  }
}
