// QA: decision D10 (supersedes the 429 part of criterion 9). Scryfall blocks access for 30 s
// after a 429, so the client must NOT retry it: one request, then a stale cached price
// (stale: true) or SCRYFALL_RATE_LIMITED at once. Retries remain for 5xx/timeout/network.
//
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CardRepository } from '../../../../src/db/cards.repository.ts';
import { AppError } from '../../../../src/errors.ts';
import type { Logger } from '../../../../src/logger.ts';
import { ScryfallCache } from '../../../../src/services/scryfall/cache.ts';
import { ScryfallClient } from '../../../../src/services/scryfall/client.ts';
import { PriceService } from '../../../../src/services/scryfall/price.service.ts';
import { RateLimiter } from '../../../../src/services/scryfall/rate-limiter.ts';
import { createTestDb, TEST_DEFAULT_MIN_STOCK } from '../../../helpers/db.ts';
import { createFakeClock, type FakeClock } from '../../../helpers/fake-clock.ts';
import { createFakeFetch, timeoutError, type FakeStep } from '../../../helpers/fake-fetch.ts';
import { LIGHTNING_BOLT, LIGHTNING_BOLT_ID } from '../../../helpers/scryfall-fixtures.ts';

const TTL_MS = 24 * 3_600_000;
const ok = { status: 200, body: LIGHTNING_BOLT };
const rateLimited = { status: 429, headers: { 'retry-after': '30' } };

describe('QA D10: no retry on HTTP 429', () => {
  let db: DatabaseSync;
  let clock: FakeClock;

  beforeEach(() => {
    db = createTestDb();
    clock = createFakeClock(Date.UTC(2026, 11, 14));
  });

  afterEach(() => {
    db.close();
  });

  function setup(script: readonly FakeStep[]) {
    const fake = createFakeFetch(script);
    const client = new ScryfallClient({
      baseUrl: 'http://scryfall.test',
      timeoutMs: 10_000,
      userAgent: 'test',
      fetchImpl: fake.fetch,
      limiters: {
        default: new RateLimiter(100, clock.now, clock.sleep),
        named: new RateLimiter(500, clock.now, clock.sleep),
      },
      sleep: clock.sleep,
    });
    const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const service = new PriceService({
      client,
      cache: new ScryfallCache(db, clock.now),
      cards: new CardRepository(db, TEST_DEFAULT_MIN_STOCK),
      ttlMs: TTL_MS,
      now: clock.now,
      logger,
    });
    return { client, service, fake };
  }

  async function failure(promise: Promise<unknown>): Promise<AppError> {
    try {
      await promise;
    } catch (error) {
      if (error instanceof AppError) {
        return error;
      }
      throw error;
    }
    throw new Error('Expected a failure');
  }

  // --- D10 expectations -----------------------------------------------------------------

  it('D10: a 429 makes exactly one request and fails at once', async () => {
    const { client, fake } = setup([rateLimited, ok, ok]);
    const error = await failure(client.getById(LIGHTNING_BOLT_ID));
    expect(error.code).toBe('SCRYFALL_RATE_LIMITED');
    expect(fake.calls).toHaveLength(1);
    expect(clock.sleeps.filter((ms) => ms >= 1_000)).toEqual([]);
  });

  it('D10: with an expired cache entry, one 429 returns the stale price at once', async () => {
    const { service, fake } = setup([ok, rateLimited, ok]);
    const target = { kind: 'id', scryfallId: LIGHTNING_BOLT_ID } as const;
    await service.lookup(target);
    clock.advance(TTL_MS + 1);
    const result = await service.lookup(target);
    expect(result).toMatchObject({ cached: true, stale: true });
    // 1 initial fetch + 1 rate-limited fetch; no retry.
    expect(fake.calls).toHaveLength(2);
  });

  // --- Behaviour D10 keeps --------------------------------------------------------------

  it('still retries timeouts (up to 2 retries) and 5xx', async () => {
    const timeouts = setup([timeoutError(), { status: 503 }, ok]);
    const card = await timeouts.client.getById(LIGHTNING_BOLT_ID);
    expect(card.scryfall_id).toBe(LIGHTNING_BOLT_ID);
    expect(timeouts.fake.calls).toHaveLength(3);
  });

  it('never retries other 4xx', async () => {
    for (const status of [400, 401, 403, 405, 409, 410, 422]) {
      const { client, fake } = setup([{ status }, ok]);
      const error = await failure(client.getById(LIGHTNING_BOLT_ID));
      expect(error.code).toBe('SCRYFALL_UNAVAILABLE');
      expect(fake.calls).toHaveLength(1);
    }
  });

  it('a second identical lookup within TTL makes no HTTP call; after TTL it refetches', async () => {
    const { service, fake } = setup([ok, ok]);
    const target = { kind: 'name', name: 'Lightning  BOLT ', setCode: null } as const;
    expect((await service.lookup(target)).cached).toBe(false);
    clock.advance(TTL_MS - 1);
    expect(
      (await service.lookup({ kind: 'name', name: 'lightning bolt', setCode: null })).cached,
    ).toBe(true);
    expect(fake.calls).toHaveLength(1);
    clock.advance(2);
    expect((await service.lookup(target)).cached).toBe(false);
    expect(fake.calls).toHaveLength(2);
  });
});
