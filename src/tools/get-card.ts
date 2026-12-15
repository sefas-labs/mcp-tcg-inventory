import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import type { AppContext } from '../context.ts';
import type { CardRepository } from '../db/cards.repository.ts';
import { CardId, CardWithMovementsSchema, type CardWithMovements } from '../domain/schemas.ts';
import { cardNotFound, withToolErrors } from '../errors.ts';

const RECENT_MOVEMENTS_LIMIT = 10;

const inputSchema = z.strictObject({
  id: CardId.describe('Internal card id from search_cards.'),
});

type GetCardArgs = z.infer<typeof inputSchema>;

/** The card plus its newest movements; shared with the inventory://card/{id} resource. */
export function getCardDetail(cards: CardRepository, id: number): CardWithMovements {
  const card = cards.findById(id);
  if (card === undefined) {
    throw cardNotFound(id);
  }
  return { card, recent_movements: cards.recentMovements(id, RECENT_MOVEMENTS_LIMIT) };
}

export function registerGetCard(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    'get_card',
    {
      title: 'Get inventory card',
      description:
        'Get one inventory card by its internal id, including effective minimum stock and its 10 most recent stock movements.',
      inputSchema,
      outputSchema: CardWithMovementsSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    withToolErrors(ctx.logger, (args: GetCardArgs) => getCardDetail(ctx.cards, args.id)),
  );
}
