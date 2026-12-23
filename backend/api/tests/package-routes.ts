import { PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryService } from '@nestjs/core';
import { DECORATORS } from '@nestjs/swagger';
import {
  AUDIENCE_EXTENSION,
  DELIVERY_AUDIENCE,
} from '../src/base/api/delivery.decorator.js';
import { PackageSends } from '../src/base/core/package-sends.js';
import type { TestApp } from './test-app.js';

/**
 * The OpenAPI paths (`/releases/{releaseId}/…`) of the routes of the packages the app registers:
 * each module that provides a `PackageSends` (a kind of package made from a release on request),
 * its controllers' routes, sorted. With `delivery`, only the routes marked `@DeliveryApi()`. For
 * the specs listing the API's routes, so they name no package kind and still list each route.
 */
export function packageRoutes(
  t: TestApp,
  { delivery = false }: { delivery?: boolean } = {},
): string[] {
  const modules = new Set(
    t.app
      .get(DiscoveryService)
      .getProviders()
      .filter((w) => (w.instance as unknown) instanceof PackageSends)
      .map((w) => w.host),
  );
  const paths = new Set<string>();
  for (const module of modules) {
    for (const { metatype } of module?.controllers.values() ?? []) {
      if (typeof metatype !== 'function') continue;
      const base = Reflect.getMetadata(PATH_METADATA, metatype) as string;
      const proto = metatype.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (typeof handler !== 'function') continue;
        const path = Reflect.getMetadata(PATH_METADATA, handler) as
          string | undefined;
        if (path === undefined || name === 'constructor') continue;
        const audience = (
          Reflect.getMetadata(DECORATORS.API_EXTENSION, handler) as
            Record<string, unknown> | undefined
        )?.[AUDIENCE_EXTENSION];
        if (delivery && audience !== DELIVERY_AUDIENCE) continue;
        paths.add(
          `/${[base, path].filter(Boolean).join('/')}`.replace(
            /:(\w+)/g,
            '{$1}',
          ),
        );
      }
    }
  }
  return [...paths].sort();
}
