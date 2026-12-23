import { fork } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ProjectConfig } from '@openfolia/content-model';
import {
  bundleFiles,
  convertDocx,
  DocumentTooLargeError,
  type DocxSource,
} from './convert.js';
import { type DocxRefusalReason, DocxRefusedError } from './read.js';

/** Bounds of a conversion in its own process (`convertDocxIsolated`). */
export interface IsolationLimits {
  /** The child's JavaScript heap (old space), in MiB: past it, the child dies, not the server. The input's bytes come on top. */
  readonly maxMemoryMb: number;
  /** The longest a conversion may take, in milliseconds: then the child is killed. */
  readonly timeoutMs: number;
  /** The largest `import.json` the child may answer with, in bytes: past it, a `ConversionLimitError` `size`. */
  readonly maxDocumentBytes?: number;
}

/** A conversion stopped by its process's bounds: the file is too large (or too costly) to convert. */
export class ConversionLimitError extends Error {
  override readonly name = 'ConversionLimitError';

  constructor(
    readonly reason: 'memory' | 'timeout' | 'size',
    message: string,
  ) {
    super(message);
  }
}

const CHILD_ARG = 'openfolia-docx-convert';
const SELF = fileURLToPath(import.meta.url);
/** Started from the TypeScript sources (tests), the child needs them made runnable. */
const FROM_SOURCE = SELF.endsWith('.ts');
const SOURCE_FLAGS = [
  '--experimental-transform-types',
  '--conditions=@openfolia/source',
  '--import',
  new URL('../../source-hooks.mjs', import.meta.url).href,
];

type Request = {
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly config: ProjectConfig;
  readonly source: DocxSource;
  readonly maxDocumentBytes?: number;
};
type Response =
  | { readonly ok: true; readonly files: Map<string, Uint8Array> }
  | {
      readonly ok: false;
      /** `refused`: no Word document it can read (`reason`); `size`: past what it may answer with; `bug`: anything else. */
      readonly kind: 'refused' | 'size' | 'bug';
      readonly reason?: DocxRefusalReason;
      readonly message: string;
    };

/**
 * `bundleFiles(convertDocx(files, config, source))` in a child process of
 * its own: whatever a file makes the parser cost, the server's event loop
 * and heap stay free. The child's heap is capped (`maxMemoryMb`) and it is
 * killed after `timeoutMs`; either is a `ConversionLimitError`. A file it
 * cannot read is a `DocxRefusedError`, as `convertDocx` throws it. Nothing
 * but the archive's entries, the configuration and the file's name go in,
 * the bundle's files come out (V8 serialisation over IPC); the child reads
 * no file and opens no connection of its own.
 */
export function convertDocxIsolated(
  files: ReadonlyMap<string, Uint8Array>,
  config: ProjectConfig,
  source: DocxSource,
  limits: IsolationLimits,
): Promise<Map<string, Uint8Array>> {
  return new Promise((resolve, reject) => {
    const child = fork(SELF, [CHILD_ARG], {
      execArgv: [
        ...(FROM_SOURCE ? SOURCE_FLAGS : []),
        `--max-old-space-size=${limits.maxMemoryMb}`,
        '--no-warnings',
      ],
      env: { NODE_ENV: process.env.NODE_ENV ?? 'production' },
      serialization: 'advanced',
      // What it has to say comes as a message; a crash's trace is no author's to see.
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let settled = false;
    const settle = (run: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.exitCode === null) child.kill('SIGKILL');
      run();
    };
    const timer = setTimeout(
      () =>
        settle(() =>
          reject(
            new ConversionLimitError(
              'timeout',
              `The conversion took longer than ${limits.timeoutMs} ms.`,
            ),
          ),
        ),
      limits.timeoutMs,
    );
    child.on('message', (message: Response) =>
      settle(() => {
        if (message.ok) resolve(message.files);
        else if (message.kind === 'refused' && message.reason) {
          reject(new DocxRefusedError(message.reason, message.message));
        } else if (message.kind === 'size') {
          reject(new ConversionLimitError('size', message.message));
        } else reject(new Error(`Word conversion failed: ${message.message}`));
      }),
    );
    child.on('error', (error) => settle(() => reject(error)));
    // `close`, not `exit`: it comes after the IPC channel is drained, so an answer sent is an answer read.
    child.on('close', (code, signal) =>
      settle(() =>
        reject(
          // V8 out of memory aborts (SIGABRT, 134); anything else ending it unanswered is a bug.
          signal === 'SIGABRT' || code === 134
            ? new ConversionLimitError(
                'memory',
                `The conversion went past its ${limits.maxMemoryMb} MiB.`,
              )
            : new Error(
                `The Word conversion process ended (${signal ?? `code ${code}`}) without an answer.`,
              ),
        ),
      ),
    );
    try {
      const request: Request = {
        files,
        config,
        source,
        ...(limits.maxDocumentBytes !== undefined && {
          maxDocumentBytes: limits.maxDocumentBytes,
        }),
      };
      child.send(request, (error) => {
        if (error) settle(() => reject(error));
      });
    } catch (error) {
      settle(() => reject(error as Error));
    }
  });
}

/** Whether Node runs this very file (as the child), not a file importing it. */
function isEntry(): boolean {
  const main = process.argv[1];
  if (main === undefined) return false;
  try {
    return realpathSync(main) === realpathSync(SELF);
  } catch {
    return false;
  }
}

if (process.argv[2] === CHILD_ARG && isEntry() && process.send) {
  process.once('message', (request: Request) => {
    void (async () => {
      let response: Response;
      try {
        const conversion = await convertDocx(
          request.files,
          request.config,
          request.source,
        );
        response = {
          ok: true,
          files: bundleFiles(conversion, {
            ...(request.maxDocumentBytes !== undefined && {
              maxDocumentBytes: request.maxDocumentBytes,
            }),
          }),
        };
      } catch (error) {
        const e = error as Error;
        response =
          e instanceof DocxRefusedError
            ? {
                ok: false,
                kind: 'refused',
                reason: e.reason,
                message: e.message,
              }
            : {
                ok: false,
                // What a string or an array past its length throws: the file is too large.
                kind:
                  e instanceof DocumentTooLargeError ||
                  (e instanceof RangeError &&
                    /^Invalid (string|array|typed array) length/.test(
                      e.message,
                    ))
                    ? 'size'
                    : 'bug',
                message: e.message,
              };
      }
      // Disconnecting once it is sent ends the child; an answer it cannot send ends it with a code.
      try {
        process.send?.(response, (error: Error | null) => {
          if (error) process.exit(1);
          process.disconnect?.();
        });
      } catch {
        process.exit(1);
      }
    })();
  });
}
