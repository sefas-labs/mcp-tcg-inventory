// stdout carries the MCP protocol, so every log line goes to stderr.

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

type LogData = Record<string, unknown>;

export interface Logger {
  debug(message: string, data?: LogData): void;
  info(message: string, data?: LogData): void;
  warn(message: string, data?: LogData): void;
  error(message: string, data?: LogData): void;
}

const UNSERIALIZABLE = '[unserializable]';

function writeToStderr(line: string): void {
  process.stderr.write(line);
}

// A message is one line: user-controlled text with a newline could otherwise forge log entries.
const LINE_BREAK_PATTERN = /\r\n|\r|\n/g;
const ESCAPED_LINE_BREAKS: Record<string, string> = { '\r\n': '\\r\\n', '\r': '\\r', '\n': '\\n' };

function escapeLineBreaks(message: string): string {
  return message.replace(LINE_BREAK_PATTERN, (lineBreak) => ESCAPED_LINE_BREAKS[lineBreak] ?? '');
}

/**
 * JSON.stringify turns an Error into {} because its fields are not enumerable, and throws on
 * bigint (node:sqlite can return one). Own enumerable fields such as AppError's code and
 * details are kept; `cause` is not enumerable, so it is copied explicitly.
 */
function toJsonValue(_key: string, value: unknown): unknown {
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof Error) {
    const serialized: Record<string, unknown> = {
      ...value,
      name: value.name,
      message: value.message,
      stack: value.stack,
    };
    if (value.cause !== undefined) {
      serialized.cause = value.cause;
    }
    return serialized;
  }
  return value;
}

function safeJson(data: LogData): string {
  try {
    return JSON.stringify(data, toJsonValue);
  } catch {
    return UNSERIALIZABLE;
  }
}

export function createLogger(
  level: LogLevel = 'info',
  write: (line: string) => void = writeToStderr,
): Logger {
  const minimumRank = LOG_LEVELS.indexOf(level);

  function log(messageLevel: LogLevel, message: string, data?: LogData): void {
    if (LOG_LEVELS.indexOf(messageLevel) < minimumRank) {
      return;
    }
    const timestamp = new Date().toISOString();
    const suffix = data === undefined ? '' : ` ${safeJson(data)}`;
    write(`${timestamp} ${messageLevel.toUpperCase()} ${escapeLineBreaks(message)}${suffix}\n`);
  }

  return {
    debug: (message, data) => log('debug', message, data),
    info: (message, data) => log('info', message, data),
    warn: (message, data) => log('warn', message, data),
    error: (message, data) => log('error', message, data),
  };
}
