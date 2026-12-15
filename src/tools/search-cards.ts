import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import type { AppContext } from '../context.ts';
import { CardSummarySchema, Game } from '../domain/schemas.ts';
import { withToolErrors } from '../errors.ts';

const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;
const MAX_OFFSET = 10_000;

// Strict: an unknown argument is an error instead of being silently ignored.
const inputSchema = z.strictObject({
  query: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe('Case-insensitive substring of the card name.'),
  game: Game.optional().describe('Only cards of this game.'),
  set_code: z.string().trim().min(1).max(16).optional().describe('Set code, e.g. "m10".'),
  in_stock_only: z.boolean().default(false).describe('Only cards with quantity > 0.'),
  limit: z.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  offset: z.number().int().min(0).max(MAX_OFFSET).default(0),
});

const outputSchema = z.object({
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
  items: z.array(CardSummarySchema),
});

type SearchCardsArgs = z.infer<typeof inputSchema>;

export function registerSearchCards(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    'search_cards',
    {
      title: 'Search inventory',
      description:
        'Search the store inventory by card name (case-insensitive substring), optionally filtered by game, set and in-stock status. Returns paginated card rows with their internal ids.',
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    withToolErrors(ctx.logger, (args: SearchCardsArgs) => {
      const { total, items } = ctx.cards.search({
        query: args.query ?? null,
        game: args.game ?? null,
        setCode: args.set_code ?? null,
        inStockOnly: args.in_stock_only,
        limit: args.limit,
        offset: args.offset,
      });
      return { total, limit: args.limit, offset: args.offset, items };
    }),
  );
}
