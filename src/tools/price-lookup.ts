import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import type { AppContext } from '../context.ts';
import { CardId, Finish } from '../domain/schemas.ts';
import { AppError, withToolErrors, type ToolExtra } from '../errors.ts';
import type { PriceTarget } from '../services/scryfall/price.service.ts';

const SET_CODE_PATTERN = /^[a-z0-9]{2,8}$/i;

const inputSchema = z.strictObject({
  card_id: CardId.optional().describe('Internal card id (Magic cards only).'),
  scryfall_id: z.uuid().optional().describe('Scryfall card id.'),
  name: z.string().trim().min(1).max(200).optional().describe('Exact English card name.'),
  // Scryfall set codes are short alphanumerics ("m10", "2xm", "pmei"); anything else is
  // refused before it can reach a URL or a cache key.
  set_code: z
    .string()
    .trim()
    .regex(SET_CODE_PATTERN)
    .optional()
    .describe('Scryfall set code (2-8 letters or digits) to narrow a name lookup; only with name.'),
});

const Price = z.string().nullable();
const outputSchema = z.object({
  source: z.literal('scryfall'),
  scryfall_id: z.string(),
  name: z.string(),
  set_code: z.string(),
  set_name: z.string(),
  collector_number: z.string(),
  scryfall_uri: z.string().nullable(),
  prices: z.object({
    usd: Price,
    usd_foil: Price,
    usd_etched: Price,
    eur: Price,
    eur_foil: Price,
    tix: Price,
  }),
  fetched_at: z.string(),
  cached: z.boolean(),
  stale: z.boolean(),
  inventory: z
    .object({
      card_id: CardId,
      finish: Finish,
      quantity: z.number().int(),
      price_cents: z.number().int().nullable(),
      market_usd_for_finish: Price,
    })
    .nullable(),
});

type PriceLookupArgs = z.infer<typeof inputSchema>;

/** Cross-field rules the JSON Schema cannot express: exactly one identifier. */
function toTarget(args: PriceLookupArgs): PriceTarget {
  const identifierCount = [args.card_id, args.scryfall_id, args.name].filter(
    (value) => value !== undefined,
  ).length;
  if (identifierCount !== 1) {
    throw new AppError('INVALID_INPUT', 'Provide exactly one of card_id, scryfall_id or name.');
  }
  if (args.set_code !== undefined && args.name === undefined) {
    throw new AppError('INVALID_INPUT', 'set_code can only be used together with name.');
  }
  if (args.card_id !== undefined) {
    return { kind: 'card', cardId: args.card_id };
  }
  if (args.scryfall_id !== undefined) {
    return { kind: 'id', scryfallId: args.scryfall_id };
  }
  return { kind: 'name', name: args.name ?? '', setCode: args.set_code ?? null };
}

export function registerPriceLookup(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    'price_lookup',
    {
      title: 'Magic price lookup',
      description:
        'Look up current Magic: The Gathering market prices from Scryfall (USD/EUR/foil/etched/MTGO tix), cached for 24h. Identify the card by inventory card_id, scryfall_id, or exact name (+ optional set_code). Magic only.',
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    withToolErrors(ctx.logger, (args: PriceLookupArgs, extra: ToolExtra) =>
      // The SDK's abort signal cancels the HTTP request when the client cancels the call.
      ctx.prices.lookup(toTarget(args), extra.signal),
    ),
  );
}
