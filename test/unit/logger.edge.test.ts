// QA edge cases for the stderr logger.
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/logger.ts';

function capture(): { lines: string[]; write: (line: string) => void } {
  const lines: string[] = [];
  return { lines, write: (line) => lines.push(line) };
}

describe('createLogger edge cases', () => {
  it('logs only errors at the error level', () => {
    const output = capture();
    const logger = createLogger('error', output.write);
    logger.debug('d');
    logger.info('i');
    logger.warn('w');
    logger.error('e');
    expect(output.lines).toHaveLength(1);
    expect(output.lines[0]).toMatch(/ ERROR e\n$/);
  });

  it('writes exactly one call per message, ending in a newline', () => {
    const output = capture();
    const logger = createLogger('debug', output.write);
    logger.info('one', { a: 1 });
    logger.warn('two');
    expect(output.lines).toHaveLength(2);
    for (const line of output.lines) {
      expect(line.endsWith('\n')).toBe(true);
    }
  });

  it('appends an empty object when data is {}', () => {
    const output = capture();
    createLogger('info', output.write).info('msg', {});
    expect(output.lines[0]).toMatch(/ INFO msg \{\}\n$/);
  });

  it('logs an empty message', () => {
    const output = capture();
    createLogger('info', output.write).info('');
    expect(output.lines[0]).toMatch(/Z INFO \n$/);
  });

  it('writes BigInt data as a string', () => {
    const output = capture();
    createLogger('info', output.write).info('msg', { big: 10n });
    expect(output.lines[0]).toMatch(/ INFO msg \{"big":"10"\}\n$/);
  });

  it('escapes line breaks in the message so one entry stays one line', () => {
    const output = capture();
    createLogger('info', output.write).info('a\nb\r\nc\rd');
    expect(output.lines[0]).toMatch(/ INFO a\\nb\\r\\nc\\rd\n$/);
    expect(output.lines[0]?.split('\n')).toHaveLength(2);
  });

  it('keeps an error cause and the own fields of custom errors', () => {
    const output = capture();
    const root = new Error('disk full');
    const error = Object.assign(new Error('save failed', { cause: root }), {
      code: 'INTERNAL_ERROR',
      details: { id: 3 },
    });
    createLogger('info', output.write).error('failed', { error });
    const line = output.lines[0] ?? '';
    const data = JSON.parse(line.slice(line.indexOf('{'))) as {
      error: { code: string; details: unknown; cause: { message: string } };
    };
    expect(data.error.code).toBe('INTERNAL_ERROR');
    expect(data.error.details).toEqual({ id: 3 });
    expect(data.error.cause.message).toBe('disk full');
  });

  it('serializes nested errors and non-Error values', () => {
    const output = capture();
    createLogger('info', output.write).error('failed', {
      nested: { error: new RangeError('deep') },
      reason: 'plain string',
      nothing: null,
    });
    const line = output.lines[0] ?? '';
    const data = JSON.parse(line.slice(line.indexOf('{'))) as {
      nested: { error: { name: string; message: string } };
      reason: string;
      nothing: null;
    };
    expect(data.nested.error).toMatchObject({ name: 'RangeError', message: 'deep' });
    expect(data.reason).toBe('plain string');
    expect(data.nothing).toBeNull();
  });

  it('uses an ISO-8601 UTC timestamp', () => {
    const output = capture();
    createLogger('info', output.write).info('msg');
    const timestamp = (output.lines[0] ?? '').split(' ')[0] ?? '';
    expect(new Date(timestamp).toISOString()).toBe(timestamp);
  });
});
