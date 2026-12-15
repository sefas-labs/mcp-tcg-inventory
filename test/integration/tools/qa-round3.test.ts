// QA round 3: review fixes seen through the MCP tool (in-memory transport, fake fetch/clock).
import { describe, expect, it } from 'vitest';
import type { FetchLike } from '../../../src/services/scryfall/types.ts';
import { createFakeClock } from '../../helpers/fake-clock.ts';
import { createFakeFetch } from '../../helpers/fake-fetch.ts';
import { LIGHTNING_BOLT, LIGHTNING_BOLT_ID } from '../../helpers/scryfall-fixtures.ts';
import { callTool, callToolOk, createTestClient, resultText } from '../../helpers/server.ts';

const ok = { status: 200, body: LIGHTNING_BOLT };
const TTL_MS = 24 * 3_600_000;
const VALIDATION_ERROR = /^MCP error -32602: Input validation error/;

describe('QA round 3', () => {
  describe('429 cooldown via price_lookup', () => {
    it('blocks both endpoint groups for 30 s, serves stale meanwhile, then fetches again', async () => {
      const clock = createFakeClock(Date.UTC(2026, 11, 14));
      const fake = createFakeFetch([ok, { status: 429 }, ok]);
      const t = await createTestClient({
        fetchImpl: fake.fetch,
        now: clock.now,
        sleep: clock.sleep,
      });
      try {
        await callToolOk(t.client, 'price_lookup', { scryfall_id: LIGHTNING_BOLT_ID });
        clock.advance(TTL_MS + 1);
        // The 429 itself: stale served.
        const first = await callToolOk<{ stale: boolean }>(t.client, 'price_lookup', {
          scryfall_id: LIGHTNING_BOLT_ID,
        });
        expect(first.stale).toBe(true);
        expect(fake.calls).toHaveLength(2);

        // During the cooldown: stale again, and the named endpoint is blocked too — no fetch.
        clock.advance(10_000);
        const second = await callToolOk<{ stale: boolean }>(t.client, 'price_lookup', {
          scryfall_id: LIGHTNING_BOLT_ID,
        });
        expect(second.stale).toBe(true);
        const named = await callTool(t.client, 'price_lookup', { name: 'Shock', set_code: 'm10' });
        expect(resultText(named)).toMatch(/^SCRYFALL_RATE_LIMITED: /);
        expect(fake.calls).toHaveLength(2);

        // After 30 s the client asks Scryfall again.
        clock.advance(20_001);
        const fresh = await callToolOk<{ stale: boolean; cached: boolean }>(
          t.client,
          'price_lookup',
          { scryfall_id: LIGHTNING_BOLT_ID },
        );
        expect(fresh).toMatchObject({ stale: false, cached: false });
        expect(fake.calls).toHaveLength(3);
      } finally {
        await t.close();
      }
    });
  });

  describe('cancellation', () => {
    it('a client cancel aborts the in-flight fetch and is not retried', async () => {
      const signals: AbortSignal[] = [];
      let calls = 0;
      const hanging: FetchLike = (_url, init) => {
        calls += 1;
        const signal = init.signal as AbortSignal;
        signals.push(signal);
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(
              signal.reason instanceof Error ? signal.reason : new DOMException('x', 'AbortError'),
            );
          });
        });
      };
      const t = await createTestClient({ fetchImpl: hanging });
      try {
        const controller = new AbortController();
        const pending = t.client
          .callTool({ name: 'price_lookup', arguments: { name: 'Lightning Bolt' } }, undefined, {
            signal: controller.signal,
          })
          .then(
            () => 'resolved',
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
          );
        await new Promise((resolve) => setTimeout(resolve, 20));
        controller.abort('qa cancel');
        expect(await pending).toMatch(/qa cancel/);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(signals[0]?.aborted).toBe(true);
        expect(calls).toBe(1);
        // The server is still usable afterwards.
        const search = await callTool(t.client, 'search_cards', {});
        expect(search.isError).not.toBe(true);
      } finally {
        await t.close();
      }
    });
  });

  describe('set_code validation on price_lookup', () => {
    it.each(['m', 'abcdefghi', 'm1/0', '../x', 'm 10', 'm-10', 'm10?x', 'ñ10', ''])(
      'rejects %j with a validation error and no fetch',
      async (setCode) => {
        const fake = createFakeFetch([]);
        const t = await createTestClient({ fetchImpl: fake.fetch });
        try {
          const result = await callTool(t.client, 'price_lookup', {
            name: 'Lightning Bolt',
            set_code: setCode,
          });
          expect(result.isError).toBe(true);
          expect(resultText(result)).toMatch(VALIDATION_ERROR);
          expect(fake.calls).toHaveLength(0);
        } finally {
          await t.close();
        }
      },
    );

    it.each(['m10', 'M10', 'pm10', '10e', 'abcdefgh'])(
      'accepts %j and sends it as set=',
      async (setCode) => {
        const fake = createFakeFetch([ok]);
        const t = await createTestClient({ fetchImpl: fake.fetch });
        try {
          await callToolOk(t.client, 'price_lookup', { name: 'Lightning Bolt', set_code: setCode });
          expect(new URL(fake.calls[0]?.url ?? '').searchParams.get('set')).toBe(setCode);
        } finally {
          await t.close();
        }
      },
    );
  });

  describe('cache key separation (v2 keys)', () => {
    it('names containing ":" and "*" never share an entry with other lookups', async () => {
      const notFound = { status: 404, body: { object: 'error', status: 404 } };
      const fake = createFakeFetch([notFound, ok, ok]);
      const t = await createTestClient({ fetchImpl: fake.fetch });
      try {
        await callTool(t.client, 'price_lookup', { name: 'Bolt:*' });
        await callToolOk(t.client, 'price_lookup', { name: 'Bolt' });
        await callToolOk(t.client, 'price_lookup', { name: 'Bolt', set_code: 'm10' });
        expect(fake.calls).toHaveLength(3);
      } finally {
        await t.close();
      }
    });
  });

  describe('annotations', () => {
    it('marks remove_stock destructive and price_lookup open-world', async () => {
      const t = await createTestClient();
      try {
        const { tools } = await t.client.listTools();
        const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool.annotations]));
        expect(byName.remove_stock).toEqual({
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        });
        expect(byName.price_lookup).toMatchObject({ readOnlyHint: true, openWorldHint: true });
      } finally {
        await t.close();
      }
    });
  });
});
