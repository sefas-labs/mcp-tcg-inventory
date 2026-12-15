import { join, resolve } from 'node:path';

export const IN_MEMORY_DB = ':memory:';

// Only the current user's home is expanded; "~user/..." stays a relative path.
const HOME_PREFIX_PATTERN = /^~(?:[\\/]|$)/;

/**
 * Turns TCG_INVENTORY_DB_PATH into an absolute path (or ':memory:').
 * `raw` is never blank: loadConfig applies ENV_DEFAULTS (the only place the default path lives)
 * and rejects blank values before calling this.
 * `homedir` and `cwd` are parameters so the function stays pure and testable.
 */
export function resolveDbPath(raw: string, homedir: string, cwd: string): string {
  if (raw === IN_MEMORY_DB) {
    return IN_MEMORY_DB;
  }
  if (HOME_PREFIX_PATTERN.test(raw)) {
    // Strip the separator too: on POSIX a leading backslash would otherwise survive join().
    return join(homedir, raw.replace(HOME_PREFIX_PATTERN, ''));
  }
  return resolve(cwd, raw);
}
