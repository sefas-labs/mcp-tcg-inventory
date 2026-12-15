import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type {
  CallToolResult,
  ServerNotification,
  ServerRequest,
} from '@modelcontextprotocol/sdk/types.js';
import type { Logger } from './logger.ts';

// Tool failures come back as isError results whose text starts with "CODE: ", so an MCP
// client (and the model) can branch on the code. Handlers never throw.
export type ErrorCode =
  | 'INVALID_INPUT'
  | 'CARD_NOT_FOUND'
  | 'INSUFFICIENT_STOCK'
  | 'UNSUPPORTED_GAME'
  | 'SCRYFALL_NOT_FOUND'
  | 'SCRYFALL_RATE_LIMITED'
  | 'SCRYFALL_UNAVAILABLE'
  | 'DATABASE_BUSY'
  | 'INTERNAL_ERROR';

/** The second argument the SDK passes to every tool callback (abort signal, session, …). */
export type ToolExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

const INTERNAL_ERROR_MESSAGE = 'Unexpected server error; see server logs.';
const DATABASE_BUSY_MESSAGE =
  'The inventory database is busy (another process is writing to it); try again in a moment.';
// node:sqlite errors carry SQLite's primary result code in `errcode`.
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_PRIMARY_CODE_MASK = 0xff;

/** True for SQLite "database is locked/busy" errors: temporary, worth retrying later. */
export function isDatabaseBusy(error: unknown): boolean {
  const isSqliteError =
    error instanceof Error && (error as { code?: unknown }).code === 'ERR_SQLITE_ERROR';
  const errcode = isSqliteError ? (error as { errcode?: unknown }).errcode : undefined;
  if (typeof errcode !== 'number') {
    return false;
  }
  // Extended codes (e.g. SQLITE_BUSY_SNAPSHOT = 517) keep the primary code in the low byte.
  const primaryCode = errcode & SQLITE_PRIMARY_CODE_MASK;
  return primaryCode === SQLITE_BUSY || primaryCode === SQLITE_LOCKED;
}

export class AppError extends Error {
  override readonly name = 'AppError';
  // Explicit fields instead of parameter properties: erasableSyntaxOnly forbids the latter.
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

/** One message for a missing card, shared by the tools, the resource and the services. */
export function cardNotFound(id: number): AppError {
  return new AppError(
    'CARD_NOT_FOUND',
    `Card ${id} not found. Use search_cards to find valid ids.`,
  );
}

/**
 * Wraps a handler result. MCP requires structuredContent to be a JSON object (a record), and
 * the SDK client rejects an array there, so arrays are refused here instead of on the client.
 */
export function toolSuccess<T extends object>(data: T): CallToolResult {
  if (Array.isArray(data)) {
    throw new TypeError('Tool results must be objects; wrap arrays in a field such as { items }.');
  }
  // T is `object` rather than Record<string, unknown> so interfaces (which have no index
  // signature) are accepted; any non-array object is a valid JSON object for structuredContent.
  const structuredContent = data as Record<string, unknown>;
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    structuredContent,
  };
}

// No structuredContent on errors: the SDK skips output-schema validation only for isError results.
export function toolError(code: ErrorCode, message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: `${code}: ${message}` }] };
}

/**
 * Adapts a handler to the SDK tool callback: forwards the SDK `extra` argument (its abort
 * signal is needed by network calls) and turns any throw into an isError result.
 */
export function withToolErrors<A>(
  log: Logger,
  fn: (args: A, extra: ToolExtra) => object | Promise<object>,
): (args: A, extra: ToolExtra) => Promise<CallToolResult> {
  return async (args: A, extra: ToolExtra) => {
    try {
      return toolSuccess(await fn(args, extra));
    } catch (error) {
      if (error instanceof AppError) {
        return toolError(error.code, error.message);
      }
      if (isDatabaseBusy(error)) {
        log.warn('Database busy; tool call refused', { error });
        return toolError('DATABASE_BUSY', DATABASE_BUSY_MESSAGE);
      }
      // Details (stack, SQL) go to the server log only, never to the client.
      log.error('Unexpected error in tool handler', { error });
      return toolError('INTERNAL_ERROR', INTERNAL_ERROR_MESSAGE);
    }
  };
}
