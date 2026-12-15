import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import type { AppContext } from '../context.ts';
import { OutReason, StockChangeSchema } from '../domain/schemas.ts';
import { withToolErrors } from '../errors.ts';
import { noteOrNull, stockChangeFields } from './stock-inputs.ts';

const inputSchema = z.strictObject({
  ...stockChangeFields,
  reason: OutReason.default('sale').describe('Why stock goes out.'),
});

type RemoveStockArgs = z.infer<typeof inputSchema>;

export function registerRemoveStock(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    'remove_stock',
    {
      title: 'Remove stock',
      description:
        "Decrease stock of an inventory card (sale, trade, damage, loss) and record an 'out' stock movement. Fails if the quantity exceeds current stock.",
      inputSchema,
      outputSchema: StockChangeSchema,
      // Destructive: it lowers stock the shop can sell (add_stock can undo it, but a client
      // should still confirm with the user first).
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    withToolErrors(ctx.logger, (args: RemoveStockArgs) =>
      ctx.inventory.removeStock({
        cardId: args.card_id,
        quantity: args.quantity,
        reason: args.reason,
        note: noteOrNull(args.note),
      }),
    ),
  );
}
