import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, LOG_LEVELS } from '../../src/logger.ts';

const LINE_PATTERN = /^\d{4}-\d\d-\d\dT.*Z INFO msg( \{.*\})?\n$/;

function captureLines(): { lines: string[]; write: (line: string) => void } {
  const lines: string[] = [];
  return { lines, write: (line) => lines.push(line) };
}

describe('createLogger', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists the levels from most to least verbose', () => {
    expect(LOG_LEVELS).toEqual(['debug', 'info', 'warn', 'error']);
  });

  it('drops messages below the configured level', () => {
    const output = captureLines();
    const logger = createLogger('warn', output.write);
    logger.debug('d');
    logger.info('i');
    logger.warn('w');
    logger.error('e');
    expect(output.lines.map((line) => line.split(' ').slice(1).join(' '))).toEqual([
      'WARN w\n',
      'ERROR e\n',
    ]);
  });

  it('logs every level at debug', () => {
    const output = captureLines();
    const logger = createLogger('debug', output.write);
    logger.debug('d');
    logger.info('i');
    logger.warn('w');
    logger.error('e');
    expect(output.lines).toHaveLength(4);
  });

  it('defaults to info', () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const logger = createLogger();
    logger.debug('hidden');
    logger.info('msg');
    expect(stderrSpy).toHaveBeenCalledTimes(1);
    expect(stderrSpy.mock.calls[0]?.[0]).toMatch(LINE_PATTERN);
  });

  it('formats a line as ISO timestamp, level, message and optional JSON data', () => {
    const output = captureLines();
    const logger = createLogger('info', output.write);
    logger.info('msg');
    logger.info('msg', { count: 2 });
    expect(output.lines[0]).toMatch(LINE_PATTERN);
    expect(output.lines[1]).toMatch(LINE_PATTERN);
    expect(output.lines[1]).toContain(' {"count":2}\n');
  });

  it('serializes errors inside data', () => {
    const output = captureLines();
    const logger = createLogger('info', output.write);
    logger.error('failed', { error: new TypeError('boom') });
    const json = output.lines[0]?.slice(output.lines[0].indexOf('{')) ?? '';
    const data = JSON.parse(json) as { error: { name: string; message: string; stack: string } };
    expect(data.error.name).toBe('TypeError');
    expect(data.error.message).toBe('boom');
    expect(data.error.stack).toContain('TypeError: boom');
  });

  it('does not throw on circular data', () => {
    const output = captureLines();
    const logger = createLogger('info', output.write);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => logger.info('msg', circular)).not.toThrow();
    expect(output.lines[0]).toMatch(/ INFO msg \[unserializable\]\n$/);
  });

  it('writes to stderr and never to stdout', () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write');
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const logger = createLogger('debug');
    logger.debug('d');
    logger.info('i');
    logger.warn('w');
    logger.error('e');
    expect(stderrSpy).toHaveBeenCalledTimes(4);
    expect(stdoutSpy).not.toHaveBeenCalled();
  });
});
