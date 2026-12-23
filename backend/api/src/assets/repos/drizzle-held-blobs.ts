import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Transaction } from '../../base/core/unit-of-work.js';
import { Database } from '../../database/database.js';
import { drizzleOf } from '../../database/drizzle-unit-of-work.js';
import { brandingImages } from '../../branding/repos/branding.tables.js';
import { type BlobHolder, HeldBlobs } from '../core/held-blobs.js';
import { KeptBlobSources } from '../core/kept-blobs.js';

/**
 * `HeldBlobs` over what the components keep (`KeptBlobs`: the imports' bundles) and
 * `branding_images` (every image uploaded for the branding).
 */
@Injectable()
export class DrizzleHeldBlobs extends HeldBlobs {
  constructor(
    private readonly database: Database,
    private readonly kept: KeptBlobSources,
  ) {
    super();
  }

  async held(): Promise<{ sha256: string; by: BlobHolder }[]> {
    const [kept, images] = await Promise.all([
      Promise.all(
        this.kept.all().map(async (source) => {
          const by = source.holder;
          return (await source.hashes()).map((sha256) => ({ sha256, by }));
        }),
      ),
      this.database.db
        .select({ sha256: brandingImages.sha256 })
        .from(brandingImages),
    ]);
    return [
      ...kept.flat(),
      ...images.map((row) => ({ sha256: row.sha256, by: 'branding' as const })),
    ];
  }

  async holds(
    tx: Transaction,
    sha256: string,
    by?: BlobHolder,
  ): Promise<BlobHolder | null> {
    // What a component keeps first, then the branding.
    if (by !== 'branding') {
      for (const source of this.kept.all()) {
        if (by !== undefined && source.holder !== by) continue;
        if (await source.keeps(tx, sha256)) return source.holder;
      }
      if (by !== undefined) return null;
    }
    const [image] = await drizzleOf(tx)
      .select({ sha256: brandingImages.sha256 })
      .from(brandingImages)
      .where(eq(brandingImages.sha256, sha256))
      .limit(1);
    return image ? 'branding' : null;
  }
}
