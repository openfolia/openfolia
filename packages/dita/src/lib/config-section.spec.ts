import { ditaConfigSection } from './mapping.js';

describe('the DITA import’s section of openfolia.yaml', () => {
  it('is the dita key, frozen', () => {
    expect(ditaConfigSection.key).toBe('dita');
    expect(Object.isFrozen(ditaConfigSection)).toBe(true);
  });
});
