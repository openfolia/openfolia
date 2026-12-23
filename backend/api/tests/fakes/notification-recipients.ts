import { AccessRecipientHandler } from '../../src/access/core/access-recipient-handler.js';
import { BackupRecipientHandler } from '../../src/backups/core/backup-recipient-handler.js';
import { ChangeSetBranches } from '../../src/change-sets/core/change-set-branches.js';
import { ChangeSetRecipientHandler } from '../../src/change-sets/core/change-set-recipient-handler.js';
import { ChangeSetStore } from '../../src/change-sets/core/change-set-store.js';
import { OpenSnapshotAction } from '../../src/content/core/actions/open-snapshot.action.js';
import { NotificationRecipientHandlers } from '../../src/notifications/core/notification-recipient-handler.js';
import { ReleaseRecipientHandler } from '../../src/releases/core/release-recipient-handler.js';
import { TranslationRecipientHandler } from '../../src/translations/core/translation-recipient-handler.js';

/** Every component's recipient handler, loaded, as the app makes them (#985). */
export function recipientHandlers(
  changeSets: ChangeSetStore,
  branches: ChangeSetBranches,
  open: OpenSnapshotAction,
): NotificationRecipientHandlers {
  return new NotificationRecipientHandlers([
    new ChangeSetRecipientHandler(changeSets, branches, open),
    new TranslationRecipientHandler(),
    new ReleaseRecipientHandler(open),
    new BackupRecipientHandler(),
    new AccessRecipientHandler(),
  ]);
}
