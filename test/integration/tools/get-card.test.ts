import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CardWithMovements } from '../../../src/domain/schemas.ts';
import { insertTestCard } from '../../helpers/db.ts';
import {
  callTool,
  callToolOk,
  createTestClient,
  resultText,
  type TestClient,
} from '../../helpers/server.ts';

describe('get_card', () => {
  let testClient: TestClient;

  beforeEach(async () => {
    testClient = await createTestClient();
  });

  afterEach(async () => {
    await testClient.close();
  });

  it('returns the card detail and at most 10 movements, newest first', async () => {
    const id = insertTestCard(testClient.db, { name: 'Opt', quantity: 1, min_stock: 2 });
    for (let index = 0; index < 11; index += 1) {
      testClient.ctx.inventory.addStock({ cardId: id, quantity: 1, reason: 'purchase' });
    }
    const result = await callToolOk<CardWithMovements>(testClient.client, 'get_card', { id });
    expect(result.card).toMatchObject({
      id,
      name: 'Opt',
      quantity: 12,
      min_stock: 2,
      min_stock_override: 2,
      is_low_stock: false,
      rarity: 'common',
    });
    expect(result.recent_movements).toHaveLength(10);
    expect(result.recent_movements.map((movement) => movement.balance_after)).toEqual([
      12, 11, 10, 9, 8, 7, 6, 5, 4, 3,
    ]);
  });

  it('reports an unknown id as CARD_NOT_FOUND', async () => {
    const result = await callTool(testClient.client, 'get_card', { id: 999 });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(resultText(result)).toBe(
      'CARD_NOT_FOUND: Card 999 not found. Use search_cards to find valid ids.',
    );
  });

  it.each([[{}], [{ id: 0 }], [{ id: -1 }], [{ id: 1.5 }], [{ id: '1' }]])(
    'rejects %j',
    async (args) => {
      const result = await callTool(testClient.client, 'get_card', args);
      expect(result.isError).toBe(true);
      expect(resultText(result)).toMatch(/Input validation error/);
    },
  );

  it('hides unexpected errors behind INTERNAL_ERROR without SQL text', async () => {
    const id = insertTestCard(testClient.db, { name: 'Broken' });
    // A game value the schema does not know makes the mapper throw a non-AppError.
    testClient.db.prepare("UPDATE cards SET game = 'chess' WHERE id = ?").run(id);
    const result = await callTool(testClient.client, 'get_card', { id });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe('INTERNAL_ERROR: Unexpected server error; see server logs.');
  });
});
