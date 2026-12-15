import type { DatabaseSync } from 'node:sqlite';
import type { Config } from './config/env.ts';
import { CardRepository } from './db/cards.repository.ts';
import type { Logger } from './logger.ts';
import { InventoryService } from './services/inventory.service.ts';
import { ScryfallCache } from './services/scryfall/cache.ts';
import { ScryfallClient } from './services/scryfall/client.ts';
import { PriceService } from './services/scryfall/price.service.ts';
import { RateLimiter } from './services/scryfall/rate-limiter.ts';
import { defaultSleep, type Clock, type FetchLike, type Sleep } from './services/scryfall/types.ts';
import { REPOSITORY_URL, SERVER_NAME, VERSION } from './version.ts';

// Scryfall's published limits (https://scryfall.com/docs/api/rate-limits, checked 2026-12-14):
// /cards/named 2 per second, the other endpoints used here 10 per second.
const DEFAULT_MIN_INTERVAL_MS = 100;
const NAMED_MIN_INTERVAL_MS = 500;
const MS_PER_HOUR = 3_600_000;

/** Everything a handler needs, built once per process. */
export interface AppContext {
  config: Config;
  logger: Logger;
  db: DatabaseSync;
  cards: CardRepository;
  inventory: InventoryService;
  prices: PriceService;
  scryfallCache: ScryfallCache;
}

export interface BuildContextOptions {
  config: Config;
  logger: Logger;
  /** An open, migrated database. */
  db: DatabaseSync;
  /** Injected in tests; defaults to the global fetch. */
  fetchImpl?: FetchLike;
  now?: Clock;
  sleep?: Sleep;
}

export const USER_AGENT = `${SERVER_NAME}/${VERSION} (+${REPOSITORY_URL})`;

export function buildContext(options: BuildContextOptions): AppContext {
  const { config, logger, db } = options;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const fetchImpl: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init));

  const cards = new CardRepository(db, config.defaultMinStock);
  const inventory = new InventoryService(db, cards);
  const scryfallCache = new ScryfallCache(db, now);
  const client = new ScryfallClient({
    baseUrl: config.scryfall.baseUrl,
    timeoutMs: config.scryfall.timeoutMs,
    userAgent: USER_AGENT,
    fetchImpl,
    limiters: {
      default: new RateLimiter(DEFAULT_MIN_INTERVAL_MS, now, sleep),
      named: new RateLimiter(NAMED_MIN_INTERVAL_MS, now, sleep),
    },
    sleep,
    now,
  });
  const prices = new PriceService({
    client,
    cache: scryfallCache,
    cards,
    ttlMs: config.scryfall.cacheTtlHours * MS_PER_HOUR,
    now,
    logger,
  });
  return { config, logger, db, cards, inventory, prices, scryfallCache };
}
