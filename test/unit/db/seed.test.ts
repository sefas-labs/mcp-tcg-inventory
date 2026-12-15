import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CardRepository } from '../../../src/db/cards.repository.ts';
import { SEED_CARDS } from '../../../src/db/seed-data.ts';
import { seedDatabase, SeedRefusedError } from '../../../src/db/seed.ts';
import { InventoryService } from '../../../src/services/inventory.service.ts';
import { countRows, createTestDb, TEST_DEFAULT_MIN_STOCK } from '../../helpers/db.ts';

const effectiveMin = (card: (typeof SEED_CARDS)[number]): number =>
  card.min_stock ?? TEST_DEFAULT_MIN_STOCK;

describe('SEED_CARDS', () => {
  it('has 50 cards: 30 Magic, 10 Pokémon, 10 One Piece', () => {
    expect(SEED_CARDS).toHaveLength(50);
    const byGame = Object.groupBy(SEED_CARDS, (card) => card.game);
    expect(byGame.mtg).toHaveLength(30);
    expect(byGame.pokemon).toHaveLength(10);
    expect(byGame.onepiece).toHaveLength(10);
  });

  it('has the required low-stock cards with the default minimum', () => {
    const atZero = SEED_CARDS.filter((card) => card.quantity === 0);
    const belowMin = SEED_CARDS.filter(
      (card) => card.quantity > 0 && card.quantity < effectiveMin(card),
    );
    expect(atZero.length).toBeGreaterThanOrEqual(4);
    for (const card of atZero) {
      expect(effectiveMin(card)).toBeGreaterThan(0);
    }
    expect(belowMin.length).toBeGreaterThanOrEqual(4);
    expect(atZero.length + belowMin.length).toBeGreaterThanOrEqual(8);
  });

  it('covers the variety the demos rely on', () => {
    const mtgCards = SEED_CARDS.filter((card) => card.game === 'mtg');
    expect(mtgCards.filter((card) => card.finish === 'foil').length).toBeGreaterThanOrEqual(2);
    expect(mtgCards.filter((card) => card.finish === 'etched').length).toBeGreaterThanOrEqual(1);
    expect(SEED_CARDS.filter((card) => card.price_cents === null).length).toBeGreaterThanOrEqual(2);
    expect(SEED_CARDS.filter((card) => card.min_stock != null).length).toBeGreaterThanOrEqual(3);
    expect(SEED_CARDS.some((card) => (card.language ?? 'en') !== 'en')).toBe(true);
    expect(SEED_CARDS.some((card) => (card.condition ?? 'NM') !== 'NM')).toBe(true);
  });

  it('has no duplicate identity tuples', () => {
    const keys = SEED_CARDS.map((card) =>
      [
        card.game,
        card.set_code,
        card.collector_number,
        card.language ?? 'en',
        card.condition ?? 'NM',
        card.finish ?? 'nonfoil',
      ].join('|'),
    );
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('seedDatabase', () => {
  let db: DatabaseSync;
  let cards: CardRepository;
  let inventory: InventoryService;

  beforeEach(() => {
    db = createTestDb();
    cards = new CardRepository(db, TEST_DEFAULT_MIN_STOCK);
    inventory = new InventoryService(db, cards);
  });

  afterEach(() => {
    db.close();
  });

  it('inserts every card with one initial movement per card in stock', () => {
    const withStock = SEED_CARDS.filter((card) => card.quantity > 0).length;
    expect(seedDatabase(db, cards, inventory)).toEqual({ cards: 50, movements: withStock });
    expect(countRows(db, 'cards')).toBe(50);
    expect(countRows(db, 'stock_movements')).toBe(withStock);

    const mismatched = db
      .prepare(
        `SELECT COUNT(*) AS n FROM cards c JOIN stock_movements m ON m.card_id = c.id
         WHERE m.reason != 'initial' OR m.direction != 'in' OR m.balance_after != c.quantity
            OR m.quantity != c.quantity`,
      )
      .get();
    expect(mismatched?.n).toBe(0);
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM cards WHERE scryfall_id IS NOT NULL').get()?.n,
    ).toBe(0);
    expect(cards.lowStock({ game: null, threshold: null, limit: 200 }).total).toBe(10);
  });

  it('refuses a second run without adding rows', () => {
    seedDatabase(db, cards, inventory);
    expect(() => seedDatabase(db, cards, inventory)).toThrow(SeedRefusedError);
    expect(() => seedDatabase(db, cards, inventory)).toThrow(
      'Database already contains cards; refusing to seed.',
    );
    expect(countRows(db, 'cards')).toBe(50);
  });

  it('is all or nothing', () => {
    const duplicate = SEED_CARDS[0];
    if (duplicate === undefined) {
      throw new Error('SEED_CARDS is empty');
    }
    expect(() => seedDatabase(db, cards, inventory, [duplicate, duplicate])).toThrow(
      /UNIQUE constraint failed/,
    );
    expect(countRows(db, 'cards')).toBe(0);
    expect(countRows(db, 'stock_movements')).toBe(0);
  });
});
