#!/usr/bin/env node
// Entry point. The only static imports are modules that load on any Node version, so the
// version check below can explain the problem instead of crashing on an older runtime.
import { ensureSupportedNode } from './runtime-check.ts';
import { REPOSITORY_URL, SERVER_NAME, VERSION } from './version.ts';

const VERSION_FLAGS = new Set(['--version', '-v']);
const HELP_FLAGS = new Set(['--help', '-h']);
const SEED_COMMAND = 'seed';
// Errors whose message is already written for the user. Checked by name: importing the classes
// statically would pull zod and node:sqlite in before the version check.
const PLAIN_ERROR_NAMES = new Set(['ConfigError', 'SeedRefusedError']);

const USAGE = `Usage: ${SERVER_NAME} [seed] [options]

Starts the ${SERVER_NAME} MCP server over stdio.
Configuration comes from environment variables; see the README (Configuration):
${REPOSITORY_URL}#configuration

Commands:
  seed           Load sample cards into an empty database

Options:
  -v, --version  Print the version and exit
  -h, --help     Print this help and exit
`;

function describeBadArguments(argv: readonly string[]): string {
  const isKnownFlag = (argument: string): boolean =>
    VERSION_FLAGS.has(argument) || HELP_FLAGS.has(argument) || argument === SEED_COMMAND;
  const unknownArgument = argv.find((argument) => !isKnownFlag(argument));
  return unknownArgument === undefined
    ? `Expected at most one option (got: ${argv.join(' ')})`
    : `Unknown argument: ${unknownArgument}`;
}

function formatStartupError(error: unknown): string {
  if (error instanceof Error && PLAIN_ERROR_NAMES.has(error.name)) {
    return error.message;
  }
  const message = error instanceof Error ? error.message : String(error);
  return `${SERVER_NAME} failed to start: ${message}`;
}

// Uses process.exitCode instead of process.exit() so output written to a pipe is not cut off.
async function main(argv: readonly string[]): Promise<void> {
  if (!ensureSupportedNode()) {
    return;
  }
  const [firstArgument] = argv;

  if (firstArgument === undefined) {
    const { run } = await import('./main.ts');
    await run();
    return;
  }
  if (argv.length === 1 && firstArgument === SEED_COMMAND) {
    // A one-shot CLI command, not an MCP session, so stdout is free for the summary.
    const { runSeed } = await import('./main.ts');
    const summary = runSeed();
    process.stdout.write(
      `Seeded ${summary.cards} cards (${summary.movements} stock movements) into ${summary.dbPath}\n`,
    );
    return;
  }
  if (argv.length === 1 && VERSION_FLAGS.has(firstArgument)) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (argv.length === 1 && HELP_FLAGS.has(firstArgument)) {
    process.stdout.write(USAGE);
    return;
  }
  process.stderr.write(`${describeBadArguments(argv)}\n\n${USAGE}`);
  process.exitCode = 1;
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${formatStartupError(error)}\n`);
  process.exitCode = 1;
}
