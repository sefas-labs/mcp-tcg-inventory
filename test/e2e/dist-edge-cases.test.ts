// QA edge cases for the compiled entry point (dist/index.js): command-line errors, invalid
// configuration, seed refusals, file permissions and tool error paths over a raw stdio session.
// These are the paths an `npx mcp-tcg-inventory` user hits first when something is wrong.
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  DIST_ENTRY,
  killLeftoverChildren,
  REPO_ROOT,
  runEntry,
  spawnEntry,
  waitForClose,
} from '../helpers/spawn-entry.ts';

const DIST_ENTRY_PATH = join(REPO_ROOT, DIST_ENTRY);
const README_CONFIGURATION_LINK = 'https://github.com/sefas-labs/mcp-tcg-inventory#configuration';
const SEED_REFUSED_MESSAGE = 'Database already contains cards; refusing to seed.';
const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const PERMISSION_BITS = 0o777;
const isWindows = process.platform === 'win32';

const temporaryDirectories: string[] = [];

function makeTemporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'mcp-tcg-e2e-qa-'));
  temporaryDirectories.push(directory);
  return directory;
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

describe('dist command line', () => {
  it.each(['--help', '-h'])('prints the usage with the README link for %s', async (flag) => {
    const result = await runEntry(DIST_ENTRY, [flag]);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^Usage: mcp-tcg-inventory \[seed\] \[options\]\n/);
    expect(result.stdout).toContain(README_CONFIGURATION_LINK);
    expect(result.stderr).toBe('');
  });

  it('prints the version for -v', async () => {
    const result = await runEntry(DIST_ENTRY, ['-v']);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^\d+\.\d+\.\d+\n$/);
  });

  it('rejects an unknown argument on stderr, keeping stdout empty', async () => {
    const result = await runEntry(DIST_ENTRY, ['--bogus']);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.split('\n')[0]).toBe('Unknown argument: --bogus');
    expect(result.stderr).toContain('Usage: mcp-tcg-inventory');
  });

  it('rejects two options at once', async () => {
    const result = await runEntry(DIST_ENTRY, ['--version', '--help']);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.split('\n')[0]).toBe(
      'Expected at most one option (got: --version --help)',
    );
  });

  it('stops with one stderr line naming every invalid variable, before touching stdout', async () => {
    const result = await runEntry(DIST_ENTRY, [], {
      env: {
        TCG_INVENTORY_DEFAULT_MIN_STOCK: '10001',
        SCRYFALL_TIMEOUT_MS: '999',
        SCRYFALL_BASE_URL: 'https://user:secret@example.com',
      },
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    const lines = result.stderr.split('\n').filter((line) => line !== '');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Invalid configuration: /);
    expect(lines[0]).toContain(
      'TCG_INVENTORY_DEFAULT_MIN_STOCK must be an integer from 0 to 10000',
    );
    expect(lines[0]).toContain('SCRYFALL_TIMEOUT_MS must be an integer from 1000 to 60000');
    expect(lines[0]).toContain('SCRYFALL_BASE_URL');
    // The URL may carry credentials: it is never echoed.
    expect(lines[0]).not.toContain('secret');
  });
});

describe('dist seed', () => {
  it('refuses to seed a database that already has cards, changing nothing on stdout', async () => {
    const dbPath = join(makeTemporaryDirectory(), 'inventory.db');
    const first = await runEntry(DIST_ENTRY, ['seed'], { env: { TCG_INVENTORY_DB_PATH: dbPath } });
    expect(first.code).toBe(0);

    const second = await runEntry(DIST_ENTRY, ['seed'], { env: { TCG_INVENTORY_DB_PATH: dbPath } });
    expect(second.code).toBe(1);
    expect(second.stdout).toBe('');
    expect(second.stderr).toContain(SEED_REFUSED_MESSAGE);
  });

  it.skipIf(isWindows)(
    'creates missing directories with mode 0700 and the database with 0600',
    async () => {
      const directory = join(makeTemporaryDirectory(), 'nested', 'shop');
      const dbPath = join(directory, 'inventory.db');
      const result = await runEntry(DIST_ENTRY, ['seed'], {
        env: { TCG_INVENTORY_DB_PATH: dbPath },
      });
      expect(result.code).toBe(0);
      expect(statSync(directory).mode & PERMISSION_BITS).toBe(PRIVATE_DIRECTORY_MODE);
      expect(statSync(dbPath).mode & PERMISSION_BITS).toBe(PRIVATE_FILE_MODE);
    },
  );
});

interface JsonRpcMessage {
  jsonrpc: string;
  id?: number;
  result?: { isError?: boolean; content?: { type: string; text: string }[] };
  error?: unknown;
}

/**
 * Runs one raw JSON-RPC session against dist: initialize, then the given tool calls (ids 2..n).
 * Every stdout line must be JSON-RPC; stdin is closed once every response has arrived.
 */
async function runRawSession(
  dbPath: string,
  calls: { name: string; arguments: Record<string, unknown> }[],
): Promise<{ code: number | null; responses: Map<number, JsonRpcMessage>; stdout: string }> {
  const child = spawnEntry(DIST_ENTRY, [], { env: { TCG_INVENTORY_DB_PATH: dbPath } });
  const lastId = calls.length + 1;
  const responses = new Map<number, JsonRpcMessage>();
  let stdout = '';
  let buffered = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
    buffered += chunk;
    let newline = buffered.indexOf('\n');
    while (newline !== -1) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      const message = JSON.parse(line) as JsonRpcMessage;
      if (typeof message.id === 'number') {
        responses.set(message.id, message);
      }
      // The SDK handles requests concurrently, so responses can arrive out of order.
      if (responses.size === lastId) {
        child.stdin.end();
      }
      newline = buffered.indexOf('\n');
    }
  });
  child.stderr.resume();
  const messages = [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'e2e-qa', version: '0.0.0' },
      },
    },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    ...calls.map((call, index) => ({
      jsonrpc: '2.0',
      id: index + 2,
      method: 'tools/call',
      params: call,
    })),
  ];
  child.stdin.write(messages.map((message) => `${JSON.stringify(message)}\n`).join(''));
  const { code } = await waitForClose(child);
  return { code, responses, stdout };
}

function toolText(message: JsonRpcMessage | undefined): string {
  return message?.result?.content?.[0]?.text ?? '';
}

describe('dist tool error paths over raw stdio', () => {
  it('reports errors as isError results and keeps stdout pure JSON-RPC', async () => {
    const dbPath = join(makeTemporaryDirectory(), 'inventory.db');
    const seed = await runEntry(DIST_ENTRY, ['seed'], { env: { TCG_INVENTORY_DB_PATH: dbPath } });
    expect(seed.code).toBe(0);

    const { code, responses, stdout } = await runRawSession(dbPath, [
      { name: 'remove_stock', arguments: { card_id: 1, quantity: 9999 } },
      { name: 'get_card', arguments: { id: 99999 } },
      { name: 'search_cards', arguments: { limit: 0 } },
      { name: 'price_lookup', arguments: { card_id: 1, name: 'Lightning Bolt' } },
      // Unreachable Scryfall (buildEnv): fails after the retries, never reaches the network.
      { name: 'price_lookup', arguments: { name: 'Lightning Bolt' } },
      { name: 'get_card', arguments: { id: 1 } },
    ]);

    expect(code).toBe(0);
    for (const line of stdout.split('\n').filter((text) => text !== '')) {
      expect(JSON.parse(line)).toMatchObject({ jsonrpc: '2.0' });
    }
    expect(responses.get(1)?.result).toBeDefined();

    expect(responses.get(2)?.result?.isError).toBe(true);
    expect(toolText(responses.get(2))).toMatch(
      /^INSUFFICIENT_STOCK: Cannot remove 9999 of card 1 /,
    );
    expect(toolText(responses.get(3))).toBe(
      'CARD_NOT_FOUND: Card 99999 not found. Use search_cards to find valid ids.',
    );
    expect(responses.get(4)?.result?.isError).toBe(true);
    expect(toolText(responses.get(4))).toContain('Input validation error');
    expect(toolText(responses.get(5))).toBe(
      'INVALID_INPUT: Provide exactly one of card_id, scryfall_id or name.',
    );
    expect(responses.get(6)?.result?.isError).toBe(true);
    expect(toolText(responses.get(6))).toMatch(/^SCRYFALL_UNAVAILABLE: /);

    // The refused removal changed nothing: still the seeded quantity and a single movement.
    const card = JSON.parse(toolText(responses.get(7))) as {
      card: { quantity: number };
      recent_movements: unknown[];
    };
    expect(card.card.quantity).toBe(3);
    expect(card.recent_movements).toHaveLength(1);
  });
});
