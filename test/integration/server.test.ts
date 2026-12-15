import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestClient, type TestClient } from '../helpers/server.ts';

const TOOL_NAMES = [
  'add_stock',
  'get_card',
  'low_stock_report',
  'price_lookup',
  'remove_stock',
  'search_cards',
];

interface JsonSchemaObject {
  type?: string;
  properties?: Record<string, Record<string, unknown>>;
  required?: string[];
  additionalProperties?: unknown;
}

describe('MCP server', () => {
  let testClient: TestClient;

  beforeEach(async () => {
    testClient = await createTestClient();
  });

  afterEach(async () => {
    await testClient.close();
  });

  async function toolSchemas(): Promise<Map<string, { input: JsonSchemaObject; tool: unknown }>> {
    const { tools } = await testClient.client.listTools();
    return new Map(
      tools.map((tool) => [tool.name, { input: tool.inputSchema as JsonSchemaObject, tool }]),
    );
  }

  it('lists exactly the six tools, each with description, annotations and output schema', async () => {
    const { tools } = await testClient.client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(TOOL_NAMES);
    for (const tool of tools) {
      expect(tool.description).toBeTruthy();
      expect(tool.title).toBeTruthy();
      expect(tool.annotations).toBeDefined();
      expect(tool.outputSchema?.type).toBe('object');
    }
  });

  it('marks read-only and writing tools with the right annotations', async () => {
    const { tools } = await testClient.client.listTools();
    const annotations = Object.fromEntries(tools.map((tool) => [tool.name, tool.annotations]));
    for (const name of ['search_cards', 'get_card', 'low_stock_report']) {
      expect(annotations[name]).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    }
    expect(annotations.add_stock).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(annotations.remove_stock).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(annotations.price_lookup).toMatchObject({ readOnlyHint: true, openWorldHint: true });
  });

  it('publishes input schemas that match the contracts', async () => {
    const schemas = await toolSchemas();
    const input = (name: string): JsonSchemaObject => schemas.get(name)?.input ?? {};

    expect(Object.keys(input('search_cards').properties ?? {}).sort()).toEqual([
      'game',
      'in_stock_only',
      'limit',
      'offset',
      'query',
      'set_code',
    ]);
    expect(input('search_cards').required ?? []).toEqual([]);
    expect(input('search_cards').properties?.limit).toMatchObject({
      minimum: 1,
      maximum: 100,
      default: 20,
    });
    expect(input('search_cards').properties?.query).toMatchObject({ minLength: 1, maxLength: 100 });

    expect(input('get_card').required).toEqual(['id']);

    expect(input('add_stock').required).toEqual(['card_id', 'quantity']);
    expect(input('add_stock').properties?.quantity).toMatchObject({ minimum: 1, maximum: 10000 });
    expect(input('add_stock').properties?.reason).toMatchObject({
      enum: ['purchase', 'trade_in', 'return', 'adjustment'],
      default: 'purchase',
    });
    expect(input('add_stock').properties?.note).toMatchObject({ maxLength: 500 });
    expect(input('remove_stock').properties?.reason).toMatchObject({
      enum: ['sale', 'trade_out', 'damaged', 'lost', 'adjustment'],
      default: 'sale',
    });

    expect(input('low_stock_report').properties?.limit).toMatchObject({
      maximum: 200,
      default: 50,
    });
    expect(input('low_stock_report').properties?.threshold).toMatchObject({ minimum: 0 });

    expect(input('price_lookup').required ?? []).toEqual([]);
    expect(input('price_lookup').properties?.scryfall_id).toMatchObject({ format: 'uuid' });
    expect(Object.keys(input('price_lookup').properties ?? {}).sort()).toEqual([
      'card_id',
      'name',
      'scryfall_id',
      'set_code',
    ]);

    // Strict inputs: unknown arguments are rejected, not silently dropped.
    for (const name of TOOL_NAMES) {
      expect(input(name).additionalProperties).toBe(false);
    }
  });

  it('rejects an unknown argument', async () => {
    const result = await testClient.client.callTool({
      name: 'search_cards',
      arguments: { query: 'bolt', extra: 1 },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/Input validation error/);
  });

  it('sends instructions that point to search_cards', () => {
    expect(testClient.client.getInstructions()).toContain('search_cards');
  });
});
