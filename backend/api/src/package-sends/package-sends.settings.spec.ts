import { validateEnv } from '../config/env.js';
import { REGISTERED_SETTINGS } from '../settings.js';
import { packageSendSettings } from './package-sends.settings.js';

const base = {
  CCMS_CONTENT_DIR: '/srv/content',
  CCMS_API_TOKEN: 'x'.repeat(32),
  CCMS_DATABASE_URL: 'postgres://ccms:secret@db:5432/ccms',
  CCMS_BLOB_DRIVER: 'fs',
  CCMS_BLOB_FS_ROOT: '/srv/blobs',
};

describe('the package sends’ registered settings', () => {
  it('are these, in this order, and no other component’s', () => {
    expect(
      REGISTERED_SETTINGS.names
        .filter(({ group }) => group === 'package-sends')
        .map(({ name }) => name),
    ).toEqual([
      'CCMS_PACKAGE_SEND_IDLE_TIMEOUT_MS',
      'CCMS_PACKAGE_SEND_TIMEOUT_MS',
      'CCMS_PACKAGE_SEND_MIN_BYTES_PER_SECOND',
      'CCMS_PACKAGE_SENDS_PER_ACTOR',
      'CCMS_DITA_SEND_IDLE_TIMEOUT_MS',
      'CCMS_DITA_SEND_TIMEOUT_MS',
      'CCMS_DITA_SEND_MIN_BYTES_PER_SECOND',
      'CCMS_DITA_SENDS_PER_ACTOR',
    ]);
  });

  it('are unset by default, so that an old name is read in a new one’s place', () => {
    const names = new Set(
      REGISTERED_SETTINGS.names
        .filter(({ group }) => group === 'package-sends')
        .map(({ name }) => name),
    );
    expect(
      Object.keys(
        validateEnv({ ...base, PORT: '8080', CCMS_PDF_QUEUE: '0' }),
      ).filter((name) => names.has(name)),
    ).toEqual([]);
  });
});

describe('package sends (#654)', () => {
  it('defaults to a minute idle, half an hour in all, 16 KiB a second and one send per reader', () => {
    expect(packageSendSettings(validateEnv(base))).toEqual({
      idleTimeoutMs: 60_000,
      sendTimeoutMs: 1_800_000,
      minBytesPerSecond: 16_384,
      perActor: 1,
    });
  });

  it('reads the CCMS_PACKAGE_SEND_* settings', () => {
    expect(
      packageSendSettings(
        validateEnv({
          ...base,
          CCMS_PACKAGE_SEND_IDLE_TIMEOUT_MS: '5000',
          CCMS_PACKAGE_SEND_TIMEOUT_MS: '60000',
          CCMS_PACKAGE_SEND_MIN_BYTES_PER_SECOND: '1024',
          CCMS_PACKAGE_SENDS_PER_ACTOR: '2',
        }),
      ),
    ).toEqual({
      idleTimeoutMs: 5_000,
      sendTimeoutMs: 60_000,
      minBytesPerSecond: 1_024,
      perActor: 2,
    });
  });

  it('still reads the CCMS_DITA_SEND_* names, their old ones, when the new ones are unset', () => {
    expect(
      packageSendSettings(
        validateEnv({
          ...base,
          CCMS_DITA_SEND_IDLE_TIMEOUT_MS: '5000',
          CCMS_DITA_SEND_TIMEOUT_MS: '60000',
          CCMS_DITA_SEND_MIN_BYTES_PER_SECOND: '1024',
          CCMS_DITA_SENDS_PER_ACTOR: '2',
        }),
      ),
    ).toEqual({
      idleTimeoutMs: 5_000,
      sendTimeoutMs: 60_000,
      minBytesPerSecond: 1_024,
      perActor: 2,
    });
  });

  it('takes an old name beside the new one only with the same value', () => {
    expect(
      packageSendSettings(
        validateEnv({
          ...base,
          CCMS_PACKAGE_SEND_IDLE_TIMEOUT_MS: '5000',
          CCMS_DITA_SEND_IDLE_TIMEOUT_MS: '5000',
        }),
      ).idleTimeoutMs,
    ).toBe(5_000);
    expect(() =>
      validateEnv({
        ...base,
        CCMS_PACKAGE_SENDS_PER_ACTOR: '1',
        CCMS_DITA_SENDS_PER_ACTOR: '2',
      }),
    ).toThrow(/CCMS_DITA_SENDS_PER_ACTOR/);
  });

  it('keeps a turn back from any one reader, and refuses values out of range', () => {
    for (const name of [
      'CCMS_PACKAGE_SENDS_PER_ACTOR',
      'CCMS_DITA_SENDS_PER_ACTOR',
    ]) {
      expect(() => validateEnv({ ...base, [name]: '0' })).toThrow(name);
      expect(() => validateEnv({ ...base, [name]: '4' })).toThrow(name);
    }
    expect(() =>
      validateEnv({ ...base, CCMS_PACKAGE_SEND_IDLE_TIMEOUT_MS: '999' }),
    ).toThrow('CCMS_PACKAGE_SEND_IDLE_TIMEOUT_MS');
    expect(() =>
      validateEnv({ ...base, CCMS_PACKAGE_SEND_MIN_BYTES_PER_SECOND: '0' }),
    ).toThrow('CCMS_PACKAGE_SEND_MIN_BYTES_PER_SECOND');
  });
});
