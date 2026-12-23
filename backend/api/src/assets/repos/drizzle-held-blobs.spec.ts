import {
  createTestDatabase,
  type PgliteDatabase,
} from '../../../tests/database.js';
import type { Transaction } from '../../base/core/unit-of-work.js';
import { brandingImages } from '../../branding/repos/branding.tables.js';
import { DrizzleUnitOfWork } from '../../database/drizzle-unit-of-work.js';
import { KeptBlobs, KeptBlobSources } from '../core/kept-blobs.js';
import { DrizzleHeldBlobs } from './drizzle-held-blobs.js';

const BUNDLE = 'a'.repeat(64);
const IMAGE = 'b'.repeat(64);
const BOTH = 'c'.repeat(64);
const NEITHER = 'd'.repeat(64);

/** The imports' bundles as their component provides them (`tests/import-held-blobs.e2e.spec.ts` reads its table). */
class Bundles extends KeptBlobs {
  readonly holder = 'import' as const;
  readonly kept = new Set([BUNDLE, BOTH]);
  async hashes(): Promise<string[]> {
    return [...this.kept];
  }
  async keeps(_tx: Transaction, sha256: string): Promise<boolean> {
    return this.kept.has(sha256);
  }
}

describe('DrizzleHeldBlobs', () => {
  let database: PgliteDatabase;
  let held: DrizzleHeldBlobs;
  let unit: DrizzleUnitOfWork;

  beforeEach(async () => {
    database = await createTestDatabase();
    held = new DrizzleHeldBlobs(database, new KeptBlobSources([new Bundles()]));
    unit = new DrizzleUnitOfWork(database);
    const now = new Date();
    const anImage = (sha256: string) => ({
      sha256,
      contentType: 'image/png',
      size: 10,
      width: 1,
      height: 1,
      uploadedByKind: 'user',
      uploadedById: 'sample-admin',
      uploadedAt: now,
    });
    await database.db
      .insert(brandingImages)
      .values([anImage(IMAGE), anImage(BOTH)]);
  });

  afterEach(async () => {
    await database.close();
  });

  it('names who holds a blob, the import first', async () => {
    await unit.run(async (tx) => {
      expect(await held.holds(tx, BUNDLE)).toBe('import');
      expect(await held.holds(tx, IMAGE)).toBe('branding');
      expect(await held.holds(tx, BOTH)).toBe('import');
      expect(await held.holds(tx, NEITHER)).toBeNull();
    });
  });

  it('answers for one holder only when asked (#602)', async () => {
    await unit.run(async (tx) => {
      expect(await held.holds(tx, BOTH, 'branding')).toBe('branding');
      expect(await held.holds(tx, BUNDLE, 'branding')).toBeNull();
      expect(await held.holds(tx, BOTH, 'import')).toBe('import');
      expect(await held.holds(tx, IMAGE, 'import')).toBeNull();
    });
  });

  it('holds only the branding images when no component keeps blobs (#979)', async () => {
    const alone = new DrizzleHeldBlobs(database, new KeptBlobSources([]));
    expect(await alone.held()).toEqual(
      expect.arrayContaining([
        { sha256: IMAGE, by: 'branding' },
        { sha256: BOTH, by: 'branding' },
      ]),
    );
    expect(await alone.held()).toHaveLength(2);
    await unit.run(async (tx) => {
      expect(await alone.holds(tx, BUNDLE)).toBeNull();
      expect(await alone.holds(tx, BOTH)).toBe('branding');
      expect(await alone.holds(tx, BUNDLE, 'import')).toBeNull();
    });
  });

  it('refuses to answer before the kept blobs are loaded, rather than hold nothing (#979)', async () => {
    const early = new DrizzleHeldBlobs(database, new KeptBlobSources());
    await expect(early.held()).rejects.toThrow('not been loaded');
    await expect(unit.run((tx) => early.holds(tx, BUNDLE))).rejects.toThrow(
      'not been loaded',
    );
  });
});
