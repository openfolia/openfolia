import 'reflect-metadata';
import { Injectable, Module, type Type } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  ReleaseOutputHandler,
  ReleaseOutputHandlers,
} from '../core/release-output-handler.js';
import { ReleaseOutputHandlersLoader } from './release-output-handlers.loader.js';

abstract class Stub extends ReleaseOutputHandler {
  readonly contentType = 'application/octet-stream';
  readonly maxBytes = 1;
  async *build(): AsyncGenerator<Uint8Array> {
    yield new Uint8Array();
  }
}
@Injectable()
class Pdf extends Stub {
  readonly kind = 'pdf';
}
@Injectable()
class OfflinePackage extends Stub {
  readonly kind = 'offline-package';
}

/** As a component provides its handler: in its own module. */
@Module({ providers: [OfflinePackage] })
class PreviewComponent {}

/** The app's start with `providers` and the components given: the loader runs as it initialises. */
async function start(providers: Type<Stub>[], imports: Type[] = []) {
  const ref = await Test.createTestingModule({
    imports: [DiscoveryModule, ...imports],
    providers: [
      {
        provide: ReleaseOutputHandlers,
        useFactory: () => new ReleaseOutputHandlers(),
      },
      ReleaseOutputHandlersLoader,
      ...providers,
    ],
  }).compile();
  await ref.init();
  return ref;
}

describe('ReleaseOutputHandlersLoader', () => {
  it('loads every component’s handler as the app starts, from any module', async () => {
    const ref = await start([Pdf], [PreviewComponent]);
    const handlers = ref.get(ReleaseOutputHandlers);
    expect(handlers.of('pdf')).toBe(ref.get(Pdf));
    expect(handlers.of('offline-package')).toBeInstanceOf(OfflinePackage);
    await ref.close();
  });

  it('stops the start when a registered kind has no handler', async () => {
    await expect(start([Pdf])).rejects.toThrow(
      /No release output handler for offline-package/,
    );
  });
});
