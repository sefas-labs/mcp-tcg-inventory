// Several server processes started at once on a new database file must all migrate it
// without "table already exists" errors (review must-fix 2).
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { PROCESS_TEST_TIMEOUT_MS, REPO_ROOT } from '../helpers/spawn-entry.ts';

const PROCESS_COUNT = 6;
const CONNECTION_URL = pathToFileURL(join(REPO_ROOT, 'src/db/connection.ts')).href;
const MIGRATIONS_URL = pathToFileURL(join(REPO_ROOT, 'src/db/migrations.ts')).href;

// Each child opens the same file and migrates it; it prints the versions it applied.
const CHILD_SCRIPT = `
import { openDatabase } from ${JSON.stringify(CONNECTION_URL)};
import { migrate } from ${JSON.stringify(MIGRATIONS_URL)};
const db = openDatabase(process.argv[1]);
try {
  process.stdout.write(JSON.stringify(migrate(db).applied));
} finally {
  db.close();
}
`;

async function runMigrateProcess(
  dbPath: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD_SCRIPT, dbPath], {
    stdio: 'pipe',
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  const [code] = (await once(child, 'close')) as [number | null];
  return { code, stdout, stderr };
}

describe('concurrent first-run migrations', () => {
  const directories: string[] = [];

  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it(
    'lets every process start, with each migration applied exactly once',
    async () => {
      const directory = mkdtempSync(join(tmpdir(), 'mcp-tcg-migrate-race-'));
      directories.push(directory);
      const dbPath = join(directory, 'inventory.db');

      const results = await Promise.all(
        Array.from({ length: PROCESS_COUNT }, () => runMigrateProcess(dbPath)),
      );

      for (const result of results) {
        expect(result.stderr).toBe('');
        expect(result.code).toBe(0);
      }
      const appliedLists = results.map((result) => JSON.parse(result.stdout) as number[]);
      expect(appliedLists.flat()).toEqual([1]);
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        expect(db.prepare('SELECT version FROM schema_migrations').all()).toEqual([{ version: 1 }]);
      } finally {
        db.close();
      }
    },
    PROCESS_TEST_TIMEOUT_MS,
  );
});
