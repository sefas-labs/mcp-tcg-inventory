import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveDbPath } from '../../../src/config/paths.ts';

// Expected values are built with node:path so the test holds on every platform.
const HOME = resolve('/home/tester');
const CWD = resolve('/work/project');

describe('resolveDbPath', () => {
  it('keeps :memory: unchanged', () => {
    expect(resolveDbPath(':memory:', HOME, CWD)).toBe(':memory:');
  });

  it('expands ~/ to the home directory', () => {
    expect(resolveDbPath('~/x/y.db', HOME, CWD)).toBe(join(HOME, 'x', 'y.db'));
  });

  it('expands a bare ~ to the home directory', () => {
    expect(resolveDbPath('~', HOME, CWD)).toBe(HOME);
  });

  it('expands ~\\ (Windows separator) to the home directory', () => {
    expect(resolveDbPath('~\\inv.db', HOME, CWD)).toBe(join(HOME, 'inv.db'));
  });

  it('resolves a relative path against the working directory', () => {
    expect(resolveDbPath('data/inv.db', HOME, CWD)).toBe(resolve(CWD, 'data/inv.db'));
  });

  it('normalizes an absolute path', () => {
    const absolute = resolve('/var/data/../db/./inv.db');
    expect(resolveDbPath('/var/data/../db/./inv.db', HOME, CWD)).toBe(absolute);
  });

  it('does not expand ~user (treated as a relative path)', () => {
    expect(resolveDbPath('~other/inv.db', HOME, CWD)).toBe(resolve(CWD, '~other/inv.db'));
  });
});
