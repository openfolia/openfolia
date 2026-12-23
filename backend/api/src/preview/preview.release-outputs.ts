import { defineReleaseOutputs } from '../releases/core/release-output-registry.js';

/**
 * The preview component's release output (`src/release-outputs.ts` registers it); its handler,
 * `BuildOfflinePackageAction`, builds it.
 */
export const PREVIEW_RELEASE_OUTPUTS = defineReleaseOutputs('preview', [
  {
    kind: 'offline-package',
    description:
      'A ZIP of every manual a language and audience level reads, as HTML and PDF, that opens from the file system (#59).',
  },
]);
