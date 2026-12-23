import { describe, it } from 'vitest';
import {
  expectSandboxRefusal,
  type ActionClass,
} from '../../../../tests/fakes/sandbox-refusal.js';
import { ApplyImportAction } from './apply-import.action.js';
import { CreateImportAction } from './create-import.action.js';

describe('a public sandbox refuses imports (#826)', () => {
  it.each([
    [CreateImportAction.name, CreateImportAction],
    [ApplyImportAction.name, ApplyImportAction],
  ] as const)(
    '%s: 403 sandbox-not-allowed before touching anything',
    async (_name, Action) => {
      await expectSandboxRefusal(Action as unknown as ActionClass, 'imports');
    },
  );
});
