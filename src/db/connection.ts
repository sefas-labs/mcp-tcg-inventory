import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { IN_MEMORY_DB } from '../config/paths.ts';

// The inventory is private shop data: only the current user may read the folder and the file.
// SQLite gives the -wal and -shm files the same permissions as the database file.
const DB_DIRECTORY_MODE = 0o700;
const DB_FILE_MODE = 0o600;
// node:sqlite is synchronous: while SQLite waits for another process's write lock, the whole
// server (every request, stdio included) is blocked. Our transactions are a few statements
// and take milliseconds, so 2 s is ample; past it the tool returns DATABASE_BUSY instead.
export const BUSY_TIMEOUT_MS = 2_000;

// 'a' creates the file when missing (with DB_FILE_MODE) and never truncates an existing one.
const CREATE_IF_MISSING_FLAG = 'a';

function createPrivateFile(path: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: DB_DIRECTORY_MODE });
  closeSync(openSync(path, CREATE_IF_MISSING_FLAG, DB_FILE_MODE));
}

/**
 * Opens (creating if needed) the inventory database at an absolute path from loadConfig, or
 * ':memory:'. Anything else is refused: node:sqlite reads "file:" strings as SQLite URIs,
 * whose query parameters can change how the database is opened.
 */
export function openDatabase(path: string): DatabaseSync {
  const isInMemory = path === IN_MEMORY_DB;
  if (!isInMemory && !isAbsolute(path)) {
    throw new TypeError(`Database path must be absolute or ${IN_MEMORY_DB} (got ${path})`);
  }
  if (!isInMemory) {
    createPrivateFile(path);
  }
  const db = new DatabaseSync(path);
  try {
    // First, so the pragmas below also wait for a lock instead of failing at once: switching
    // a new file to WAL needs one, and two servers may start on the same file together.
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    // WAL lets readers work while a stock change is being written; it needs a real file.
    if (!isInMemory) {
      db.exec('PRAGMA journal_mode = WAL');
    }
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA synchronous = NORMAL;
    `);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
