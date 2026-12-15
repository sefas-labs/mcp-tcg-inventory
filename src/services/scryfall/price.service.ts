import type { CardRepository } from '../../db/cards.repository.ts';
import type { CardDetail, Finish } from '../../domain/schemas.ts';
import { AppError, cardNotFound } from '../../errors.ts';
import type { Logger } from '../../logger.ts';
import { cacheKey, type CacheStatus, type CacheTarget, type ScryfallCache } from './cache.ts';
import type { ScryfallClient } from './client.ts';
import { CachedCardSchema, type Clock, type ScryfallCard, type ScryfallPrices } from './types.ts';

export type PriceTarget =
  | { kind: 'card'; cardId: number }
  | { kind: 'id'; scryfallId: string }
  | { kind: 'name'; name: string; setCode: string | null };

export interface InventoryPriceInfo {
  card_id: number;
  finish: Finish;
  quantity: number;
  price_cents: number | null;
  market_usd_for_finish: string | null;
}

export interface PriceLookupResult {
  source: 'scryfall';
  scryfall_id: string;
  name: string;
  set_code: string;
  set_name: string;
  collector_number: string;
  scryfall_uri: string | null;
  prices: ScryfallPrices;
  fetched_at: string;
  cached: boolean;
  stale: boolean;
  inventory: InventoryPriceInfo | null;
}

export interface PriceServiceOptions {
  client: ScryfallClient;
  cache: ScryfallCache;
  cards: CardRepository;
  ttlMs: number;
  now: Clock;
  logger: Logger;
}

interface FetchedCard {
  card: ScryfallCard;
  fetchedAt: number;
  cached: boolean;
  stale: boolean;
}

type Fetcher = () => Promise<ScryfallCard>;

const SUPPORTED_GAME = 'mtg';
// Failures where an old price is better than none; NOT_FOUND is an answer, not a failure.
const STALE_FALLBACK_CODES = new Set(['SCRYFALL_RATE_LIMITED', 'SCRYFALL_UNAVAILABLE']);
const MARKET_PRICE_BY_FINISH: Record<Finish, keyof ScryfallPrices | null> = {
  nonfoil: 'usd',
  foil: 'usd_foil',
  etched: 'usd_etched',
  // Scryfall is Magic-only and Magic has no reverse holo finish.
  reverse_holo: null,
};

function describeTarget(target: CacheTarget): string {
  switch (target.kind) {
    case 'id':
      return `Scryfall has no card with id ${target.scryfallId}.`;
    case 'setnum':
      return `Scryfall has no card ${target.setCode} #${target.collectorNumber}.`;
    case 'named': {
      const inSet = target.setCode === null ? '' : ` in set "${target.setCode}"`;
      return `Scryfall has no card matching name "${target.name}"${inSet}.`;
    }
  }
}

function readDetails(payload: unknown): string | undefined {
  const isObject = typeof payload === 'object' && payload !== null;
  const details = isObject ? (payload as { details?: unknown }).details : undefined;
  return typeof details === 'string' ? details : undefined;
}

// Upstream text ends up in what the model reads: keep it short, one line, printable only.
const MAX_DETAILS_LENGTH = 120;
const NON_PRINTABLE = /[^\x20-\x7E\u00A0-\uFFFF]+/gu;
const WHITESPACE_RUN = /\s+/g;

/** Scryfall's 404 details as a short plain sentence, or undefined when nothing usable is left. */
export function sanitizeDetails(details: string | undefined): string | undefined {
  if (details === undefined) {
    return undefined;
  }
  const plain = details.replace(NON_PRINTABLE, ' ').replace(WHITESPACE_RUN, ' ').trim();
  if (plain === '') {
    return undefined;
  }
  return plain.length > MAX_DETAILS_LENGTH ? `${plain.slice(0, MAX_DETAILS_LENGTH - 1)}…` : plain;
}

function notFound(target: CacheTarget, details: string | undefined): AppError {
  const plain = sanitizeDetails(details);
  const suffix = plain === undefined ? '' : ` (Scryfall: ${plain})`;
  return new AppError('SCRYFALL_NOT_FOUND', `${describeTarget(target)}${suffix}`);
}

/** Market prices from Scryfall, cached in SQLite, with a stale fallback when it is down. */
export class PriceService {
  private readonly options: PriceServiceOptions;

  constructor(options: PriceServiceOptions) {
    this.options = options;
  }

  async lookup(target: PriceTarget, signal?: AbortSignal): Promise<PriceLookupResult> {
    if (target.kind === 'card') {
      return this.lookupInventoryCard(target.cardId, signal);
    }
    const { client } = this.options;
    const fetched =
      target.kind === 'id'
        ? await this.fetchCached({ kind: 'id', scryfallId: target.scryfallId }, () =>
            client.getById(target.scryfallId, signal),
          )
        : await this.fetchCached(
            { kind: 'named', name: target.name, setCode: target.setCode },
            () => client.getByName(target.name, target.setCode, signal),
          );
    return this.toResult(fetched, null);
  }

  /** scryfall_id first; otherwise set + number, falling back to the exact name in that set. */
  private async lookupInventoryCard(
    cardId: number,
    signal: AbortSignal | undefined,
  ): Promise<PriceLookupResult> {
    const card = this.options.cards.findById(cardId);
    if (card === undefined) {
      throw cardNotFound(cardId);
    }
    if (card.game !== SUPPORTED_GAME) {
      throw new AppError(
        'UNSUPPORTED_GAME',
        `Price lookup supports Magic: The Gathering only; card ${cardId} is '${card.game}'.`,
      );
    }
    const { client } = this.options;
    const { scryfall_id: scryfallId } = card;
    let fetched: FetchedCard;
    if (scryfallId !== null) {
      fetched = await this.fetchCached({ kind: 'id', scryfallId }, () =>
        client.getById(scryfallId, signal),
      );
    } else {
      fetched = await this.fetchBySetNumberOrName(card, signal);
    }
    return this.toResult(fetched, this.inventoryInfo(card, fetched.card.prices));
  }

  private async fetchBySetNumberOrName(
    card: CardDetail,
    signal: AbortSignal | undefined,
  ): Promise<FetchedCard> {
    const { client } = this.options;
    const setNumber: CacheTarget = {
      kind: 'setnum',
      setCode: card.set_code,
      collectorNumber: card.collector_number,
    };
    try {
      return await this.fetchCached(setNumber, () =>
        client.getBySetNumber(card.set_code, card.collector_number, signal),
      );
    } catch (error) {
      const isNotFound = error instanceof AppError && error.code === 'SCRYFALL_NOT_FOUND';
      if (!isNotFound) {
        throw error;
      }
      return this.fetchCached({ kind: 'named', name: card.name, setCode: card.set_code }, () =>
        client.getByName(card.name, card.set_code, signal),
      );
    }
  }

  private async fetchCached(target: CacheTarget, fetcher: Fetcher): Promise<FetchedCard> {
    const { cache, now, logger } = this.options;
    const key = cacheKey(target);
    const entry = cache.get(key);
    const cachedCard =
      entry?.status === 200 ? CachedCardSchema.safeParse(entry.payload) : undefined;
    const usableCard = cachedCard?.success === true ? cachedCard.data : undefined;

    if (entry !== undefined && !entry.expired) {
      if (usableCard !== undefined) {
        return { card: usableCard, fetchedAt: entry.fetchedAt, cached: true, stale: false };
      }
      if (entry.status === 404) {
        throw notFound(target, readDetails(entry.payload));
      }
      // A fresh 200 whose payload no longer validates is a cache miss.
    }

    let card: ScryfallCard;
    try {
      card = await fetcher();
    } catch (error) {
      if (!(error instanceof AppError)) {
        throw error;
      }
      if (error.code === 'SCRYFALL_NOT_FOUND') {
        const details = readDetails({ details: error.details?.scryfallDetails });
        this.cacheQuietly(key, 404, { details: details ?? null });
        throw notFound(target, details);
      }
      const canServeStale = STALE_FALLBACK_CODES.has(error.code) && usableCard !== undefined;
      if (canServeStale && entry !== undefined) {
        logger.warn('Scryfall unavailable; serving a stale cached price', {
          cacheKey: key,
          code: error.code,
        });
        return { card: usableCard, fetchedAt: entry.fetchedAt, cached: true, stale: true };
      }
      throw error;
    }
    this.cacheQuietly(key, 200, card);
    return { card, fetchedAt: now(), cached: false, stale: false };
  }

  /**
   * A failed cache write (busy or read-only database, full disk) must not throw away an
   * answer Scryfall already gave: log it and carry on uncached.
   */
  private cacheQuietly(key: string, status: CacheStatus, payload: unknown): void {
    try {
      this.options.cache.set(key, status, payload, this.options.ttlMs);
    } catch (error) {
      this.options.logger.warn('Could not write the Scryfall cache', { cacheKey: key, error });
    }
  }

  private inventoryInfo(card: CardDetail, prices: ScryfallPrices): InventoryPriceInfo {
    const priceKey = MARKET_PRICE_BY_FINISH[card.finish];
    return {
      card_id: card.id,
      finish: card.finish,
      quantity: card.quantity,
      price_cents: card.price_cents,
      market_usd_for_finish: priceKey === null ? null : prices[priceKey],
    };
  }

  private toResult(fetched: FetchedCard, inventory: InventoryPriceInfo | null): PriceLookupResult {
    const { card } = fetched;
    return {
      source: 'scryfall',
      scryfall_id: card.scryfall_id,
      name: card.name,
      set_code: card.set_code,
      set_name: card.set_name,
      collector_number: card.collector_number,
      scryfall_uri: card.scryfall_uri,
      prices: { ...card.prices },
      fetched_at: new Date(fetched.fetchedAt).toISOString(),
      cached: fetched.cached,
      stale: fetched.stale,
      inventory,
    };
  }
}
