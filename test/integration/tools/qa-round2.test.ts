// QA round 2: D10 through the MCP tool, blank notes on remove_stock, single error prefix on
// resource errors.
import { describe, expect, it } from 'vitest';
import type { StockChangeResult } from '../../../src/domain/schemas.ts';
import { insertTestCard } from '../../helpers/db.ts';
import { createFakeClock } from '../../helpers/fake-clock.ts';
import { createFakeFetch, networkError } from '../../helpers/fake-fetch.ts';
import { LIGHTNING_BOLT, LIGHTNING_BOLT_ID } from '../../helpers/scryfall-fixtures.ts';
import { callTool, callToolOk, createTestClient, resultText } from '../../helpers/server.ts';

const ok = { status: 200, body: LIGHTNING_BOLT };
const rateLimited = { status: 429, headers: { 'retry-after': '30' } };
const TTL_MS = 24 * 3_600_000;

describe('QA round 2', () => {
  describe('D10 via price_lookup', () => {
    it.each([
      [{ scryfall_id: LIGHTNING_BOLT_ID }, '/cards/'],
      [{ name: 'Lightning Bolt' }, '/cards/named'],
    ])('%j: one 429 → SCRYFALL_RATE_LIMITED, one request, no sleep', async (args, path) => {
      const clock = createFakeClock();
      const fake = createFakeFetch([rateLimited, ok, ok]);
      const t = await createTestClient({
        fetchImpl: fake.fetch,
        now: clock.now,
        sleep: clock.sleep,
      });
      try {
        const result = await callTool(t.client, 'price_lookup', args);
        expect(result.isError).toBe(true);
        expect(resultText(result)).toMatch(/^SCRYFALL_RATE_LIMITED: /);
        expect(fake.calls).toHaveLength(1);
        expect(new URL(fake.calls[0]?.url ?? '').pathname.startsWith(path)).toBe(true);
        expect(clock.sleeps).toEqual([]);
      } finally {
        await t.close();
      }
    });

    it('one 429 after TTL serves the stale price at once (stale: true)', async () => {
      const clock = createFakeClock(Date.UTC(2026, 11, 14));
      const fake = createFakeFetch([ok, rateLimited, ok]);
      const t = await createTestClient({
        fetchImpl: fake.fetch,
        now: clock.now,
        sleep: clock.sleep,
      });
      try {
        await callToolOk(t.client, 'price_lookup', { scryfall_id: LIGHTNING_BOLT_ID });
        clock.advance(TTL_MS + 1);
        const sleepsBefore = clock.sleeps.filter((ms) => ms >= 1_000).length;
        const stale = await callToolOk<{ cached: boolean; stale: boolean; fetched_at: string }>(
          t.client,
          'price_lookup',
          { scryfall_id: LIGHTNING_BOLT_ID },
        );
        expect(stale).toMatchObject({
          cached: true,
          stale: true,
          fetched_at: '2026-12-14T00:00:00.000Z',
        });
        expect(fake.calls).toHaveLength(2);
        expect(clock.sleeps.filter((ms) => ms >= 1_000).length).toBe(sleepsBefore);
      } finally {
        await t.close();
      }
    });

    it('network errors and 5xx are still retried with 1 s then 2 s backoff', async () => {
      const clock = createFakeClock();
      const fake = createFakeFetch([networkError(), { status: 502 }, ok]);
      const t = await createTestClient({
        fetchImpl: fake.fetch,
        now: clock.now,
        sleep: clock.sleep,
      });
      try {
        const result = await callToolOk<{ cached: boolean }>(t.client, 'price_lookup', {
          scryfall_id: LIGHTNING_BOLT_ID,
        });
        expect(result.cached).toBe(false);
        expect(fake.calls).toHaveLength(3);
        expect(clock.sleeps.filter((ms) => ms >= 1_000)).toEqual([1_000, 2_000]);
      } finally {
        await t.close();
      }
    });

    it('three 5xx in a row give SCRYFALL_UNAVAILABLE after exactly 3 requests', async () => {
      const fake = createFakeFetch([{ status: 500 }, { status: 503 }, { status: 504 }, ok]);
      const t = await createTestClient({ fetchImpl: fake.fetch });
      try {
        const result = await callTool(t.client, 'price_lookup', {
          scryfall_id: LIGHTNING_BOLT_ID,
        });
        expect(resultText(result)).toBe('SCRYFALL_UNAVAILABLE: Scryfall returned HTTP 504.');
        expect(fake.calls).toHaveLength(3);
      } finally {
        await t.close();
      }
    });
  });

  describe('blank notes', () => {
    it.each(['', '   ', '\t\n'])('remove_stock stores note %j as null', async (note) => {
      const t = await createTestClient();
      try {
        const cardId = insertTestCard(t.db, { quantity: 2 });
        const result = await callToolOk<StockChangeResult>(t.client, 'remove_stock', {
          card_id: cardId,
          quantity: 1,
          note,
        });
        expect(result.movement.note).toBeNull();
      } finally {
        await t.close();
      }
    });

    it('a padded note is stored trimmed', async () => {
      const t = await createTestClient();
      try {
        const cardId = insertTestCard(t.db, { quantity: 2 });
        const result = await callToolOk<StockChangeResult>(t.client, 'remove_stock', {
          card_id: cardId,
          quantity: 1,
          note: '  sold at FNM  ',
        });
        expect(result.movement.note).toBe('sold at FNM');
      } finally {
        await t.close();
      }
    });
  });

  describe('resource errors carry a single MCP prefix', () => {
    it.each([
      ['inventory://card/abc', -32602, 'MCP error -32602: Invalid card id "abc"'],
      ['inventory://card/0', -32602, 'MCP error -32602: Invalid card id "0"'],
      [
        'inventory://card/424242',
        -32002,
        'MCP error -32002: Resource not found: inventory://card/424242',
      ],
    ])('%s', async (uri, code, message) => {
      const t = await createTestClient();
      try {
        await expect(t.client.readResource({ uri })).rejects.toMatchObject({ code, message });
      } finally {
        await t.close();
      }
    });
  });
});
