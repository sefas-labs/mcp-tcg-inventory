// Keep this module free of anything that needs Node 26: it must load and report on older
// runtimes (from dist/) before the rest of the server is imported. version.ts qualifies: it
// only uses createRequire, which every supported-or-not Node version has.
import { SERVER_NAME } from './version.ts';

export const MIN_NODE_MAJOR = 26;

const MAJOR_VERSION_PATTERN = /^(\d+)\./;
const INSTALL_URL = 'https://nodejs.org';

interface TextOutput {
  write(chunk: string): unknown;
}

/** Returns null when `version` is supported, otherwise the message to show the user. */
export function checkNodeVersion(
  version: string = process.versions.node,
  minMajor: number = MIN_NODE_MAJOR,
): string | null {
  const majorText = MAJOR_VERSION_PATTERN.exec(version)?.[1];
  const major = majorText === undefined ? Number.NaN : Number(majorText);
  if (major >= minMajor) {
    return null;
  }
  return `${SERVER_NAME} requires Node.js ${minMajor} or newer (current: v${version}). Install the current LTS from ${INSTALL_URL}.`;
}

/** Writes the message and sets a failing exit code when the runtime is too old. */
export function ensureSupportedNode(
  version: string = process.versions.node,
  out: TextOutput = process.stderr,
): boolean {
  const message = checkNodeVersion(version);
  if (message === null) {
    return true;
  }
  out.write(`${message}\n`);
  process.exitCode = 1;
  return false;
}
