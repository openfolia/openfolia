import { ProjectConfig } from '@openfolia/content-model';

/** A target's configuration for the tests: English, one module type. */
export const testConfig = ProjectConfig.parse({
  languages: { source: 'en', targets: [] },
  moduleTypes: [{ id: 'concept', label: 'Concept' }],
  audiences: [{ id: 'public', label: 'Public' }],
});
