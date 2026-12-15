// An MCP client connected in-process to a fully wired server on an in-memory database.
import type { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { loadConfig } from '../../src/config/env.ts';
import { buildContext, type AppContext } from '../../src/context.ts';
import { seedDatabase } from '../../src/db/seed.ts';
import { createLogger, type Logger } from '../../src/logger.ts';
import { start } from '../../src/main.ts';
import type { Clock, FetchLike, Sleep } from '../../src/services/scryfall/types.ts';
import { createTestDb } from './db.ts';
import { createFakeFetch } from './fake-fetch.ts';

export const TEST_SCRYFALL_BASE_URL = 'http://scryfall.test';

export interface TestClientOptions {
  env?: Record<string, string>;
  seed?: boolean;
  /** Defaults to a fetch with an empty script, which fails any call. */
  fetchImpl?: FetchLike;
  now?: Clock;
  /** Defaults to an instant sleep, so retries and rate limits never wait for real. */
  sleep?: Sleep;
  logger?: Logger;
}

export interface TestClient {
  client: Client;
  ctx: AppContext;
  db: DatabaseSync;
  close(): Promise<void>;
}

export async function createTestClient(options: TestClientOptions = {}): Promise<TestClient> {
  const config = loadConfig({
    TCG_INVENTORY_DB_PATH: ':memory:',
    SCRYFALL_BASE_URL: TEST_SCRYFALL_BASE_URL,
    ...options.env,
  });
  const logger = createLogger('error', () => {});
  const db = createTestDb();
  const ctx = buildContext({
    config,
    logger: options.logger ?? logger,
    db,
    fetchImpl: options.fetchImpl ?? createFakeFetch([]).fetch,
    now: options.now,
    sleep: options.sleep ?? (() => Promise.resolve()),
  });
  if (options.seed === true) {
    seedDatabase(db, ctx.cards, ctx.inventory);
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const closers = [{ name: 'database', close: () => db.close() }];
  const started = await start(ctx, serverTransport, closers);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
  // Fetches the tool list once so the client validates structured output against each
  // tool's output schema, as a real client does.
  await client.listTools();
  return {
    client,
    ctx,
    db,
    close: async () => {
      await client.close();
      await started.close();
    },
  };
}

/** The text of the first content item, for asserting on error messages. */
export function resultText(result: CallToolResult): string {
  const [first] = result.content;
  return first?.type === 'text' ? first.text : '';
}

/** Calls a tool and returns its result typed as a CallToolResult. */
export async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

/** Calls a tool that must succeed and returns its structured content. */
export async function callToolOk<T>(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const result = await callTool(client, name, args);
  if (result.isError === true) {
    throw new Error(`${name} failed: ${resultText(result)}`);
  }
  return result.structuredContent as T;
}
