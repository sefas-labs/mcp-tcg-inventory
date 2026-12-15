// Checks what `npm publish` would ship (security review S4): only the build output and the
// documents users need, never sources, tests, configs or local data.
import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../helpers/spawn-entry.ts';

const ALLOWED_TOP_LEVEL_FILES = new Set(['package.json', 'README.md', 'LICENSE', 'CHANGELOG.md']);
const DIST_PREFIX = 'dist/';
const FORBIDDEN_PATTERNS = [/\.test\./, /\.map$/];

interface PackResult {
  files: { path: string }[];
}

function packedPaths(): string[] {
  const output = execFileSync('npm', ['pack', '--dry-run', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    // npm is npm.cmd on Windows, which only runs through a shell.
    shell: process.platform === 'win32',
  });
  const [result] = JSON.parse(output) as PackResult[];
  if (result === undefined) {
    throw new Error('npm pack --dry-run --json returned no package');
  }
  return result.files.map((file) => file.path);
}

describe('npm package contents', () => {
  let paths: string[] = [];

  // In a hook, not at collection time, so a failing `npm pack` is reported as a test failure.
  beforeAll(() => {
    paths = packedPaths();
  });

  it('contains only dist/, package.json, README.md, LICENSE and CHANGELOG.md', () => {
    const unexpected = paths.filter(
      (path) => !ALLOWED_TOP_LEVEL_FILES.has(path) && !path.startsWith(DIST_PREFIX),
    );
    expect(unexpected).toEqual([]);
    for (const file of ALLOWED_TOP_LEVEL_FILES) {
      expect(paths).toContain(file);
    }
  });

  it('contains the bin entry point', () => {
    expect(paths).toContain('dist/index.js');
  });

  it('contains no test files or source maps', () => {
    const forbidden = paths.filter((path) =>
      FORBIDDEN_PATTERNS.some((pattern) => pattern.test(path)),
    );
    expect(forbidden).toEqual([]);
  });
});
