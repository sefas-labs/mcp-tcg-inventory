import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { insertTestCard } from '../helpers/db.ts';
import { callToolOk, createTestClient, type TestClient } from '../helpers/server.ts';

function firstText(result: { contents: { uri: string; text?: unknown }[] }): string {
  const [first] = result.contents;
  return typeof first?.text === 'string' ? first.text : '';
}

async function readError(promise: Promise<unknown>): Promise<McpError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof McpError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected the read to fail');
}

describe('resources', () => {
  let testClient: TestClient;

  beforeEach(async () => {
    testClient = await createTestClient();
  });

  afterEach(async () => {
    await testClient.close();
  });

  it('lists the summary and the card template', async () => {
    const { resources } = await testClient.client.listResources();
    expect(resources).toEqual([
      expect.objectContaining({
        uri: 'inventory://summary',
        name: 'inventory-summary',
        mimeType: 'application/json',
      }),
    ]);
    const { resourceTemplates } = await testClient.client.listResourceTemplates();
    expect(resourceTemplates).toEqual([
      expect.objectContaining({
        uriTemplate: 'inventory://card/{id}',
        name: 'inventory-card',
        mimeType: 'application/json',
      }),
    ]);
  });

  describe('inventory://summary', () => {
    const readSummary = async (): Promise<Record<string, unknown>> => {
      const result = await testClient.client.readResource({ uri: 'inventory://summary' });
      expect(result.contents[0]).toMatchObject({
        uri: 'inventory://summary',
        mimeType: 'application/json',
      });
      return JSON.parse(firstText(result)) as Record<string, unknown>;
    };

    it('is all zeros on an empty inventory', async () => {
      const summary = await readSummary();
      expect(summary.generated_at).toMatch(/Z$/);
      expect(summary).toMatchObject({
        default_min_stock: 4,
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

    it('totals a known inventory per game', async () => {
      const { db } = testClient;
      insertTestCard(db, { game: 'mtg', quantity: 5, price_cents: 199 });
      insertTestCard(db, { game: 'mtg', quantity: 0, price_cents: 50 });
      insertTestCard(db, { game: 'onepiece', quantity: 3, price_cents: null, min_stock: 2 });
      expect(await readSummary()).toMatchObject({
        totals: {
          distinct_cards: 3,
          total_units: 8,
          out_of_stock: 1,
          low_stock: 1,
          inventory_value_cents: 995,
          cards_without_price: 1,
        },
        by_game: [
          {
            game: 'mtg',
            distinct_cards: 2,
            total_units: 5,
            low_stock: 1,
            inventory_value_cents: 995,
          },
          {
            game: 'onepiece',
            distinct_cards: 1,
            total_units: 3,
            low_stock: 0,
            inventory_value_cents: 0,
          },
        ],
      });
    });
  });

  describe('inventory://card/{id}', () => {
    it('returns the same JSON as get_card', async () => {
      const id = insertTestCard(testClient.db, { name: 'Opt', quantity: 2 });
      const result = await testClient.client.readResource({ uri: `inventory://card/${id}` });
      const fromTool = await callToolOk<unknown>(testClient.client, 'get_card', { id });
      expect(JSON.parse(firstText(result))).toEqual(fromTool);
    });

    it.each(['abc', '0', '01', '-1', '1.5', '99999999999999999999'])(
      'rejects the invalid id %j with InvalidParams',
      async (rawId) => {
        const error = await readError(
          testClient.client.readResource({ uri: `inventory://card/${rawId}` }),
        );
        expect(error.code).toBe(-32602);
        // Exactly one prefix: the client adds it, the server must not send it too.
        expect(error.message).toBe(`MCP error -32602: Invalid card id "${rawId}"`);
      },
    );

    it('reports an unknown card as resource not found (-32002)', async () => {
      const error = await readError(
        testClient.client.readResource({ uri: 'inventory://card/999' }),
      );
      expect(error.code).toBe(-32002);
      expect(error.message).toBe('MCP error -32002: Resource not found: inventory://card/999');
    });

    it('lets the SDK reject a URI that matches no template', async () => {
      const error = await readError(testClient.client.readResource({ uri: 'inventory://card/' }));
      expect(error.code).toBe(-32602);
    });
  });
});
