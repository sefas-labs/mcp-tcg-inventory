import { describe, expect, it, vi } from 'vitest';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  AppError,
  cardNotFound,
  toolError,
  toolSuccess,
  withToolErrors,
  type ToolExtra,
} from '../../src/errors.ts';
import type { Logger } from '../../src/logger.ts';

const INTERNAL_ERROR_TEXT = 'INTERNAL_ERROR: Unexpected server error; see server logs.';
// Only the fields a handler might read; the SDK builds the real object per request.
const EXTRA = { signal: new AbortController().signal, requestId: 1 } as unknown as ToolExtra;

function createFakeLogger() {
  const logError = vi.fn<Logger['error']>();
  const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: logError };
  return { logger, logError };
}

describe('AppError', () => {
  it('keeps code, message and details', () => {
    const error = new AppError('CARD_NOT_FOUND', 'No card 7', { id: 7 });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AppError');
    expect(error.code).toBe('CARD_NOT_FOUND');
    expect(error.message).toBe('No card 7');
    expect(error.details).toEqual({ id: 7 });
  });

  it('leaves details undefined when not given', () => {
    expect(new AppError('INVALID_INPUT', 'bad').details).toBeUndefined();
  });
});

describe('toolSuccess', () => {
  it('returns pretty JSON text and the same data as structured content', () => {
    const data = { id: 1, name: 'Black Lotus', tags: ['power'] };
    const result = toolSuccess(data);
    expect(result.structuredContent).toEqual(data);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(data, null, 2) }]);
    expect(result.isError).toBeUndefined();
  });

  it('produces a result the SDK accepts', () => {
    expect(CallToolResultSchema.safeParse(toolSuccess({ items: [1, 2] })).success).toBe(true);
  });

  it('rejects arrays, which the SDK client refuses as structured content', () => {
    expect(() => toolSuccess([1, 2])).toThrow(TypeError);
    // Shows why: the same array as structuredContent fails the SDK schema.
    const rawArrayResult = { content: [], structuredContent: [1, 2] };
    expect(CallToolResultSchema.safeParse(rawArrayResult).success).toBe(false);
  });
});

describe('cardNotFound', () => {
  it('builds the shared CARD_NOT_FOUND error', () => {
    const error = cardNotFound(9);
    expect(error.code).toBe('CARD_NOT_FOUND');
    expect(error.message).toBe('Card 9 not found. Use search_cards to find valid ids.');
  });
});

describe('toolError', () => {
  it('returns an error result with a CODE-prefixed text and no structured content', () => {
    expect(toolError('INSUFFICIENT_STOCK', 'Only 2 left')).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'INSUFFICIENT_STOCK: Only 2 left' }],
    });
  });
});

describe('withToolErrors', () => {
  it('wraps a successful result', async () => {
    const handler = withToolErrors(createFakeLogger().logger, (args: { id: number }) => ({
      id: args.id,
    }));
    expect(await handler({ id: 3 }, EXTRA)).toEqual(toolSuccess({ id: 3 }));
  });

  it('supports async handlers', async () => {
    const handler = withToolErrors(createFakeLogger().logger, (args: { id: number }) =>
      Promise.resolve({ id: args.id }),
    );
    expect(await handler({ id: 4 }, EXTRA)).toEqual(toolSuccess({ id: 4 }));
  });

  it('forwards the SDK extra argument to the handler', async () => {
    const seen = vi.fn();
    const handler = withToolErrors(createFakeLogger().logger, (args: object, extra: ToolExtra) => {
      seen(args, extra);
      return {};
    });
    await handler({ id: 5 }, EXTRA);
    expect(seen).toHaveBeenCalledWith({ id: 5 }, EXTRA);
  });

  it('turns an array result into INTERNAL_ERROR instead of an invalid result', async () => {
    const { logger, logError } = createFakeLogger();
    const handler = withToolErrors(logger, () => [1, 2]);
    expect(await handler({}, EXTRA)).toEqual(
      toolError('INTERNAL_ERROR', 'Unexpected server error; see server logs.'),
    );
    expect(logError).toHaveBeenCalledTimes(1);
  });

  it('turns an AppError into a tool error without logging it', async () => {
    const { logger, logError } = createFakeLogger();
    const handler = withToolErrors(logger, () => {
      throw new AppError('CARD_NOT_FOUND', 'No card 7');
    });
    const result = await handler({}, EXTRA);
    expect(result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'CARD_NOT_FOUND: No card 7' }],
    });
    expect(result.structuredContent).toBeUndefined();
    expect(logError).not.toHaveBeenCalled();
  });

  it('hides unexpected errors behind INTERNAL_ERROR and logs them', async () => {
    const { logger, logError } = createFakeLogger();
    const unexpected = new Error('SQLITE_ERROR: no such table: cards');
    const handler = withToolErrors(logger, () => Promise.reject(unexpected));
    const result = await handler({}, EXTRA);
    expect(result).toEqual({
      isError: true,
      content: [{ type: 'text', text: INTERNAL_ERROR_TEXT }],
    });
    const text = JSON.stringify(result);
    expect(text).not.toContain('SQLITE_ERROR');
    expect(text).not.toContain('at ');
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError.mock.calls[0]?.[1]).toEqual({ error: unexpected });
  });

  it('handles thrown non-Error values', async () => {
    const { logger, logError } = createFakeLogger();
    const handler = withToolErrors(logger, () => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- exercising a non-Error throw
      throw 'plain string';
    });
    expect(await handler({}, EXTRA)).toEqual(
      toolError('INTERNAL_ERROR', 'Unexpected server error; see server logs.'),
    );
    expect(logError).toHaveBeenCalledTimes(1);
  });
});
