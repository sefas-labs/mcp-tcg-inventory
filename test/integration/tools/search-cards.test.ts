import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CardSummary } from '../../../src/domain/schemas.ts';
import { insertTestCard } from '../../helpers/db.ts';
import {
  callTool,
  callToolOk,
  createTestClient,
  resultText,
  type TestClient,
} from '../../helpers/server.ts';

interface SearchResult {
  total: number;
  limit: number;
  offset: number;
  items: CardSummary[];
}

describe('search_cards', () => {
  let testClient: TestClient;
  const search = (args: Record<string, unknown>) =>
    callToolOk<SearchResult>(testClient.client, 'search_cards', args);
  const names = (result: SearchResult) => result.items.map((item) => item.name);

  beforeEach(async () => {
    testClient = await createTestClient();
    const { db } = testClient;
    insertTestCard(db, { name: 'Lightning Bolt', set_code: 'm10', quantity: 3 });
    insertTestCard(db, { name: 'Counterspell', set_code: 'mh2', quantity: 0 });
    insertTestCard(db, { name: 'Pikachu', game: 'pokemon', set_code: 'base1', quantity: 1 });
    insertTestCard(db, { name: '100%_Test', set_code: 'tst', quantity: 1 });
  });

  afterEach(async () => {
    await testClient.close();
  });

  it('returns every card with defaults when called without arguments', async () => {
    const result = await search({});
    expect(result).toMatchObject({ total: 4, limit: 20, offset: 0 });
    expect(names(result)).toEqual(['100%_Test', 'Counterspell', 'Lightning Bolt', 'Pikachu']);
    expect(result.items[0]).toMatchObject({ min_stock: 4, scryfall_id: null, language: 'en' });
  });

  it('matches a name substring case-insensitively', async () => {
    expect(names(await search({ query: 'bolt' }))).toEqual(['Lightning Bolt']);
    expect(names(await search({ query: '  LIGHTNING  ' }))).toEqual(['Lightning Bolt']);
  });

  it('treats % and _ literally', async () => {
    expect(names(await search({ query: '%_' }))).toEqual(['100%_Test']);
    expect((await search({ query: '%' })).total).toBe(1);
    expect((await search({ query: '_' })).total).toBe(1);
  });

  it('filters by game, set code (any case) and stock', async () => {
    expect(names(await search({ game: 'pokemon' }))).toEqual(['Pikachu']);
    expect(names(await search({ set_code: 'M10' }))).toEqual(['Lightning Bolt']);
    expect(names(await search({ in_stock_only: true }))).toEqual([
      '100%_Test',
      'Lightning Bolt',
      'Pikachu',
    ]);
  });

  it('paginates with a stable total', async () => {
    const first = await search({ limit: 1 });
    const second = await search({ limit: 1, offset: 1 });
    expect(first.total).toBe(4);
    expect(second.total).toBe(4);
    expect(names(first)).toEqual(['100%_Test']);
    expect(names(second)).toEqual(['Counterspell']);
    expect(await search({ offset: 50 })).toEqual({ total: 4, limit: 20, offset: 50, items: [] });
  });

  it('returns total 0 for no match', async () => {
    expect(await search({ query: 'nothing like this' })).toMatchObject({ total: 0, items: [] });
  });

  it.each([
    [{ query: '' }],
    [{ query: '   ' }],
    [{ query: 'x'.repeat(101) }],
    [{ limit: 0 }],
    [{ limit: 101 }],
    [{ offset: -1 }],
    [{ game: 'magic' }],
    [{ limit: 1.5 }],
  ])('rejects invalid input %j with the SDK validation error (R5)', async (args) => {
    const result = await callTool(testClient.client, 'search_cards', args);
    expect(result.isError).toBe(true);
    expect(resultText(result)).toMatch(
      /^MCP error -32602: Input validation error: Invalid arguments for tool search_cards: /,
    );
  });
});
