import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import type { AppContext } from '../context.ts';
import { Game, type LowStockItem } from '../domain/schemas.ts';

const DEFAULT_MAX_ITEMS = 20;
const MIN_ITEMS = 1;
const MAX_ITEMS = 100;
const DESCRIPTION =
  'Build a restock plan from the low-stock report, priced with Scryfall for Magic cards and kept within an optional budget.';

// Prompt arguments always arrive as strings, so numbers are validated as text.
const argsSchema = {
  game: Game.optional().describe('Only cards of this game.'),
  budget_usd: z
    .string()
    .regex(/^\d{1,7}(\.\d{1,2})?$/)
    .optional()
    .describe('Maximum total spend in USD, e.g. "150" or "99.50".'),
  max_items: z
    .string()
    .regex(/^\d{1,3}$/)
    .optional()
    .describe(
      `How many low-stock cards to include (1-${MAX_ITEMS}, default ${DEFAULT_MAX_ITEMS}).`,
    ),
};

export interface RestockScope {
  game: Game | null;
  budgetUsd: string | null;
}

function clampItems(raw: string | undefined): number {
  const requested = raw === undefined ? DEFAULT_MAX_ITEMS : Number(raw);
  return Math.min(MAX_ITEMS, Math.max(MIN_ITEMS, requested));
}

/** The user message text. Card fields go in a JSON block so they read as data, not prose. */
export function buildRestockText(scope: RestockScope, items: readonly LowStockItem[]): string {
  const gameText = scope.game ?? 'all games';
  const budgetText =
    scope.budgetUsd === null ? 'no budget limit' : `a budget of ${scope.budgetUsd} USD`;
  const header = [
    'You are helping the owner of a trading card game store decide what to restock.',
    `Scope: ${gameText}, ${budgetText}.`,
  ];
  if (items.length === 0) {
    return [
      ...header,
      'The low-stock report has no cards in this scope: every card is at or above its minimum stock.',
      'Confirm to the owner that no restock is needed right now.',
    ].join('\n\n');
  }
  const cards = items.map((item) => ({
    id: item.id,
    game: item.game,
    name: item.name,
    set_code: item.set_code,
    collector_number: item.collector_number,
    condition: item.condition,
    finish: item.finish,
    quantity: item.quantity,
    min_stock: item.min_stock,
    shortfall: item.shortfall,
  }));
  return [
    ...header,
    'Low-stock cards (JSON data from the inventory database):',
    `\`\`\`json\n${JSON.stringify(cards, null, 2)}\n\`\`\``,
    [
      'Instructions:',
      '1. For each card with game "mtg", call the price_lookup tool with its card_id to get the current market price. For other games, mark the price as unknown.',
      '2. Suggest a quantity per card that brings it at least to min_stock, prioritising the largest shortfall.',
      `3. Respect ${budgetText}; if it does not cover everything, drop the lowest-priority lines first.`,
      '4. Answer with a table (card, current, min, suggested qty, unit USD, line total), then a grand total and a short rationale.',
    ].join('\n'),
  ].join('\n\n');
}

export function registerRestockSuggestions(server: McpServer, ctx: AppContext): void {
  server.registerPrompt(
    'restock_suggestions',
    { title: 'Restock suggestions', description: DESCRIPTION, argsSchema },
    (args) => {
      const game = args.game ?? null;
      const { items } = ctx.cards.lowStock({
        game,
        threshold: null,
        limit: clampItems(args.max_items),
      });
      const text = buildRestockText({ game, budgetUsd: args.budget_usd ?? null }, items);
      return {
        description: DESCRIPTION,
        messages: [{ role: 'user', content: { type: 'text', text } }],
      };
    },
  );
}
