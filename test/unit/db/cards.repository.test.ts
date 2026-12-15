import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CardRepository, escapeLike, type CardSearch } from '../../../src/db/cards.repository.ts';
import { createTestDb, insertTestCard, TEST_DEFAULT_MIN_STOCK } from '../../helpers/db.ts';

const NO_FILTER: CardSearch = {
  query: null,
  game: null,
  setCode: null,
  inStockOnly: false,
  limit: 100,
  offset: 0,
};

describe('escapeLike', () => {
  it.each([
    ['plain', 'plain'],
    ['100%', '100\\%'],
    ['a_b', 'a\\_b'],
    ['back\\slash', 'back\\\\slash'],
  ])('escapes %j as %j', (input, expected) => {
    expect(escapeLike(input)).toBe(expected);
  });
});

describe('CardRepository', () => {
  let db: DatabaseSync;
  let cards: CardRepository;

  beforeEach(() => {
    db = createTestDb();
    cards = new CardRepository(db, TEST_DEFAULT_MIN_STOCK);
  });

  afterEach(() => {
    db.close();
  });

  it('counts, inserts with quantity 0 and finds by id', () => {
    expect(cards.count()).toBe(0);
    const id = cards.insert({
      game: 'mtg',
      name: 'Opt',
      set_code: 'dom',
      set_name: 'Dominaria',
      collector_number: '60',
      rarity: 'common',
      language: 'en',
      condition: 'NM',
      finish: 'nonfoil',
      min_stock: null,
      price_cents: 20,
      scryfall_id: null,
    });
    expect(cards.count()).toBe(1);
    const card = cards.findById(id);
    expect(card).toMatchObject({
      id,
      name: 'Opt',
      quantity: 0,
      min_stock: TEST_DEFAULT_MIN_STOCK,
      min_stock_override: null,
      is_low_stock: true,
    });
    expect(card?.created_at).toMatch(/Z$/);
    expect(Object.getPrototypeOf(card)).toBe(Object.prototype);
    expect(cards.findById(999)).toBeUndefined();
  });

  it('uses a card min_stock override over the default', () => {
    const id = insertTestCard(db, { quantity: 3, min_stock: 2 });
    expect(cards.findById(id)).toMatchObject({
      min_stock: 2,
      min_stock_override: 2,
      is_low_stock: false,
    });
  });

  describe('search', () => {
    it('matches a name substring case-insensitively, with plain-object rows', () => {
      insertTestCard(db, { name: 'Lightning Bolt' });
      insertTestCard(db, { name: 'Counterspell' });
      const result = cards.search({ ...NO_FILTER, query: 'BOLT' });
      expect(result.total).toBe(1);
      expect(result.items[0]?.name).toBe('Lightning Bolt');
      expect(Object.getPrototypeOf(result.items[0])).toBe(Object.prototype);
    });

    it('treats %, _ and \\ in the query literally', () => {
      insertTestCard(db, { name: '100%_Test' });
      insertTestCard(db, { name: '100 Test' });
      insertTestCard(db, { name: 'Back\\slash' });
      expect(cards.search({ ...NO_FILTER, query: '%' }).items.map((c) => c.name)).toEqual([
        '100%_Test',
      ]);
      expect(cards.search({ ...NO_FILTER, query: '0%_' }).total).toBe(1);
      expect(cards.search({ ...NO_FILTER, query: '_' }).total).toBe(1);
      expect(cards.search({ ...NO_FILTER, query: '\\' }).total).toBe(1);
    });

    it('filters by game, set (case-insensitive) and stock', () => {
      insertTestCard(db, { name: 'A', game: 'pokemon', set_code: 'base1', quantity: 1 });
      insertTestCard(db, { name: 'B', game: 'mtg', set_code: 'm10', quantity: 0 });
      insertTestCard(db, { name: 'C', game: 'mtg', set_code: 'M10', quantity: 2 });
      expect(cards.search({ ...NO_FILTER, game: 'pokemon' }).items.map((c) => c.name)).toEqual([
        'A',
      ]);
      expect(cards.search({ ...NO_FILTER, setCode: 'm10' }).items.map((c) => c.name)).toEqual([
        'B',
        'C',
      ]);
      expect(cards.search({ ...NO_FILTER, inStockOnly: true }).items.map((c) => c.name)).toEqual([
        'A',
        'C',
      ]);
    });

    it('paginates in a stable order and keeps total past the end', () => {
      for (const name of ['Delta', 'Alpha', 'Charlie', 'Bravo']) {
        insertTestCard(db, { name });
      }
      const page = cards.search({ ...NO_FILTER, limit: 2, offset: 1 });
      expect(page.total).toBe(4);
      expect(page.items.map((c) => c.name)).toEqual(['Bravo', 'Charlie']);
      expect(cards.search({ ...NO_FILTER, offset: 10 })).toEqual({ total: 4, items: [] });
    });
  });

  it('returns recent movements newest first, limited', () => {
    const id = insertTestCard(db, { quantity: 1 });
    const insert = db.prepare(
      "INSERT INTO stock_movements (card_id, direction, quantity, reason, balance_after, created_at) VALUES (?, 'in', 1, 'purchase', ?, ?)",
    );
    insert.run(id, 2, '2030-01-01T00:00:00.000Z');
    insert.run(id, 3, '2030-01-01T00:00:00.000Z');
    const movements = cards.recentMovements(id, 2);
    expect(movements.map((m) => m.balance_after)).toEqual([3, 2]);
    expect(Object.getPrototypeOf(movements[0])).toBe(Object.prototype);
  });

  describe('lowStock', () => {
    beforeEach(() => {
      insertTestCard(db, { name: 'Zero default', quantity: 0 }); // shortfall 4
      insertTestCard(db, { name: 'Two of eight', quantity: 2, min_stock: 8 }); // 6
      insertTestCard(db, { name: 'Three default', quantity: 3, game: 'pokemon' }); // 1
      insertTestCard(db, { name: 'Enough', quantity: 4 });
      insertTestCard(db, { name: 'Zero min', quantity: 0, min_stock: 0 });
    });

    it('applies COALESCE(min_stock, default) and sorts by shortfall', () => {
      const result = cards.lowStock({ game: null, threshold: null, limit: 50 });
      expect(result.total).toBe(3);
      expect(result.items.map((item) => [item.name, item.min_stock, item.shortfall])).toEqual([
        ['Two of eight', 8, 6],
        ['Zero default', 4, 4],
        ['Three default', 4, 1],
      ]);
    });

    it('lets a threshold override every minimum', () => {
      const result = cards.lowStock({ game: null, threshold: 1, limit: 50 });
      expect(result.items.map((item) => item.name)).toEqual(['Zero default', 'Zero min']);
      expect(cards.lowStock({ game: null, threshold: 0, limit: 50 })).toEqual({
        total: 0,
        items: [],
      });
    });

    it('filters by game and keeps the total when limited', () => {
      expect(cards.lowStock({ game: 'pokemon', threshold: null, limit: 50 }).total).toBe(1);
      const limited = cards.lowStock({ game: null, threshold: null, limit: 1 });
      expect(limited.total).toBe(3);
      expect(limited.items).toHaveLength(1);
    });
  });

  describe('summary', () => {
    it('is all zeros on an empty database', () => {
      expect(cards.summary()).toEqual({
        default_min_stock: TEST_DEFAULT_MIN_STOCK,
        totals: {
          distinct_cards: 0,
          total_units: 0,
          out_of_stock: 0,
          low_stock: 0,
          inventory_value_cents: 0,
          cards_without_price: 0,
        },
        by_game: [],
      });
    });

    it('sums per game and overall, counting a NULL price as 0', () => {
      insertTestCard(db, { game: 'mtg', quantity: 5, price_cents: 100 });
      insertTestCard(db, { game: 'mtg', quantity: 0, price_cents: 300 });
      insertTestCard(db, { game: 'pokemon', quantity: 2, price_cents: null, min_stock: 1 });
      expect(cards.summary()).toEqual({
        default_min_stock: TEST_DEFAULT_MIN_STOCK,
        totals: {
          distinct_cards: 3,
          total_units: 7,
          out_of_stock: 1,
          low_stock: 1,
          inventory_value_cents: 500,
          cards_without_price: 1,
        },
        by_game: [
          {
            game: 'mtg',
            distinct_cards: 2,
            total_units: 5,
            low_stock: 1,
            inventory_value_cents: 500,
          },
          {
            game: 'pokemon',
            distinct_cards: 1,
            total_units: 2,
            low_stock: 0,
            inventory_value_cents: 0,
          },
        ],
      });
    });
  });
});
