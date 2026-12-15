import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StockChangeResult } from '../../../src/domain/schemas.ts';
import { countRows, insertTestCard } from '../../helpers/db.ts';
import {
  callTool,
  callToolOk,
  createTestClient,
  resultText,
  type TestClient,
} from '../../helpers/server.ts';

const ISO_TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

describe('add_stock and remove_stock', () => {
  let testClient: TestClient;
  let cardId: number;

  const quantity = (): number | undefined => testClient.ctx.cards.findById(cardId)?.quantity;
  const movementCount = (): number => countRows(testClient.db, 'stock_movements');

  beforeEach(async () => {
    testClient = await createTestClient();
    cardId = insertTestCard(testClient.db, { name: 'Lightning Bolt', quantity: 3 });
  });

  afterEach(async () => {
    await testClient.close();
  });

  describe('add_stock', () => {
    it('adds stock and records exactly one movement', async () => {
      const before = movementCount();
      const result = await callToolOk<StockChangeResult>(testClient.client, 'add_stock', {
        card_id: cardId,
        quantity: 5,
        reason: 'trade_in',
        note: 'Bought from a customer',
      });
      expect(result).toMatchObject({
        card_id: cardId,
        card_name: 'Lightning Bolt',
        previous_quantity: 3,
        new_quantity: 8,
        movement: {
          direction: 'in',
          quantity: 5,
          reason: 'trade_in',
          note: 'Bought from a customer',
          balance_after: 8,
        },
      });
      expect(result.movement.created_at).toMatch(ISO_TIMESTAMP);
      expect(quantity()).toBe(8);
      expect(movementCount()).toBe(before + 1);
    });

    it('defaults the reason to purchase and the note to null', async () => {
      const result = await callToolOk<StockChangeResult>(testClient.client, 'add_stock', {
        card_id: cardId,
        quantity: 1,
      });
      expect(result.movement).toMatchObject({ reason: 'purchase', note: null });
    });

    it.each(['', '   ', '\t\n'])('stores the blank note %j as null', async (note) => {
      const added = await callToolOk<StockChangeResult>(testClient.client, 'add_stock', {
        card_id: cardId,
        quantity: 1,
        note,
      });
      const removed = await callToolOk<StockChangeResult>(testClient.client, 'remove_stock', {
        card_id: cardId,
        quantity: 1,
        note,
      });
      expect(added.movement.note).toBeNull();
      expect(removed.movement.note).toBeNull();
    });

    it('trims a note', async () => {
      const result = await callToolOk<StockChangeResult>(testClient.client, 'add_stock', {
        card_id: cardId,
        quantity: 1,
        note: '  box 3  ',
      });
      expect(result.movement.note).toBe('box 3');
    });

    it('accepts the maximum quantity and a 500-character note', async () => {
      const result = await callTool(testClient.client, 'add_stock', {
        card_id: cardId,
        quantity: 10000,
        note: 'n'.repeat(500),
      });
      expect(result.isError).toBeUndefined();
    });

    it.each([
      [{ quantity: 0 }],
      [{ quantity: -1 }],
      [{ quantity: 1.5 }],
      [{ quantity: 10001 }],
      [{ quantity: 1, note: 'n'.repeat(501) }],
      [{ quantity: 1, reason: 'sale' }],
      [{ quantity: 1, reason: 'initial' }],
    ])('rejects %j and changes nothing', async (args) => {
      const before = movementCount();
      const result = await callTool(testClient.client, 'add_stock', { card_id: cardId, ...args });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toMatch(/Input validation error/);
      expect(quantity()).toBe(3);
      expect(movementCount()).toBe(before);
    });

    it('reports an unknown card', async () => {
      const result = await callTool(testClient.client, 'add_stock', { card_id: 999, quantity: 1 });
      expect(resultText(result)).toBe(
        'CARD_NOT_FOUND: Card 999 not found. Use search_cards to find valid ids.',
      );
    });
  });

  describe('remove_stock', () => {
    it('removes stock with the default reason sale', async () => {
      const result = await callToolOk<StockChangeResult>(testClient.client, 'remove_stock', {
        card_id: cardId,
        quantity: 2,
      });
      expect(result).toMatchObject({
        previous_quantity: 3,
        new_quantity: 1,
        movement: { direction: 'out', quantity: 2, reason: 'sale', balance_after: 1 },
      });
    });

    it('can remove the exact stock, leaving zero', async () => {
      const result = await callToolOk<StockChangeResult>(testClient.client, 'remove_stock', {
        card_id: cardId,
        quantity: 3,
        reason: 'damaged',
      });
      expect(result.new_quantity).toBe(0);
      expect(quantity()).toBe(0);
    });

    it('refuses to remove more than in stock and changes nothing', async () => {
      const before = movementCount();
      const result = await callTool(testClient.client, 'remove_stock', {
        card_id: cardId,
        quantity: 99,
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(resultText(result)).toBe(
        `INSUFFICIENT_STOCK: Cannot remove 99 of card ${cardId} (Lightning Bolt): only 3 in stock.`,
      );
      expect(quantity()).toBe(3);
      expect(movementCount()).toBe(before);
    });

    it.each([
      [{ quantity: 0 }],
      [{ quantity: 1, reason: 'purchase' }],
      [{ quantity: 1, card_id: 0 }],
    ])('rejects %j', async (args) => {
      const result = await callTool(testClient.client, 'remove_stock', {
        card_id: cardId,
        ...args,
      });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toMatch(/Input validation error/);
    });

    it('reports an unknown card', async () => {
      const result = await callTool(testClient.client, 'remove_stock', {
        card_id: 999,
        quantity: 1,
      });
      expect(resultText(result)).toMatch(/^CARD_NOT_FOUND: /);
    });
  });
});
