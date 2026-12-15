import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { loadConfig } from './config/env.ts';
import { buildContext, type AppContext } from './context.ts';
import { CardRepository } from './db/cards.repository.ts';
import { openDatabase } from './db/connection.ts';
import { migrate } from './db/migrations.ts';
import { seedDatabase } from './db/seed.ts';
import { createLogger, type Logger } from './logger.ts';
import { createServer } from './server.ts';
import { InventoryService } from './services/inventory.service.ts';

const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM'] as const;
export const LISTENING_MESSAGE = 'MCP server listening';
// Expired cache rows are kept a while as a stale fallback for when Scryfall is down.
const CACHE_PURGE_AFTER_EXPIRY_MS = 7 * 24 * 3_600_000;

/** Something to release on shutdown; closed in reverse order of registration. */
export interface Closer {
  name: string;
  close(): void | Promise<void>;
}

/** Closes and empties the list, newest first (the server before the database it uses). */
export async function closeAll(closers: Closer[], logger: Logger): Promise<void> {
  for (const closer of closers.splice(0).reverse()) {
    try {
      await closer.close();
    } catch (error) {
      logger.error(`Error while closing the ${closer.name}`, { error });
    }
  }
}

/** How long a shutdown may take before the process is forced to exit with code 1. */
export const SHUTDOWN_TIMEOUT_MS = 5_000;
const FORCED_EXIT_CODE = 1;

function flushStream(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    stream.write('', () => {
      resolve();
    });
  });
}

/**
 * Waits until stdout and stderr have written everything queued so far. Writes to a pipe are
 * asynchronous on macOS; exiting before they flush can cut off the last MCP response or the
 * last log line. An empty write's callback runs once everything queued before it is out.
 */
export async function flushOutput(): Promise<void> {
  await Promise.all([flushStream(process.stdout), flushStream(process.stderr)]);
}

/** How long a crash exit waits for stdout/stderr to flush before exiting anyway. */
export const CRASH_FLUSH_TIMEOUT_MS = 1_000;

export interface ExitAfterFlushOptions {
  /** Injectable for tests; defaults to process.exit. */
  exit?: (code: number) => void;
  /** Injectable for tests; defaults to flushOutput. */
  flushOutput?: () => Promise<void>;
  /** Injectable for tests; defaults to CRASH_FLUSH_TIMEOUT_MS. */
  timeoutMs?: number;
}

/**
 * Flushes stdout/stderr, then exits with `code`. A blocked pipe (a client that stopped reading)
 * would keep the flush pending forever, so the wait is capped at `timeoutMs`; the timer is
 * unref'd so it never keeps the process alive by itself.
 */
export async function exitAfterFlush(
  code: number,
  options: ExitAfterFlushOptions = {},
): Promise<void> {
  const {
    exit = (exitCode: number) => process.exit(exitCode),
    flushOutput: flush = flushOutput,
    timeoutMs = CRASH_FLUSH_TIMEOUT_MS,
  } = options;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
    timer.unref();
  });
  // A flush failure must not stop the exit either.
  await Promise.race([flush().catch(() => undefined), timeout]);
  clearTimeout(timer);
  exit(code);
}

export interface ShutdownOptions {
  logger: Logger;
  closers: Closer[];
  /** Injectable for tests; defaults to process.exit. */
  exit?: (code: number) => void;
  /** Injectable for tests; defaults to flushOutput. */
  flushOutput?: () => Promise<void>;
  /** Injectable for tests; defaults to SHUTDOWN_TIMEOUT_MS. */
  timeoutMs?: number;
}

/**
 * Returns an idempotent shutdown(reason): logs the reason, closes every closer (newest first),
 * flushes stdout/stderr and exits with 0. A closer that hangs must not keep the process alive
 * forever, so a timer forces exit(1) after `timeoutMs`; it is unref'd so it never by itself
 * keeps the process running.
 */
export function createShutdown(options: ShutdownOptions): (reason: string) => Promise<void> {
  const {
    logger,
    closers,
    exit = (code: number) => process.exit(code),
    flushOutput: flush = flushOutput,
    timeoutMs = SHUTDOWN_TIMEOUT_MS,
  } = options;
  let isShuttingDown = false;

  return async (reason: string): Promise<void> => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;
    logger.info(`Shutting down (${reason})`);
    const forcedExitTimer = setTimeout(() => {
      logger.error(`Shutdown took longer than ${timeoutMs} ms; forcing exit`);
      exit(FORCED_EXIT_CODE);
    }, timeoutMs);
    forcedExitTimer.unref();
    await closeAll(closers, logger);
    await flush();
    clearTimeout(forcedExitTimer);
    exit(0);
  };
}

/**
 * Installed before anything is opened, so a signal during startup still closes whatever is
 * in `closers` at that moment (QA B2).
 */
function installShutdownHandlers(logger: Logger, closers: Closer[]): void {
  const shutdown = createShutdown({ logger, closers });

  for (const signal of SHUTDOWN_SIGNALS) {
    process.once(signal, () => void shutdown(signal));
  }
  // StdioServerTransport does not listen for 'end'. Today the process would still exit on its
  // own, but any later open handle (e.g. HTTP keep-alive sockets) would keep it running.
  process.stdin.once('end', () => void shutdown('stdin closed'));
}

export interface StartedServer {
  server: McpServer;
  /** Closes everything in the closers list, the server included. */
  close(): Promise<void>;
}

/**
 * Creates the MCP server for `ctx` and connects it to `transport`. The server is added to
 * `closers` before connecting, so a shutdown during connect closes it too.
 */
export async function start(
  ctx: AppContext,
  transport: Transport,
  closers: Closer[] = [],
): Promise<StartedServer> {
  const server = createServer(ctx);
  closers.push({ name: 'server', close: () => server.close() });
  await server.connect(transport);
  ctx.logger.debug(LISTENING_MESSAGE);
  return { server, close: () => closeAll(closers, ctx.logger) };
}

/** Opens the database and brings its schema up to date; closes it again if that fails. */
function openMigratedDatabase(dbPath: string, logger: Logger): ReturnType<typeof openDatabase> {
  const db = openDatabase(dbPath);
  try {
    const { applied } = migrate(db);
    if (applied.length > 0) {
      logger.info(`Applied database migrations: ${applied.join(', ')}`);
    }
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/** Starts the MCP server on stdio. Throws ConfigError on invalid configuration. */
export async function run(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const config = loadConfig(env);
  const logger = createLogger(config.logLevel);
  const closers: Closer[] = [];
  installShutdownHandlers(logger, closers);

  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled promise rejection', { error: reason });
    // Flush first so the log line above is not lost, but never wait more than about a second.
    void exitAfterFlush(1);
  });

  logger.info(`Using database at ${config.dbPath}`);
  const db = openMigratedDatabase(config.dbPath, logger);
  closers.push({ name: 'database', close: () => db.close() });

  try {
    const ctx = buildContext({ config, logger, db });
    const purged = ctx.scryfallCache.purge(CACHE_PURGE_AFTER_EXPIRY_MS);
    logger.debug(`Purged ${purged} old Scryfall cache entries`);
    await start(ctx, new StdioServerTransport(), closers);
  } catch (error) {
    // Close what was opened (database, half-started server) before index.ts reports the error.
    logger.debug(`Startup failed; closing: ${closers.map((closer) => closer.name).join(', ')}`);
    await closeAll(closers, logger);
    throw error;
  }
}

export interface SeedSummary {
  dbPath: string;
  cards: number;
  movements: number;
}

/** The `seed` command: loads the sample cards into an empty database. */
export function runSeed(env: NodeJS.ProcessEnv = process.env): SeedSummary {
  const config = loadConfig(env);
  const logger = createLogger(config.logLevel);
  const db = openMigratedDatabase(config.dbPath, logger);
  try {
    const cards = new CardRepository(db, config.defaultMinStock);
    const inventory = new InventoryService(db, cards);
    return { dbPath: config.dbPath, ...seedDatabase(db, cards, inventory) };
  } finally {
    db.close();
  }
}
