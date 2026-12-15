// Spike: confirms the node:sqlite behaviour the F2 data layer relies on (risk R1).
// F2 turns these checks into db/connection tests.
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const IN_MEMORY = ':memory:';

describe('node:sqlite spike', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(IN_MEMORY);
  });

  afterEach(() => {
    db.close();
  });

  it('opens an in-memory database and reports the SQLite version', () => {
    const row = db.prepare('SELECT sqlite_version() AS v').get();
    expect(typeof row?.v).toBe('string');
    expect(row?.v).not.toBe('');
  });

  it('enables foreign keys by default', () => {
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });

    db.exec(`
      CREATE TABLE parent (id INTEGER PRIMARY KEY) STRICT;
      CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES parent(id)) STRICT;
    `);
    const insertOrphan = db.prepare('INSERT INTO child (id, parent_id) VALUES (1, 999)');
    expect(() => insertOrphan.run()).toThrow(/FOREIGN KEY constraint failed/);
  });

  it('returns updated rows through UPDATE ... RETURNING and enforces CHECK', () => {
    db.exec(
      'CREATE TABLE t (id INTEGER PRIMARY KEY, qty INTEGER NOT NULL CHECK (qty >= 0)) STRICT',
    );
    db.prepare('INSERT INTO t (id, qty) VALUES (?, ?)').run(1, 5);

    const updated = db.prepare('UPDATE t SET qty = qty - 2 WHERE id = ? RETURNING qty').get(1);
    expect(updated).toEqual({ qty: 3 });

    const overdraw = db.prepare('UPDATE t SET qty = -1 WHERE id = ?');
    expect(() => overdraw.run(1)).toThrow(/CHECK constraint failed/);
  });

  // The plan expected binding undefined to throw. Observed on Node 26.15.0: it binds as NULL.
  // The cases below are kept apart because the D8 guard (src/db/statement.ts) must catch each.
  // The typings (SQLInputValue excludes undefined) and NOT NULL constraints are the only other
  // protection, so the data layer only binds through that guard.
  it('binds an undefined positional value as NULL', () => {
    const undefinedValue = undefined as unknown as SQLInputValue;
    const positional = db
      .prepare('SELECT ? AS v, typeof(?) AS t')
      .get(undefinedValue, undefinedValue);
    expect(positional).toEqual({ v: null, t: 'null' });
  });

  it('binds a missing positional value as NULL', () => {
    expect(db.prepare('SELECT ? AS a, ? AS b').get(1)).toEqual({ a: 1, b: null });
  });

  it('binds an undefined named value as NULL', () => {
    const undefinedValue = undefined as unknown as SQLInputValue;
    expect(db.prepare('SELECT :a AS v').get({ a: undefinedValue })).toEqual({ v: null });
  });

  it('binds a missing named key as NULL', () => {
    expect(db.prepare('SELECT :a AS v').get({})).toEqual({ v: null });
  });

  it('rejects undefined only through a NOT NULL constraint', () => {
    db.exec('CREATE TABLE t (qty INTEGER NOT NULL) STRICT');
    const undefinedValue = undefined as unknown as SQLInputValue;
    const insert = db.prepare('INSERT INTO t (qty) VALUES (?)');
    expect(() => insert.run(undefinedValue)).toThrow(/NOT NULL constraint failed/);
  });

  it('throws for values that cannot be bound at all', () => {
    const unbindableValue = Symbol('unbindable') as unknown as SQLInputValue;
    expect(() => db.prepare('SELECT ?').get(unbindableValue)).toThrow(
      /cannot be bound to SQLite parameter 1/,
    );
  });
});
