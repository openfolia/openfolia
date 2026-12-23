import { definePermissions } from '../access/core/permission-registry.js';

/**
 * The notes component's permissions (`src/permissions.ts` registers them). Notes are not content
 * (no language, module type or audience), so a role's scope does not apply to them: both are
 * global.
 */
export const NOTE_PERMISSIONS = definePermissions('notes', [
  {
    key: 'notes.read',
    labelKey: 'editor.admin.permissions.notesRead',
    description: 'Read notes.',
    global: true,
  },
  {
    key: 'notes.write',
    labelKey: 'editor.admin.permissions.notesWrite',
    description: 'Write notes, and edit and delete any note.',
    global: true,
  },
]);
