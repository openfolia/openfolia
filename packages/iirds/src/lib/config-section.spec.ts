import { iirdsConfigSection } from './mapping.js';

describe('the iiRDS export’s section of openfolia.yaml', () => {
  it('is the iirds key, frozen', () => {
    expect(iirdsConfigSection.key).toBe('iirds');
    expect(Object.isFrozen(iirdsConfigSection)).toBe(true);
  });
});
