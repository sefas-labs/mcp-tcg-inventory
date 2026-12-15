import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import type { AppContext } from '../context.ts';
import { Game, LowStockItemSchema } from '../domain/schemas.ts';
import { withToolErrors } from '../errors.ts';

const MAX_REPORT_SIZE = 200;
const DEFAULT_REPORT_SIZE = 50;
const MAX_THRESHOLD = 10_000;

const inputSchema = z.strictObject({
  game: Game.optional().describe('Only cards of this game.'),
  threshold: z
    .number()
    .int()
    .min(0)
    .max(MAX_THRESHOLD)
    .optional()
    .describe('Overrides every per-card minimum and the default minimum.'),
  limit: z.number().int().min(1).max(MAX_REPORT_SIZE).default(DEFAULT_REPORT_SIZE),
});

const outputSchema = z.object({
  default_min_stock: z.number().int(),
  threshold_override: z.number().int().nullable(),
  total: z.number().int(),
  items: z.array(LowStockItemSchema),
});

type LowStockReportArgs = z.infer<typeof inputSchema>;

export function registerLowStockReport(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    'low_stock_report',
    {
      title: 'Low stock report',
      description:
        'List cards whose quantity is below their minimum stock (per-card min_stock, or the global default), sorted by largest shortfall.',
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    withToolErrors(ctx.logger, (args: LowStockReportArgs) => {
      const threshold = args.threshold ?? null;
      const { total, items } = ctx.cards.lowStock({
        game: args.game ?? null,
        threshold,
        limit: args.limit,
      });
      return {
        default_min_stock: ctx.config.defaultMinStock,
        threshold_override: threshold,
        total,
        items,
      };
    }),
  );
}
