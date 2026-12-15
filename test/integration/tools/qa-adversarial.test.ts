// QA: adversarial inputs against the real tool surface (in-memory transport, :memory: DB).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CardSummary, StockChangeResult } from '../../../src/domain/schemas.ts';
import { countRows, insertTestCard } from '../../helpers/db.ts';
import { createFakeFetch } from '../../helpers/fake-fetch.ts';
import {
  callTool,
  callToolOk,
  createTestClient,
  resultText,
  type TestClient,
} from '../../helpers/server.ts';

interface SearchResult {
  total: number;
  items: CardSummary[];
}

interface LowStockResult {
  total: number;
  items: (CardSummary & { shortfall: number })[];
}

const VALIDATION_ERROR = /^MCP error -32602: Input validation error/;

describe('QA adversarial inputs', () => {
  let t: TestClient;

  beforeEach(async () => {
    t = await createTestClient();
  });

  afterEach(async () => {
    await t.close();
  });

  const names = async (args: Record<string, unknown>): Promise<string[]> =>
    (await callToolOk<SearchResult>(t.client, 'search_cards', args)).items.map((c) => c.name);

  describe('search_cards', () => {
    beforeEach(() => {
      for (const name of [
        '100% Pure',
        '1000 Pure',
        'Under_score',
        'UnderXscore',
        'Back\\slash',
        'Backslash',
        "O'Brien's Gambit",
        'Æther Vial',
        'Pokémon Center',
      ]) {
        insertTestCard(t.db, { name });
      }
    });

    it('matches % literally (not as a wildcard)', async () => {
      expect(await names({ query: '0%' })).toEqual(['100% Pure']);
    });

    it('matches _ literally (not as a single-character wildcard)', async () => {
      expect(await names({ query: 'r_s' })).toEqual(['Under_score']);
    });

    it('matches a backslash literally', async () => {
      expect(await names({ query: 'k\\s' })).toEqual(['Back\\slash']);
    });

    it('treats quotes and SQL fragments as plain text', async () => {
      expect(await names({ query: "O'Brien" })).toEqual(["O'Brien's Gambit"]);
      expect(await names({ query: "'; DROP TABLE cards; --" })).toEqual([]);
      expect(countRows(t.db, 'cards')).toBe(9);
    });

    it('finds non-ASCII names with exact case', async () => {
      expect(await names({ query: 'Æther' })).toEqual(['Æther Vial']);
      expect(await names({ query: 'émon' })).toEqual(['Pokémon Center']);
    });

    it('documents the known limitation: non-ASCII case folding does not apply (SQLite LIKE)', async () => {
      // ASCII folds, non-ASCII does not. Recorded in dev-notes "Pending" for F7 docs.
      expect(await names({ query: 'POKÉMON' })).toEqual([]);
      expect(await names({ query: 'POKéMON' })).toEqual(['Pokémon Center']);
    });

    it('rejects a whitespace-only query instead of returning everything', async () => {
      const result = await callTool(t.client, 'search_cards', { query: '   ' });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toMatch(VALIDATION_ERROR);
    });

    it('trims the query before matching', async () => {
      expect(await names({ query: '  Æther  ' })).toEqual(['Æther Vial']);
    });

    it.each([
      [{ limit: 0 }],
      [{ limit: 101 }],
      [{ limit: 1.5 }],
      [{ offset: -1 }],
      [{ offset: 10_001 }],
      [{ game: 'MTG' }],
      [{ game: 'magic' }],
      [{ in_stock_only: 'true' }],
      [{ query: 'x'.repeat(101) }],
      [{ set_code: '' }],
      [{ unknown_key: 1 }],
    ])('rejects invalid arguments %j', async (args) => {
      const result = await callTool(t.client, 'search_cards', args);
      expect(result.isError).toBe(true);
      expect(resultText(result)).toMatch(VALIDATION_ERROR);
    });

    it('returns an empty page but the real total when offset is past the end', async () => {
      const result = await callToolOk<SearchResult>(t.client, 'search_cards', { offset: 10_000 });
      expect(result).toMatchObject({ total: 9, items: [] });
    });
  });

  describe('id bounds on every id-taking tool', () => {
    it.each([
      ['get_card', { id: 0 }],
      ['get_card', { id: -1 }],
      ['get_card', { id: 1.5 }],
      ['get_card', { id: '1' }],
      ['get_card', { id: Number.MAX_SAFE_INTEGER + 2 }],
      ['get_card', {}],
      ['get_card', { id: 1, extra: true }],
      ['add_stock', { card_id: -5, quantity: 1 }],
      ['remove_stock', { card_id: 0, quantity: 1 }],
      ['price_lookup', { card_id: -1 }],
    ])('%s rejects %j as invalid input', async (tool, args) => {
      const result = await callTool(t.client, tool, args);
      expect(result.isError).toBe(true);
      expect(resultText(result)).toMatch(VALIDATION_ERROR);
    });

    it('treats the largest safe integer id as a valid but unknown card', async () => {
      const result = await callTool(t.client, 'get_card', { id: Number.MAX_SAFE_INTEGER });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toBe(
        `CARD_NOT_FOUND: Card ${Number.MAX_SAFE_INTEGER} not found. Use search_cards to find valid ids.`,
      );
    });
  });

  describe('add_stock / remove_stock', () => {
    let cardId: number;
    const qty = (): number | undefined => t.ctx.cards.findById(cardId)?.quantity;

    beforeEach(() => {
      cardId = insertTestCard(t.db, { name: 'Counterspell', quantity: 5 });
    });

    it.each([
      ['add_stock', { quantity: 0 }],
      ['add_stock', { quantity: -1 }],
      ['add_stock', { quantity: 1.5 }],
      ['add_stock', { quantity: 10_001 }],
      ['add_stock', { quantity: 1e308 }],
      ['add_stock', { quantity: '3' }],
      ['add_stock', { quantity: 1, reason: 'sale' }],
      ['add_stock', { quantity: 1, reason: 'initial' }],
      ['add_stock', { quantity: 1, note: 'x'.repeat(501) }],
      ['add_stock', { quantity: 1, movement_id: 1 }],
      ['remove_stock', { quantity: 0 }],
      ['remove_stock', { quantity: -3 }],
      ['remove_stock', { quantity: 2.5 }],
      ['remove_stock', { quantity: 1, reason: 'purchase' }],
      ['remove_stock', { quantity: 1, reason: 'initial' }],
      ['remove_stock', {}],
    ])('%s rejects %j and changes nothing', async (tool, args) => {
      const movementsBefore = countRows(t.db, 'stock_movements');
      const result = await callTool(t.client, tool, { card_id: cardId, ...args });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toMatch(VALIDATION_ERROR);
      expect(qty()).toBe(5);
      expect(countRows(t.db, 'stock_movements')).toBe(movementsBefore);
    });

    it('removes exactly the stock, then refuses one more with no extra movement', async () => {
      const done = await callToolOk<StockChangeResult>(t.client, 'remove_stock', {
        card_id: cardId,
        quantity: 5,
      });
      expect(done).toMatchObject({ previous_quantity: 5, new_quantity: 0 });
      expect(done.movement).toMatchObject({ direction: 'out', quantity: 5, balance_after: 0 });

      const movementsBefore = countRows(t.db, 'stock_movements');
      const result = await callTool(t.client, 'remove_stock', { card_id: cardId, quantity: 1 });
      expect(resultText(result)).toBe(
        `INSUFFICIENT_STOCK: Cannot remove 1 of card ${cardId} (Counterspell): only 0 in stock.`,
      );
      expect(qty()).toBe(0);
      expect(countRows(t.db, 'stock_movements')).toBe(movementsBefore);
    });

    it('serialises many concurrent removals on the same card: never negative, exact count', async () => {
      const movementsBefore = countRows(t.db, 'stock_movements');
      const results = await Promise.all(
        Array.from({ length: 12 }, () =>
          callTool(t.client, 'remove_stock', { card_id: cardId, quantity: 1 }),
        ),
      );
      const ok = results.filter((r) => r.isError !== true);
      const refused = results.filter((r) => r.isError === true);
      expect(ok).toHaveLength(5);
      expect(refused).toHaveLength(7);
      for (const r of refused) {
        expect(resultText(r)).toMatch(/^INSUFFICIENT_STOCK: /);
      }
      expect(qty()).toBe(0);
      expect(countRows(t.db, 'stock_movements')).toBe(movementsBefore + 5);
      // Every movement's balance_after is distinct and consistent with a serial order.
      const balances = ok
        .map((r) => (r.structuredContent as StockChangeResult).movement.balance_after)
        .sort();
      expect(balances).toEqual([0, 1, 2, 3, 4]);
    });

    it('handles concurrent adds and removes on the same card consistently', async () => {
      const calls = Array.from({ length: 20 }, (_, i) =>
        callTool(t.client, i % 2 === 0 ? 'add_stock' : 'remove_stock', {
          card_id: cardId,
          quantity: 2,
        }),
      );
      const results = await Promise.all(calls);
      const signed = results.map((r, i): number => (r.isError === true ? 0 : i % 2 === 0 ? 2 : -2));
      expect(qty()).toBe(5 + signed.reduce((a, b) => a + b, 0));
      const net = t.db
        .prepare(
          "SELECT SUM(CASE direction WHEN 'in' THEN quantity ELSE -quantity END) AS n FROM stock_movements WHERE card_id = ?",
        )
        .get(cardId);
      expect(Number(net?.n)).toBe(qty());
    });

    it('stores a whitespace-only note as null (QA bug 3, fixed)', async () => {
      const result = await callToolOk<StockChangeResult>(t.client, 'add_stock', {
        card_id: cardId,
        quantity: 1,
        note: '   ',
      });
      expect(result.movement.note).toBeNull();
    });

    it('keeps unicode and control characters in a note verbatim', async () => {
      const note = 'Trade 🃏 with Zoë\tline';
      const result = await callToolOk<StockChangeResult>(t.client, 'add_stock', {
        card_id: cardId,
        quantity: 1,
        note,
      });
      expect(result.movement.note).toBe(note);
    });

    it('accepts repeated maximum additions without precision loss', async () => {
      for (let i = 0; i < 3; i += 1) {
        await callToolOk(t.client, 'add_stock', { card_id: cardId, quantity: 10_000 });
      }
      expect(qty()).toBe(30_005);
    });
  });

  describe('low_stock_report with min_stock 0 and threshold edges', () => {
    it('never reports a card whose own min_stock is 0, even at quantity 0', async () => {
      const zeroMin = insertTestCard(t.db, { name: 'Zero Min', quantity: 0, min_stock: 0 });
      const defaultMin = insertTestCard(t.db, { name: 'Default Min', quantity: 0 });
      const report = await callToolOk<LowStockResult>(t.client, 'low_stock_report');
      const ids = report.items.map((i) => i.id);
      expect(ids).toContain(defaultMin);
      expect(ids).not.toContain(zeroMin);
      const card = await callToolOk<{ card: { min_stock: number; is_low_stock: boolean } }>(
        t.client,
        'get_card',
        { id: zeroMin },
      );
      expect(card.card).toMatchObject({ min_stock: 0, is_low_stock: false });
    });

    it('threshold 0 reports nothing; threshold overrides a per-card min_stock 0', async () => {
      insertTestCard(t.db, { name: 'Zero Min', quantity: 0, min_stock: 0 });
      expect(
        (await callToolOk<LowStockResult>(t.client, 'low_stock_report', { threshold: 0 })).total,
      ).toBe(0);
      expect(
        (await callToolOk<LowStockResult>(t.client, 'low_stock_report', { threshold: 1 })).total,
      ).toBe(1);
    });

    it.each([[{ threshold: -1 }], [{ threshold: 10_001 }], [{ limit: 0 }], [{ limit: 201 }]])(
      'rejects %j',
      async (args) => {
        const result = await callTool(t.client, 'low_stock_report', args);
        expect(result.isError).toBe(true);
        expect(resultText(result)).toMatch(VALIDATION_ERROR);
      },
    );

    it('counts min_stock 0 cards as not low in the summary resource', async () => {
      insertTestCard(t.db, { name: 'Zero Min', quantity: 0, min_stock: 0 });
      const read = await t.client.readResource({ uri: 'inventory://summary' });
      const [content] = read.contents;
      const summary = JSON.parse(content && 'text' in content ? content.text : '{}') as {
        totals: { low_stock: number; out_of_stock: number };
      };
      expect(summary.totals).toMatchObject({ low_stock: 0, out_of_stock: 1 });
    });
  });

  describe('price_lookup argument rules (no network)', () => {
    it.each([
      [{}],
      [{ card_id: 1, name: 'Lightning Bolt' }],
      [{ scryfall_id: '435589bb-27c6-4a6d-9d63-394d5092b9d8', name: 'x' }],
      [{ set_code: 'm10' }],
      [{ card_id: 1, set_code: 'm10' }],
    ])('rejects %j with INVALID_INPUT and makes no HTTP call', async (args) => {
      const fake = createFakeFetch([]);
      const local = await createTestClient({ fetchImpl: fake.fetch });
      try {
        const result = await callTool(local.client, 'price_lookup', args);
        expect(result.isError).toBe(true);
        expect(resultText(result)).toMatch(/^INVALID_INPUT: /);
        expect(fake.calls).toHaveLength(0);
      } finally {
        await local.close();
      }
    });

    it.each([[{ scryfall_id: 'not-a-uuid' }], [{ name: '   ' }], [{ name: 'x'.repeat(201) }]])(
      'rejects %j at schema validation',
      async (args) => {
        const result = await callTool(t.client, 'price_lookup', args);
        expect(result.isError).toBe(true);
        expect(resultText(result)).toMatch(VALIDATION_ERROR);
      },
    );

    it.each(['pokemon', 'onepiece', 'lorcana', 'yugioh', 'other'] as const)(
      'returns UNSUPPORTED_GAME for a %s card without calling Scryfall',
      async (game) => {
        const fake = createFakeFetch([]);
        const local = await createTestClient({ fetchImpl: fake.fetch });
        try {
          const id = insertTestCard(local.db, { game, name: 'Not Magic' });
          const result = await callTool(local.client, 'price_lookup', { card_id: id });
          expect(result.isError).toBe(true);
          expect(resultText(result)).toBe(
            `UNSUPPORTED_GAME: Price lookup supports Magic: The Gathering only; card ${id} is '${game}'.`,
          );
          expect(fake.calls).toHaveLength(0);
        } finally {
          await local.close();
        }
      },
    );

    it('encodes a name with URL metacharacters into the query, keeping host and path', async () => {
      const fake = createFakeFetch([{ status: 404, body: { object: 'error', status: 404 } }]);
      const local = await createTestClient({ fetchImpl: fake.fetch });
      try {
        const result = await callTool(local.client, 'price_lookup', {
          name: '../../evil?x=1&y=#frag',
        });
        expect(resultText(result)).toMatch(/^SCRYFALL_NOT_FOUND: /);
        expect(fake.calls).toHaveLength(1);
        const url = new URL(fake.calls[0]?.url ?? '');
        expect(url.origin).toBe('http://scryfall.test');
        expect(url.pathname).toBe('/cards/named');
        expect(url.searchParams.get('exact')).toBe('../../evil?x=1&y=#frag');
      } finally {
        await local.close();
      }
    });
  });

  describe('card resource id edge cases', () => {
    it.each(['0', '-1', '1.5', '01', 'abc', '1e3', '9007199254740993', '%31'])(
      'inventory://card/%s is rejected as invalid params',
      async (raw) => {
        await expect(
          t.client.readResource({ uri: `inventory://card/${raw}` }),
        ).rejects.toMatchObject({ code: -32602 });
      },
    );
  });
});
