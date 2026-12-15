import type { DatabaseSync } from 'node:sqlite';
import type { InventoryService } from '../services/inventory.service.ts';
import type { CardRepository } from './cards.repository.ts';
import { SEED_CARDS, type SeedCard } from './seed-data.ts';
import { withImmediateTransaction } from './transaction.ts';

const SEED_NOTE = 'Seed data';

export class SeedRefusedError extends Error {
  override readonly name = 'SeedRefusedError';

  constructor() {
    super('Database already contains cards; refusing to seed.');
  }
}

/**
 * Inserts one card with its defaults applied and records its stock as an 'initial' movement.
 * Must run inside a transaction (applyStockChange checks).
 */
export function insertSeedCard(
  cards: CardRepository,
  inventory: InventoryService,
  seedCard: SeedCard,
): { cardId: number; hasMovement: boolean } {
  const cardId = cards.insert({
    game: seedCard.game,
    name: seedCard.name,
    set_code: seedCard.set_code,
    set_name: seedCard.set_name,
    collector_number: seedCard.collector_number,
    rarity: seedCard.rarity,
    language: seedCard.language ?? 'en',
    condition: seedCard.condition ?? 'NM',
    finish: seedCard.finish ?? 'nonfoil',
    min_stock: seedCard.min_stock ?? null,
    price_cents: seedCard.price_cents,
    scryfall_id: null,
  });
  const hasMovement = seedCard.quantity > 0;
  if (hasMovement) {
    inventory.applyStockChange({
      cardId,
      direction: 'in',
      quantity: seedCard.quantity,
      reason: 'initial',
      note: SEED_NOTE,
    });
  }
  return { cardId, hasMovement };
}

/**
 * Loads sample cards into an empty database, all or nothing. Each card with stock gets an
 * 'initial' movement; cards at zero get none (a movement's quantity must be positive).
 */
export function seedDatabase(
  db: DatabaseSync,
  cards: CardRepository,
  inventory: InventoryService,
  data: readonly SeedCard[] = SEED_CARDS,
): { cards: number; movements: number } {
  return withImmediateTransaction(db, () => {
    // Checked under the write lock, so two concurrent seeds cannot both pass.
    if (cards.count() > 0) {
      throw new SeedRefusedError();
    }
    let movements = 0;
    for (const seedCard of data) {
      if (insertSeedCard(cards, inventory, seedCard).hasMovement) {
        movements += 1;
      }
    }
    return { cards: data.length, movements };
  });
}
