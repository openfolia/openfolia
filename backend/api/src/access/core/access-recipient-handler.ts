import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  NotificationRecipientHandler,
  type People,
  type Recipients,
} from '../../notifications/core/notification-recipient-handler.js';
import type { OutboxEvent } from '../../outbox/core/outbox-feed.js';
import { ACCESS_NOTIFICATION_KINDS } from '../access.notification-kinds.js';

const Id = z.string().min(1).max(200);

/** `sign-in.break-glass` (#378): whose account was signed in to with its password. */
const BreakGlassUsed = z.object({ userId: Id, admins: z.array(Id) });

/**
 * Who hears of the access component's notification kind (`access.notification-kinds.ts`):
 * `sign-in.break-glass` (#378), who held `admin.roles` when it was used (named in the row) and
 * are people now, the account's own person too: whoever used it, they should hear of it. Nobody
 * can turn it off. What it opens is the alert itself: each administrator named reads it while a
 * person, whatever their roles grant now (#378's rule, kept by #1010); a deactivated one hears
 * nothing.
 */
@Injectable()
export class AccessRecipientHandler extends NotificationRecipientHandler {
  readonly group = ACCESS_NOTIFICATION_KINDS.group;

  async recipients(
    event: OutboxEvent,
    people: People,
  ): Promise<Recipients | undefined> {
    if (event.topic !== 'sign-in.break-glass') return undefined;
    const parsed = BreakGlassUsed.safeParse(event.payload);
    if (!parsed.success) return undefined;
    const { userId, admins } = parsed.data;
    const payload = { by: { kind: 'user', id: userId } };
    const to = (await people()).filter((a) => admins.includes(a.id));
    return {
      subject: { type: 'user', id: userId },
      cause: undefined,
      to: to.map((a) => ({ recipient: a.id, payload })),
      mayRead: () => true,
    };
  }
}
