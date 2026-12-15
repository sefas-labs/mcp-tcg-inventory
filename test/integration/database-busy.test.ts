// A second process holding the write lock must give a clear, retryable tool error rather
// than INTERNAL_ERROR (review should-fix 5).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/env.ts';
import { buildContext } from '../../src/context.ts';
import { openDatabase } from '../../src/db/connection.ts';
import { migrate } from '../../src/db/migrations.ts';
import { isDatabaseBusy } from '../../src/errors.ts';
import { createLogger } from '../../src/logger.ts';
import { start, type StartedServer } from '../../src/main.ts';
import { insertTestCard } from '../helpers/db.ts';
import { createFakeFetch } from '../helpers/fake-fetch.ts';

// Short, so the test does not sit through the production busy timeout.
const TEST_BUSY_TIMEOUT_MS = 20;

describe('database busy', () => {
  let directory: string;
  let serverDb: DatabaseSync;
  let otherProcessDb: DatabaseSync;
  let started: StartedServer;
  let client: Client;
  let cardId: number;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'mcp-tcg-busy-'));
    const dbPath = join(directory, 'inventory.db');
    serverDb = openDatabase(dbPath);
    migrate(serverDb);
    serverDb.exec(`PRAGMA busy_timeout = ${TEST_BUSY_TIMEOUT_MS}`);
    cardId = insertTestCard(serverDb, { quantity: 5 });
    otherProcessDb = openDatabase(dbPath);

    const config = loadConfig({ TCG_INVENTORY_DB_PATH: dbPath });
    const logger = createLogger('error', () => {});
    const ctx = buildContext({
      config,
      logger,
      db: serverDb,
      fetchImpl: createFakeFetch([]).fetch,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    started = await start(ctx, serverTransport, [
      { name: 'database', close: () => serverDb.close() },
    ]);
    client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    if (otherProcessDb.isTransaction) {
      otherProcessDb.exec('ROLLBACK');
    }
    otherProcessDb.close();
    await client.close();
    await started.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  });

  it('returns DATABASE_BUSY while another connection holds the write lock, then works', async () => {
    otherProcessDb.exec('BEGIN IMMEDIATE');
    const busy = (await client.callTool({
      name: 'add_stock',
      arguments: { card_id: cardId, quantity: 1 },
    })) as CallToolResult;
    expect(busy.isError).toBe(true);
    expect(busy.content[0]).toEqual({
      type: 'text',
      text: 'DATABASE_BUSY: The inventory database is busy (another process is writing to it); try again in a moment.',
    });

    otherProcessDb.exec('ROLLBACK');
    const retried = (await client.callTool({
      name: 'add_stock',
      arguments: { card_id: cardId, quantity: 1 },
    })) as CallToolResult;
    expect(retried.isError).toBeUndefined();
  });

  it('recognises only SQLite busy/locked errors', () => {
    otherProcessDb.exec('BEGIN IMMEDIATE');
    let lockError: unknown;
    try {
      serverDb.exec('BEGIN IMMEDIATE');
    } catch (error) {
      lockError = error;
    }
    expect(isDatabaseBusy(lockError)).toBe(true);
    expect(isDatabaseBusy(new Error('database is locked'))).toBe(false);
    expect(
      isDatabaseBusy(Object.assign(new Error('x'), { code: 'ERR_SQLITE_ERROR', errcode: 19 })),
    ).toBe(false);
    expect(
      isDatabaseBusy(Object.assign(new Error('x'), { code: 'ERR_SQLITE_ERROR', errcode: 517 })),
    ).toBe(true);
  });
});
