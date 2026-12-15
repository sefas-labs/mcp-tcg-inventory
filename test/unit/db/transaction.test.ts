import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withImmediateTransaction } from '../../../src/db/transaction.ts';

describe('withImmediateTransaction', () => {
  let db: DatabaseSync;

  const count = (): unknown => db.prepare('SELECT COUNT(*) AS n FROM t').get()?.n;
  const insert = (value: number): void => {
    db.prepare('INSERT INTO t (x) VALUES (?)').run(value);
  };

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE t (x INTEGER NOT NULL CHECK (x >= 0)) STRICT');
  });

  afterEach(() => {
    db.close();
  });

  it('commits and returns the callback result', () => {
    const result = withImmediateTransaction(db, () => {
      insert(1);
      return 'done';
    });
    expect(result).toBe('done');
    expect(count()).toBe(1);
    expect(db.isTransaction).toBe(false);
  });

  it('rolls back and rethrows the same error', () => {
    const failure = new Error('boom');
    expect(() =>
      withImmediateTransaction(db, () => {
        insert(1);
        throw failure;
      }),
    ).toThrow(failure);
    expect(count()).toBe(0);
    expect(db.isTransaction).toBe(false);
  });

  it('rolls back on a constraint error', () => {
    expect(() =>
      withImmediateTransaction(db, () => {
        insert(1);
        insert(-1);
      }),
    ).toThrow(/CHECK constraint failed/);
    expect(count()).toBe(0);
  });

  it('rejects an async callback and rolls its changes back', () => {
    expect(() =>
      withImmediateTransaction(db, () => {
        insert(1);
        return Promise.resolve();
      }),
    ).toThrow(new TypeError('Transaction callback must be synchronous'));
    expect(count()).toBe(0);
  });

  it('rejects a nested call without touching the outer transaction', () => {
    withImmediateTransaction(db, () => {
      insert(1);
      expect(() => withImmediateTransaction(db, () => insert(2))).toThrow(
        'Nested transactions are not supported',
      );
      expect(db.isTransaction).toBe(true);
    });
    expect(count()).toBe(1);
  });

  it('rejects a call while a raw transaction is open', () => {
    db.exec('BEGIN');
    expect(() => withImmediateTransaction(db, () => insert(1))).toThrow(/Nested/);
    db.exec('ROLLBACK');
  });

  it('works again after a failed transaction', () => {
    expect(() =>
      withImmediateTransaction(db, () => {
        throw new Error('first');
      }),
    ).toThrow('first');
    withImmediateTransaction(db, () => insert(5));
    expect(count()).toBe(1);
  });
});
