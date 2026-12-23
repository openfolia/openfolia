import { MANUALS_RELEASE_OUTPUTS } from './manuals/manuals.release-outputs.js';
import { PREVIEW_RELEASE_OUTPUTS } from './preview/preview.release-outputs.js';
import { registerReleaseOutputs } from './releases/core/release-output-registry.js';

/**
 * Every kind of release output there is: each component's own (`<component>.release-outputs.ts`),
 * registered here once as the API starts, the way `app.module.ts` lists the components. Each is
 * built by its component's `ReleaseOutputHandler`; `releases/` builds none and names none of
 * the components.
 *
 * The order is the one the API's enum and the OpenAPI document list the kinds in: a new kind
 * goes at the end. A kind registered twice stops the API from starting.
 */
export const REGISTERED_RELEASE_OUTPUTS = registerReleaseOutputs([
  MANUALS_RELEASE_OUTPUTS,
  PREVIEW_RELEASE_OUTPUTS,
]);
