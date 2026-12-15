// In-memory databases and cards for unit and integration tests.
import type { DatabaseSync } from 'node:sqlite';
import { CardRepository } from '../../src/db/cards.repository.ts';
import { openDatabase } from '../../src/db/connection.ts';
import { migrate } from '../../src/db/migrations.ts';
import type { SeedCard } from '../../src/db/seed-data.ts';
import { insertSeedCard } from '../../src/db/seed.ts';
import { withImmediateTransaction } from '../../src/db/transaction.ts';
import { InventoryService } from '../../src/services/inventory.service.ts';

export const TEST_DEFAULT_MIN_STOCK = 4;

export function createTestDb(): DatabaseSync {
  const db = openDatabase(':memory:');
  migrate(db);
  return db;
}

let nextCollectorNumber = 1;

/**
 * Inserts one card (a common MTG card unless overridden) and gives it `quantity` through a
 * real 'initial' movement (note 'Seed data'). Each call gets a fresh collector number, so defaults never collide.
 */
export function insertTestCard(db: DatabaseSync, overrides: Partial<SeedCard> = {}): number {
  const cards = new CardRepository(db, TEST_DEFAULT_MIN_STOCK);
  const inventory = new InventoryService(db, cards);
  const card: SeedCard = {
    game: 'mtg',
    name: 'Test Card',
    set_code: 'tst',
    set_name: 'Test Set',
    collector_number: String(nextCollectorNumber++),
    rarity: 'common',
    price_cents: 100,
    quantity: 0,
    ...overrides,
  };
  return withImmediateTransaction(db, () => insertSeedCard(cards, inventory, card).cardId);
}

/** Sets a card's scryfall_id directly; the inventory has no tool for it yet (v0.2). */
export function setScryfallId(db: DatabaseSync, cardId: number, scryfallId: string): void {
  db.prepare('UPDATE cards SET scryfall_id = ? WHERE id = ?').run(scryfallId, cardId);
}

export function countRows(db: DatabaseSync, table: 'cards' | 'stock_movements'): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
  return Number(row?.n);
}
