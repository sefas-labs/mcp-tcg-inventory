// QA edge cases for loadConfig: limits, odd numeric spellings, case and URL shapes.
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../../src/config/env.ts';

const HOME = resolve('/home/tester');
const CWD = resolve('/work/project');

function load(env: Record<string, string>): ReturnType<typeof loadConfig> {
  return loadConfig(env, HOME, CWD);
}

describe('loadConfig edge cases', () => {
  describe('integer settings', () => {
    it.each([
      ['0004', 4],
      ['00', 0],
    ])('accepts the leading-zero value %j as %d', (value, expected) => {
      expect(load({ TCG_INVENTORY_DEFAULT_MIN_STOCK: value }).defaultMinStock).toBe(expected);
    });

    it.each([
      '+4',
      '4 ',
      '\t4',
      '4\n',
      '0x10',
      '４', // full-width digit
      '99999999999999999999', // beyond Number.MAX_SAFE_INTEGER
      'Infinity',
      'NaN',
    ])('rejects %j for TCG_INVENTORY_DEFAULT_MIN_STOCK', (value) => {
      expect(() => load({ TCG_INVENTORY_DEFAULT_MIN_STOCK: value })).toThrow(ConfigError);
    });

    it.each([
      ['SCRYFALL_TIMEOUT_MS', '-1000'],
      ['SCRYFALL_TIMEOUT_MS', '1000.0'],
      ['SCRYFALL_CACHE_TTL_HOURS', '23'],
      ['SCRYFALL_CACHE_TTL_HOURS', '24.5'],
    ])('rejects %s=%j', (key, value) => {
      expect(() => load({ [key]: value })).toThrow(ConfigError);
    });

    it('returns numbers, not strings', () => {
      const config = load({ SCRYFALL_TIMEOUT_MS: '2500', SCRYFALL_CACHE_TTL_HOURS: '48' });
      expect(config.scryfall.timeoutMs).toBe(2500);
      expect(config.scryfall.cacheTtlHours).toBe(48);
    });
  });

  describe('TCG_INVENTORY_LOG_LEVEL', () => {
    it.each(['debug', 'info', 'warn', 'error'])('accepts %j', (level) => {
      expect(load({ TCG_INVENTORY_LOG_LEVEL: level }).logLevel).toBe(level);
    });

    it.each(['INFO', 'Debug', ' info', 'warning'])(
      'rejects %j (case-sensitive, no trimming)',
      (level) => {
        expect(() => load({ TCG_INVENTORY_LOG_LEVEL: level })).toThrow(
          /TCG_INVENTORY_LOG_LEVEL must be one of debug, info, warn, error/,
        );
      },
    );
  });

  describe('SCRYFALL_BASE_URL', () => {
    it.each([
      'https://',
      'http://',
      'file:///etc/passwd',
      'javascript:alert(1)',
      '//api.test',
      ' ',
    ])('rejects %j', (value) => {
      expect(() => load({ SCRYFALL_BASE_URL: value })).toThrow(
        /SCRYFALL_BASE_URL must be an http or https URL/,
      );
    });

    it.each([
      'https://user:secret@api.test',
      'https://user@api.test',
      'https://api.test/?key=1',
      'https://api.test/?',
      'https://api.test/#frag',
      'https://api.test#',
    ])('rejects credentials, query or fragment in %j without echoing the value', (value) => {
      let message = '';
      try {
        load({ SCRYFALL_BASE_URL: value });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe(
        'Invalid configuration: SCRYFALL_BASE_URL must not contain credentials, a query or a fragment (value hidden)',
      );
      expect(message).not.toContain('secret');
    });

    it.each([
      ['http://localhost', 'http://localhost'],
      ['http://127.0.0.1:8080/', 'http://127.0.0.1:8080'],
      ['https://proxy.test/scryfall/', 'https://proxy.test/scryfall'],
      ['https://proxy.test/scryfall', 'https://proxy.test/scryfall'],
    ])('accepts %j as %j', (value, expected) => {
      expect(load({ SCRYFALL_BASE_URL: value }).scryfall.baseUrl).toBe(expected);
    });
  });

  describe('TCG_INVENTORY_DB_PATH', () => {
    it('expands ~ against the given home directory', () => {
      expect(load({ TCG_INVENTORY_DB_PATH: '~/shop/inv.db' }).dbPath).toBe(
        resolve(HOME, 'shop', 'inv.db'),
      );
    });

    it.each(['~', '~/', 'data/', 'data\\', '/'])('rejects the directory path %j', (value) => {
      expect(() => load({ TCG_INVENTORY_DB_PATH: value })).toThrow(
        `Invalid configuration: TCG_INVENTORY_DB_PATH must point to a database file, not a directory (got ${JSON.stringify(value)})`,
      );
    });

    it('rejects a path that resolves to the home directory', () => {
      expect(() => load({ TCG_INVENTORY_DB_PATH: HOME })).toThrow(/not a directory/);
    });

    it.each([' ', '\t', '  \n '])('rejects the blank path %j', (value) => {
      expect(() => load({ TCG_INVENTORY_DB_PATH: value })).toThrow(
        /^Invalid configuration: TCG_INVENTORY_DB_PATH must not be blank/,
      );
    });

    it('keeps an absolute path', () => {
      const absolute = resolve('/srv/data/inv.db');
      expect(load({ TCG_INVENTORY_DB_PATH: absolute }).dbPath).toBe(absolute);
    });
  });

  it('reports only the variable that failed when the others are valid', () => {
    expect(() =>
      load({
        TCG_INVENTORY_DEFAULT_MIN_STOCK: '5',
        SCRYFALL_TIMEOUT_MS: '70000',
      }),
    ).toThrow(
      /^Invalid configuration: SCRYFALL_TIMEOUT_MS must be an integer from 1000 to 60000 \(got "70000"\)$/,
    );
  });

  it('reads process.env when no environment is given', () => {
    // Only checks that the default parameter works; the result depends on the runner's env.
    expect(() => loadConfig()).not.toThrow();
  });
});
