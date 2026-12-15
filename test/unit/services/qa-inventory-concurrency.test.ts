// QA: two connections to the same database file (e.g. the server and a second process).
// BEGIN IMMEDIATE must keep a writer out while another holds the write lock, and a refused
// change must leave quantity and movements untouched.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CardRepository } from '../../../src/db/cards.repository.ts';
import { openDatabase } from '../../../src/db/connection.ts';
import { migrate } from '../../../src/db/migrations.ts';
import { InventoryService } from '../../../src/services/inventory.service.ts';
import { countRows, insertTestCard, TEST_DEFAULT_MIN_STOCK } from '../../helpers/db.ts';

describe('QA InventoryService across two connections', () => {
  let dir: string;
  let a: DatabaseSync;
  let b: DatabaseSync;
  let cardId: number;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'qa-inv-'));
    const path = join(dir, 'inv.db');
    a = openDatabase(path);
    migrate(a);
    b = openDatabase(path);
    b.exec('PRAGMA busy_timeout = 50');
    cardId = insertTestCard(a, { name: 'Shared', quantity: 3 });
  });

  afterEach(() => {
    a.close();
    b.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('a writer blocked by another connection fails cleanly and changes nothing', () => {
    const inventoryB = new InventoryService(b, new CardRepository(b, TEST_DEFAULT_MIN_STOCK));
    a.exec('BEGIN IMMEDIATE');
    try {
      expect(() => inventoryB.removeStock({ cardId, quantity: 1, reason: 'sale' })).toThrow(
        /locked|busy/i,
      );
    } finally {
      a.exec('ROLLBACK');
    }
    expect(b.isTransaction).toBe(false);
    expect(new CardRepository(b, TEST_DEFAULT_MIN_STOCK).findById(cardId)?.quantity).toBe(3);
    expect(countRows(b, 'stock_movements')).toBe(1);
  });

  it('sees the other connection’s committed change before checking stock', () => {
    const inventoryA = new InventoryService(a, new CardRepository(a, TEST_DEFAULT_MIN_STOCK));
    const inventoryB = new InventoryService(b, new CardRepository(b, TEST_DEFAULT_MIN_STOCK));
    inventoryA.removeStock({ cardId, quantity: 2, reason: 'sale' });
    expect(() => inventoryB.removeStock({ cardId, quantity: 2, reason: 'sale' })).toThrow(
      /only 1 in stock/,
    );
    expect(inventoryB.removeStock({ cardId, quantity: 1, reason: 'sale' }).new_quantity).toBe(0);
  });
});
