import { composeProjectConfig } from '@openfolia/content-model';
import { ditaConfigSection } from '@openfolia/dita/config';
import { iirdsConfigSection } from '@openfolia/iirds';
import { z } from 'zod';

/**
 * The project configuration (`openfolia.yaml`): the content model's core sections, then each
 * component's own, composed once. This is where the components' sections are registered, as the
 * API's `src/permissions.ts` registers their permissions: a new section goes at the end (the
 * order is the file's, the schema's and the configuration reference's). Whatever reads or writes
 * the file (the API, the editor, the tools, the docs generator) takes it from here.
 */
const composed = composeProjectConfig([iirdsConfigSection, ditaConfigSection]);

/** The sections the components registered, in order. */
export const CONFIG_SECTIONS = composed.sections;

/** The project configuration as `openfolia.yaml` holds it; unknown keys are dropped. */
export const ProjectConfig = composed.ProjectConfig;
export type ProjectConfig = z.infer<typeof ProjectConfig>;

/**
 * `ProjectConfig` refusing unknown keys at every level: for a configuration sent to be stored, so
 * a misspelt key is an error rather than silently dropped. The same output type.
 */
export const StrictProjectConfig = composed.StrictProjectConfig;

/** The configuration file (`openfolia.yaml`) as `ProjectConfig`; unknown keys are dropped. */
export const parseConfig = composed.parseConfig;

/**
 * Prints a configuration as canonical YAML (`printConfig(parseConfig(t))` is `t` for every `t`
 * this prints): the core's sections, then each component's.
 */
export const printConfig = composed.printConfig;

// Stable names, for the OpenAPI document and the configuration reference.
for (const [schema, id] of [
  [ProjectConfig, 'ProjectConfig'],
  [StrictProjectConfig, 'StrictProjectConfig'],
] as const) {
  if (!z.globalRegistry.has(schema)) z.globalRegistry.add(schema, { id });
}
