import { afterEach, describe, expect, it } from 'vitest';
import { checkNodeVersion, ensureSupportedNode, MIN_NODE_MAJOR } from '../../src/runtime-check.ts';

function expectedMessage(current: string): string {
  return `mcp-tcg-inventory requires Node.js 26 or newer (current: v${current}). Install the current LTS from https://nodejs.org.`;
}

describe('checkNodeVersion', () => {
  it('requires Node 26', () => {
    expect(MIN_NODE_MAJOR).toBe(26);
  });

  it.each(['26.0.0', '26.15.0', '27.0.0', '30.1.2'])('accepts %s', (version) => {
    expect(checkNodeVersion(version)).toBeNull();
  });

  it.each(['24.24.0', '22.12.0', '20.19.0'])('rejects %s with a clear message', (version) => {
    expect(checkNodeVersion(version)).toBe(expectedMessage(version));
  });

  it.each(['', 'abc', 'v26.0.0'])('rejects the unparsable version %j', (version) => {
    expect(checkNodeVersion(version)).toBe(expectedMessage(version));
  });

  it('honours a custom minimum major', () => {
    expect(checkNodeVersion('26.15.0', 27)).toContain('requires Node.js 27 or newer');
  });

  it('checks the running Node by default', () => {
    expect(checkNodeVersion()).toBeNull();
  });
});

describe('ensureSupportedNode', () => {
  afterEach(() => {
    process.exitCode = undefined;
  });

  function createFakeOutput(): { chunks: string[]; write(chunk: string): boolean } {
    const chunks: string[] = [];
    return {
      chunks,
      write(chunk: string) {
        chunks.push(chunk);
        return true;
      },
    };
  }

  it('writes the message to the output and sets a non-zero exit code on old Node', () => {
    const output = createFakeOutput();
    expect(ensureSupportedNode('22.12.0', output)).toBe(false);
    expect(output.chunks).toEqual([`${expectedMessage('22.12.0')}\n`]);
    expect(process.exitCode).toBe(1);
  });

  it('writes nothing and keeps the exit code on a supported Node', () => {
    const output = createFakeOutput();
    expect(ensureSupportedNode('26.15.0', output)).toBe(true);
    expect(output.chunks).toEqual([]);
    expect(process.exitCode).toBeUndefined();
  });
});
