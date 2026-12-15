import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CardRepository } from '../../../src/db/cards.repository.ts';
import { withImmediateTransaction } from '../../../src/db/transaction.ts';
import { AppError } from '../../../src/errors.ts';
import { InventoryService } from '../../../src/services/inventory.service.ts';
import {
  countRows,
  createTestDb,
  insertTestCard,
  TEST_DEFAULT_MIN_STOCK,
} from '../../helpers/db.ts';

const ISO_TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

describe('InventoryService', () => {
  let db: DatabaseSync;
  let cards: CardRepository;
  let inventory: InventoryService;
  let cardId: number;

  beforeEach(() => {
    db = createTestDb();
    cards = new CardRepository(db, TEST_DEFAULT_MIN_STOCK);
    inventory = new InventoryService(db, cards);
    cardId = insertTestCard(db, { name: 'Lightning Bolt', quantity: 3 });
  });

  afterEach(() => {
    db.close();
  });

  const quantityOf = (id: number): number | undefined => cards.findById(id)?.quantity;

  it('adds stock and records one movement', () => {
    const movementsBefore = countRows(db, 'stock_movements');
    const result = inventory.addStock({ cardId, quantity: 5, reason: 'purchase', note: 'box' });
    expect(result).toMatchObject({
      card_id: cardId,
      card_name: 'Lightning Bolt',
      previous_quantity: 3,
      new_quantity: 8,
      movement: { direction: 'in', quantity: 5, reason: 'purchase', note: 'box', balance_after: 8 },
    });
    expect(result.movement.created_at).toMatch(ISO_TIMESTAMP);
    expect(quantityOf(cardId)).toBe(8);
    expect(countRows(db, 'stock_movements')).toBe(movementsBefore + 1);
  });

  it('stores a missing note as null', () => {
    expect(inventory.addStock({ cardId, quantity: 1, reason: 'return' }).movement.note).toBeNull();
  });

  it('removes stock down to exactly zero', () => {
    const result = inventory.removeStock({ cardId, quantity: 3, reason: 'sale' });
    expect(result.new_quantity).toBe(0);
    expect(result.movement).toMatchObject({ direction: 'out', balance_after: 0 });
  });

  it('refuses to remove more than in stock and changes nothing', () => {
    const movementsBefore = countRows(db, 'stock_movements');
    let caught: unknown;
    try {
      inventory.removeStock({ cardId, quantity: 99, reason: 'sale' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect(caught).toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      message: `Cannot remove 99 of card ${cardId} (Lightning Bolt): only 3 in stock.`,
    });
    expect(quantityOf(cardId)).toBe(3);
    expect(countRows(db, 'stock_movements')).toBe(movementsBefore);
  });

  it('reports an unknown card', () => {
    expect(() => inventory.addStock({ cardId: 999, quantity: 1, reason: 'purchase' })).toThrow(
      'Card 999 not found. Use search_cards to find valid ids.',
    );
  });

  it('rolls back the quantity when the movement insert fails', () => {
    const movementsBefore = countRows(db, 'stock_movements');
    expect(() => inventory.addStock({ cardId, quantity: 2, reason: 'bogus' as never })).toThrow(
      /CHECK constraint failed/,
    );
    expect(quantityOf(cardId)).toBe(3);
    expect(countRows(db, 'stock_movements')).toBe(movementsBefore);
  });

  it('requires a transaction for applyStockChange', () => {
    const change = {
      cardId,
      direction: 'in',
      quantity: 1,
      reason: 'purchase',
      note: null,
    } as const;
    expect(() => inventory.applyStockChange(change)).toThrow(/must run inside a transaction/);
    expect(
      withImmediateTransaction(db, () => inventory.applyStockChange(change)).new_quantity,
    ).toBe(4);
  });

  describe('database guards (AC2)', () => {
    it('rejects a negative quantity through the CHECK constraint', () => {
      expect(() => db.exec(`UPDATE cards SET quantity = -1 WHERE id = ${cardId}`)).toThrow(
        /CHECK constraint failed/,
      );
    });

    it('rejects a scryfall_id on a non-Magic card', () => {
      const pokemonId = insertTestCard(db, { game: 'pokemon' });
      expect(() =>
        db.prepare('UPDATE cards SET scryfall_id = ? WHERE id = ?').run('abc', pokemonId),
      ).toThrow(/CHECK constraint failed/);
    });

    it('keeps stock_movements append-only', () => {
      expect(() => db.exec('UPDATE stock_movements SET quantity = 2')).toThrow(
        /stock_movements is append-only/,
      );
      expect(() => db.exec('DELETE FROM stock_movements')).toThrow(
        /stock_movements is append-only/,
      );
    });

    it('refuses to delete a card that has movements', () => {
      expect(() => db.exec(`DELETE FROM cards WHERE id = ${cardId}`)).toThrow(
        /FOREIGN KEY constraint failed/,
      );
    });
  });
});
