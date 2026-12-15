import type { DatabaseSync } from 'node:sqlite';
import { prepare, type Statement } from '../../db/statement.ts';
import type { Clock } from './types.ts';

export type CacheStatus = 200 | 404;

export interface CacheEntry {
  status: CacheStatus;
  payload: unknown;
  fetchedAt: number;
  /** Past its TTL: only usable as a stale fallback when Scryfall is unavailable. */
  expired: boolean;
}

/** What a cache key identifies; mirrors the three Scryfall lookups. */
export type CacheTarget =
  | { kind: 'id'; scryfallId: string }
  | { kind: 'setnum'; setCode: string; collectorNumber: string }
  | { kind: 'named'; name: string; setCode: string | null };

// The version prefix lets a release change the key or stored shape without reading old rows
// as new ones. v2: parts are JSON-encoded, so no name or set code can collide with another
// key (v1 joined raw parts with ':' and used '*' for "any set").
const KEY_VERSION = 'v2';
const WHITESPACE_RUN = /\s+/g;

function keyOf(parts: readonly (string | null)[]): string {
  return `${KEY_VERSION}:${JSON.stringify(parts)}`;
}

/** Normalized so equivalent lookups share one entry (case, surrounding and repeated spaces). */
export function cacheKey(target: CacheTarget): string {
  switch (target.kind) {
    case 'id':
      return keyOf(['id', target.scryfallId.toLowerCase()]);
    case 'setnum':
      return keyOf(['setnum', target.setCode.toLowerCase(), target.collectorNumber]);
    case 'named': {
      const name = target.name.trim().replace(WHITESPACE_RUN, ' ').toLowerCase();
      return keyOf(['named', name, target.setCode?.toLowerCase() ?? null]);
    }
  }
}

interface CacheRow {
  status: number;
  payload: string;
  fetched_at: number;
  expires_at: number;
}

function parsePayload(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Scryfall responses in SQLite, keyed by lookup; expired rows are kept for stale fallback. */
export class ScryfallCache {
  private readonly now: Clock;
  private readonly getStatement: Statement<CacheRow>;
  private readonly setStatement: Statement<object>;
  private readonly purgeStatement: Statement<object>;

  constructor(db: DatabaseSync, now: Clock = Date.now) {
    this.now = now;
    this.getStatement = prepare(
      db,
      'SELECT status, payload, fetched_at, expires_at FROM scryfall_cache WHERE cache_key = ?',
    );
    this.setStatement = prepare(
      db,
      `INSERT INTO scryfall_cache (cache_key, status, payload, fetched_at, expires_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (cache_key) DO UPDATE SET
         status = excluded.status, payload = excluded.payload,
         fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`,
    );
    this.purgeStatement = prepare(db, 'DELETE FROM scryfall_cache WHERE expires_at < ?');
  }

  get(key: string): CacheEntry | undefined {
    const row = this.getStatement.get(key);
    if (row === undefined) {
      return undefined;
    }
    const isKnownStatus = row.status === 200 || row.status === 404;
    if (!isKnownStatus) {
      return undefined;
    }
    return {
      status: row.status as CacheStatus,
      payload: parsePayload(row.payload),
      fetchedAt: row.fetched_at,
      expired: row.expires_at <= this.now(),
    };
  }

  set(key: string, status: CacheStatus, payload: unknown, ttlMs: number): void {
    const fetchedAt = this.now();
    this.setStatement.run(key, status, JSON.stringify(payload), fetchedAt, fetchedAt + ttlMs);
  }

  /** Deletes entries that expired more than `olderThanMs` ago; returns how many. */
  purge(olderThanMs: number): number {
    return Number(this.purgeStatement.run(this.now() - olderThanMs).changes);
  }
}
