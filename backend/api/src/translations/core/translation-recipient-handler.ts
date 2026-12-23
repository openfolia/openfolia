import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { allows, ANYWHERE } from '../../access/core/allows.js';
import {
  NotificationRecipientHandler,
  type Recipients,
} from '../../notifications/core/notification-recipient-handler.js';
import type { OutboxEvent } from '../../outbox/core/outbox-feed.js';
import { TRANSLATION_NOTIFICATION_KINDS } from '../translations.notification-kinds.js';

const Id = z.string().min(1).max(200);
const Who = z.object({ kind: z.enum(['user', 'service']), id: Id });

/**
 * `translation.imported`, `translation.import-failed` (#51): the import,
 * who started it, and the change set it committed into when it did. A
 * background import names its job as `actor`, so its importer hears of it.
 */
const Import = z.object({
  importId: Id,
  importer: Who,
  actor: Who,
  changeSetId: Id.optional(),
});

/**
 * Who hears of the translations' notification kinds (`translations.notification-kinds.ts`):
 * `translation.imported` and `translation.import-failed`, the importer named in the row, when a
 * person who may still read their import (`translation.manage`, as `GET /translations/imports/{id}`
 * asks; it is their own upload, #1010).
 */
@Injectable()
export class TranslationRecipientHandler extends NotificationRecipientHandler {
  readonly group = TRANSLATION_NOTIFICATION_KINDS.group;

  async recipients(event: OutboxEvent): Promise<Recipients | undefined> {
    if (
      event.topic !== 'translation.imported' &&
      event.topic !== 'translation.import-failed'
    )
      return undefined;
    const parsed = Import.safeParse(event.payload);
    if (!parsed.success) return undefined;
    const p = parsed.data;
    const payload = {
      importId: p.importId,
      ...(p.changeSetId !== undefined && { changeSetId: p.changeSetId }),
    };
    return {
      subject: { type: 'import', id: p.importId },
      cause: p.actor,
      to:
        p.importer.kind === 'user'
          ? [{ recipient: p.importer.id, payload }]
          : [],
      mayRead: (person) => allows(person, 'translation.manage', ANYWHERE),
    };
  }
}
