// Process-level tests: spawn the real entry point from source (no build needed) and talk to it
// over stdio, the way an MCP client does.
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildEnv,
  killLeftoverChildren,
  PROCESS_TEST_TIMEOUT_MS,
  REPO_ROOT,
  spawnEntry,
  SRC_ENTRY,
  waitForClose,
} from '../helpers/spawn-entry.ts';

// Extra wait after the startup log, to catch anything written to stdout shortly after it.
const QUIET_PERIOD_MS = 200;
const SEED_REFUSED_MESSAGE = 'Database already contains cards; refusing to seed.';

const packageJson = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
  version: string;
};
const EXPECTED_SERVER_INFO = { name: 'mcp-tcg-inventory', version: packageJson.version };

interface RunningServer {
  child: ChildProcessWithoutNullStreams;
  stdout(): string;
  stderr(): string;
  waitFor(stream: 'stdout' | 'stderr', predicate: (text: string) => boolean): Promise<void>;
  exitCode(): Promise<number | null>;
}

function startServer(
  args: string[] = [],
  envOverrides: Record<string, string> = {},
): RunningServer {
  const child = spawnEntry(SRC_ENTRY, args, { env: envOverrides });
  const output = { stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (output.stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (output.stderr += chunk));
  const closed = waitForClose(child).then(({ code }) => code);

  const waitFor = (stream: 'stdout' | 'stderr', predicate: (text: string) => boolean) =>
    new Promise<void>((resolve, reject) => {
      const check = (): void => {
        if (predicate(output[stream])) {
          child[stream].off('data', check);
          resolve();
        }
      };
      child[stream].on('data', check);
      void closed.then(() =>
        reject(new Error(`process exited before ${stream} matched; stderr: ${output.stderr}`)),
      );
      check();
    });

  return {
    child,
    stdout: () => output.stdout,
    stderr: () => output.stderr,
    waitFor,
    exitCode: () => closed,
  };
}

function sendMessage(child: ChildProcessWithoutNullStreams, message: object): void {
  child.stdin.write(`${JSON.stringify(message)}\n`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const temporaryDirectories: string[] = [];

function makeDbPath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'mcp-tcg-stdio-'));
  temporaryDirectories.push(directory);
  return join(directory, 'inventory.db');
}

function readSchemaVersions(dbPath: string): unknown[] {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare('SELECT version FROM schema_migrations').all();
  } finally {
    db.close();
  }
}

afterEach(() => {
  killLeftoverChildren();
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  }
});

describe('stdio server', () => {
  it(
    'stays silent on stdout until a request, then answers initialize and exits on stdin end',
    async () => {
      const dbPath = makeDbPath();
      const server = startServer([], { TCG_INVENTORY_DB_PATH: dbPath });

      await server.waitFor('stderr', (text) => text.includes(`Using database at ${dbPath}`));
      await delay(QUIET_PERIOD_MS);
      expect(server.stdout()).toBe('');

      sendMessage(server.child, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'stdio-test', version: '0.0.0' },
        },
      });
      await server.waitFor('stdout', (text) => text.includes('\n'));

      const [firstLine = ''] = server.stdout().split('\n');
      const response = JSON.parse(firstLine) as {
        jsonrpc: string;
        id: number;
        result: { serverInfo: unknown; protocolVersion: unknown };
      };
      expect(response.jsonrpc).toBe('2.0');
      expect(response.id).toBe(1);
      expect(response.result.serverInfo).toEqual(EXPECTED_SERVER_INFO);
      expect(typeof response.result.protocolVersion).toBe('string');

      sendMessage(server.child, { jsonrpc: '2.0', method: 'notifications/initialized' });
      server.child.stdin.end();

      expect(await server.exitCode()).toBe(0);
      const stdoutLines = server
        .stdout()
        .split('\n')
        .filter((line) => line !== '');
      for (const line of stdoutLines) {
        expect(JSON.parse(line)).toMatchObject({ jsonrpc: '2.0' });
      }
      // Proves the stdin 'end' handler ran, not just that the process happened to exit.
      expect(server.stderr()).toContain('Shutting down (stdin closed)');
      // The database is created and migrated at startup, then closed cleanly.
      expect(existsSync(dbPath)).toBe(true);
      expect(readSchemaVersions(dbPath)).toEqual([{ version: 1 }]);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    'reports its name and version to an SDK client',
    async () => {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [SRC_ENTRY],
        cwd: REPO_ROOT,
        env: buildEnv({ TCG_INVENTORY_DB_PATH: ':memory:' }),
        stderr: 'pipe',
      });
      const client = new Client({ name: 'stdio-test', version: '0.0.0' });
      await client.connect(transport);
      try {
        expect(client.getServerVersion()).toEqual(EXPECTED_SERVER_INFO);
      } finally {
        await client.close();
      }
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    'opens and migrates a database file and answers search_cards over stdio (AC12)',
    async () => {
      const dbPath = makeDbPath();
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [SRC_ENTRY],
        cwd: REPO_ROOT,
        env: buildEnv({ TCG_INVENTORY_DB_PATH: dbPath }),
        stderr: 'pipe',
      });
      let stderr = '';
      transport.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
      const client = new Client({ name: 'stdio-test', version: '0.0.0' });
      await client.connect(transport);
      try {
        await client.listTools();
        const result = await client.callTool({ name: 'search_cards', arguments: {} });
        expect(result.isError).toBeUndefined();
        expect(result.structuredContent).toMatchObject({ total: 0, items: [] });
      } finally {
        await client.close();
      }
      expect(stderr).toContain(`Using database at ${dbPath}`);
      expect(stderr).toContain('Applied database migrations: 1');
      expect(readSchemaVersions(dbPath)).toEqual([{ version: 1 }]);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    'prints the version with --version',
    async () => {
      const server = startServer(['--version']);
      expect(await server.exitCode()).toBe(0);
      expect(server.stdout()).toBe(`${packageJson.version}\n`);
      expect(server.stderr()).not.toContain('Error');
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    'exits 1 with a one-line message on invalid configuration',
    async () => {
      const server = startServer([], { TCG_INVENTORY_DEFAULT_MIN_STOCK: 'abc' });
      expect(await server.exitCode()).toBe(1);
      expect(server.stdout()).toBe('');
      expect(server.stderr()).toContain(
        'Invalid configuration: TCG_INVENTORY_DEFAULT_MIN_STOCK must be an integer from 0 to 10000 (got "abc")',
      );
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    'exits 1 with usage on stderr for an unknown argument',
    async () => {
      const server = startServer(['bogus']);
      expect(await server.exitCode()).toBe(1);
      expect(server.stdout()).toBe('');
      expect(server.stderr()).toContain('Unknown argument: bogus');
      expect(server.stderr()).toContain('Usage: mcp-tcg-inventory');
    },
    PROCESS_TEST_TIMEOUT_MS,
  );
});

describe('seed command', () => {
  it(
    'seeds an empty database once, then refuses',
    async () => {
      const dbPath = makeDbPath();
      const first = startServer(['seed'], { TCG_INVENTORY_DB_PATH: dbPath });
      expect(await first.exitCode()).toBe(0);
      expect(first.stdout()).toMatch(
        /^Seeded 50 cards \(\d+ stock movements\) into .*inventory\.db\n$/,
      );

      const second = startServer(['seed'], { TCG_INVENTORY_DB_PATH: dbPath });
      expect(await second.exitCode()).toBe(1);
      expect(second.stdout()).toBe('');
      expect(second.stderr()).toBe(`${SEED_REFUSED_MESSAGE}\n`);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );
});
