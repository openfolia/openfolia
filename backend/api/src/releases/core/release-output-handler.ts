import { REGISTERED_RELEASE_OUTPUTS } from '../../release-outputs.js';
import type { Release } from './release.js';
import type { OutputKind, ReleaseOutput } from './release-output.js';

/**
 * How a kind of release output is built: one per kind of `src/release-outputs.ts`, provided by
 * the component that registered the kind (its module's providers, through dependency
 * injection), so `releases/` builds no output and imports no component that does.
 * `ReleaseOutputHandlers` finds every one as the API starts.
 *
 * What the releases hold for every output, around a handler: which outputs a release has and
 * when each is built (`PlanReleaseOutputsAction`, `ScheduleReleaseOutputsAction`), the job that
 * runs it, its file stored in the blob store under the handler's media type and bound, retries
 * and failures, reuse between releases, and who may download it.
 */
export abstract class ReleaseOutputHandler {
  /** The kind it builds: its component's, as `defineReleaseOutputs` named it. */
  abstract readonly kind: OutputKind;
  /** The media type its file is stored under. */
  abstract readonly contentType: string;
  /** Its file's largest size in bytes: a larger one fails storing. */
  abstract readonly maxBytes: number;

  /**
   * The file of `output` (an output of this kind of `release`), made at the release's tag as
   * the output's audience reads it: its bytes, as they are made. A domain error that is not
   * transient fails the output for good; any other error is retried. `signal` aborts once the
   * attempt is cut off.
   */
  abstract build(
    release: Release,
    output: ReleaseOutput,
    signal?: AbortSignal,
  ): AsyncIterable<Uint8Array>;
}

/**
 * Every component's handler, one per registered kind (`src/release-outputs.ts`), looked up by an
 * output's kind. Empty until `load`, which `ReleaseOutputHandlersLoader` calls with the app's
 * handlers as it starts: the API does not start when a registered kind has no handler, a kind
 * has two, or a handler's kind is registered by nobody.
 */
export class ReleaseOutputHandlers {
  private loaded?: ReadonlyMap<string, ReleaseOutputHandler>;

  /** Loaded at once with `handlers` when given (tests). */
  constructor(handlers?: readonly ReleaseOutputHandler[]) {
    if (handlers) this.load(handlers);
  }

  /** Takes the handlers, once. */
  load(handlers: readonly ReleaseOutputHandler[]): void {
    if (this.loaded)
      throw new Error('The release output handlers are loaded already.');
    const kinds = new Set<string>(
      REGISTERED_RELEASE_OUTPUTS.map((o) => o.kind),
    );
    const byKind = new Map<string, ReleaseOutputHandler>();
    for (const handler of new Set(handlers)) {
      // Read once: what it says later changes nothing.
      const { kind } = handler;
      if (!kinds.has(kind))
        throw new Error(
          `A release output handler for ${kind}, which no component registers`,
        );
      if (byKind.has(kind))
        throw new Error(`Two release output handlers for ${kind}`);
      byKind.set(kind, handler);
    }
    const missing = [...kinds].filter((k) => !byKind.has(k));
    if (missing.length > 0)
      throw new Error(
        `No release output handler for ${missing.join(', ')}: each component that registers a release output provides one`,
      );
    this.loaded = byKind;
  }

  /** The handler that builds outputs of `kind`. */
  of(kind: OutputKind): ReleaseOutputHandler {
    if (!this.loaded)
      throw new Error('The release output handlers have not been loaded.');
    const handler = this.loaded.get(kind);
    // Never, once loaded: every registered kind has its handler.
    if (!handler) throw new Error(`No release output handler for ${kind}`);
    return handler;
  }
}
