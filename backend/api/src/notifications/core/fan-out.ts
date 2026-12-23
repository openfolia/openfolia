import { Injectable } from '@nestjs/common';
import { type Actor, UserId } from '../../access/core/actor.js';
import { UserDirectory } from '../../access/core/user-directory.js';
import type { OutboxEvent } from '../../outbox/core/outbox-feed.js';
import type { NewNotification, NotificationKind } from './notification.js';
import {
  NotificationRecipientHandlers,
  type People,
} from './notification-recipient-handler.js';

export type { People } from './notification-recipient-handler.js';

/** The most people one fan-out looks through (the user directory, by ID). */
export const MAX_PEOPLE = 10_000;
const PEOPLE_PAGE = 200;

/** Each pass's people by ID, made once per read of the directory, not per row. */
const BY_ID = new WeakMap<readonly Actor[], ReadonlyMap<string, Actor>>();
function byId(people: readonly Actor[]): ReadonlyMap<string, Actor> {
  let map = BY_ID.get(people);
  if (!map) BY_ID.set(people, (map = new Map(people.map((p) => [p.id, p]))));
  return map;
}

/**
 * The fan-out (#252, defaults from #242): who hears of an outbox row. The
 * component that registered the row's kind says who
 * (`NotificationRecipientHandler`, one per component, #985); the fan-out
 * holds what every kind shares: never the actor who caused the event, only
 * people (active users with a role, as `people` reads them now), never a
 * service, each once, and only those who may still read what it opens
 * (`Recipients.mayRead`, #1010). A row whose payload is not what its topic
 * writes notifies nobody (`undefined`: the caller logs it); a topic no
 * component registered notifies nobody.
 */
@Injectable()
export class FanOut {
  constructor(
    private readonly users: UserDirectory,
    private readonly handlers: NotificationRecipientHandlers,
  ) {}

  /** A `People` reading the user directory once, at its first call. */
  people(): People {
    let read: Promise<readonly Actor[]> | undefined;
    return () => {
      read ??= this.readPeople().catch((error: unknown) => {
        read = undefined;
        throw error;
      });
      return read;
    };
  }

  /**
   * The notifications `event` makes; undefined when its payload is not
   * what its topic writes.
   */
  async of(
    event: OutboxEvent,
    people: People,
  ): Promise<NewNotification[] | undefined> {
    const kind = event.topic as NotificationKind;
    const handler = this.handlers.ofTopic(event.topic);
    if (!handler) return [];
    const made = await handler.recipients(event, people);
    if (made === undefined) return undefined;
    if (made.to.length === 0) return [];
    const now = byId(await people());
    const seen = new Set<string>();
    const out: NewNotification[] = [];
    for (const { recipient, payload } of made.to) {
      // Only a user's ID (what the table checks too): a row naming
      // anything else must not hold up the batch it is in.
      if (seen.has(recipient) || !UserId.safeParse(recipient).success) continue;
      if (made.cause?.kind === 'user' && made.cause.id === recipient) continue;
      seen.add(recipient);
      // A person now (deactivated, or without a role: nobody), who may still read it.
      const person = now.get(recipient);
      if (!person || !(await made.mayRead(person))) continue;
      out.push({
        outboxId: event.position.id,
        recipient,
        kind,
        subject: made.subject,
        payload,
        createdAt: event.createdAt,
      });
    }
    return out;
  }

  /** Every active user with a role, as actors, by ID: at most `MAX_PEOPLE`. */
  private async readPeople(): Promise<readonly Actor[]> {
    const found: Actor[] = [];
    for (let number = 1; found.length < MAX_PEOPLE; number++) {
      const page = await this.users.listUsers(
        { number, size: PEOPLE_PAGE },
        // A deactivated user acts as nobody, and hears of nothing.
        { active: true },
      );
      for (const user of page.items) {
        if (user.roleIds.length === 0 || found.length >= MAX_PEOPLE) continue;
        const actor = await this.users.findActor(user.id);
        if (actor?.kind === 'user') found.push(actor);
      }
      if (number * PEOPLE_PAGE >= page.total || page.items.length === 0) break;
    }
    return found;
  }
}
