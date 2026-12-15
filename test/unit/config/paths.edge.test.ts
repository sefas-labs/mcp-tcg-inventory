// QA edge cases for resolveDbPath: what counts as home, memory and relative.
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IN_MEMORY_DB, resolveDbPath } from '../../../src/config/paths.ts';

const HOME = resolve('/home/tester');
const CWD = resolve('/work/project');

describe('resolveDbPath edge cases', () => {
  it('exports the in-memory marker', () => {
    expect(IN_MEMORY_DB).toBe(':memory:');
  });

  it('always returns an absolute path for non-memory input', () => {
    for (const raw of ['a.db', './a.db', '../a.db', '~/a.db', '~']) {
      const result = resolveDbPath(raw, HOME, CWD);
      expect(resolve(result)).toBe(result);
    }
  });

  it('resolves ./ relative paths against the working directory', () => {
    expect(resolveDbPath('./inv.db', HOME, CWD)).toBe(join(CWD, 'inv.db'));
  });

  it('resolves ../ relative paths against the working directory', () => {
    expect(resolveDbPath('../inv.db', HOME, CWD)).toBe(resolve(CWD, '..', 'inv.db'));
  });

  it('normalizes ~/../ segments after expansion', () => {
    expect(resolveDbPath('~/../shared/inv.db', HOME, CWD)).toBe(
      resolve(HOME, '..', 'shared', 'inv.db'),
    );
  });

  it('expands only a leading ~', () => {
    expect(resolveDbPath('data/~/inv.db', HOME, CWD)).toBe(resolve(CWD, 'data/~/inv.db'));
    expect(resolveDbPath('~~/inv.db', HOME, CWD)).toBe(resolve(CWD, '~~/inv.db'));
  });

  it.each([':MEMORY:', ' :memory:', ':memory: ', 'file::memory:'])(
    'treats %j as a file name, not the in-memory database',
    (raw) => {
      expect(resolveDbPath(raw, HOME, CWD)).toBe(resolve(CWD, raw));
    },
  );

  it('does not depend on the real home or working directory', () => {
    const otherHome = resolve('/other/home');
    expect(resolveDbPath('~/x.db', otherHome, CWD)).toBe(join(otherHome, 'x.db'));
    expect(resolveDbPath('x.db', HOME, resolve('/elsewhere'))).toBe(resolve('/elsewhere', 'x.db'));
  });
});
