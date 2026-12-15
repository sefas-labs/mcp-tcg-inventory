import type { DatabaseSync } from 'node:sqlite';

function isThenable(value: unknown): boolean {
  const isObjectLike = (typeof value === 'object' && value !== null) || typeof value === 'function';
  return isObjectLike && typeof (value as { then?: unknown }).then === 'function';
}

/**
 * Runs `fn` inside BEGIN IMMEDIATE … COMMIT, rolling back on any throw. IMMEDIATE takes the
 * write lock up front, so a read-check-write sequence (stock checks) cannot interleave with
 * another writer. `fn` must be synchronous: node:sqlite is synchronous, and awaiting inside
 * the transaction would let other work run while the lock is held.
 */
export function withImmediateTransaction<T>(db: DatabaseSync, fn: () => T): T {
  // db.isTransaction also catches a transaction opened by a raw exec('BEGIN').
  if (db.isTransaction) {
    throw new Error('Nested transactions are not supported');
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    if (isThenable(result)) {
      throw new TypeError('Transaction callback must be synchronous');
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // SQLite may already have rolled back (e.g. after some constraint errors); the original
      // error is the one worth reporting.
    }
    throw error;
  }
}
