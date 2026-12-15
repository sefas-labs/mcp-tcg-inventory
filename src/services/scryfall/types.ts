// Shared Scryfall types. Field names and meanings checked against
// https://scryfall.com/docs/api/cards and /docs/api/errors on 2026-12-14.
import { setTimeout as sleepFor } from 'node:timers/promises';
import * as z from 'zod';

export type Clock = () => number;
export type Sleep = (ms: number) => Promise<void>;
/** The part of fetch the client uses; globalThis.fetch is assignable, and fakes need no casts. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export const defaultSleep: Sleep = (ms) => sleepFor(ms);

/** Scryfall decimal strings, or null when Scryfall has no price for that finish/market. */
export interface ScryfallPrices {
  usd: string | null;
  usd_foil: string | null;
  usd_etched: string | null;
  eur: string | null;
  eur_foil: string | null;
  tix: string | null;
}

/** The normalized card we keep and cache; not Scryfall's full object. */
export interface ScryfallCard {
  scryfall_id: string;
  name: string;
  set_code: string;
  set_name: string;
  collector_number: string;
  /** Link to the card page on scryfall.com; null when Scryfall sent anything else. */
  scryfall_uri: string | null;
  prices: ScryfallPrices;
}

// Bounds keep a hostile or broken upstream from filling the cache with huge strings.
const MAX_TEXT_LENGTH = 500;
const MAX_URI_LENGTH = 2_000;
const PRICE_PATTERN = /^\d{1,9}(\.\d{1,4})?$/;

const Text = z.string().min(1).max(MAX_TEXT_LENGTH);
const SCRYFALL_HOST = 'scryfall.com';

// Scryfall documents prices as decimal strings. A missing key (e.g. older objects) or an odd
// value counts as "no price" for that market, rather than rejecting the whole card.
const Price = z
  .unknown()
  .optional()
  .transform((value) => (typeof value === 'string' && PRICE_PATTERN.test(value) ? value : null));

function isScryfallPage(value: string): boolean {
  const url = URL.parse(value);
  if (url === null || url.protocol !== 'https:') {
    return false;
  }
  return url.hostname === SCRYFALL_HOST || url.hostname.endsWith(`.${SCRYFALL_HOST}`);
}

// The link is shown to users and models: only an https scryfall.com page is passed on, so an
// upstream (or a proxy) cannot inject javascript:, data: or look-alike links.
const ScryfallPageUri = z
  .unknown()
  .optional()
  .transform((value) =>
    typeof value === 'string' && value.length <= MAX_URI_LENGTH && isScryfallPage(value)
      ? value
      : null,
  );

/** Loose parse of a Scryfall card response: only the fields we use; extra keys are ignored. */
export const ScryfallCardResponse = z
  .object({
    id: z.uuid(),
    name: Text,
    set: z.string().min(1).max(16),
    set_name: Text,
    collector_number: z.string().min(1).max(16),
    scryfall_uri: ScryfallPageUri,
    prices: z.object({
      usd: Price,
      usd_foil: Price,
      usd_etched: Price,
      eur: Price,
      eur_foil: Price,
      tix: Price,
    }),
  })
  .transform((card): ScryfallCard => ({
    scryfall_id: card.id,
    name: card.name,
    set_code: card.set,
    set_name: card.set_name,
    collector_number: card.collector_number,
    scryfall_uri: card.scryfall_uri,
    prices: card.prices,
  }));

/** Re-validates cached payloads; a payload that fails is treated as a cache miss. */
export const CachedCardSchema: z.ZodType<ScryfallCard> = z.object({
  scryfall_id: z.uuid(),
  name: Text,
  set_code: z.string(),
  set_name: z.string(),
  collector_number: z.string(),
  scryfall_uri: z.string().nullable(),
  prices: z.object({
    usd: z.string().nullable(),
    usd_foil: z.string().nullable(),
    usd_etched: z.string().nullable(),
    eur: z.string().nullable(),
    eur_foil: z.string().nullable(),
    tix: z.string().nullable(),
  }),
});

/** Scryfall error objects; only `details` is used, for messages. */
export const ScryfallErrorResponse = z.object({
  details: z.string().max(MAX_TEXT_LENGTH).optional(),
});
