// QA: the production wiring in buildContext (limiters, headers, cache) seen through the MCP
// tool, with an injected clock and a fake fetch. No real network.
import { describe, expect, it } from 'vitest';
import type { FetchLike } from '../../../src/services/scryfall/types.ts';
import { VERSION } from '../../../src/version.ts';
import { createFakeClock } from '../../helpers/fake-clock.ts';
import { createFakeFetch, type FakeStep } from '../../helpers/fake-fetch.ts';
import { LIGHTNING_BOLT, LIGHTNING_BOLT_ID } from '../../helpers/scryfall-fixtures.ts';
import { callTool, callToolOk, createTestClient, resultText } from '../../helpers/server.ts';

const ok = { status: 200, body: LIGHTNING_BOLT };

function timedFetch(script: readonly FakeStep[], now: () => number) {
  const fake = createFakeFetch(script);
  const startedAt: number[] = [];
  const fetchImpl: FetchLike = (url, init) => {
    startedAt.push(now());
    return fake.fetch(url, init);
  };
  return { fake, fetchImpl, startedAt };
}

function gaps(times: number[]): number[] {
  return times.slice(1).map((time, index) => time - (times[index] ?? 0));
}

describe('QA price_lookup wiring', () => {
  it('spaces concurrent /cards/named requests by >= 500 ms', async () => {
    const clock = createFakeClock();
    const { fetchImpl, startedAt, fake } = timedFetch([ok, ok, ok], clock.now);
    const t = await createTestClient({ fetchImpl, now: clock.now, sleep: clock.sleep });
    try {
      // Three different names so the cache cannot answer.
      await Promise.all(
        ['Lightning Bolt', 'Lightning Bolt ', 'Shock'].map((name, i) =>
          callTool(t.client, 'price_lookup', { name, set_code: `s${i}` }),
        ),
      );
      expect(fake.calls).toHaveLength(3);
      for (const call of fake.calls) {
        expect(new URL(call.url).pathname).toBe('/cards/named');
      }
      for (const gap of gaps(startedAt)) {
        expect(gap).toBeGreaterThanOrEqual(500);
      }
    } finally {
      await t.close();
    }
  });

  it('spaces concurrent /cards/{id} requests by >= 100 ms and sends the required headers', async () => {
    const clock = createFakeClock();
    const ids = [
      LIGHTNING_BOLT_ID,
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ];
    const { fetchImpl, startedAt, fake } = timedFetch([ok, ok, ok], clock.now);
    const t = await createTestClient({ fetchImpl, now: clock.now, sleep: clock.sleep });
    try {
      await Promise.all(ids.map((id) => callTool(t.client, 'price_lookup', { scryfall_id: id })));
      expect(fake.calls).toHaveLength(3);
      for (const gap of gaps(startedAt)) {
        expect(gap).toBeGreaterThanOrEqual(100);
      }
      for (const call of fake.calls) {
        expect(call.headers.get('user-agent')).toBe(
          `mcp-tcg-inventory/${VERSION} (+https://github.com/sefas-labs/mcp-tcg-inventory)`,
        );
        expect(call.headers.get('accept')).toBe('application/json');
        expect(call.init.redirect).toBe('error');
      }
    } finally {
      await t.close();
    }
  });

  it('serves the second identical lookup from cache with no HTTP call', async () => {
    const clock = createFakeClock(Date.UTC(2026, 11, 14));
    const fake = createFakeFetch([ok]);
    const t = await createTestClient({ fetchImpl: fake.fetch, now: clock.now, sleep: clock.sleep });
    try {
      const first = await callToolOk<{ cached: boolean; fetched_at: string }>(
        t.client,
        'price_lookup',
        { scryfall_id: LIGHTNING_BOLT_ID },
      );
      clock.advance(60_000);
      const second = await callToolOk<{ cached: boolean; fetched_at: string; stale: boolean }>(
        t.client,
        'price_lookup',
        { scryfall_id: LIGHTNING_BOLT_ID.toUpperCase() },
      );
      expect(first.cached).toBe(false);
      expect(second).toMatchObject({ cached: true, stale: false, fetched_at: first.fetched_at });
      expect(fake.calls).toHaveLength(1);
    } finally {
      await t.close();
    }
  });

  it('negative-caches a 404 (second lookup makes no HTTP call)', async () => {
    const fake = createFakeFetch([{ status: 404, body: { object: 'error', status: 404 } }]);
    const t = await createTestClient({ fetchImpl: fake.fetch });
    try {
      const a = await callTool(t.client, 'price_lookup', { name: 'No Such Card' });
      const b = await callTool(t.client, 'price_lookup', { name: 'no such card' });
      expect(resultText(a)).toMatch(/^SCRYFALL_NOT_FOUND: /);
      expect(resultText(b)).toBe(resultText(a).replace('No Such Card', 'no such card'));
      expect(fake.calls).toHaveLength(1);
    } finally {
      await t.close();
    }
  });
});
