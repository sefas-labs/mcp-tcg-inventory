import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, ENV_DEFAULTS, loadConfig } from '../../../src/config/env.ts';

const HOME = resolve('/home/tester');
const CWD = resolve('/work/project');

function load(env: Record<string, string>): ReturnType<typeof loadConfig> {
  return loadConfig(env, HOME, CWD);
}

function configErrorMessage(env: Record<string, string>): string {
  try {
    load(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      return error.message;
    }
    throw error;
  }
  throw new Error('expected loadConfig to throw ConfigError');
}

describe('loadConfig', () => {
  it('applies every default for an empty environment', () => {
    expect(load({})).toEqual({
      dbPath: join(HOME, '.mcp-tcg-inventory', 'inventory.db'),
      defaultMinStock: 4,
      logLevel: 'info',
      scryfall: { baseUrl: 'https://api.scryfall.com', timeoutMs: 10000, cacheTtlHours: 24 },
    });
  });

  it('treats empty strings as unset', () => {
    const emptyEnv = Object.fromEntries(Object.keys(ENV_DEFAULTS).map((key) => [key, '']));
    expect(load(emptyEnv)).toEqual(load({}));
  });

  it('ignores unrelated variables', () => {
    expect(load({ PATH: '/usr/bin', HOME: '/elsewhere' })).toEqual(load({}));
  });

  it('applies valid overrides', () => {
    expect(
      load({
        TCG_INVENTORY_DB_PATH: 'data/inv.db',
        TCG_INVENTORY_DEFAULT_MIN_STOCK: '0',
        TCG_INVENTORY_LOG_LEVEL: 'debug',
        SCRYFALL_BASE_URL: 'http://localhost:8080/',
        SCRYFALL_TIMEOUT_MS: '1000',
        SCRYFALL_CACHE_TTL_HOURS: '720',
      }),
    ).toEqual({
      dbPath: resolve(CWD, 'data/inv.db'),
      defaultMinStock: 0,
      logLevel: 'debug',
      scryfall: { baseUrl: 'http://localhost:8080', timeoutMs: 1000, cacheTtlHours: 720 },
    });
  });

  it('keeps :memory: as the database path', () => {
    expect(load({ TCG_INVENTORY_DB_PATH: ':memory:' }).dbPath).toBe(':memory:');
  });

  describe('TCG_INVENTORY_DEFAULT_MIN_STOCK', () => {
    it.each(['abc', '-1', '4.5', '1e3', '10001', ' 4'])('rejects %j', (value) => {
      expect(configErrorMessage({ TCG_INVENTORY_DEFAULT_MIN_STOCK: value })).toBe(
        `Invalid configuration: TCG_INVENTORY_DEFAULT_MIN_STOCK must be an integer from 0 to 10000 (got ${JSON.stringify(value)})`,
      );
    });

    it.each([
      ['0', 0],
      ['10000', 10000],
    ])('accepts %j', (value, expected) => {
      expect(load({ TCG_INVENTORY_DEFAULT_MIN_STOCK: value }).defaultMinStock).toBe(expected);
    });
  });

  describe('SCRYFALL_TIMEOUT_MS', () => {
    it.each(['999', '60001'])('rejects %j', (value) => {
      expect(configErrorMessage({ SCRYFALL_TIMEOUT_MS: value })).toBe(
        `Invalid configuration: SCRYFALL_TIMEOUT_MS must be an integer from 1000 to 60000 (got "${value}")`,
      );
    });

    it.each([
      ['1000', 1000],
      ['60000', 60000],
    ])('accepts %j', (value, expected) => {
      expect(load({ SCRYFALL_TIMEOUT_MS: value }).scryfall.timeoutMs).toBe(expected);
    });
  });

  describe('SCRYFALL_CACHE_TTL_HOURS', () => {
    it.each(['12', '721'])('rejects %j', (value) => {
      expect(configErrorMessage({ SCRYFALL_CACHE_TTL_HOURS: value })).toBe(
        `Invalid configuration: SCRYFALL_CACHE_TTL_HOURS must be an integer from 24 to 720 (got "${value}")`,
      );
    });

    it.each([
      ['24', 24],
      ['720', 720],
    ])('accepts %j', (value, expected) => {
      expect(load({ SCRYFALL_CACHE_TTL_HOURS: value }).scryfall.cacheTtlHours).toBe(expected);
    });
  });

  it('rejects an unknown log level', () => {
    expect(configErrorMessage({ TCG_INVENTORY_LOG_LEVEL: 'verbose' })).toBe(
      'Invalid configuration: TCG_INVENTORY_LOG_LEVEL must be one of debug, info, warn, error (got "verbose")',
    );
  });

  it.each(['ftp://x', 'not a url'])('rejects the base URL %j', (value) => {
    expect(configErrorMessage({ SCRYFALL_BASE_URL: value })).toBe(
      'Invalid configuration: SCRYFALL_BASE_URL must be an http or https URL (value hidden)',
    );
  });

  it('strips trailing slashes from the base URL', () => {
    expect(load({ SCRYFALL_BASE_URL: 'https://api.scryfall.com//' }).scryfall.baseUrl).toBe(
      'https://api.scryfall.com',
    );
  });

  it('joins several problems into one line', () => {
    const message = configErrorMessage({
      TCG_INVENTORY_DEFAULT_MIN_STOCK: 'abc',
      TCG_INVENTORY_LOG_LEVEL: 'verbose',
    });
    expect(message).toBe(
      'Invalid configuration: TCG_INVENTORY_DEFAULT_MIN_STOCK must be an integer from 0 to 10000 (got "abc"); TCG_INVENTORY_LOG_LEVEL must be one of debug, info, warn, error (got "verbose")',
    );
    expect(message).not.toContain('\n');
  });

  it('throws a ConfigError named ConfigError', () => {
    expect(() => load({ SCRYFALL_TIMEOUT_MS: 'x' })).toThrow(ConfigError);
    try {
      load({ SCRYFALL_TIMEOUT_MS: 'x' });
    } catch (error) {
      expect((error as Error).name).toBe('ConfigError');
    }
  });
});

describe('.env.example', () => {
  const ENV_EXAMPLE_LINE = /^# ([A-Z_]+)=(.*)$/;
  const exampleText = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
  const exampleDefaults: Record<string, string> = Object.fromEntries(
    exampleText
      .split('\n')
      .map((line) => ENV_EXAMPLE_LINE.exec(line))
      .filter((match) => match !== null)
      .map((match): [string, string] => [match[1] ?? '', match[2] ?? '']),
  );

  it('documents every variable with the default used in code', () => {
    expect(exampleDefaults).toEqual(ENV_DEFAULTS);
  });
});
