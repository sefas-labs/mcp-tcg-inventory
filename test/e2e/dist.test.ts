// End-to-end tests for the compiled entry point (dist/index.js), run by `npm run test:e2e`
// right after a build: the same file `npx mcp-tcg-inventory` executes.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  buildEnv,
  DIST_ENTRY,
  killLeftoverChildren,
  REPO_ROOT,
  runEntry,
  spawnEntry,
  waitForClose,
} from '../helpers/spawn-entry.ts';

const DIST_ENTRY_PATH = join(REPO_ROOT, DIST_ENTRY);
const INITIALIZE_REQUEST_ID = 7;
const EXPECTED_TOOL_NAMES = [
  'add_stock',
  'get_card',
  'low_stock_report',
  'price_lookup',
  'remove_stock',
  'search_cards',
];
const SEED_OUTPUT_PATTERN = /^Seeded 50 cards \(\d+ stock movements\) into (.+)\n$/;

const { version } = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
  version: string;
};

const temporaryDirectories: string[] = [];

function makeDbPath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'mcp-tcg-e2e-'));
  temporaryDirectories.push(directory);
  return join(directory, 'inventory.db');
}

beforeAll(() => {
  if (!existsSync(DIST_ENTRY_PATH)) {
    throw new Error('dist/index.js not found: run "npm run test:e2e" (it builds first)');
  }
});

afterEach(() => {
  killLeftoverChildren();
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  }
});

describe('compiled entry point (dist)', () => {
  it('starts with a shebang so npm can install it as a bin', () => {
    const [firstLine] = readFileSync(DIST_ENTRY_PATH, 'utf8').split(/\r?\n/);
    expect(firstLine).toBe('#!/usr/bin/env node');
  });

  it('prints only the version with --version', async () => {
    const result = await runEntry(DIST_ENTRY, ['--version']);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`${version}\n`);
    expect(result.stderr).toBe('');
  });

  it('answers initialize with nothing but JSON-RPC on stdout', async () => {
    let stdoutBeforeRequest: string | undefined;
    const child = spawnEntry(DIST_ENTRY, [], {
      env: { TCG_INVENTORY_DB_PATH: ':memory:', TCG_INVENTORY_LOG_LEVEL: 'debug' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
      if (stdout.includes('\n')) {
        child.stdin.end();
      }
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
      if (stdoutBeforeRequest === undefined && stderr.includes('MCP server listening')) {
        stdoutBeforeRequest = stdout;
        const request = {
          jsonrpc: '2.0',
          id: INITIALIZE_REQUEST_ID,
          method: 'initialize',
          params: {
            protocolVersion: LATEST_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: 'e2e', version: '0.0.0' },
          },
        };
        child.stdin.write(`${JSON.stringify(request)}\n`);
      }
    });
    const { code } = await waitForClose(child);

    expect(code).toBe(0);
    expect(stdoutBeforeRequest).toBe('');
    const lines = stdout.split('\n').filter((line) => line !== '');
    const messages = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    for (const message of messages) {
      expect(message).toMatchObject({ jsonrpc: '2.0' });
    }
    const responses = messages.filter((message) => message.id === INITIALIZE_REQUEST_ID);
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({
      result: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        serverInfo: { name: 'mcp-tcg-inventory', version },
      },
    });
    expect(stderr).toContain('Using database at :memory:');
  });

  it('seeds a database and serves search_cards from it over stdio', async () => {
    const dbPath = makeDbPath();
    const seed = await runEntry(DIST_ENTRY, ['seed'], {
      env: { TCG_INVENTORY_DB_PATH: dbPath },
    });
    expect(seed.code).toBe(0);
    expect(seed.stdout).toMatch(SEED_OUTPUT_PATTERN);
    expect(SEED_OUTPUT_PATTERN.exec(seed.stdout)?.[1]).toBe(dbPath);

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [DIST_ENTRY],
      cwd: REPO_ROOT,
      env: buildEnv({ TCG_INVENTORY_DB_PATH: dbPath }),
      stderr: 'pipe',
    });
    const client = new Client({ name: 'e2e', version: '0.0.0' });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual(EXPECTED_TOOL_NAMES);

      const result = await client.callTool({
        name: 'search_cards',
        arguments: { query: 'lightning bolt' },
      });
      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toMatchObject({
        total: 1,
        items: [{ name: 'Lightning Bolt', set_code: 'm10', game: 'mtg' }],
      });
    } finally {
      await client.close();
    }
  });
});
