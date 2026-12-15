import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../../src/db/connection.ts';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, migrate } from '../../../src/db/migrations.ts';

const TABLES = ['cards', 'schema_migrations', 'scryfall_cache', 'stock_movements'];

function names(db: DatabaseSync, type: string): string[] {
  return db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    )
    .all(type)
    .map((row) => String(row.name));
}

describe('migrate', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('creates every table as STRICT, with indexes and triggers', () => {
    expect(migrate(db)).toEqual({ applied: [1] });
    expect(names(db, 'table')).toEqual(TABLES);
    const strictTables = db
      .prepare(
        "SELECT name, strict FROM pragma_table_list WHERE schema = 'main' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all();
    expect(strictTables).toEqual(TABLES.map((name) => ({ name, strict: 1 })));
    expect(names(db, 'index')).toEqual([
      'idx_cards_game_set',
      'idx_cards_name',
      'idx_cards_scryfall_id',
      'idx_movements_card_created',
      'idx_scryfall_cache_expires',
    ]);
    const partialIndex = db
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'idx_cards_scryfall_id'")
      .get();
    expect(String(partialIndex?.sql)).toContain('WHERE scryfall_id IS NOT NULL');
    expect(names(db, 'trigger')).toEqual([
      'stock_movements_no_delete',
      'stock_movements_no_update',
    ]);
  });

  it('records the version and applies nothing on a second run', () => {
    migrate(db);
    expect(migrate(db)).toEqual({ applied: [] });
    const rows = db.prepare('SELECT version, name, applied_at FROM schema_migrations').all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ version: 1, name: 'initial_schema' });
    expect(String(rows[0]?.applied_at)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  it('refuses a database written by a newer server', () => {
    migrate(db);
    db.prepare("INSERT INTO schema_migrations (version, name) VALUES (999, 'future')").run();
    expect(() => migrate(db)).toThrow(
      new Error(
        'Database schema version 999 is newer than this server supports (1). Upgrade mcp-tcg-inventory.',
      ),
    );
  });

  it('keeps versions contiguous from 1', () => {
    expect(MIGRATIONS.map((migration) => migration.version)).toEqual(
      MIGRATIONS.map((_migration, index) => index + 1),
    );
    expect(LATEST_SCHEMA_VERSION).toBe(MIGRATIONS.length);
  });

  it('rolls back a failing migration without recording it', () => {
    const broken = [
      ...MIGRATIONS,
      {
        version: 2,
        name: 'broken',
        up: 'CREATE TABLE extra (x INTEGER) STRICT; SELECT * FROM missing_table;',
      },
    ];
    expect(() => migrate(db, broken)).toThrow(/no such table: missing_table/);
    const versions = db.prepare('SELECT version FROM schema_migrations').all();
    expect(versions).toEqual([{ version: 1 }]);
    expect(names(db, 'table')).not.toContain('extra');
    expect(db.isTransaction).toBe(false);
  });
});
