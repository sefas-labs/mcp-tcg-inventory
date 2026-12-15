import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { CardRepository } from '../../../../src/db/cards.repository.ts';
import { AppError } from '../../../../src/errors.ts';
import type { Logger } from '../../../../src/logger.ts';
import { ScryfallCache } from '../../../../src/services/scryfall/cache.ts';
import { ScryfallClient } from '../../../../src/services/scryfall/client.ts';
import {
  PriceService,
  sanitizeDetails,
  type PriceTarget,
} from '../../../../src/services/scryfall/price.service.ts';
import { RateLimiter } from '../../../../src/services/scryfall/rate-limiter.ts';
import {
  createTestDb,
  insertTestCard,
  setScryfallId,
  TEST_DEFAULT_MIN_STOCK,
} from '../../../helpers/db.ts';
import { createFakeClock, type FakeClock } from '../../../helpers/fake-clock.ts';
import { createFakeFetch, networkError, type FakeStep } from '../../../helpers/fake-fetch.ts';
import {
  LIGHTNING_BOLT,
  LIGHTNING_BOLT_ID,
  NOT_FOUND_ERROR,
} from '../../../helpers/scryfall-fixtures.ts';

const BASE_URL = 'http://scryfall.test';
const TTL_MS = 24 * 3_600_000;
const ok = { status: 200, body: LIGHTNING_BOLT };
const notFound = { status: 404, body: NOT_FOUND_ERROR };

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

describe('PriceService', () => {
  let db: DatabaseSync;
  let clock: FakeClock;
  let warn: Mock<Logger['warn']>;

  beforeEach(() => {
    db = createTestDb();
    clock = createFakeClock(Date.UTC(2026, 11, 14));
    warn = vi.fn<Logger['warn']>();
  });

  afterEach(() => {
    db.close();
  });

  function setup(script: readonly FakeStep[]) {
    const fake = createFakeFetch(script);
    const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() };
    const cards = new CardRepository(db, TEST_DEFAULT_MIN_STOCK);
    const service = new PriceService({
      client: new ScryfallClient({
        baseUrl: BASE_URL,
        timeoutMs: 10_000,
        userAgent: 'test',
        fetchImpl: fake.fetch,
        limiters: {
          default: new RateLimiter(100, clock.now, clock.sleep),
          named: new RateLimiter(500, clock.now, clock.sleep),
        },
        sleep: clock.sleep,
      }),
      cache: new ScryfallCache(db, clock.now),
      cards,
      ttlMs: TTL_MS,
      now: clock.now,
      logger,
    });
    const paths = () =>
      fake.calls.map((call) => new URL(call.url).pathname + new URL(call.url).search);
    return { service, fake, paths };
  }

  describe('by inventory card', () => {
    it('uses the scryfall_id when the card has one', async () => {
      const cardId = insertTestCard(db, {
        name: 'Lightning Bolt',
        set_code: 'm10',
        collector_number: '146',
      });
      setScryfallId(db, cardId, LIGHTNING_BOLT_ID);
      const { service, paths } = setup([ok]);
      await service.lookup({ kind: 'card', cardId });
      expect(paths()).toEqual([`/cards/${LIGHTNING_BOLT_ID}`]);
    });

    it('uses set + number, and fills in the inventory block', async () => {
      const cardId = insertTestCard(db, {
        name: 'Lightning Bolt',
        set_code: 'm10',
        collector_number: '146',
        finish: 'foil',
        quantity: 2,
        price_cents: 1299,
      });
      const { service, paths } = setup([ok]);
      const result = await service.lookup({ kind: 'card', cardId });
      expect(paths()).toEqual(['/cards/m10/146']);
      expect(result).toMatchObject({
        source: 'scryfall',
        scryfall_id: LIGHTNING_BOLT_ID,
        prices: { usd: '1.85', usd_foil: '12.50', eur: '1.34' },
        cached: false,
        stale: false,
        fetched_at: '2026-12-14T00:00:00.000Z',
        inventory: {
          card_id: cardId,
          finish: 'foil',
          quantity: 2,
          price_cents: 1299,
          market_usd_for_finish: '12.50',
        },
      });
    });

    it.each([
      ['nonfoil', '1.85'],
      ['etched', null],
    ] as const)('maps the %s finish to its market price', async (finish, expected) => {
      const cardId = insertTestCard(db, { set_code: 'm10', finish });
      const { service } = setup([ok]);
      const result = await service.lookup({ kind: 'card', cardId });
      expect(result.inventory?.market_usd_for_finish).toBe(expected);
    });

    it('falls back to the exact name in the card set after a 404', async () => {
      const cardId = insertTestCard(db, {
        name: 'Lightning Bolt',
        set_code: 'm10',
        collector_number: '999',
      });
      const { service, paths } = setup([notFound, ok]);
      const result = await service.lookup({ kind: 'card', cardId });
      expect(paths()).toEqual(['/cards/m10/999', '/cards/named?exact=Lightning+Bolt&set=m10']);
      expect(result.name).toBe('Lightning Bolt');
    });

    it('reports the name lookup when both fail', async () => {
      const cardId = insertTestCard(db, { name: 'Nope', set_code: 'm10', collector_number: '999' });
      const { service } = setup([notFound, notFound]);
      const error = await failure(service.lookup({ kind: 'card', cardId }));
      expect(error.code).toBe('SCRYFALL_NOT_FOUND');
      expect(error.message).toBe(
        `Scryfall has no card matching name "Nope" in set "m10". (Scryfall: ${String(NOT_FOUND_ERROR.details)})`,
      );
    });

    it('does not fall back on other failures', async () => {
      const cardId = insertTestCard(db, { set_code: 'm10' });
      const { service, fake } = setup([{ status: 400 }]);
      expect((await failure(service.lookup({ kind: 'card', cardId }))).code).toBe(
        'SCRYFALL_UNAVAILABLE',
      );
      expect(fake.calls).toHaveLength(1);
    });

    it('rejects non-Magic cards and unknown cards without a request', async () => {
      const pokemonId = insertTestCard(db, { game: 'pokemon' });
      const { service, fake } = setup([]);
      const unsupported = await failure(service.lookup({ kind: 'card', cardId: pokemonId }));
      expect(unsupported.message).toBe(
        `Price lookup supports Magic: The Gathering only; card ${pokemonId} is 'pokemon'.`,
      );
      expect((await failure(service.lookup({ kind: 'card', cardId: 999 }))).code).toBe(
        'CARD_NOT_FOUND',
      );
      expect(fake.calls).toHaveLength(0);
    });
  });

  describe('caching', () => {
    it('keeps a successful fetch when the cache write fails', async () => {
      const { service } = setup([ok]);
      db.exec(
        "CREATE TRIGGER no_cache BEFORE INSERT ON scryfall_cache BEGIN SELECT RAISE(ABORT, 'disk full'); END",
      );
      const result = await service.lookup({ kind: 'name', name: 'Lightning Bolt', setCode: null });
      expect(result).toMatchObject({ name: 'Lightning Bolt', cached: false });
      expect(warn).toHaveBeenCalledWith(
        'Could not write the Scryfall cache',
        expect.objectContaining({ cacheKey: expect.any(String) as unknown }),
      );
    });

    it('still reports a 404 when the negative-cache write fails', async () => {
      const { service } = setup([notFound]);
      db.exec(
        "CREATE TRIGGER no_cache BEFORE INSERT ON scryfall_cache BEGIN SELECT RAISE(ABORT, 'disk full'); END",
      );
      expect(
        (await failure(service.lookup({ kind: 'id', scryfallId: LIGHTNING_BOLT_ID }))).code,
      ).toBe('SCRYFALL_NOT_FOUND');
    });

    const byName: PriceTarget = { kind: 'name', name: 'Lightning Bolt', setCode: null };

    it('serves a second lookup within the TTL from the cache', async () => {
      const { service, fake } = setup([ok]);
      await service.lookup(byName);
      clock.advance(TTL_MS - 1);
      const second = await service.lookup({
        kind: 'name',
        name: '  lightning   bolt ',
        setCode: null,
      });
      expect(fake.calls).toHaveLength(1);
      expect(second).toMatchObject({
        cached: true,
        stale: false,
        fetched_at: '2026-12-14T00:00:00.000Z',
      });
    });

    it('fetches again after the TTL', async () => {
      const { service, fake } = setup([ok, ok]);
      await service.lookup(byName);
      clock.advance(TTL_MS);
      expect((await service.lookup(byName)).cached).toBe(false);
      expect(fake.calls).toHaveLength(2);
    });

    it('caches a 404 and repeats it without a request', async () => {
      const { service, fake } = setup([notFound]);
      const target: PriceTarget = { kind: 'id', scryfallId: LIGHTNING_BOLT_ID };
      const first = await failure(service.lookup(target));
      const second = await failure(service.lookup(target));
      expect(first.message).toBe(
        `Scryfall has no card with id ${LIGHTNING_BOLT_ID}. (Scryfall: ${String(NOT_FOUND_ERROR.details)})`,
      );
      expect(second.message).toBe(first.message);
      expect(fake.calls).toHaveLength(1);
    });

    it('serves a stale price when Scryfall is down, with a warning', async () => {
      const { service } = setup([ok, networkError(), networkError(), networkError()]);
      await service.lookup(byName);
      clock.advance(TTL_MS + 1);
      const result = await service.lookup(byName);
      expect(result).toMatchObject({
        cached: true,
        stale: true,
        fetched_at: '2026-12-14T00:00:00.000Z',
      });
      expect(warn).toHaveBeenCalledWith(
        'Scryfall unavailable; serving a stale cached price',
        expect.objectContaining({ code: 'SCRYFALL_UNAVAILABLE' }),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(BASE_URL);
    });

    it('serves a stale price at once after a 429 (D10)', async () => {
      const { service, fake } = setup([ok, { status: 429 }]);
      await service.lookup(byName);
      clock.advance(TTL_MS);
      expect((await service.lookup(byName)).stale).toBe(true);
      expect(fake.calls).toHaveLength(2);
    });

    it('fails at once without a stale entry', async () => {
      const { service, fake } = setup([{ status: 429 }]);
      expect((await failure(service.lookup(byName))).code).toBe('SCRYFALL_RATE_LIMITED');
      expect(fake.calls).toHaveLength(1);
    });

    it('treats an invalid cached payload as a miss', async () => {
      const { service, fake } = setup([ok]);
      new ScryfallCache(db, clock.now).set(
        'v2:["named","lightning bolt",null]',
        200,
        { bogus: true },
        TTL_MS,
      );
      expect((await service.lookup(byName)).cached).toBe(false);
      expect(fake.calls).toHaveLength(1);
    });

    it('describes set + number and name-only misses', async () => {
      const { service } = setup([notFound]);
      expect(
        (await failure(service.lookup({ kind: 'name', name: 'X', setCode: null }))).message,
      ).toMatch(/^Scryfall has no card matching name "X"\. \(Scryfall: /);
    });
  });
});

describe('sanitizeDetails', () => {
  it('keeps short plain text', () => {
    expect(sanitizeDetails('No card found.')).toBe('No card found.');
  });

  it('flattens control characters and line breaks into single spaces', () => {
    expect(sanitizeDetails('line one\n\n\tline\u0000two\u001b[31m')).toBe('line one line two [31m');
  });

  it('caps the length at 120 characters', () => {
    const result = sanitizeDetails('x'.repeat(500));
    expect(result).toHaveLength(120);
    expect(result?.endsWith('…')).toBe(true);
  });

  it('drops empty or missing details', () => {
    expect(sanitizeDetails(undefined)).toBeUndefined();
    expect(sanitizeDetails(' \n\u0007 ')).toBeUndefined();
  });
});
