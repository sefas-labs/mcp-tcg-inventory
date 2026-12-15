import { createRequire } from 'node:module';

export const SERVER_NAME = 'mcp-tcg-inventory';
export const REPOSITORY_URL = 'https://github.com/sefas-labs/mcp-tcg-inventory';

// Read at runtime instead of a JSON import: tsc refuses files outside rootDir, and both
// src/ and dist/ sit one level below package.json, so the same relative path works for both.
const require = createRequire(import.meta.url);
const packageJson: unknown = require('../package.json');

function readVersion(manifest: unknown): string {
  const isObject = typeof manifest === 'object' && manifest !== null;
  const version: unknown = isObject ? (manifest as { version?: unknown }).version : undefined;
  if (typeof version !== 'string') {
    throw new Error('package.json has no string "version" field');
  }
  return version;
}

export const VERSION: string = readVersion(packageJson);
