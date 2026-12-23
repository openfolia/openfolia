import { AUDIT_ACTIONS } from '../audit/core/audit-actions.js';
import { REGISTERED_AUDIT_ACTIONS } from '../audit-actions.js';

describe('the content import’s registered audit actions', () => {
  it('are these, and the audit log’s catalogue holds them', () => {
    expect(
      REGISTERED_AUDIT_ACTIONS.filter(({ group }) => group === 'imports').map(
        ({ action }) => action,
      ),
    ).toEqual(['import.apply']);
    expect(AUDIT_ACTIONS).toContain('import.apply');
  });
});
