import { readFileSync } from 'node:fs';

function readFixture(name: string): Record<string, unknown> {
  const url = new URL(`./fixtures/scryfall/${name}`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as Record<string, unknown>;
}

/** Real /cards/m10/146 response (trimmed to a subset of fields), fetched 2026-12-14. */
export const LIGHTNING_BOLT = readFixture('card-lightning-bolt.json');
export const LIGHTNING_BOLT_ID = '435589bb-27c6-4a6d-9d63-394d5092b9d8';
/** Real Scryfall 404 error object for an unknown set + collector number. */
export const NOT_FOUND_ERROR = readFixture('error-404.json');
