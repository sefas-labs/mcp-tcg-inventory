import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from '../../src/logger.ts';
import {
  closeAll,
  createShutdown,
  CRASH_FLUSH_TIMEOUT_MS,
  exitAfterFlush,
  flushOutput,
  runSeed,
  SHUTDOWN_TIMEOUT_MS,
  type Closer,
} from '../../src/main.ts';

// The mocks are returned separately so assertions never pull methods off the Logger object.
function fakeLogger() {
  const info = vi.fn<Logger['info']>();
  const error = vi.fn<Logger['error']>();
  const logger: Logger = { debug: vi.fn(), info, warn: vi.fn(), error };
  return { logger, info, error };
}

describe('closeAll', () => {
  it('closes newest first, keeps going after a failure and empties the list', async () => {
    const order: string[] = [];
    const failure = new Error('close failed');
    const closers: Closer[] = [
      { name: 'database', close: () => void order.push('database') },
      {
        name: 'server',
        close: () => {
          order.push('server');
          throw failure;
        },
      },
    ];
    const logError = vi.fn<Logger['error']>();
    const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: logError };
    await closeAll(closers, logger);
    expect(order).toEqual(['server', 'database']);
    expect(logError).toHaveBeenCalledWith('Error while closing the server', { error: failure });
    expect(closers).toEqual([]);
  });
});

describe('flushOutput', () => {
  it('resolves once stdout and stderr have flushed', async () => {
    await expect(flushOutput()).resolves.toBeUndefined();
  });
});

describe('exitAfterFlush', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('exits with the code once the output has flushed', async () => {
    const events: string[] = [];
    await exitAfterFlush(1, {
      exit: (code) => void events.push(`exit ${code}`),
      flushOutput: () => {
        events.push('flush');
        return Promise.resolve();
      },
    });
    expect(events).toEqual(['flush', 'exit 1']);
  });

  it('exits anyway when flushing never finishes (blocked pipe)', async () => {
    vi.useFakeTimers();
    const exit = vi.fn<(code: number) => void>();
    void exitAfterFlush(1, { exit, flushOutput: () => new Promise<void>(() => {}) });
    await vi.advanceTimersByTimeAsync(CRASH_FLUSH_TIMEOUT_MS - 1);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('exits anyway when flushing fails', async () => {
    const exit = vi.fn<(code: number) => void>();
    await exitAfterFlush(1, {
      exit,
      flushOutput: () => Promise.reject(new Error('EPIPE')),
    });
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });
});

describe('createShutdown', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('logs, closes newest first, flushes and then exits with 0', async () => {
    const events: string[] = [];
    const { logger, info } = fakeLogger();
    const closers: Closer[] = [
      { name: 'database', close: () => void events.push('close database') },
      { name: 'server', close: () => void events.push('close server') },
    ];
    const shutdown = createShutdown({
      logger,
      closers,
      exit: (code) => void events.push(`exit ${code}`),
      flushOutput: () => {
        events.push('flush');
        return Promise.resolve();
      },
    });
    await shutdown('SIGTERM');
    expect(info).toHaveBeenCalledWith('Shutting down (SIGTERM)');
    expect(events).toEqual(['close server', 'close database', 'flush', 'exit 0']);
  });

  it('ignores a second call', async () => {
    const exit = vi.fn<(code: number) => void>();
    const { logger, info } = fakeLogger();
    const shutdown = createShutdown({
      logger,
      closers: [],
      exit,
      flushOutput: () => Promise.resolve(),
    });
    await shutdown('SIGINT');
    await shutdown('stdin closed');
    expect(exit).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledTimes(1);
  });

  it('still exits with 0 when a closer throws', async () => {
    const exit = vi.fn<(code: number) => void>();
    const { logger, error } = fakeLogger();
    const shutdown = createShutdown({
      logger,
      closers: [
        {
          name: 'server',
          close: () => {
            throw new Error('boom');
          },
        },
      ],
      exit,
      flushOutput: () => Promise.resolve(),
    });
    await shutdown('SIGTERM');
    expect(error).toHaveBeenCalledWith('Error while closing the server', {
      error: expect.any(Error) as unknown,
    });
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('forces exit(1) when closing takes longer than the timeout', async () => {
    vi.useFakeTimers();
    const exit = vi.fn<(code: number) => void>();
    const { logger, error } = fakeLogger();
    const shutdown = createShutdown({
      logger,
      closers: [{ name: 'server', close: () => new Promise<void>(() => {}) }],
      exit,
      flushOutput: () => Promise.resolve(),
    });
    void shutdown('SIGTERM');
    await vi.advanceTimersByTimeAsync(SHUTDOWN_TIMEOUT_MS - 1);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(error).toHaveBeenCalledWith(
      `Shutdown took longer than ${SHUTDOWN_TIMEOUT_MS} ms; forcing exit`,
    );
  });

  it('honours a custom timeout and clears the timer after a clean shutdown', async () => {
    vi.useFakeTimers();
    const exit = vi.fn<(code: number) => void>();
    const shutdown = createShutdown({
      logger: fakeLogger().logger,
      closers: [],
      exit,
      flushOutput: () => Promise.resolve(),
      timeoutMs: 10,
    });
    await shutdown('SIGTERM');
    await vi.advanceTimersByTimeAsync(100);
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });
});

describe('runSeed', () => {
  const directories: string[] = [];

  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('seeds a new database file and refuses a second run', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mcp-tcg-seed-'));
    directories.push(directory);
    const env = {
      TCG_INVENTORY_DB_PATH: join(directory, 'inv.db'),
      TCG_INVENTORY_LOG_LEVEL: 'error',
    };
    const summary = runSeed(env);
    expect(summary).toMatchObject({ dbPath: env.TCG_INVENTORY_DB_PATH, cards: 50 });
    expect(summary.movements).toBeGreaterThan(0);
    expect(() => runSeed(env)).toThrow('Database already contains cards; refusing to seed.');
  });

  it('closes the database and rethrows when the schema is too new', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mcp-tcg-seed-'));
    directories.push(directory);
    const env = {
      TCG_INVENTORY_DB_PATH: join(directory, 'inv.db'),
      TCG_INVENTORY_LOG_LEVEL: 'error',
    };
    runSeed(env);
    // Simulate a database written by a future release.
    const db = new DatabaseSync(env.TCG_INVENTORY_DB_PATH);
    db.exec("INSERT INTO schema_migrations (version, name) VALUES (2, 'future')");
    db.close();
    expect(() => runSeed(env)).toThrow(/Database schema version 2 is newer/);
  });
});
