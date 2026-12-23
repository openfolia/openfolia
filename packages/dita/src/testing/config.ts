import { composeProjectConfig } from '@openfolia/content-model';
import { ditaConfigSection } from '../lib/mapping.js';

/**
 * `openfolia.yaml` read and printed with this package's section, for its tests: the composition
 * point (`@openfolia/project-config`) depends on this package, so it is not imported here.
 */
export const { parseConfig, printConfig } = composeProjectConfig([
  ditaConfigSection,
]);
