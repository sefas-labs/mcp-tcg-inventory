// QA edge cases for the Node version check.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkNodeVersion, ensureSupportedNode } from '../../src/runtime-check.ts';

describe('checkNodeVersion edge cases', () => {
  it.each(['25.99.99', '0.0.1', '2.6.0'])('rejects %s just below or far below 26', (version) => {
    expect(checkNodeVersion(version)).toMatch(/requires Node\.js 26 or newer/);
  });

  it.each(['26.0.0-nightly20261201abc', '26.0.0-rc.1', '100.0.0', '260.0.0'])(
    'accepts %s',
    (version) => {
      expect(checkNodeVersion(version)).toBeNull();
    },
  );

  it('includes the current version in the message', () => {
    expect(checkNodeVersion('18.0.0')).toContain('(current: v18.0.0)');
  });

  it('accepts a version that meets a lower custom minimum', () => {
    expect(checkNodeVersion('22.0.0', 22)).toBeNull();
  });
});

describe('ensureSupportedNode defaults', () => {
  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('writes to process.stderr (not stdout) by default on old Node', () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const stdoutSpy = vi.spyOn(process.stdout, 'write');
    expect(ensureSupportedNode('20.19.5')).toBe(false);
    expect(stderrSpy).toHaveBeenCalledTimes(1);
    expect(String(stderrSpy.mock.calls[0]?.[0])).toMatch(/requires Node\.js 26 or newer/);
    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('passes on the running Node by default', () => {
    expect(ensureSupportedNode()).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });
});
