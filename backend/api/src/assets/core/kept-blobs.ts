import type { Transaction } from '../../base/core/unit-of-work.js';
import type { BlobHolder } from './held-blobs.js';

/**
 * Port: the blobs one component keeps in the store for a while, for its own use: the imports'
 * uploaded bundles (#256), each for as long as its import is kept. Provided by that component
 * (its module's providers, through dependency injection), so neither the assets nor the storage
 * usage reads its tables (#979). Such a blob is held (`HeldBlobs`, by `holder`) and is no media
 * (`StorageUsage.apartFromMedia` answers `bundle`, `MediaMeter` leaves it out).
 */
export abstract class KeptBlobs {
  /** Who keeps them, as `HeldBlobs` names it (the branding's images are `HeldBlobs`' own). */
  abstract readonly holder: Exclude<BlobHolder, 'branding'>;

  /** The hashes kept now, each once. */
  abstract hashes(): Promise<string[]>;

  /**
   * Whether `sha256` is kept, read inside `tx` (under the hash's lock when the caller holds it,
   * `HeldBlobs.holds`).
   */
  abstract keeps(tx: Transaction, sha256: string): Promise<boolean>;
}

/**
 * Every component's `KeptBlobs`, loaded as the API starts (`KeptBlobsLoader`). None at all is
 * valid (an API without the documentation components: nothing is kept this way); read before it
 * is loaded, it throws rather than answer "nothing is kept", which would let a kept blob be
 * deleted as unused.
 */
export class KeptBlobSources {
  private loaded?: readonly KeptBlobs[];

  /** Loaded at once with `sources` when given (tests). */
  constructor(sources?: readonly KeptBlobs[]) {
    if (sources) this.load(sources);
  }

  /** Takes the sources, once; two for one holder stop the start. */
  load(sources: readonly KeptBlobs[]): void {
    if (this.loaded) throw new Error('The kept blobs are loaded already.');
    const holders = new Set<string>();
    const unique = [...new Set(sources)];
    for (const { holder } of unique) {
      if (holders.has(holder))
        throw new Error(`Two providers of the blobs ${holder} keeps`);
      holders.add(holder);
    }
    this.loaded = unique;
  }

  /** Every source, in the order they were loaded. */
  all(): readonly KeptBlobs[] {
    if (!this.loaded) throw new Error('The kept blobs have not been loaded.');
    return this.loaded;
  }
}
