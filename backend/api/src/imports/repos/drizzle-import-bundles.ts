import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { KeptBlobs } from '../../assets/core/kept-blobs.js';
import type { Transaction } from '../../base/core/unit-of-work.js';
import { Database } from '../../database/database.js';
import { drizzleOf } from '../../database/drizzle-unit-of-work.js';
import { imports } from './imports.tables.js';

/**
 * The imports' uploaded bundles, kept for as long as their import is (`KeptBlobs`, #979): every
 * `upload_sha256` of the `imports` table, whatever the import's state.
 */
@Injectable()
export class DrizzleImportBundles extends KeptBlobs {
  readonly holder = 'import' as const;

  constructor(private readonly database: Database) {
    super();
  }

  async hashes(): Promise<string[]> {
    const rows = await this.database.db
      .selectDistinct({ sha256: imports.uploadSha256 })
      .from(imports);
    return rows.map((row) => row.sha256);
  }

  async keeps(tx: Transaction, sha256: string): Promise<boolean> {
    const [row] = await drizzleOf(tx)
      .select({ sha256: imports.uploadSha256 })
      .from(imports)
      .where(eq(imports.uploadSha256, sha256))
      .limit(1);
    return row !== undefined;
  }
}
