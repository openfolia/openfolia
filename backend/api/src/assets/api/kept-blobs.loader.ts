import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { KeptBlobs, KeptBlobSources } from '../core/kept-blobs.js';

/**
 * Loads every `KeptBlobs` among the app's providers (each component that keeps blobs provides
 * its own) into `KeptBlobSources` as the app starts, before it serves a request or runs a sweep
 * or a recount. Says once which holders it loaded, so a missing one shows in the start's log.
 */
@Injectable()
export class KeptBlobsLoader implements OnModuleInit {
  private readonly logger = new Logger(KeptBlobsLoader.name);

  constructor(
    private readonly sources: KeptBlobSources,
    private readonly discovery: DiscoveryService,
  ) {}

  onModuleInit(): void {
    // Every provider is made before any is initialised: all sources are there.
    this.sources.load(
      this.discovery
        .getProviders()
        .map((wrapper) => wrapper.instance as unknown)
        .filter(
          (instance): instance is KeptBlobs => instance instanceof KeptBlobs,
        ),
    );
    const holders = this.sources.all().map((source) => source.holder);
    this.logger.log(
      `Blobs kept by: ${holders.length > 0 ? holders.join(', ') : 'none'}`,
    );
  }
}
