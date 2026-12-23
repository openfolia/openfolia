import { validateEnv } from '../config/env.js';
import { REGISTERED_SETTINGS } from '../settings.js';

const base = {
  CCMS_CONTENT_DIR: '/srv/content',
  CCMS_API_TOKEN: 'x'.repeat(32),
  CCMS_DATABASE_URL: 'postgres://ccms:secret@db:5432/ccms',
  CCMS_BLOB_DRIVER: 'fs',
  CCMS_BLOB_FS_ROOT: '/srv/blobs',
};

describe('the style review’s registered settings', () => {
  it('are these, in this order, and no other component’s', () => {
    expect(
      REGISTERED_SETTINGS.names
        .filter(({ group }) => group === 'style-review')
        .map(({ name }) => name),
    ).toEqual([
      'CCMS_STYLE_REVIEW_URL',
      'CCMS_STYLE_REVIEW_API_KEY',
      'CCMS_STYLE_REVIEW_MODEL',
      'CCMS_STYLE_REVIEW_PER_MINUTE',
      'CCMS_STYLE_REVIEW_TIMEOUT_MS',
    ]);
  });

  it('applies their defaults', () => {
    expect(
      Object.fromEntries(
        Object.entries(
          validateEnv({ ...base, PORT: '8080', CCMS_PDF_QUEUE: '0' }),
        ).filter(([name]) => name.startsWith('CCMS_STYLE_REVIEW_')),
      ),
    ).toEqual({
      CCMS_STYLE_REVIEW_PER_MINUTE: 6,
      CCMS_STYLE_REVIEW_TIMEOUT_MS: 30_000,
    });
  });
});
