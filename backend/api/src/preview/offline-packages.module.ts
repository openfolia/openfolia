import { Module } from '@nestjs/common';
import { ContentModule } from '../content/content.module.js';
import { ManualsModule } from '../manuals/manuals.module.js';
import { ReleasesModule } from '../releases/releases.module.js';
import { BuildOfflinePackageAction } from './core/actions/build-offline-package.action.js';
import { OfflineSite } from './core/offline-package.js';
import { PreviewModule } from './preview.module.js';
import { RenderHtmlOfflineSite } from './repos/render-html-offline-site.js';

/**
 * How a release's offline packages are built (#59, #990): the `offline-package` release
 * output's handler, the manuals as HTML pages beside the release's PDFs. A module of its own,
 * with no routes: it reads the release's outputs (`ReleasesModule`), which the preview's own
 * routes never need.
 */
@Module({
  // `ManualsModule`: a manual resolved; `PreviewModule`: the HTML renderer.
  imports: [ContentModule, ManualsModule, PreviewModule, ReleasesModule],
  providers: [
    BuildOfflinePackageAction,
    { provide: OfflineSite, useClass: RenderHtmlOfflineSite },
  ],
})
export class OfflinePackagesModule {}
