import { validateEnv } from '../config/env.js';
import { REGISTERED_SETTINGS } from '../settings.js';

const base = {
  CCMS_CONTENT_DIR: '/srv/content',
  CCMS_API_TOKEN: 'x'.repeat(32),
  CCMS_DATABASE_URL: 'postgres://ccms:secret@db:5432/ccms',
  CCMS_BLOB_DRIVER: 'fs',
  CCMS_BLOB_FS_ROOT: '/srv/blobs',
};

describe('the notes’ registered settings', () => {
  it('are these, and no other component’s', () => {
    expect(
      REGISTERED_SETTINGS.names
        .filter(({ group }) => group === 'notes')
        .map(({ name }) => name),
    ).toEqual(['CCMS_NOTES_MAX_LENGTH']);
  });

  it('applies the default', () => {
    expect(validateEnv(base).CCMS_NOTES_MAX_LENGTH).toBe(20_000);
  });

  it('takes a whole number from 1 to 1,000,000', () => {
    expect(
      validateEnv({ ...base, CCMS_NOTES_MAX_LENGTH: '1' })
        .CCMS_NOTES_MAX_LENGTH,
    ).toBe(1);
    expect(
      validateEnv({ ...base, CCMS_NOTES_MAX_LENGTH: '1000000' })
        .CCMS_NOTES_MAX_LENGTH,
    ).toBe(1_000_000);
    for (const value of ['0', '1000001', '1.5', 'many'])
      expect(
        () => validateEnv({ ...base, CCMS_NOTES_MAX_LENGTH: value }),
        value,
      ).toThrow('CCMS_NOTES_MAX_LENGTH');
  });
});
