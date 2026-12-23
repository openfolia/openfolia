import { expect } from 'vitest';
import { PERMISSIONS } from '../../src/access/core/permissions.js';
import {
  Sandbox,
  SandboxNotAllowedError,
  type SandboxRefusal,
} from '../../src/sandbox/core/sandbox.js';
import { actorWith } from './actors.js';

/** Holds every permission: a refusal is the sandbox's, never a missing permission. */
export const EVERYTHING = actorWith([...PERMISSIONS]);

export const SANDBOX = Sandbox.on({
  limits: {
    moduleBytes: 1_000,
    commentLength: 100,
    changeSets: 5,
    modules: 5,
    manuals: 5,
    releasesPerHour: 5,
    renderJobs: 1,
    writeBytes: 1_000_000,
  },
  lifetime: { idleMinutes: 30, maxMinutes: 90 },
});

/**
 * A dependency that must not be used: any member read (a store, an outbox, a sender, the unit
 * of work) is recorded, so a refusal is proved to come before anything is read, written or sent.
 */
export function tripwire(touched: string[], name: string): unknown {
  return new Proxy(
    {},
    {
      get(_target, member) {
        // A promise check (`await dep`) is no use of it.
        if (member === 'then') return undefined;
        touched.push(`${name}.${String(member)}`);
        throw new Error(`${name}.${String(member)} was used`);
      },
    },
  );
}

export type ActionClass = new (...deps: never[]) => {
  handle(input: never): Promise<unknown>;
};

/** The action with a tripwire for each dependency (every parameter but the sandbox, its last). */
export function build(Action: ActionClass, touched: string[]) {
  // `length` counts the parameters before the first with a default: the sandbox's.
  const deps = Array.from({ length: Action.length }, (_, i) =>
    tripwire(touched, `${Action.name}#${i}`),
  );
  return new Action(...(deps as never[]), SANDBOX as never);
}

/** Asserts the action refuses in a public sandbox with a 403 before touching anything. */
export async function expectSandboxRefusal(
  Action: ActionClass,
  what: SandboxRefusal,
  input?: object,
): Promise<void> {
  const touched: string[] = [];
  const action = build(Action, touched);
  const error = await action
    .handle({ actor: EVERYTHING, ...input } as never)
    .then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
  expect(error).toBeInstanceOf(SandboxNotAllowedError);
  expect(error).toMatchObject({
    code: 'sandbox-not-allowed',
    meta: { refused: what },
  });
  expect(touched).toEqual([]);
}
