import { validateEnv } from '../config/env.js';
import { REGISTERED_SETTINGS } from '../settings.js';

const base = {
  CCMS_CONTENT_DIR: '/srv/content',
  CCMS_API_TOKEN: 'x'.repeat(32),
  CCMS_DATABASE_URL: 'postgres://ccms:secret@db:5432/ccms',
  CCMS_BLOB_DRIVER: 'fs',
  CCMS_BLOB_FS_ROOT: '/srv/blobs',
};

describe('the content import’s registered settings', () => {
  it('are these, in this order, and no other component’s', () => {
    expect(
      REGISTERED_SETTINGS.names
        .filter(({ group }) => group === 'imports')
        .map(({ name }) => name),
    ).toEqual([
      'CCMS_IMPORT_MAX_BYTES',
      'CCMS_IMPORT_MAX_FILES',
      'CCMS_IMPORT_MAX_UNPACKED_BYTES',
      'CCMS_IMPORT_MAX_PATH_DEPTH',
      'CCMS_IMPORT_MAX_JSON_DEPTH',
      'CCMS_IMPORT_MAX_DOCUMENT_BYTES',
      'CCMS_IMPORT_CONVERT_MAX_MEMORY_MB',
      'CCMS_IMPORT_CONVERT_TIMEOUT_MS',
      'CCMS_IMPORT_COMMIT_FILES',
      'CCMS_IMPORT_COMMIT_BYTES',
    ]);
  });

  it('applies their defaults', () => {
    expect(
      Object.fromEntries(
        Object.entries(
          validateEnv({ ...base, PORT: '8080', CCMS_PDF_QUEUE: '0' }),
        ).filter(([name]) => name.startsWith('CCMS_IMPORT_')),
      ),
    ).toEqual({
      CCMS_IMPORT_COMMIT_BYTES: 33554432,
      CCMS_IMPORT_COMMIT_FILES: 1000,
      CCMS_IMPORT_MAX_BYTES: 67108864,
      CCMS_IMPORT_MAX_DOCUMENT_BYTES: 8388608,
      CCMS_IMPORT_CONVERT_MAX_MEMORY_MB: 1024,
      CCMS_IMPORT_CONVERT_TIMEOUT_MS: 120000,
      CCMS_IMPORT_MAX_FILES: 5000,
      CCMS_IMPORT_MAX_JSON_DEPTH: 128,
      CCMS_IMPORT_MAX_PATH_DEPTH: 4,
      CCMS_IMPORT_MAX_UNPACKED_BYTES: 268435456,
    });
  });
});
