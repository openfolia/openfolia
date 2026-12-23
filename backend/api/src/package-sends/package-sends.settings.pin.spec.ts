import { readFileSync } from 'node:fs';
import { Logger, type FactoryProvider } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { validateEnv, type Env } from '../config/env.js';
import { packageSendSettingsProvider } from './api/package-send.js';
import { packageSendSettings } from './package-sends.settings.js';

// The package sends' settings as they were before they moved to their own component (#1000):
// what is accepted and what refused (with its message), the old `CCMS_DITA_SEND_*` names beside
// the new ones, the warning an old name gives at start-up and the settings' text in
// `.env.example` (from which the settings reference is generated).

const base = {
  CCMS_CONTENT_DIR: '/srv/content',
  CCMS_API_TOKEN: 'x'.repeat(32),
  CCMS_DATABASE_URL: 'postgres://ccms:secret@db:5432/ccms',
  CCMS_BLOB_DRIVER: 'fs',
  CCMS_BLOB_FS_ROOT: '/srv/blobs',
};

/** Each setting (new name, then its old one), its key and its range. */
const SETTINGS = [
  [
    'CCMS_PACKAGE_SEND_IDLE_TIMEOUT_MS',
    'CCMS_DITA_SEND_IDLE_TIMEOUT_MS',
    'idleTimeoutMs',
    1_000,
    3_600_000,
  ],
  [
    'CCMS_PACKAGE_SEND_TIMEOUT_MS',
    'CCMS_DITA_SEND_TIMEOUT_MS',
    'sendTimeoutMs',
    1_000,
    86_400_000,
  ],
  [
    'CCMS_PACKAGE_SEND_MIN_BYTES_PER_SECOND',
    'CCMS_DITA_SEND_MIN_BYTES_PER_SECOND',
    'minBytesPerSecond',
    1,
    1_073_741_824,
  ],
  [
    'CCMS_PACKAGE_SENDS_PER_ACTOR',
    'CCMS_DITA_SENDS_PER_ACTOR',
    'perActor',
    1,
    3,
  ],
] as const;

const DEFAULTS = {
  idleTimeoutMs: 60_000,
  sendTimeoutMs: 1_800_000,
  minBytesPerSecond: 16_384,
  perActor: 1,
};

/** The message the API stops with, for settings it refuses. */
function refusal(raw: Record<string, string>): string {
  try {
    validateEnv({ ...base, ...raw });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('accepted');
}

const invalid = (...lines: string[]) =>
  ['Invalid settings (see .env.example):', ...lines].join('\n');

/** The settings the start-up provider gives, and the warnings it logs. */
function provided(raw: Record<string, string>) {
  const env = validateEnv({ ...base, ...raw });
  const config = {
    get: (name: keyof Env) => env[name],
  } as unknown as ConfigService<Env, true>;
  const warn = vi
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
  try {
    const settings = (
      packageSendSettingsProvider as FactoryProvider
    ).useFactory(config) as unknown;
    return { settings, warnings: warn.mock.calls.map(([m]) => m as unknown) };
  } finally {
    warn.mockRestore();
  }
}

describe('the package sends’ settings, as they were', () => {
  it('defaults each setting when neither name is set, or both are blank', () => {
    expect(packageSendSettings(validateEnv(base))).toEqual(DEFAULTS);
    const blank = Object.fromEntries(
      SETTINGS.flatMap(([name, old]) => [
        [name, ' '],
        [old, ''],
      ]),
    );
    expect(packageSendSettings(validateEnv({ ...base, ...blank }))).toEqual(
      DEFAULTS,
    );
    expect(provided(blank)).toEqual({ settings: DEFAULTS, warnings: [] });
  });

  it('takes each name, new or old, from its least to its most value', () => {
    for (const [name, old, key, min, max] of SETTINGS)
      for (const setting of [name, old])
        for (const value of [min, max]) {
          const env = validateEnv({ ...base, [setting]: ` ${value} ` });
          expect(env[setting], setting).toBe(value);
          expect(packageSendSettings(env), setting).toEqual({
            ...DEFAULTS,
            [key]: value,
          });
        }
  });

  it('refuses a value out of range or not a whole number, under either name, with these messages', () => {
    for (const [name, old, , min, max] of SETTINGS)
      for (const setting of [name, old]) {
        expect(refusal({ [setting]: String(min - 1) }), setting).toBe(
          invalid(
            `✖ Too small: expected number to be >=${min}`,
            `  → at ${setting}`,
          ),
        );
        expect(refusal({ [setting]: String(max + 1) }), setting).toBe(
          invalid(
            `✖ Too big: expected number to be <=${max}`,
            `  → at ${setting}`,
          ),
        );
        for (const bad of ['1e3', '-5', '0x10', '2.5', 'ten'])
          expect(refusal({ [setting]: bad }), `${setting}=${bad}`).toBe(
            invalid(
              `✖ must be a whole number from ${min} to ${max}`,
              `  → at ${setting}`,
            ),
          );
      }
  });

  it('takes an old name alone, or beside its new one with the same value', () => {
    for (const [name, old, key, min] of SETTINGS) {
      const value = String(min + 1);
      expect(
        packageSendSettings(validateEnv({ ...base, [old]: value })),
      ).toEqual({ ...DEFAULTS, [key]: min + 1 });
      expect(
        packageSendSettings(
          validateEnv({ ...base, [name]: value, [old]: ` ${value}` }),
        ),
      ).toEqual({ ...DEFAULTS, [key]: min + 1 });
    }
  });

  it('refuses an old name that differs from its new one, so neither overrides the other', () => {
    for (const [name, old, , min] of SETTINGS)
      for (const [mine, theirs] of [
        [min, min + 1],
        [min + 1, min],
      ])
        expect(
          refusal({ [name]: String(mine), [old]: String(theirs) }),
          old,
        ).toBe(
          invalid(
            `✖ differs from ${name}: it is the old name of the same setting, so remove it`,
            `  → at ${old}`,
          ),
        );
    expect(
      refusal({
        CCMS_PACKAGE_SEND_IDLE_TIMEOUT_MS: '5000',
        CCMS_DITA_SEND_IDLE_TIMEOUT_MS: '6000',
        CCMS_PACKAGE_SEND_TIMEOUT_MS: '60000',
        CCMS_DITA_SEND_TIMEOUT_MS: '70000',
        CCMS_PACKAGE_SEND_MIN_BYTES_PER_SECOND: '1024',
        CCMS_DITA_SEND_MIN_BYTES_PER_SECOND: '2048',
        CCMS_PACKAGE_SENDS_PER_ACTOR: '1',
        CCMS_DITA_SENDS_PER_ACTOR: '2',
      }),
    ).toBe(
      invalid(
        '✖ differs from CCMS_PACKAGE_SEND_IDLE_TIMEOUT_MS: it is the old name of the same setting, so remove it',
        '  → at CCMS_DITA_SEND_IDLE_TIMEOUT_MS',
        '✖ differs from CCMS_PACKAGE_SEND_TIMEOUT_MS: it is the old name of the same setting, so remove it',
        '  → at CCMS_DITA_SEND_TIMEOUT_MS',
        '✖ differs from CCMS_PACKAGE_SEND_MIN_BYTES_PER_SECOND: it is the old name of the same setting, so remove it',
        '  → at CCMS_DITA_SEND_MIN_BYTES_PER_SECOND',
        '✖ differs from CCMS_PACKAGE_SENDS_PER_ACTOR: it is the old name of the same setting, so remove it',
        '  → at CCMS_DITA_SENDS_PER_ACTOR',
      ),
    );
  });

  it('refuses an old name out of range beside its new one twice: out of range, and differing', () => {
    expect(
      refusal({
        CCMS_PACKAGE_SENDS_PER_ACTOR: '1',
        CCMS_DITA_SENDS_PER_ACTOR: '4',
      }),
    ).toBe(
      invalid(
        '✖ Too big: expected number to be <=3',
        '  → at CCMS_DITA_SENDS_PER_ACTOR',
        '✖ differs from CCMS_PACKAGE_SENDS_PER_ACTOR: it is the old name of the same setting, so remove it',
        '  → at CCMS_DITA_SENDS_PER_ACTOR',
      ),
    );
  });

  it('gives the settings at start-up, warning of each old name set, once', () => {
    expect(
      provided({
        CCMS_PACKAGE_SEND_IDLE_TIMEOUT_MS: '5000',
        CCMS_PACKAGE_SEND_TIMEOUT_MS: '60000',
        CCMS_PACKAGE_SEND_MIN_BYTES_PER_SECOND: '1024',
        CCMS_PACKAGE_SENDS_PER_ACTOR: '2',
      }),
    ).toEqual({
      settings: {
        idleTimeoutMs: 5_000,
        sendTimeoutMs: 60_000,
        minBytesPerSecond: 1_024,
        perActor: 2,
      },
      warnings: [],
    });
    expect(provided({ CCMS_DITA_SENDS_PER_ACTOR: '3' })).toEqual({
      settings: { ...DEFAULTS, perActor: 3 },
      warnings: [
        'CCMS_DITA_SENDS_PER_ACTOR: deprecated, the old name of the CCMS_PACKAGE_SEND* settings, which apply to every package download; rename it.',
      ],
    });
    expect(
      provided({
        CCMS_PACKAGE_SEND_IDLE_TIMEOUT_MS: '5000',
        CCMS_DITA_SEND_IDLE_TIMEOUT_MS: '5000',
        CCMS_DITA_SEND_TIMEOUT_MS: '60000',
        CCMS_DITA_SEND_MIN_BYTES_PER_SECOND: '1024',
        CCMS_DITA_SENDS_PER_ACTOR: '2',
      }),
    ).toEqual({
      settings: {
        idleTimeoutMs: 5_000,
        sendTimeoutMs: 60_000,
        minBytesPerSecond: 1_024,
        perActor: 2,
      },
      warnings: [
        'CCMS_DITA_SEND_IDLE_TIMEOUT_MS, CCMS_DITA_SEND_TIMEOUT_MS, CCMS_DITA_SEND_MIN_BYTES_PER_SECOND, CCMS_DITA_SENDS_PER_ACTOR: deprecated, the old names of the CCMS_PACKAGE_SEND* settings, which apply to every package download; rename them.',
      ],
    });
  });

  it('documents them in .env.example, which the settings reference is made from', () => {
    const example = readFileSync(
      new URL('../../../../.env.example', import.meta.url),
      'utf8',
    );
    const start = example.indexOf('# Package downloads (#654)');
    const end = example.indexOf('CCMS_DITA_SENDS_PER_ACTOR=\n') + 27;
    expect(start).toBeGreaterThan(-1);
    expect(example.slice(start, end)).toBe(
      [
        '# Package downloads (#654): iiRDS (GET /releases/:id/iirds-packages/:packageId/file) and DITA',
        '# (GET /releases/:id/dita-packages/:packageId/file). The server sends at most 4 of each kind at once; past that, or past',
        "# a reader's share, 429 rate-limited before any of the file is sent. These settings apply to both kinds.",
        '# A download no byte of which is read for this long is cut, freeing its turn (milliseconds, 1000-3600000, default 60000).',
        'CCMS_PACKAGE_SEND_IDLE_TIMEOUT_MS=',
        '# A download still going after this long is cut (milliseconds, 1000-86400000, default 1800000, half an hour).',
        'CCMS_PACKAGE_SEND_TIMEOUT_MS=',
        '# A download read more slowly than this on average, once its first idle timeout has passed, is cut (bytes a second,',
        '# whole number 1-1073741824, default 16384).',
        'CCMS_PACKAGE_SEND_MIN_BYTES_PER_SECOND=',
        '# How many of those 4 one reader may hold at once, per kind; past it 429 rate-limited (whole number 1-3, default 1;',
        '# at most 3, so one reader never holds every turn).',
        'CCMS_PACKAGE_SENDS_PER_ACTOR=',
        '# Deprecated: the old names of the four settings above (#433, from when they bounded the DITA downloads only), with the',
        '# same formats (CCMS_DITA_SENDS_PER_ACTOR is now 1-3 as well; it was 1-4). Still read when the new name is unset (a',
        '# warning at start-up); set beside it, each must hold the same value. Rename them to CCMS_PACKAGE_SEND_*. Default: unset.',
        'CCMS_DITA_SEND_IDLE_TIMEOUT_MS=',
        'CCMS_DITA_SEND_TIMEOUT_MS=',
        'CCMS_DITA_SEND_MIN_BYTES_PER_SECOND=',
        'CCMS_DITA_SENDS_PER_ACTOR=',
        '',
      ].join('\n'),
    );
  });
});
