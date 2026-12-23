import { KeptBlobs, KeptBlobSources } from './kept-blobs.js';

class Bundles extends KeptBlobs {
  readonly holder = 'import' as const;
  async hashes(): Promise<string[]> {
    return [];
  }
  async keeps(): Promise<boolean> {
    return false;
  }
}

describe('KeptBlobSources', () => {
  it('throws when read before it is loaded', () => {
    expect(() => new KeptBlobSources().all()).toThrow('not been loaded');
  });

  it('takes no source at all, or one per holder, once', () => {
    expect(new KeptBlobSources([]).all()).toEqual([]);
    const bundles = new Bundles();
    const sources = new KeptBlobSources([bundles, bundles]);
    expect(sources.all()).toEqual([bundles]);
    expect(() => sources.load([])).toThrow('loaded already');
  });

  it('refuses two sources for one holder', () => {
    expect(() => new KeptBlobSources([new Bundles(), new Bundles()])).toThrow(
      'Two providers of the blobs import keeps',
    );
  });
});
