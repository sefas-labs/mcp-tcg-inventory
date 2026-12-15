import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import type { AppContext } from '../context.ts';
import { getCardDetail } from '../tools/get-card.ts';

// MCP's "resource not found" code; SDK 1.32.2's ErrorCode enum does not define it (R7).
export const RESOURCE_NOT_FOUND = -32002;
const CARD_ID_PATTERN = /^[1-9]\d*$/;
const JSON_MIME_TYPE = 'application/json';

/**
 * A JSON-RPC error for a resource read. Not McpError on purpose: McpError puts
 * "MCP error <code>: " into its message, the SDK server sends that message as is, and the
 * client's McpError adds the prefix again ("MCP error -32602: MCP error -32602: …"). The SDK
 * server only reads `code` and `message`, so a plain Error with a code is enough.
 */
export class ResourceError extends Error {
  override readonly name = 'ResourceError';
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

function parseCardId(raw: string | string[] | undefined): number {
  const isValid = typeof raw === 'string' && CARD_ID_PATTERN.test(raw);
  const id = isValid ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(id)) {
    throw new ResourceError(ErrorCode.InvalidParams, `Invalid card id ${JSON.stringify(raw)}`);
  }
  return id;
}

export function registerCardResource(server: McpServer, ctx: AppContext): void {
  server.registerResource(
    'inventory-card',
    // Listing is disabled so the resource never dumps the whole inventory.
    new ResourceTemplate('inventory://card/{id}', { list: undefined }),
    {
      title: 'Inventory card',
      description: 'One inventory card with its 10 most recent stock movements (same as get_card).',
      mimeType: JSON_MIME_TYPE,
    },
    (uri, variables) => {
      const id = parseCardId(variables.id);
      if (ctx.cards.findById(id) === undefined) {
        throw new ResourceError(RESOURCE_NOT_FOUND, `Resource not found: ${uri.href}`);
      }
      const detail = getCardDetail(ctx.cards, id);
      return {
        contents: [
          { uri: uri.href, mimeType: JSON_MIME_TYPE, text: JSON.stringify(detail, null, 2) },
        ],
      };
    },
  );
}
