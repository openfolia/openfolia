import { defineAuditActions } from '../audit/core/audit-action-registry.js';

/**
 * The notes component's audit actions (`src/audit-actions.ts` registers them). Their events name
 * the note by ID and never hold its title or text, which may hold personal data.
 */
export const NOTE_AUDIT_ACTIONS = defineAuditActions('notes', [
  'note.create',
  'note.delete',
  'note.edit',
]);
