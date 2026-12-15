import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppContext } from '../context.ts';
import { registerRestockSuggestions } from './restock-suggestions.ts';

export function registerPrompts(server: McpServer, ctx: AppContext): void {
  registerRestockSuggestions(server, ctx);
}
