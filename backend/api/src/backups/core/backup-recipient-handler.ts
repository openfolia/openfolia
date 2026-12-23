import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Actor } from '../../access/core/actor.js';
import { allows, ANYWHERE } from '../../access/core/allows.js';
import {
  NotificationRecipientHandler,
  type People,
  type Recipients,
} from '../../notifications/core/notification-recipient-handler.js';
import type { OutboxEvent } from '../../outbox/core/outbox-feed.js';
import { BACKUP_NOTIFICATION_KINDS } from '../backups.notification-kinds.js';

const Id = z.string().min(1).max(200);

/** `backup.failed` (#529): the run that failed and why (a stable code). */
const BackupFailed = z.object({
  runId: Id,
  error: z.string().max(100),
});

/** `backup.overdue` (#529): the last good run, if any, and the limit passed. */
const BackupOverdue = z.object({
  lastGoodRunId: Id.nullable(),
  lastGoodAt: z.iso.datetime({ offset: true }).nullable(),
  warnAfterHours: z.number().int().min(1),
});

/**
 * Who hears of the backups' notification kinds (`backups.notification-kinds.ts`, #529):
 * `backup.failed` and `backup.overdue`, the holders of `admin.backups`, once per incident (the
 * backup process keys the row).
 */
@Injectable()
export class BackupRecipientHandler extends NotificationRecipientHandler {
  readonly group = BACKUP_NOTIFICATION_KINDS.group;

  async recipients(
    event: OutboxEvent,
    people: People,
  ): Promise<Recipients | undefined> {
    let id: string;
    let payload: Readonly<Record<string, unknown>>;
    switch (event.topic) {
      case 'backup.failed': {
        const parsed = BackupFailed.safeParse(event.payload);
        if (!parsed.success) return undefined;
        id = parsed.data.runId;
        payload = { error: parsed.data.error };
        break;
      }
      case 'backup.overdue': {
        const parsed = BackupOverdue.safeParse(event.payload);
        if (!parsed.success) return undefined;
        id = 'instance';
        payload = {
          lastGoodAt: parsed.data.lastGoodAt,
          warnAfterHours: parsed.data.warnAfterHours,
        };
        break;
      }
      default:
        return undefined;
    }
    // The backups routes' permission (`MANAGE_BACKUPS`).
    const mayRead = (person: Actor) =>
      allows(person, 'admin.backups', ANYWHERE);
    return {
      subject: { type: 'backup', id },
      cause: undefined,
      to: (await people())
        .filter(mayRead)
        .map((a) => ({ recipient: a.id, payload })),
      mayRead,
    };
  }
}
