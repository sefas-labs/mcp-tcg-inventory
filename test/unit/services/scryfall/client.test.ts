import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../../../../src/errors.ts';
import {
  MAX_RESPONSE_BYTES,
  RATE_LIMIT_COOLDOWN_MS,
  ScryfallClient,
} from '../../../../src/services/scryfall/client.ts';
import type { FetchLike } from '../../../../src/services/scryfall/types.ts';
import { RateLimiter } from '../../../../src/services/scryfall/rate-limiter.ts';
import { createFakeClock, type FakeClock } from '../../../helpers/fake-clock.ts';
import {
  createFakeFetch,
  networkError,
  timeoutError,
  type FakeStep,
} from '../../../helpers/fake-fetch.ts';
import {
  LIGHTNING_BOLT,
  LIGHTNING_BOLT_ID,
  NOT_FOUND_ERROR,
} from '../../../helpers/scryfall-fixtures.ts';

const USER_AGENT = 'mcp-tcg-inventory/0.1.0 (+https://github.com/sefas-labs/mcp-tcg-inventory)';
const BASE_URL = 'http://scryfall.test';

function setup(script: readonly FakeStep[], baseUrl = BASE_URL) {
  const clock: FakeClock = createFakeClock();
  const fake = createFakeFetch(script);
  const limiters = {
    default: new RateLimiter(100, clock.now, clock.sleep),
    named: new RateLimiter(500, clock.now, clock.sleep),
  };
  const client = new ScryfallClient({
    baseUrl,
    timeoutMs: 10_000,
    userAgent: USER_AGENT,
    fetchImpl: fake.fetch,
    limiters,
    sleep: clock.sleep,
    now: clock.now,
  });
  return { client, clock, fake };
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

const ok = { status: 200, body: LIGHTNING_BOLT };

describe('ScryfallClient', () => {
  it('fetches a card by id with the required headers and normalizes it', async () => {
    const { client, fake } = setup([ok]);
    const card = await client.getById(LIGHTNING_BOLT_ID);
    expect(card).toEqual({
      scryfall_id: LIGHTNING_BOLT_ID,
      name: 'Lightning Bolt',
      set_code: 'm10',
      set_name: 'Magic 2010',
      collector_number: '146',
      scryfall_uri: LIGHTNING_BOLT.scryfall_uri,
      prices: {
        usd: '1.85',
        usd_foil: '12.50',
        usd_etched: null,
        eur: '1.34',
        eur_foil: '5.73',
        tix: '0.24',
      },
    });
    const [call] = fake.calls;
    expect(call?.url).toBe(`${BASE_URL}/cards/${LIGHTNING_BOLT_ID}`);
    expect(call?.headers.get('user-agent')).toBe(USER_AGENT);
    expect(call?.headers.get('accept')).toBe('application/json');
    expect(call?.init).toMatchObject({ method: 'GET', redirect: 'error' });
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('builds set/number and named URLs with encoding', async () => {
    const { client, fake } = setup([ok, ok, ok]);
    await client.getBySetNumber('m10', '146★');
    await client.getByName('Æther Vial', 'dst');
    await client.getByName('Fire // Ice', null);
    expect(fake.calls.map((call) => call.url)).toEqual([
      `${BASE_URL}/cards/m10/146%E2%98%85`,
      `${BASE_URL}/cards/named?exact=%C3%86ther+Vial&set=dst`,
      `${BASE_URL}/cards/named?exact=Fire+%2F%2F+Ice`,
    ]);
  });

  it('keeps a base path and never lets input change the origin or path', async () => {
    const { client, fake } = setup([ok, ok], 'https://proxy.test/scryfall');
    await client.getBySetNumber('//evil.test', 'x?y#z');
    await client.getByName('a&set=evil', null);
    expect(fake.calls.map((call) => new URL(call.url).origin)).toEqual([
      'https://proxy.test',
      'https://proxy.test',
    ]);
    expect(fake.calls[0]?.url).toBe('https://proxy.test/scryfall/cards/%2F%2Fevil.test/x%3Fy%23z');
    expect(new URL(fake.calls[1]?.url ?? '').searchParams.get('set')).toBeNull();
  });

  it.each([
    ['..', '1'],
    ['.', '1'],
    ['m10', '..'],
    ['', '1'],
  ])('refuses the path segments %j / %j without a request', async (setCode, number) => {
    const { client, fake } = setup([]);
    const error = await failure(client.getBySetNumber(setCode, number));
    expect(error.code).toBe('INVALID_INPUT');
    expect(fake.calls).toHaveLength(0);
  });

  it('maps a 404 to SCRYFALL_NOT_FOUND with Scryfall details and no retry', async () => {
    const { client, fake } = setup([{ status: 404, body: NOT_FOUND_ERROR }]);
    const error = await failure(client.getBySetNumber('m10', '99999'));
    expect(error.code).toBe('SCRYFALL_NOT_FOUND');
    expect(error.details).toEqual({ scryfallDetails: NOT_FOUND_ERROR.details });
    expect(fake.calls).toHaveLength(1);
  });

  it('tolerates a 404 without a JSON body', async () => {
    const { client } = setup([{ status: 404, body: 'not json' }]);
    const error = await failure(client.getById(LIGHTNING_BOLT_ID));
    expect(error.code).toBe('SCRYFALL_NOT_FOUND');
    expect(error.details).toBeUndefined();
  });

  it.each([[{ status: 429 }], [{ status: 429, headers: { 'retry-after': '1' } }]])(
    'never retries a 429 (D10): %j',
    async (rateLimited) => {
      const { client, clock, fake } = setup([rateLimited, ok]);
      const error = await failure(client.getById(LIGHTNING_BOLT_ID));
      expect(error.code).toBe('SCRYFALL_RATE_LIMITED');
      expect(error.message).toBe('Scryfall rate limit reached; try again in a minute.');
      expect(fake.calls).toHaveLength(1);
      expect(clock.sleeps).toEqual([]);
    },
  );

  it('backs off 1 s then 2 s between 5xx retries', async () => {
    const { client, clock } = setup([{ status: 500 }, { status: 502 }, ok]);
    await client.getById(LIGHTNING_BOLT_ID);
    // Limiter waits are absorbed because the backoff is longer than the interval.
    expect(clock.sleeps).toEqual([1000, 2000]);
  });

  it.each([400, 403, 410, 422])('never retries HTTP %d', async (status) => {
    const { client, fake } = setup([{ status }]);
    const error = await failure(client.getById(LIGHTNING_BOLT_ID));
    expect(error.code).toBe('SCRYFALL_UNAVAILABLE');
    expect(error.message).toBe(`Scryfall returned HTTP ${status}.`);
    expect(fake.calls).toHaveLength(1);
  });

  it('retries 5xx up to twice', async () => {
    const { client, fake } = setup([{ status: 503 }, { status: 502 }, { status: 503 }]);
    const error = await failure(client.getById(LIGHTNING_BOLT_ID));
    expect(error.message).toBe('Scryfall returned HTTP 503.');
    expect(fake.calls).toHaveLength(3);
  });

  it('recovers when a retry succeeds', async () => {
    const { client } = setup([networkError(), ok]);
    await expect(client.getById(LIGHTNING_BOLT_ID)).resolves.toMatchObject({
      name: 'Lightning Bolt',
    });
  });

  it('reports timeouts with the configured limit after retries', async () => {
    const { client, fake } = setup([timeoutError(), timeoutError(), timeoutError()]);
    const error = await failure(client.getById(LIGHTNING_BOLT_ID));
    expect(error.code).toBe('SCRYFALL_UNAVAILABLE');
    expect(error.message).toBe('Scryfall did not respond within 10000 ms.');
    expect(fake.calls).toHaveLength(3);
  });

  it('reports network errors after retries', async () => {
    const { client } = setup([networkError(), networkError(), networkError()]);
    expect((await failure(client.getById(LIGHTNING_BOLT_ID))).message).toBe(
      'Scryfall network error: fetch failed',
    );
  });

  it('does not retry a request the caller cancelled with a string reason (SDK style)', async () => {
    const clock = createFakeClock();
    const calls: string[] = [];
    const controller = new AbortController();
    // Like Node's fetch: rejects with the signal's reason as is when it aborts.
    const hangingFetch: FetchLike = (url, init) => {
      calls.push(url);
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- mirrors fetch, which rejects with the raw (string) abort reason
          reject(init.signal?.reason);
        });
      });
    };
    const client = new ScryfallClient({
      baseUrl: BASE_URL,
      timeoutMs: 10_000,
      userAgent: USER_AGENT,
      fetchImpl: hangingFetch,
      limiters: {
        default: new RateLimiter(100, clock.now, clock.sleep),
        named: new RateLimiter(500, clock.now, clock.sleep),
      },
      sleep: clock.sleep,
      now: clock.now,
    });
    const lookup = client.getById(LIGHTNING_BOLT_ID, controller.signal);
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    controller.abort('Request cancelled by the client');
    const error = await failure(lookup);
    expect(error.code).toBe('SCRYFALL_UNAVAILABLE');
    expect(error.message).toBe('The request was cancelled.');
    expect(calls).toHaveLength(1);
    expect(clock.sleeps).toEqual([]);
  });

  it('does not start a request whose signal is already aborted', async () => {
    const { client, fake } = setup([ok]);
    const controller = new AbortController();
    controller.abort('gone');
    const error = await failure(client.getById(LIGHTNING_BOLT_ID, controller.signal));
    expect(error.message).toBe('The request was cancelled.');
    expect(fake.calls).toHaveLength(0);
  });

  it('stops retrying when the caller cancels during the backoff', async () => {
    const clock = createFakeClock();
    const controller = new AbortController();
    const fake = createFakeFetch([{ status: 503 }, ok]);
    const client = new ScryfallClient({
      baseUrl: BASE_URL,
      timeoutMs: 10_000,
      userAgent: USER_AGENT,
      fetchImpl: fake.fetch,
      limiters: {
        default: new RateLimiter(100, clock.now, clock.sleep),
        named: new RateLimiter(500, clock.now, clock.sleep),
      },
      sleep: (ms) => {
        controller.abort('cancelled while waiting');
        return clock.sleep(ms);
      },
      now: clock.now,
    });
    const error = await failure(client.getById(LIGHTNING_BOLT_ID, controller.signal));
    expect(error.message).toBe('The request was cancelled.');
    expect(fake.calls).toHaveLength(1);
  });

  describe('429 cooldown', () => {
    it('sends no request for 30 s after a 429, then tries again', async () => {
      const { client, clock, fake } = setup([{ status: 429 }, ok]);
      expect((await failure(client.getById(LIGHTNING_BOLT_ID))).code).toBe('SCRYFALL_RATE_LIMITED');
      clock.advance(RATE_LIMIT_COOLDOWN_MS - 1);
      // Both endpoint groups are blocked.
      expect((await failure(client.getByName('Opt', null))).code).toBe('SCRYFALL_RATE_LIMITED');
      expect((await failure(client.getById(LIGHTNING_BOLT_ID))).code).toBe('SCRYFALL_RATE_LIMITED');
      expect(fake.calls).toHaveLength(1);
      clock.advance(1);
      await expect(client.getById(LIGHTNING_BOLT_ID)).resolves.toMatchObject({
        name: 'Lightning Bolt',
      });
      expect(fake.calls).toHaveLength(2);
    });

    it('honours a longer Retry-After', async () => {
      const { client, clock, fake } = setup([
        { status: 429, headers: { 'retry-after': '90' } },
        ok,
      ]);
      await failure(client.getById(LIGHTNING_BOLT_ID));
      clock.advance(RATE_LIMIT_COOLDOWN_MS + 1);
      expect((await failure(client.getById(LIGHTNING_BOLT_ID))).code).toBe('SCRYFALL_RATE_LIMITED');
      clock.advance(60_000);
      await client.getById(LIGHTNING_BOLT_ID);
      expect(fake.calls).toHaveLength(2);
    });

    it('caps an absurd Retry-After at one hour', async () => {
      const { client, clock, fake } = setup([
        { status: 429, headers: { 'retry-after': '999999' } },
        ok,
      ]);
      await failure(client.getById(LIGHTNING_BOLT_ID));
      clock.advance(3_600_000);
      await client.getById(LIGHTNING_BOLT_ID);
      expect(fake.calls).toHaveLength(2);
    });
  });

  it('spaces retries through the limiter as well', async () => {
    const clock = createFakeClock();
    const fake = createFakeFetch([{ status: 503 }, ok]);
    const starts: number[] = [];
    const client = new ScryfallClient({
      baseUrl: BASE_URL,
      timeoutMs: 10_000,
      userAgent: USER_AGENT,
      fetchImpl: (url, init) => {
        starts.push(clock.now());
        return fake.fetch(url, init);
      },
      limiters: {
        default: new RateLimiter(100, clock.now, clock.sleep),
        named: new RateLimiter(500, clock.now, clock.sleep),
      },
      // Retries sleep for nothing, so only the limiter can space the two attempts.
      sleep: () => Promise.resolve(),
    });
    await client.getById(LIGHTNING_BOLT_ID);
    expect(starts).toHaveLength(2);
    expect((starts[1] ?? 0) - (starts[0] ?? 0)).toBeGreaterThanOrEqual(100);
  });

  it.each([
    ['malformed JSON', '{not json'],
    ['a non-card object', { object: 'list' }],
  ])('treats %s as an unexpected response', async (_label, body) => {
    const { client } = setup([{ status: 200, body }]);
    const error = await failure(client.getById(LIGHTNING_BOLT_ID));
    expect(error.message).toBe('Scryfall returned an unexpected response.');
  });

  it('refuses an oversized body, declared or streamed', async () => {
    const huge = 'x'.repeat(MAX_RESPONSE_BYTES + 1);
    const declared = setup([
      { status: 200, body: '{}', headers: { 'content-length': String(MAX_RESPONSE_BYTES + 1) } },
    ]);
    expect((await failure(declared.client.getById(LIGHTNING_BOLT_ID))).message).toMatch(
      /unexpected response/,
    );
    const streamed = setup([{ status: 200, body: huge }]);
    expect((await failure(streamed.client.getById(LIGHTNING_BOLT_ID))).message).toMatch(
      /unexpected response/,
    );
  });

  it('turns odd price values into null instead of rejecting the card', async () => {
    const prices = {
      usd: 'free',
      usd_foil: 12.5,
      usd_etched: '1e3',
      eur: '1.34',
      eur_foil: null,
      tix: '-1',
    };
    const { client } = setup([{ status: 200, body: { ...LIGHTNING_BOLT, prices } }]);
    const card = await client.getById(LIGHTNING_BOLT_ID);
    expect(card.prices).toEqual({
      usd: null,
      usd_foil: null,
      usd_etched: null,
      eur: '1.34',
      eur_foil: null,
      tix: null,
    });
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,hi',
    'http://scryfall.com/card/m10/146',
    'https://scryfall.com.evil.test/card',
    'https://evil.test/?scryfall.com',
    42,
  ])('drops the untrusted scryfall_uri %j', async (scryfallUri) => {
    const { client } = setup([
      { status: 200, body: { ...LIGHTNING_BOLT, scryfall_uri: scryfallUri } },
    ]);
    expect((await client.getById(LIGHTNING_BOLT_ID)).scryfall_uri).toBeNull();
  });

  it('accepts missing price keys as null', async () => {
    const { client } = setup([
      { status: 200, body: { ...LIGHTNING_BOLT, prices: { usd: '1.00' } } },
    ]);
    const card = await client.getById(LIGHTNING_BOLT_ID);
    expect(card.prices).toEqual({
      usd: '1.00',
      usd_foil: null,
      usd_etched: null,
      eur: null,
      eur_foil: null,
      tix: null,
    });
  });
});
