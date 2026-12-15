import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppContext } from '../context.ts';
import { registerCardResource } from './card.ts';
import { registerInventorySummary } from './inventory-summary.ts';

export function registerResources(server: McpServer, ctx: AppContext): void {
  registerInventorySummary(server, ctx);
  registerCardResource(server, ctx);
}
