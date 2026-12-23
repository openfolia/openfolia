import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import {
  NotificationRecipientHandler,
  NotificationRecipientHandlers,
} from '../core/notification-recipient-handler.js';

/**
 * Loads every `NotificationRecipientHandler` among the app's providers (each component provides
 * its own) into `NotificationRecipientHandlers` as the app starts, before it reads the outbox: a
 * registered group without its handler stops the API there (`NotificationRecipientHandlers.load`).
 */
@Injectable()
export class NotificationRecipientHandlersLoader implements OnModuleInit {
  constructor(
    private readonly handlers: NotificationRecipientHandlers,
    private readonly discovery: DiscoveryService,
  ) {}

  onModuleInit(): void {
    // Every provider is made before any is initialised: all handlers are there.
    this.handlers.load(
      this.discovery
        .getProviders()
        .map((wrapper) => wrapper.instance as unknown)
        .filter(
          (instance): instance is NotificationRecipientHandler =>
            instance instanceof NotificationRecipientHandler,
        ),
    );
  }
}
