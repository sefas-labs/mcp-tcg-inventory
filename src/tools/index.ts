import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppContext } from '../context.ts';
import { registerAddStock } from './add-stock.ts';
import { registerGetCard } from './get-card.ts';
import { registerLowStockReport } from './low-stock-report.ts';
import { registerPriceLookup } from './price-lookup.ts';
import { registerRemoveStock } from './remove-stock.ts';
import { registerSearchCards } from './search-cards.ts';

export function registerTools(server: McpServer, ctx: AppContext): void {
  registerSearchCards(server, ctx);
  registerGetCard(server, ctx);
  registerAddStock(server, ctx);
  registerRemoveStock(server, ctx);
  registerLowStockReport(server, ctx);
  registerPriceLookup(server, ctx);
}
