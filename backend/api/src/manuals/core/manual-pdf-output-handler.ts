import { Injectable } from '@nestjs/common';
import { NotFoundError } from '../../base/core/errors.js';
import { OpenSnapshotAction } from '../../content/core/actions/open-snapshot.action.js';
import type { ReleaseFacts } from '../../content/core/readable-content.js';
import type { Release } from '../../releases/core/release.js';
import { RELEASE_READER } from '../../releases/core/release-changes.js';
import {
  MAX_OUTPUT_BYTES,
  outputRenderer,
  type ReleaseOutput,
} from '../../releases/core/release-output.js';
import { ReleaseOutputHandler } from '../../releases/core/release-output-handler.js';
import { RenderManualPdfAction } from './actions/render-manual-pdf.action.js';

/**
 * What a release's PDF prints of its release (#395): its revision as its name (`2.3`) and the
 * day it was published (`YYYY-MM-DD`, UTC), so the same release always prints the same.
 */
export function releaseFacts(
  release: Pick<Release, 'revision' | 'publishedAt'>,
): ReleaseFacts {
  return {
    name: release.revision,
    date: release.publishedAt.toISOString().slice(0, 10),
  };
}

/**
 * A release's PDF of a manual (#249, the `pdf` output): the manual at the release's tag (its
 * commit, never `main`), in the output's variant and language, rendered as a service whose
 * scope is the manual's audience (`outputRenderer`): the same file for every reader who may
 * read the manual, and the same bytes however often it is rendered.
 */
@Injectable()
export class ManualPdfOutputHandler extends ReleaseOutputHandler {
  readonly kind = 'pdf';
  readonly contentType = 'application/pdf';
  readonly maxBytes = MAX_OUTPUT_BYTES;

  constructor(
    private readonly openSnapshot: OpenSnapshotAction,
    private readonly renderPdf: RenderManualPdfAction,
  ) {
    super();
  }

  /** The PDF, made whole, then given as one piece. */
  async *build(
    release: Release,
    output: ReleaseOutput,
  ): AsyncGenerator<Uint8Array> {
    yield await this.render(release, output);
  }

  /** The PDF of `output`, rendered at the release's tag as the manual's audience reads it. */
  private async render(
    release: Release,
    output: ReleaseOutput,
  ): Promise<Uint8Array> {
    const open = async (actor: typeof RELEASE_READER) => {
      const content = await this.openSnapshot.handle({
        actor,
        ref: release.tag,
      });
      if (content.commit !== release.commit) {
        throw new NotFoundError(`The tag of release ${release.id} moved.`);
      }
      return content;
    };
    const all = await open(RELEASE_READER);
    const config = await all.config();
    const actor = outputRenderer(output.audience, config);
    const snapshot = await open(actor);
    // As planned: outputs share a file only where they print the same code.
    const qrCode = output.qrCode ?? undefined;
    const { pdf } = await this.renderPdf.handle({
      actor,
      snapshot,
      id: output.manualId,
      variant: output.variant,
      lang: output.lang,
      ...(qrCode && { qrCode }),
      // What its page design prints of the release (#395): its revision and its date.
      release: releaseFacts(release),
      // Bulk work: after what readers wait for, and kept out of their cache.
      background: true,
    });
    return pdf;
  }
}
