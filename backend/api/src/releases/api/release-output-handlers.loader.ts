import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import {
  ReleaseOutputHandler,
  ReleaseOutputHandlers,
} from '../core/release-output-handler.js';

/**
 * Loads every `ReleaseOutputHandler` among the app's providers (each component provides its own)
 * into `ReleaseOutputHandlers` as the app starts, before it serves a request or runs a job: a
 * registered kind without its handler stops the API there (`ReleaseOutputHandlers.load`).
 */
@Injectable()
export class ReleaseOutputHandlersLoader implements OnModuleInit {
  constructor(
    private readonly handlers: ReleaseOutputHandlers,
    private readonly discovery: DiscoveryService,
  ) {}

  onModuleInit(): void {
    // Every provider is made before any is initialised: all handlers are there.
    this.handlers.load(
      this.discovery
        .getProviders()
        .map((wrapper) => wrapper.instance as unknown)
        .filter(
          (instance): instance is ReleaseOutputHandler =>
            instance instanceof ReleaseOutputHandler,
        ),
    );
  }
}
