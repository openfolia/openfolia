import 'reflect-metadata';
import { Injectable, Module, type Type } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  NotificationRecipientHandler,
  NotificationRecipientHandlers,
  type Recipients,
} from '../core/notification-recipient-handler.js';
import { NotificationRecipientHandlersLoader } from './notification-recipient-handlers.loader.js';

abstract class Stub extends NotificationRecipientHandler {
  async recipients(): Promise<Recipients | undefined> {
    return undefined;
  }
}
@Injectable()
class ChangeSets extends Stub {
  readonly group = 'change-sets';
}
@Injectable()
class Translations extends Stub {
  readonly group = 'translations';
}
@Injectable()
class Releases extends Stub {
  readonly group = 'releases';
}
@Injectable()
class Backups extends Stub {
  readonly group = 'backups';
}
@Injectable()
class Access extends Stub {
  readonly group = 'access';
}

/** As a component provides its handler: in its own module. */
@Module({ providers: [Access] })
class AccessComponent {}

/** The app's start with `providers` and the components given: the loader runs as it initialises. */
async function start(providers: Type<Stub>[], imports: Type[] = []) {
  const ref = await Test.createTestingModule({
    imports: [DiscoveryModule, ...imports],
    providers: [
      {
        provide: NotificationRecipientHandlers,
        useFactory: () => new NotificationRecipientHandlers(),
      },
      NotificationRecipientHandlersLoader,
      ...providers,
    ],
  }).compile();
  await ref.init();
  return ref;
}

describe('NotificationRecipientHandlersLoader', () => {
  it('loads every component’s handler as the app starts, from any module', async () => {
    const ref = await start(
      [ChangeSets, Translations, Releases, Backups],
      [AccessComponent],
    );
    const handlers = ref.get(NotificationRecipientHandlers);
    expect(handlers.ofTopic('backup.failed')).toBe(ref.get(Backups));
    expect(handlers.ofTopic('sign-in.break-glass')).toBeInstanceOf(Access);
    await ref.close();
  });

  it('stops the start when a registered kind’s group has no handler', async () => {
    await expect(
      start([ChangeSets, Translations, Releases, Backups]),
    ).rejects.toThrow(/No notification recipient handler for access/);
  });
});
