import { ProjectConfig as CoreProjectConfig } from '@openfolia/content-model';
import { z } from 'zod';
import {
  CONFIG_SECTIONS,
  ProjectConfig,
  StrictProjectConfig,
} from './index.js';

describe('the project configuration', () => {
  it('has the core’s sections, then the registered ones, in the order registered', () => {
    expect(Object.isFrozen(CONFIG_SECTIONS)).toBe(true);
    expect(Object.keys(ProjectConfig.shape)).toEqual([
      ...Object.keys(CoreProjectConfig.shape),
      // Typed, so the spec holds with no section registered (`never[]`).
      ...CONFIG_SECTIONS.map((s: { key: string }) => s.key),
    ]);
    expect(Object.keys(StrictProjectConfig.shape)).toEqual(
      Object.keys(ProjectConfig.shape),
    );
  });

  it('names its schemas for the OpenAPI document and the configuration reference', () => {
    expect(z.globalRegistry.get(ProjectConfig)?.id).toBe('ProjectConfig');
    expect(z.globalRegistry.get(StrictProjectConfig)?.id).toBe(
      'StrictProjectConfig',
    );
  });
});
