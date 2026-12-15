import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SEED_CARDS } from '../../../src/db/seed-data.ts';
import type { LowStockItem } from '../../../src/domain/schemas.ts';
import { callTool, callToolOk, createTestClient, type TestClient } from '../../helpers/server.ts';

interface Report {
  default_min_stock: number;
  threshold_override: number | null;
  total: number;
  items: LowStockItem[];
}

const SEED_LOW_STOCK_COUNT = SEED_CARDS.filter(
  (card) => card.quantity < (card.min_stock ?? 4),
).length;

describe('low_stock_report', () => {
  let testClient: TestClient;
  const report = (args: Record<string, unknown> = {}) =>
    callToolOk<Report>(testClient.client, 'low_stock_report', args);

  beforeEach(async () => {
    testClient = await createTestClient({ seed: true });
  });

  afterEach(async () => {
    await testClient.close();
  });

  it('includes every seeded low-stock card, sorted by shortfall then name', async () => {
    const result = await report();
    expect(result.default_min_stock).toBe(4);
    expect(result.threshold_override).toBeNull();
    expect(result.total).toBe(SEED_LOW_STOCK_COUNT);
    expect(result.items).toHaveLength(SEED_LOW_STOCK_COUNT);
    for (const item of result.items) {
      expect(item.quantity).toBeLessThan(item.min_stock);
      expect(item.shortfall).toBe(item.min_stock - item.quantity);
    }
    const sortKeys = result.items.map((item) => [-item.shortfall, item.name] as const);
    const sorted = [...sortKeys].sort(
      (left, right) => left[0] - right[0] || left[1].localeCompare(right[1], 'en'),
    );
    expect(sortKeys).toEqual(sorted);
    expect(result.items[0]).toMatchObject({ name: 'Lightning Bolt', shortfall: 5 });
  });

  it('lets a threshold override every minimum', async () => {
    expect(await report({ threshold: 0 })).toMatchObject({ threshold_override: 0, total: 0 });
    const atOne = await report({ threshold: 1 });
    expect(atOne.items.every((item) => item.quantity === 0 && item.min_stock === 1)).toBe(true);
    expect(atOne.total).toBe(4);
  });

  it('filters by game and limits while keeping the total', async () => {
    const pokemon = await report({ game: 'pokemon' });
    expect(pokemon.items.map((item) => item.name).sort()).toEqual(['Charizard', 'Pikachu']);
    const limited = await report({ limit: 1 });
    expect(limited.items).toHaveLength(1);
    expect(limited.total).toBe(SEED_LOW_STOCK_COUNT);
  });

  it('uses the configured default minimum', async () => {
    await testClient.close();
    testClient = await createTestClient({
      seed: true,
      env: { TCG_INVENTORY_DEFAULT_MIN_STOCK: '0' },
    });
    const result = await report();
    expect(result.default_min_stock).toBe(0);
    // Only cards with their own min_stock can be low now.
    expect(result.items.map((item) => item.name).sort()).toEqual([
      'Charizard',
      'Demonic Tutor',
      'Lightning Bolt',
    ]);
  });

  it.each([[{ limit: 0 }], [{ limit: 201 }], [{ threshold: -1 }], [{ game: 'chess' }]])(
    'rejects %j',
    async (args) => {
      expect((await callTool(testClient.client, 'low_stock_report', args)).isError).toBe(true);
    },
  );
});
