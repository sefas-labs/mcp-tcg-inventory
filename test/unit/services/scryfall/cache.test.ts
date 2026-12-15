import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cacheKey, ScryfallCache } from '../../../../src/services/scryfall/cache.ts';
import { createTestDb } from '../../../helpers/db.ts';
import { createFakeClock, type FakeClock } from '../../../helpers/fake-clock.ts';

const HOUR_MS = 3_600_000;
const TTL_MS = 24 * HOUR_MS;

describe('cacheKey', () => {
  it('normalizes each kind of lookup', () => {
    expect(cacheKey({ kind: 'id', scryfallId: 'ABC-DEF' })).toBe('v2:["id","abc-def"]');
    expect(cacheKey({ kind: 'setnum', setCode: 'M10', collectorNumber: '146a' })).toBe(
      'v2:["setnum","m10","146a"]',
    );
    expect(cacheKey({ kind: 'named', name: '  Lightning   BOLT ', setCode: null })).toBe(
      'v2:["named","lightning bolt",null]',
    );
    expect(cacheKey({ kind: 'named', name: 'Opt', setCode: 'DOM' })).toBe(
      'v2:["named","opt","dom"]',
    );
  });

  it('never lets a name or set code collide with another key', () => {
    const keys = [
      cacheKey({ kind: 'named', name: 'Opt', setCode: null }),
      cacheKey({ kind: 'named', name: 'Opt', setCode: '*' }),
      cacheKey({ kind: 'named', name: 'Opt', setCode: 'null' }),
      cacheKey({ kind: 'named', name: 'a:b', setCode: 'c' }),
      cacheKey({ kind: 'named', name: 'a', setCode: 'b:c' }),
      cacheKey({ kind: 'setnum', setCode: 'a:b', collectorNumber: 'c' }),
      cacheKey({ kind: 'setnum', setCode: 'a', collectorNumber: 'b:c' }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('ScryfallCache', () => {
  let db: DatabaseSync;
  let clock: FakeClock;
  let cache: ScryfallCache;

  beforeEach(() => {
    db = createTestDb();
    clock = createFakeClock();
    cache = new ScryfallCache(db, clock.now);
  });

  afterEach(() => {
    db.close();
  });

  it('misses an unknown key', () => {
    expect(cache.get('v2:["id","x"]')).toBeUndefined();
  });

  it('returns a fresh hit, then flags it expired after the TTL', () => {
    const fetchedAt = clock.now();
    cache.set('k', 200, { name: 'Opt' }, TTL_MS);
    expect(cache.get('k')).toEqual({
      status: 200,
      payload: { name: 'Opt' },
      fetchedAt,
      expired: false,
    });
    clock.advance(TTL_MS - 1);
    expect(cache.get('k')?.expired).toBe(false);
    clock.advance(1);
    expect(cache.get('k')?.expired).toBe(true);
  });

  it('upserts an existing key', () => {
    cache.set('k', 200, { v: 1 }, TTL_MS);
    clock.advance(10);
    cache.set('k', 404, { details: 'gone' }, TTL_MS);
    expect(cache.get('k')).toMatchObject({ status: 404, payload: { details: 'gone' } });
    expect(db.prepare('SELECT COUNT(*) AS n FROM scryfall_cache').get()?.n).toBe(1);
  });

  it('treats an unreadable payload as undefined', () => {
    db.prepare("INSERT INTO scryfall_cache VALUES ('bad', 200, '{oops', 0, 9999999999999)").run();
    expect(cache.get('bad')?.payload).toBeUndefined();
  });

  it('purges only entries expired longer ago than the limit', () => {
    cache.set('old', 200, {}, TTL_MS);
    clock.advance(HOUR_MS);
    cache.set('newer', 200, {}, TTL_MS);
    // "old" expired 2 h ago, "newer" 1 h ago.
    clock.advance(TTL_MS + HOUR_MS);
    expect(cache.purge(2 * HOUR_MS)).toBe(0);
    clock.advance(1);
    expect(cache.purge(2 * HOUR_MS)).toBe(1);
    expect(cache.get('old')).toBeUndefined();
    expect(cache.get('newer')).toBeDefined();
  });
});
