import { defineReleaseOutputs } from '../releases/core/release-output-registry.js';

/**
 * The manuals component's release output (`src/release-outputs.ts` registers it); its handler,
 * `ManualPdfOutputHandler`, builds it.
 */
export const MANUALS_RELEASE_OUTPUTS = defineReleaseOutputs('manuals', [
  {
    kind: 'pdf',
    description: 'A manual in one variant and language, as a PDF (#249).',
  },
]);
