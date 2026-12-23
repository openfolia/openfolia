import type { Actor } from '../../access/core/actor.js';
import { REGISTERED_NOTIFICATION_KINDS } from '../../notification-kinds.js';
import type { OutboxEvent } from '../../outbox/core/outbox-feed.js';
import type { EventActor, NotificationSubject } from './notification.js';

/**
 * Who the fan-out reads content as: a service that reads every ref, to
 * work out which people a change concerns. It never answers a request, and
 * nothing it reads goes into a notification but IDs, titles and states.
 * Only a `NotificationRecipientHandler` uses it, to judge who may read what
 * a row names; never pass it while serving a request, where the caller's
 * own actor reads.
 */
export const NOTIFIER: Actor = Object.freeze({
  kind: 'service',
  // Outside the `UserId` format (":"), so no user can have this ID.
  id: 'service:notifications',
  roles: Object.freeze([
    Object.freeze({
      id: 'notifier',
      name: 'Notifications (read-only)',
      permissions: Object.freeze(['content.read', 'content.read.draft']),
      scope: Object.freeze({}),
    }),
  ]),
}) as Actor;

/** People: every active user with a role, read once per pass and shared by the events of a batch. */
export type People = () => Promise<readonly Actor[]>;

/** A recipient and what their notification says. */
export interface Addressed {
  readonly recipient: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** Who hears of an outbox row: what it opens, who caused it, and each recipient's payload. */
export interface Recipients {
  readonly subject: NotificationSubject;
  /** Who caused it: never told of it. */
  readonly cause: EventActor | undefined;
  readonly to: readonly Addressed[];
  /**
   * Whether `person` may read what the notification opens now, as its component's own read route
   * judges it (#1010). The fan-out asks it of every recipient in `to`, as they are among `People`
   * now, and tells only those it allows. A domain error refuses the row; any other error retries
   * it.
   */
  readonly mayRead: (person: Actor) => boolean | Promise<boolean>;
}

/**
 * Who hears of a component's notification kinds: one per group of `src/notification-kinds.ts`,
 * provided by the component that registered the group (its module's providers, through
 * dependency injection), so the fan-out names no kind. `NotificationRecipientHandlers` finds
 * every one as the API starts.
 *
 * What the fan-out holds for every kind, after a handler answers (#1010): only a person is told
 * (an active user with a role, among `People` now), each once, never the person who caused the
 * row, and only when the handler's `mayRead` says they may still read what it opens. A
 * deactivated person, or one whose access changed since the row was written, hears nothing. A
 * handler puts in each payload only what its recipient may read.
 */
export abstract class NotificationRecipientHandler {
  /** The group it says who hears of: its component's, as `defineNotificationKinds` named it. */
  abstract readonly group: string;

  /**
   * Who hears of an outbox row of one of its group's kinds. Undefined: the row's payload is not
   * what its topic writes (or names what is not there), or a kind it has no rule for: the row is
   * passed over and logged. A domain error refuses the row; any other error retries it.
   */
  abstract recipients(
    event: OutboxEvent,
    people: People,
  ): Promise<Recipients | undefined>;
}

/**
 * Every component's handler, one per registered group (`src/notification-kinds.ts`), looked up by
 * a row's topic. Empty until `load`, which `NotificationRecipientHandlersLoader` calls with the
 * app's handlers as it starts: the API does not start when a registered group has no handler, a
 * group has two, or a handler's group registers no kind.
 */
export class NotificationRecipientHandlers {
  private byKind?: ReadonlyMap<string, NotificationRecipientHandler>;

  /** Loaded at once with `handlers` when given (tests). */
  constructor(handlers?: readonly NotificationRecipientHandler[]) {
    if (handlers) this.load(handlers);
  }

  /** Takes the handlers, once. */
  load(handlers: readonly NotificationRecipientHandler[]): void {
    if (this.byKind)
      throw new Error(
        'The notification recipient handlers are loaded already.',
      );
    const groups = new Set(REGISTERED_NOTIFICATION_KINDS.map((k) => k.group));
    const byGroup = new Map<string, NotificationRecipientHandler>();
    for (const handler of new Set(handlers)) {
      // Read once: what it says later changes nothing.
      const { group } = handler;
      if (!groups.has(group))
        throw new Error(
          `A notification recipient handler for ${group}, which registers no notification kind`,
        );
      if (byGroup.has(group))
        throw new Error(`Two notification recipient handlers for ${group}`);
      byGroup.set(group, handler);
    }
    const missing = [...groups].filter((g) => !byGroup.has(g));
    if (missing.length > 0)
      throw new Error(
        `No notification recipient handler for ${missing.join(', ')}: each component that registers notification kinds provides one`,
      );
    this.byKind = new Map(
      REGISTERED_NOTIFICATION_KINDS.map(({ kind, group }) => [
        kind,
        byGroup.get(group)!,
      ]),
    );
  }

  /** The handler of the group that registered the kind `topic`; undefined when none did. */
  ofTopic(topic: string): NotificationRecipientHandler | undefined {
    if (!this.byKind)
      throw new Error(
        'The notification recipient handlers have not been loaded.',
      );
    return this.byKind.get(topic);
  }
}
