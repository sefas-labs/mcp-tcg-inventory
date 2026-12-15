import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SERVER_NAME, VERSION } from '../../src/version.ts';

const packageJson = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { name: string; version: string };

describe('version', () => {
  it('exposes the package.json version', () => {
    expect(VERSION).toBe(packageJson.version);
  });

  it('uses the package name as the server name', () => {
    expect(SERVER_NAME).toBe('mcp-tcg-inventory');
    expect(SERVER_NAME).toBe(packageJson.name);
  });
});
