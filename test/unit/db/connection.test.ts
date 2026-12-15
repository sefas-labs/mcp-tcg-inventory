import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../../src/db/connection.ts';

const PERMISSION_BITS = 0o777;
const isWindows = process.platform === 'win32';

/** The single value a PRAGMA returns (its column name does not always match the pragma). */
function pragma(db: DatabaseSync, name: string): unknown {
  const row = db.prepare(`PRAGMA ${name}`).get() ?? {};
  return Object.values(row)[0];
}

describe('openDatabase', () => {
  let workDirectory: string;
  const openDatabases: DatabaseSync[] = [];

  beforeEach(() => {
    workDirectory = mkdtempSync(join(tmpdir(), 'mcp-tcg-connection-'));
  });

  afterEach(() => {
    for (const db of openDatabases.splice(0)) {
      if (db.isOpen) {
        db.close();
      }
    }
    rmSync(workDirectory, { recursive: true, force: true, maxRetries: 5 });
  });

  function open(path: string): DatabaseSync {
    const db = openDatabase(path);
    openDatabases.push(db);
    return db;
  }

  it('creates missing parent directories and the file, and sets the pragmas', () => {
    const path = join(workDirectory, 'a', 'b', 'inventory.db');
    const db = open(path);
    expect(existsSync(path)).toBe(true);
    expect(pragma(db, 'foreign_keys')).toBe(1);
    expect(pragma(db, 'journal_mode')).toBe('wal');
    expect(pragma(db, 'busy_timeout')).toBe(2000);
    // NORMAL = 1
    expect(pragma(db, 'synchronous')).toBe(1);
  });

  it.skipIf(isWindows)('creates the directory as 0700 and the file as 0600', () => {
    const directory = join(workDirectory, 'private');
    const path = join(directory, 'inventory.db');
    const db = open(path);
    db.exec('CREATE TABLE t (x INTEGER) STRICT; INSERT INTO t VALUES (1);');
    expect(statSync(directory).mode & PERMISSION_BITS).toBe(0o700);
    expect(statSync(path).mode & PERMISSION_BITS).toBe(0o600);
    expect(statSync(`${path}-wal`).mode & PERMISSION_BITS).toBe(0o600);
  });

  it('keeps the data of an existing database', () => {
    const path = join(workDirectory, 'inventory.db');
    const first = open(path);
    first.exec('CREATE TABLE t (x INTEGER) STRICT; INSERT INTO t VALUES (42);');
    first.close();
    const second = open(path);
    expect(second.prepare('SELECT x FROM t').get()).toEqual({ x: 42 });
  });

  it('opens :memory: without touching the disk', () => {
    const db = open(':memory:');
    expect(pragma(db, 'foreign_keys')).toBe(1);
    expect(pragma(db, 'journal_mode')).toBe('memory');
    expect(existsSync(':memory:')).toBe(false);
  });

  it.each(['inventory.db', 'file:inventory.db?mode=memory', 'file::memory:'])(
    'refuses the non-absolute path %j',
    (path) => {
      expect(() => openDatabase(path)).toThrow(/Database path must be absolute or :memory:/);
    },
  );
});
