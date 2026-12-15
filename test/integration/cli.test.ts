// QA process-level tests for the command line and shutdown paths of the entry point.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/migrations.ts';
import {
  killLeftoverChildren,
  PROCESS_TEST_TIMEOUT_MS,
  REPO_ROOT,
  runEntry,
  SRC_ENTRY,
} from '../helpers/spawn-entry.ts';

const { version } = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
  version: string;
};

const IS_WINDOWS = process.platform === 'win32';
const temporaryDirectories: string[] = [];

function makeTemporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'mcp-tcg-cli-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  killLeftoverChildren();
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  }
});

describe('command line (src)', () => {
  it.each([['-v'], ['--version']])(
    '%s prints only the version on stdout',
    async (flag) => {
      const result = await runEntry(SRC_ENTRY, [flag]);
      expect(result.code).toBe(0);
      expect(result.stdout).toBe(`${version}\n`);
      expect(result.stderr).toBe('');
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it.each([['-h'], ['--help']])(
    '%s prints usage on stdout and exits 0',
    async (flag) => {
      const result = await runEntry(SRC_ENTRY, [flag]);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Usage: mcp-tcg-inventory [seed] [options]');
      expect(result.stdout).toContain('seed           Load sample cards into an empty database');
      expect(result.stdout).toContain('--version');
      // .env.example is not in the npm package, so the help points to the README instead.
      expect(result.stdout).toContain(
        'https://github.com/sefas-labs/mcp-tcg-inventory#configuration',
      );
      expect(result.stderr).toBe('');
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it.each([
    [['--version', '--help'], 'Expected at most one option (got: --version --help)'],
    [['--version', '--version'], 'Expected at most one option (got: --version --version)'],
    [['--help', 'extra'], 'Unknown argument: extra'],
    [['seed', 'extra'], 'Unknown argument: extra'],
    [['-V'], 'Unknown argument: -V'],
    [['SEED'], 'Unknown argument: SEED'],
  ])(
    '%j exits 1 with a message on stderr and nothing on stdout',
    async (args, message) => {
      const result = await runEntry(SRC_ENTRY, args);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr.split('\n')[0]).toBe(message);
      expect(result.stderr).toContain('Usage: mcp-tcg-inventory');
    },
    PROCESS_TEST_TIMEOUT_MS,
  );
});

describe('server process (src)', () => {
  it(
    'resolves a relative database path against the working directory and creates it there',
    async () => {
      const workDirectory = makeTemporaryDirectory();
      const result = await runEntry(join(REPO_ROOT, SRC_ENTRY), [], {
        cwd: workDirectory,
        env: { TCG_INVENTORY_DB_PATH: 'qa-relative/inventory.db' },
      });
      expect(result.code).toBe(0);
      expect(result.stdout).toBe('');
      const expectedPath = join(workDirectory, 'qa-relative', 'inventory.db');
      // macOS tmpdir() is a symlink (/var → /private/var); compare the logged suffix only.
      expect(result.stderr).toMatch(/Using database at \S*qa-relative[\\/]inventory\.db/);
      expect(existsSync(expectedPath)).toBe(true);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    'logs the :memory: database as is',
    async () => {
      const result = await runEntry(SRC_ENTRY, [], { env: { TCG_INVENTORY_DB_PATH: ':memory:' } });
      expect(result.code).toBe(0);
      expect(result.stderr).toContain('Using database at :memory:');
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    'shows debug lines on stderr only when TCG_INVENTORY_LOG_LEVEL=debug',
    async () => {
      const result = await runEntry(SRC_ENTRY, [], {
        env: { TCG_INVENTORY_DB_PATH: ':memory:', TCG_INVENTORY_LOG_LEVEL: 'debug' },
      });
      expect(result.code).toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(/ DEBUG MCP server listening/);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    'hides info lines (including the database line) at TCG_INVENTORY_LOG_LEVEL=error',
    async () => {
      const result = await runEntry(SRC_ENTRY, [], {
        env: { TCG_INVENTORY_DB_PATH: ':memory:', TCG_INVENTORY_LOG_LEVEL: 'error' },
      });
      expect(result.code).toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('');
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  // Windows has no POSIX signals: child.kill() terminates the process without running handlers.
  it.skipIf(IS_WINDOWS).each(['SIGTERM', 'SIGINT'] as const)(
    'shuts down cleanly with exit 0 on %s once listening',
    async (signal) => {
      const result = await runEntry(SRC_ENTRY, [], {
        env: { TCG_INVENTORY_DB_PATH: ':memory:', TCG_INVENTORY_LOG_LEVEL: 'debug' },
        afterOutput: { trigger: 'MCP server listening', action: (child) => child.kill(signal) },
      });
      expect(result.signal).toBeNull();
      expect(result.code).toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain(`Shutting down (${signal})`);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it.skipIf(IS_WINDOWS)(
    'shuts down cleanly on a SIGTERM sent during startup (QA B2)',
    async () => {
      const dbPath = join(makeTemporaryDirectory(), 'inventory.db');
      // "Using database at" is logged after the handlers are installed and before the database
      // is opened and the server connected.
      const result = await runEntry(SRC_ENTRY, [], {
        env: { TCG_INVENTORY_DB_PATH: dbPath },
        afterOutput: { trigger: 'Using database at', action: (child) => child.kill('SIGTERM') },
      });
      expect(result.signal).toBeNull();
      expect(result.code).toBe(0);
      expect(result.stderr).toContain('Shutting down (SIGTERM)');
      expect(result.stderr).not.toContain('Error while closing');
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    'closes the database when startup fails after opening it',
    async () => {
      const dbPath = join(makeTemporaryDirectory(), 'inventory.db');
      const db = new DatabaseSync(dbPath);
      migrate(db);
      // A damaged database: building the context fails after the server opened the file.
      db.exec('DROP TABLE scryfall_cache');
      db.close();

      const result = await runEntry(SRC_ENTRY, [], { env: { TCG_INVENTORY_DB_PATH: dbPath } });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(
        'mcp-tcg-inventory failed to start: no such table: scryfall_cache',
      );
      // SQLite removes the -wal file only on a clean close.
      expect(existsSync(`${dbPath}-wal`)).toBe(false);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    'reports every invalid variable in one stderr line and exits 1',
    async () => {
      const result = await runEntry(SRC_ENTRY, [], {
        env: { SCRYFALL_TIMEOUT_MS: '5', SCRYFALL_CACHE_TTL_HOURS: '1' },
      });
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      const lines = result.stderr.split('\n').filter((line) => line !== '');
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(
        /^Invalid configuration: SCRYFALL_TIMEOUT_MS .*; SCRYFALL_CACHE_TTL_HOURS /,
      );
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    'never echoes a base URL with credentials',
    async () => {
      const result = await runEntry(SRC_ENTRY, [], {
        env: { SCRYFALL_BASE_URL: 'https://user:hunter2@proxy.test' },
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('SCRYFALL_BASE_URL must not contain credentials');
      expect(result.stderr).not.toContain('hunter2');
    },
    PROCESS_TEST_TIMEOUT_MS,
  );
});
