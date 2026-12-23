import { Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { KeptBlobsLoader } from './api/kept-blobs.loader.js';
import { KeptBlobSources } from './core/kept-blobs.js';

/**
 * The blobs components keep for their own use (#979): every component's `KeptBlobs`, loaded as
 * the app starts, for the assets (`HeldBlobs`) and the storage usage. No routes.
 */
@Module({
  imports: [DiscoveryModule],
  providers: [
    // Filled with every component's source as the app starts (`KeptBlobsLoader`).
    { provide: KeptBlobSources, useFactory: () => new KeptBlobSources() },
    KeptBlobsLoader,
  ],
  exports: [KeptBlobSources],
})
export class KeptBlobsModule {}
