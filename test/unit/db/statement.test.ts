import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { countPlaceholders, prepare } from '../../../src/db/statement.ts';

const UNDEFINED = undefined as unknown as SQLInputValue;

describe('prepare (D8 guard)', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, label TEXT) STRICT');
  });

  afterEach(() => {
    db.close();
  });

  it('rejects undefined in get, naming the parameter', () => {
    expect(() => prepare(db, 'SELECT ? AS a, ? AS b').get(1, UNDEFINED)).toThrow(
      /^Cannot bind undefined to SQL parameter 2; use null for missing values\. SQL: SELECT/,
    );
  });

  it('rejects undefined in run and all', () => {
    const insert = prepare(db, 'INSERT INTO t (label) VALUES (?)');
    expect(() => insert.run(UNDEFINED)).toThrow(/Cannot bind undefined to SQL parameter 1/);
    expect(() => prepare(db, 'SELECT * FROM t WHERE id = ?').all(UNDEFINED)).toThrow(TypeError);
    expect(db.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 0 });
  });

  it('rejects a missing parameter, which node:sqlite would bind as NULL', () => {
    expect(() => prepare(db, 'SELECT ? AS a, ? AS b').get(1)).toThrow(
      /SQL expects 2 parameters but got 1/,
    );
    expect(() => prepare(db, 'SELECT ? AS a').get(1, 2)).toThrow(/expects 1 parameters but got 2/);
  });

  it('binds null and returns typed rows', () => {
    const insert = prepare(db, 'INSERT INTO t (label) VALUES (?) RETURNING id, label');
    expect(insert.get(null)).toEqual({ id: 1, label: null });
    const select = prepare<{ id: number; label: string | null }>(db, 'SELECT id, label FROM t');
    expect(select.all()).toEqual([{ id: 1, label: null }]);
    expect(prepare(db, 'UPDATE t SET label = ? WHERE id = ?').run('x', 1).changes).toBe(1);
  });

  it('returns undefined from get when there is no row', () => {
    expect(prepare(db, 'SELECT * FROM t WHERE id = ?').get(99)).toBeUndefined();
  });
});

describe('countPlaceholders', () => {
  it.each([
    ['SELECT 1', 0],
    ['SELECT ?, ?', 2],
    ["SELECT '?' || ?", 1],
    ['SELECT "a?b" FROM t WHERE x = ?', 1],
    ["SELECT 'it''s ?' , ?", 1],
    ["name LIKE '%' || ? || '%' ESCAPE '\\'", 1],
  ])('counts %j as %d', (sql, expected) => {
    expect(countPlaceholders(sql)).toBe(expected);
  });
});
