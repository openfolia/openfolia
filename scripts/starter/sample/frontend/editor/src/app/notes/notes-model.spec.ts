import { describe, expect, it } from 'vitest';

import { ApiError } from '../api';
import { excerpt, saveFailure, titleProblem } from './notes-model';

const refused = (
  status: number,
  code: string,
  meta?: Record<string, unknown>,
) =>
  new ApiError('invalid', status, code, '', undefined, undefined, [
    { status: String(status), title: '', detail: '', code, meta },
  ]);

describe('the notes model', () => {
  it('shows a body on one line', () => {
    expect(excerpt('  First line\n\n\tsecond   line \n')).toBe(
      'First line second line',
    );
    expect(excerpt('')).toBe('');
  });

  it('needs a title with more than spaces', () => {
    expect(titleProblem('  ')).toBe('editor.notes.fields.titleRequired');
    expect(titleProblem(' Shift handover ')).toBeNull();
  });

  it('tells a conflict, a body too long and a note gone from any other failure', () => {
    expect(
      saveFailure(refused(409, 'note-version-conflict', { version: 4 })),
    ).toEqual({ kind: 'conflict', version: 4 });
    expect(saveFailure(refused(422, 'note-too-long', { max: 20000 }))).toEqual({
      kind: 'too-long',
      max: 20000,
    });
    expect(saveFailure(refused(404, 'not-found'))).toEqual({ kind: 'gone' });
    // Without its limit, a body too long has nothing to say at the field.
    expect(saveFailure(refused(422, 'note-too-long')).kind).toBe('other');
    expect(saveFailure(refused(503, 'database-timeout')).kind).toBe('other');
  });
});
