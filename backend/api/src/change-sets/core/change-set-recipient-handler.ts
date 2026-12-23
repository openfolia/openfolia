import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { OpenSnapshotAction } from '../../content/core/actions/open-snapshot.action.js';
import {
  NOTIFIER,
  NotificationRecipientHandler,
  type People,
  type Recipients,
} from '../../notifications/core/notification-recipient-handler.js';
import type { OutboxEvent } from '../../outbox/core/outbox-feed.js';
import { CHANGE_SET_NOTIFICATION_KINDS } from '../change-sets.notification-kinds.js';
import type { ChangeSet } from './change-set.js';
import { ChangeSetBranches } from './change-set-branches.js';
import { ChangeSetStore } from './change-set-store.js';
import { readsChangeSet } from './own-work.js';
import { coversChanges, reviewedChanges } from './review-scope.js';

/** The most locked subjects a lock-break notification names (its count says how many). */
export const MAX_NAMED_SUBJECTS = 20;

const Id = z.string().min(1).max(200);
const Who = z.object({ kind: z.enum(['user', 'service']), id: Id });
const Commit = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);

/** The transitions someone is told of. */
const TRANSITIONS: ReadonlySet<string> = new Set([
  'change-set.submit',
  'change-set.return',
  'change-set.approve',
  'change-set.sign-off',
  'change-set.merge',
]);

/** What every `change-set.<transition>` outbox row holds (`recordTransition`). */
const Transition = z.object({
  changeSetId: Id,
  actor: Who,
  to: z.string().max(50).optional(),
  head: Commit.nullable().optional(),
  reason: z.string().max(100).optional(),
});

/** `lock.break` (`BreakLockAction`, `BreakLocksAction`): one row per change set. */
const LockBreak = z.object({
  changeSetId: Id,
  actor: Who,
  holder: Who,
  subjects: z.array(z.string().max(300)).max(1_000),
  count: z.number().int().min(1),
});

/**
 * Who hears of the change sets' notification kinds (`change-sets.notification-kinds.ts`, #252):
 *
 * - `change-set.submit`: the holders of `content.review` whose scope
 *   covers everything the change set changes, at the head submitted, and
 *   who read all of it as a draft (`coversChanges` for both), so nobody
 *   hears of what they may not read. Not its author.
 * - `change-set.return`, `approve`, `sign-off`, `merge`: the change set's
 *   author, when a person.
 * - `lock.break`: the lock's holder, when they wrote its change set.
 *
 * Each only while they may still read the change set (`readsChangeSet`, as
 * `GET /change-sets/{id}` asks; its author always does), and are a person
 * now (#1010). A change set not there: undefined, as a payload not what its
 * topic writes.
 */
@Injectable()
export class ChangeSetRecipientHandler extends NotificationRecipientHandler {
  readonly group = CHANGE_SET_NOTIFICATION_KINDS.group;

  constructor(
    private readonly changeSets: ChangeSetStore,
    private readonly branches: ChangeSetBranches,
    private readonly openSnapshot: OpenSnapshotAction,
  ) {
    super();
  }

  async recipients(
    event: OutboxEvent,
    people: People,
  ): Promise<Recipients | undefined> {
    if (event.topic === 'lock.break') return this.lockBreak(event);
    if (!TRANSITIONS.has(event.topic)) return undefined;
    const parsed = Transition.safeParse(event.payload);
    if (!parsed.success) return undefined;
    const p = parsed.data;
    const changeSet = await this.changeSets.find(p.changeSetId);
    if (!changeSet) return undefined;
    const payload = {
      changeSetId: changeSet.id,
      title: changeSet.title,
      by: p.actor,
      ...(p.to !== undefined && { state: p.to }),
      ...(p.reason !== undefined && { reason: p.reason }),
    };
    const to =
      event.topic === 'change-set.submit'
        ? await this.reviewersOf(changeSet, p.head ?? undefined, people)
        : authorOf(changeSet);
    return {
      subject: { type: 'change-set', id: changeSet.id },
      cause: p.actor,
      to: to.map((recipient) => ({ recipient, payload })),
      mayRead: (person) => readsChangeSet(person, changeSet),
    };
  }

  private async lockBreak(event: OutboxEvent): Promise<Recipients | undefined> {
    const parsed = LockBreak.safeParse(event.payload);
    if (!parsed.success) return undefined;
    const p = parsed.data;
    const changeSet = await this.changeSets.find(p.changeSetId);
    if (!changeSet) return undefined;
    const payload = {
      changeSetId: changeSet.id,
      title: changeSet.title,
      by: p.actor,
      count: p.count,
      subjects: p.subjects.slice(0, MAX_NAMED_SUBJECTS),
    };
    // The holder took the locks for their own change set: they know of
    // every subject named.
    const to =
      p.holder.kind === 'user' &&
      changeSet.author.kind === 'user' &&
      changeSet.author.id === p.holder.id
        ? [p.holder.id]
        : [];
    return {
      subject: { type: 'change-set', id: changeSet.id },
      cause: p.actor,
      to: to.map((recipient) => ({ recipient, payload })),
      mayRead: (person) => readsChangeSet(person, changeSet),
    };
  }

  /**
   * The people who may review all of `changeSet` as submitted at `head`:
   * `content.review` and `content.read.draft` over everything it changes
   * there, from its base commit. Not its author.
   */
  private async reviewersOf(
    changeSet: ChangeSet,
    head: string | undefined,
    people: People,
  ): Promise<string[]> {
    if (head === undefined) return [];
    const [base, at] = await Promise.all([
      this.openSnapshot.handle({ actor: NOTIFIER, ref: changeSet.baseCommit }),
      this.openSnapshot.handle({ actor: NOTIFIER, ref: head }),
    ]);
    if (base.commit !== changeSet.baseCommit || at.commit !== head) {
      throw new Error('A commit opened as another; refusing to fan out.');
    }
    const changes = await reviewedChanges(this.branches, changeSet, base, at);
    return (await people())
      .filter(
        (person) =>
          !(
            changeSet.author.kind === 'user' &&
            changeSet.author.id === person.id
          ) &&
          coversChanges(person, 'content.review', changes) &&
          coversChanges(person, 'content.read.draft', changes),
      )
      .map((person) => person.id);
  }
}

/** The change set's author, when a person. */
function authorOf(changeSet: ChangeSet): string[] {
  return changeSet.author.kind === 'user' ? [changeSet.author.id] : [];
}
