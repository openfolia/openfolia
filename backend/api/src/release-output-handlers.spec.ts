import { readdirSync, readFileSync } from 'node:fs';
import { DiscoveryService } from '@nestjs/core';
import { createTestApp } from '../tests/test-app.js';
import { ReleaseOutputHandler } from './releases/core/release-output-handler.js';
import { REGISTERED_RELEASE_OUTPUTS } from './release-outputs.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const SRC = new URL('./', import.meta.url);

/** A handler's class, made here without its dependencies. */
type HandlerClass = new (...args: never[]) => ReleaseOutputHandler;

/**
 * Every class in `src/` (specs left out) declared as `extends ReleaseOutputHandler`, with the
 * folder of its file and the kind it says it builds.
 */
async function definedHandlers() {
  const found: { folder: string; handler: HandlerClass; kind: string }[] = [];
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
    (f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'),
  );
  for (const file of files) {
    const text = readFileSync(new URL(file, SRC), 'utf8');
    const names = [
      ...text.matchAll(/class\s+(\w+)\s+extends\s+ReleaseOutputHandler\b/g),
    ].map((m) => m[1]!);
    if (names.length === 0) continue;
    const module = (await import(
      new URL(file.replace(/\.ts$/, '.js'), SRC).href
    )) as Record<string, unknown>;
    for (const name of names) {
      const handler = module[name];
      // A handler the folder check cannot see (not exported) is no handler of the app either.
      if (typeof handler !== 'function')
        throw new Error(`${file}: ${name} is not exported`);
      // Its kind is a field: made without its dependencies, none of which it reads to say it.
      const { kind } = new (handler as HandlerClass)();
      found.push({
        folder: file.split('/')[0]!,
        handler: handler as HandlerClass,
        kind,
      });
    }
  }
  return found;
}

describe('the release output handlers', () => {
  it('are each defined in the folder of the component that registered their kind, one per registered kind', async () => {
    const defined = await definedHandlers();
    const groupOf = new Map<string, string>(
      REGISTERED_RELEASE_OUTPUTS.map((o) => [o.kind, o.group]),
    );
    // So no component builds another's output: the handlers trust the kind a handler names.
    for (const { folder, kind } of defined)
      expect(folder).toBe(groupOf.get(kind));
    expect(defined.map((d) => d.kind).sort()).toEqual(
      REGISTERED_RELEASE_OUTPUTS.map((o) => o.kind).sort(),
    );
  });

  it('are what the app loads: exactly those classes, each once', async () => {
    const defined = await definedHandlers();
    const t = await createTestApp();
    try {
      const loaded = t.app
        .get(DiscoveryService)
        .getProviders()
        .map((w) => w.instance as unknown)
        .filter(
          (i): i is ReleaseOutputHandler => i instanceof ReleaseOutputHandler,
        );
      // A handler made some other way (a subclass of a subclass, a factory) is not one of them.
      const byName = (a: { name: string }, b: { name: string }) =>
        a.name.localeCompare(b.name);
      expect(loaded.map((h) => h.constructor).sort(byName)).toEqual(
        defined.map((d) => d.handler).sort(byName),
      );
    } finally {
      await t.close();
    }
  });
});
