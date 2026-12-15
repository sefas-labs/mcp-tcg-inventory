import os from 'node:os';
import { parse, resolve } from 'node:path';
import * as z from 'zod';
import { LOG_LEVELS, type LogLevel } from '../logger.ts';
import { resolveDbPath } from './paths.ts';

// Defaults are kept as the raw strings a user would write, so .env.example can mirror them
// exactly (checked by a test) and they go through the same validation as user input.
export const ENV_DEFAULTS = {
  TCG_INVENTORY_DB_PATH: '~/.mcp-tcg-inventory/inventory.db',
  TCG_INVENTORY_DEFAULT_MIN_STOCK: '4',
  TCG_INVENTORY_LOG_LEVEL: 'info',
  SCRYFALL_BASE_URL: 'https://api.scryfall.com',
  SCRYFALL_TIMEOUT_MS: '10000',
  SCRYFALL_CACHE_TTL_HOURS: '24',
} as const;

type EnvKey = keyof typeof ENV_DEFAULTS;

export interface Config {
  /** Absolute path, or ':memory:'. */
  dbPath: string;
  defaultMinStock: number;
  logLevel: LogLevel;
  scryfall: {
    /** http(s) URL without a trailing slash. */
    baseUrl: string;
    timeoutMs: number;
    cacheTtlHours: number;
  };
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

const MIN_STOCK_RANGE = { min: 0, max: 10_000 };
const TIMEOUT_MS_RANGE = { min: 1_000, max: 60_000 };
const CACHE_TTL_HOURS_RANGE = { min: 24, max: 720 };

// Digits only: rejects signs, decimals, exponents and whitespace that Number() would accept.
const UNSIGNED_INTEGER_PATTERN = /^\d+$/;
const TRAILING_SLASHES_PATTERN = /\/+$/;
const HTTP_PROTOCOLS = new Set(['http:', 'https:']);

function integerSetting(name: EnvKey, range: { min: number; max: number }) {
  const isIntegerInRange = (value: string): boolean => {
    const isDigitsOnly = UNSIGNED_INTEGER_PATTERN.test(value);
    const number = Number(value);
    return isDigitsOnly && number >= range.min && number <= range.max;
  };
  return z
    .string()
    .refine(isIntegerInRange, {
      error: `${name} must be an integer from ${range.min} to ${range.max}`,
    })
    .transform(Number);
}

function isHttpUrl(value: string): boolean {
  const url = URL.parse(value);
  return url !== null && HTTP_PROTOCOLS.has(url.protocol);
}

// Credentials would end up in logs and requests; a query or fragment breaks the path joins the
// Scryfall client does. `URL.parse` keeps an empty "?" or "#" out of search/hash, so check text.
function hasOnlyOriginAndPath(value: string): boolean {
  const url = URL.parse(value);
  if (url === null) {
    return true; // Reported once, by the isHttpUrl check.
  }
  const hasCredentials = url.username !== '' || url.password !== '';
  const hasQueryOrFragment = value.includes('?') || value.includes('#');
  return !hasCredentials && !hasQueryOrFragment;
}

const isBlank = (value: string): boolean => value.trim() === '';
// A trailing separator names a directory, never a database file.
const TRAILING_SEPARATOR_PATTERN = /[\\/]$/;
const endsWithSeparator = (value: string): boolean => TRAILING_SEPARATOR_PATTERN.test(value);
const DB_PATH_IS_DIRECTORY_MESSAGE =
  'TCG_INVENTORY_DB_PATH must point to a database file, not a directory';

// Keys are the variable names so every issue path points at the variable to fix.
const envSchema = z.object({
  TCG_INVENTORY_DB_PATH: z
    .string()
    .refine((value) => !isBlank(value), { error: 'TCG_INVENTORY_DB_PATH must not be blank' })
    .refine((value) => !endsWithSeparator(value), { error: DB_PATH_IS_DIRECTORY_MESSAGE }),
  TCG_INVENTORY_DEFAULT_MIN_STOCK: integerSetting(
    'TCG_INVENTORY_DEFAULT_MIN_STOCK',
    MIN_STOCK_RANGE,
  ),
  TCG_INVENTORY_LOG_LEVEL: z.enum(LOG_LEVELS, {
    error: `TCG_INVENTORY_LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')}`,
  }),
  SCRYFALL_BASE_URL: z
    .string()
    .refine(isHttpUrl, { error: 'SCRYFALL_BASE_URL must be an http or https URL' })
    .refine(hasOnlyOriginAndPath, {
      error: 'SCRYFALL_BASE_URL must not contain credentials, a query or a fragment',
    })
    .transform((url) => url.replace(TRAILING_SLASHES_PATTERN, '')),
  SCRYFALL_TIMEOUT_MS: integerSetting('SCRYFALL_TIMEOUT_MS', TIMEOUT_MS_RANGE),
  SCRYFALL_CACHE_TTL_HOURS: integerSetting('SCRYFALL_CACHE_TTL_HOURS', CACHE_TTL_HOURS_RANGE),
});

/** Picks our variables from the environment; an empty string counts as unset. */
function readRawSettings(env: NodeJS.ProcessEnv): Record<EnvKey, string> {
  const keys = Object.keys(ENV_DEFAULTS) as EnvKey[];
  const entries = keys.map((key) => {
    const value = env[key];
    const isUnset = value === undefined || value === '';
    return [key, isUnset ? ENV_DEFAULTS[key] : value] as const;
  });
  return Object.fromEntries(entries) as Record<EnvKey, string>;
}

// URLs can carry credentials, and this message ends up in client logs: never echo them.
const REDACTED_KEYS: ReadonlySet<string> = new Set<EnvKey>(['SCRYFALL_BASE_URL']);

function describeValue(key: string, raw: Record<EnvKey, string>): string {
  if (REDACTED_KEYS.has(key)) {
    return ' (value hidden)';
  }
  const isKnownKey = Object.hasOwn(raw, key);
  return isKnownKey ? ` (got ${JSON.stringify(raw[key as EnvKey])})` : '';
}

function formatIssues(issues: readonly z.core.$ZodIssue[], raw: Record<EnvKey, string>): string {
  const problems = issues.map((issue) => {
    const [firstPathSegment] = issue.path;
    // Every schema issue names a variable today; an object-level issue would have no path.
    if (firstPathSegment === undefined) {
      return issue.message;
    }
    return `${issue.message}${describeValue(String(firstPathSegment), raw)}`;
  });
  return `Invalid configuration: ${problems.join('; ')}`;
}

function failIfNotAFile(dbPath: string, homedir: string, rawPath: string): void {
  const isHomeDirectory = dbPath === resolve(homedir);
  const isFilesystemRoot = dbPath === parse(dbPath).root;
  if (isHomeDirectory || isFilesystemRoot) {
    throw new ConfigError(
      `Invalid configuration: ${DB_PATH_IS_DIRECTORY_MESSAGE} (got ${JSON.stringify(rawPath)})`,
    );
  }
}

/** Parses the environment into a Config, or throws a one-line ConfigError. */
export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  homedir: string = os.homedir(),
  cwd: string = process.cwd(),
): Config {
  const raw = readRawSettings(env);
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    throw new ConfigError(formatIssues(result.error.issues, raw));
  }
  const settings = result.data;
  const dbPath = resolveDbPath(settings.TCG_INVENTORY_DB_PATH, homedir, cwd);
  failIfNotAFile(dbPath, homedir, settings.TCG_INVENTORY_DB_PATH);
  return {
    dbPath,
    defaultMinStock: settings.TCG_INVENTORY_DEFAULT_MIN_STOCK,
    logLevel: settings.TCG_INVENTORY_LOG_LEVEL,
    scryfall: {
      baseUrl: settings.SCRYFALL_BASE_URL,
      timeoutMs: settings.SCRYFALL_TIMEOUT_MS,
      cacheTtlHours: settings.SCRYFALL_CACHE_TTL_HOURS,
    },
  };
}
