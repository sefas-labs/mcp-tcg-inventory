import type { DatabaseSync } from 'node:sqlite';
import { prepare } from './statement.ts';
import { withImmediateTransaction } from './transaction.ts';

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly up: string;
}

// Append-only: a migration that has shipped is never edited. Versions start at 1, no gaps.
// Timestamps are ISO-8601 UTC text with milliseconds.
const INITIAL_SCHEMA = `
CREATE TABLE cards (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  game             TEXT    NOT NULL CHECK (length(game) BETWEEN 1 AND 32),
  name             TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  set_code         TEXT    NOT NULL CHECK (length(set_code) BETWEEN 1 AND 16),
  set_name         TEXT,
  collector_number TEXT    NOT NULL CHECK (length(collector_number) BETWEEN 1 AND 16),
  rarity           TEXT,
  language         TEXT    NOT NULL DEFAULT 'en' CHECK (length(language) BETWEEN 2 AND 5),
  condition        TEXT    NOT NULL DEFAULT 'NM' CHECK (condition IN ('NM','LP','MP','HP','DMG')),
  finish           TEXT    NOT NULL DEFAULT 'nonfoil' CHECK (finish IN ('nonfoil','foil','etched','reverse_holo')),
  quantity         INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  min_stock        INTEGER CHECK (min_stock IS NULL OR min_stock >= 0),
  price_cents      INTEGER CHECK (price_cents IS NULL OR price_cents >= 0),
  scryfall_id      TEXT    CHECK (scryfall_id IS NULL OR game = 'mtg'),
  created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (game, set_code, collector_number, language, condition, finish)
) STRICT;
CREATE INDEX idx_cards_name        ON cards (name COLLATE NOCASE);
CREATE INDEX idx_cards_game_set    ON cards (game, set_code);
CREATE INDEX idx_cards_scryfall_id ON cards (scryfall_id) WHERE scryfall_id IS NOT NULL;

CREATE TABLE stock_movements (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id       INTEGER NOT NULL REFERENCES cards(id) ON DELETE RESTRICT,
  direction     TEXT    NOT NULL CHECK (direction IN ('in','out')),
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  reason        TEXT    NOT NULL CHECK (reason IN ('initial','purchase','trade_in','return',
                                                   'sale','trade_out','damaged','lost','adjustment')),
  note          TEXT    CHECK (note IS NULL OR length(note) <= 500),
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX idx_movements_card_created ON stock_movements (card_id, created_at DESC, id DESC);
CREATE TRIGGER stock_movements_no_update BEFORE UPDATE ON stock_movements
  BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;
CREATE TRIGGER stock_movements_no_delete BEFORE DELETE ON stock_movements
  BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;

CREATE TABLE scryfall_cache (
  cache_key  TEXT    PRIMARY KEY,
  status     INTEGER NOT NULL CHECK (status IN (200, 404)),
  payload    TEXT    NOT NULL,
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX idx_scryfall_cache_expires ON scryfall_cache (expires_at);
`;

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'initial_schema', up: INITIAL_SCHEMA },
];

export const LATEST_SCHEMA_VERSION: number = MIGRATIONS.at(-1)?.version ?? 0;

// Created by migrate() itself, so the version can be read before any migration has run.
const CREATE_MIGRATIONS_TABLE = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL,
  applied_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
`;

/**
 * Brings the schema up to date, one transaction per migration. Throws if the database was
 * written by a newer version of the server, rather than risk corrupting it.
 * `migrations` is a parameter only so tests can run a failing list.
 */
export function migrate(
  db: DatabaseSync,
  migrations: readonly Migration[] = MIGRATIONS,
): { applied: number[] } {
  db.exec(CREATE_MIGRATIONS_TABLE);
  const latestKnown = migrations.at(-1)?.version ?? 0;
  const readCurrentVersion = prepare<{ version: number | null }>(
    db,
    'SELECT MAX(version) AS version FROM schema_migrations',
  );
  const currentVersion = (): number => readCurrentVersion.get()?.version ?? 0;
  const versionAtStart = currentVersion();
  failIfNewer(versionAtStart, latestKnown);

  const insertVersion = prepare(db, 'INSERT INTO schema_migrations (version, name) VALUES (?, ?)');
  const applied: number[] = [];
  // Only pending migrations take the write lock, so a normal start never waits on one.
  for (const migration of migrations.filter((candidate) => candidate.version > versionAtStart)) {
    const wasApplied = withImmediateTransaction(db, () => {
      // Read again under the write lock: another process starting on the same new file may
      // have applied this migration while we waited for the lock.
      if (migration.version <= currentVersion()) {
        return false;
      }
      db.exec(migration.up);
      insertVersion.run(migration.version, migration.name);
      return true;
    });
    if (wasApplied) {
      applied.push(migration.version);
    }
  }
  return { applied };
}

function failIfNewer(current: number, latestKnown: number): void {
  if (current > latestKnown) {
    throw new Error(
      `Database schema version ${current} is newer than this server supports (${latestKnown}). Upgrade mcp-tcg-inventory.`,
    );
  }
}
