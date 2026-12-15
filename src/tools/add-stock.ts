import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import type { AppContext } from '../context.ts';
import { InReason, StockChangeSchema } from '../domain/schemas.ts';
import { withToolErrors } from '../errors.ts';
import { noteOrNull, stockChangeFields } from './stock-inputs.ts';

const inputSchema = z.strictObject({
  ...stockChangeFields,
  reason: InReason.default('purchase').describe('Why stock comes in.'),
});

type AddStockArgs = z.infer<typeof inputSchema>;

export function registerAddStock(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    'add_stock',
    {
      title: 'Add stock',
      description:
        "Increase stock of an existing inventory card and record an 'in' stock movement for audit.",
      inputSchema,
      outputSchema: StockChangeSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    withToolErrors(ctx.logger, (args: AddStockArgs) =>
      ctx.inventory.addStock({
        cardId: args.card_id,
        quantity: args.quantity,
        reason: args.reason,
        note: noteOrNull(args.note),
      }),
    ),
  );
}
