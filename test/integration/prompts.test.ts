import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { buildRestockText } from '../../src/prompts/restock-suggestions.ts';
import { createTestClient, type TestClient } from '../helpers/server.ts';

const JSON_BLOCK_PATTERN = /```json\n([\s\S]*?)\n```/;

function extractCards(text: string): { id: number; game: string; shortfall: number }[] {
  const match = JSON_BLOCK_PATTERN.exec(text);
  return JSON.parse(match?.[1] ?? '[]') as { id: number; game: string; shortfall: number }[];
}

describe('restock_suggestions prompt', () => {
  let testClient: TestClient | undefined;

  afterEach(async () => {
    await testClient?.close();
    testClient = undefined;
  });

  async function getPromptText(args: Record<string, string> = {}, seed = true): Promise<string> {
    testClient = await createTestClient({ seed });
    const result = await testClient.client.getPrompt({
      name: 'restock_suggestions',
      arguments: args,
    });
    expect(result.messages).toHaveLength(1);
    const [message] = result.messages;
    expect(message?.role).toBe('user');
    return message?.content.type === 'text' ? message.content.text : '';
  }

  it('is listed with three optional arguments', async () => {
    testClient = await createTestClient();
    const { prompts } = await testClient.client.listPrompts();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.name).toBe('restock_suggestions');
    expect(prompts[0]?.arguments?.map((argument) => [argument.name, argument.required])).toEqual([
      ['game', false],
      ['budget_usd', false],
      ['max_items', false],
    ]);
  });

  it('lists every low-stock card of the seeded inventory as JSON data', async () => {
    const text = await getPromptText();
    const lowStock = testClient?.ctx.cards.lowStock({ game: null, threshold: null, limit: 100 });
    expect(extractCards(text).map((card) => card.id)).toEqual(
      lowStock?.items.map((item) => item.id),
    );
    expect(text).toContain('all games');
    expect(text).toContain('no budget limit');
    expect(text).toContain('price_lookup');
    expect(text).toContain('table');
  });

  it('puts the game and budget into the scope', async () => {
    const text = await getPromptText({ game: 'mtg', budget_usd: '50' });
    expect(text).toContain('Scope: mtg, a budget of 50 USD.');
    expect(extractCards(text).every((card) => card.game === 'mtg')).toBe(true);
  });

  it('clamps max_items to at least 1', async () => {
    expect(extractCards(await getPromptText({ max_items: '0' }))).toHaveLength(1);
    await testClient?.close();
    expect(extractCards(await getPromptText({ max_items: '999' })).length).toBeLessThanOrEqual(100);
  });

  it('says so when nothing is low', async () => {
    const text = await getPromptText({}, false);
    expect(text).toContain('no cards in this scope');
    expect(text).not.toContain('```json');
  });

  it.each<Record<string, string>>([
    { budget_usd: 'abc' },
    { max_items: '1000' },
    { game: 'chess' },
  ])('rejects %j with InvalidParams', async (args) => {
    testClient = await createTestClient();
    const request = testClient.client.getPrompt({ name: 'restock_suggestions', arguments: args });
    await expect(request).rejects.toBeInstanceOf(McpError);
    await expect(request).rejects.toMatchObject({ code: -32602 });
  });
});

describe('buildRestockText', () => {
  it('starts with the role and scope lines', () => {
    const text = buildRestockText({ game: null, budgetUsd: '99.50' }, []);
    expect(text.split('\n\n').slice(0, 2)).toEqual([
      'You are helping the owner of a trading card game store decide what to restock.',
      'Scope: all games, a budget of 99.50 USD.',
    ]);
  });
});
