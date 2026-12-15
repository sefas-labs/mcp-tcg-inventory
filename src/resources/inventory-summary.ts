import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppContext } from '../context.ts';

export const SUMMARY_URI = 'inventory://summary';
const JSON_MIME_TYPE = 'application/json';

export function registerInventorySummary(server: McpServer, ctx: AppContext): void {
  server.registerResource(
    'inventory-summary',
    SUMMARY_URI,
    {
      title: 'Inventory summary',
      description:
        'Totals for the whole inventory and per game: distinct cards, units, out-of-stock and low-stock counts, and stock value in cents at the store list price.',
      mimeType: JSON_MIME_TYPE,
    },
    (uri) => {
      const summary = { generated_at: new Date().toISOString(), ...ctx.cards.summary() };
      return {
        contents: [
          { uri: uri.href, mimeType: JSON_MIME_TYPE, text: JSON.stringify(summary, null, 2) },
        ],
      };
    },
  );
}
