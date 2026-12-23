import { AUDIT_ACTIONS } from '../audit/core/audit-actions.js';
import { REGISTERED_AUDIT_ACTIONS } from '../audit-actions.js';

describe('the notes’ registered audit actions', () => {
  it('are these, and the audit log’s catalogue holds them', () => {
    expect(
      REGISTERED_AUDIT_ACTIONS.filter(({ group }) => group === 'notes').map(
        ({ action }) => action,
      ),
    ).toEqual(['note.create', 'note.delete', 'note.edit']);
    for (const action of ['note.create', 'note.delete', 'note.edit'])
      expect(AUDIT_ACTIONS).toContain(action);
  });
});
