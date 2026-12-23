import { defineNotificationKinds } from '../notifications/core/notification-kind-registry.js';

/**
 * The notes component's notification kinds (`src/notification-kinds.ts` registers them).
 * `note.changed`: someone else edited or deleted your note. Shown with the review kinds, the
 * section about other people acting on your work; in the bell by default.
 */
export const NOTE_NOTIFICATION_KINDS = defineNotificationKinds('notes', [
  { kind: 'note.changed', section: 'review', defaultChoice: 'app' },
]);
