// Shared helpers for tests that run the real entry point in a child process.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const SRC_ENTRY = 'src/index.ts';
export const DIST_ENTRY = 'dist/index.js';
// Generous because Windows and macOS CI runners start Node processes slowly.
export const PROCESS_TEST_TIMEOUT_MS = 30_000;

const CONFIG_VARIABLE_PATTERN = /^(TCG_INVENTORY_|SCRYFALL_)/;
// test/setup.ts blocks fetch only inside the test runner; a child process would reach the real
// Scryfall. Port 9 (discard) on loopback refuses the connection, so a stray lookup fails fast.
const UNREACHABLE_SCRYFALL_BASE_URL = 'http://127.0.0.1:9';

/**
 * The test runner's environment without any of our settings, plus an unreachable Scryfall URL
 * and the given overrides.
 */
export function buildEnv(overrides: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    const isOurSetting = CONFIG_VARIABLE_PATTERN.test(key);
    if (value !== undefined && !isOurSetting) {
      env[key] = value;
    }
  }
  return { ...env, SCRYFALL_BASE_URL: UNREACHABLE_SCRYFALL_BASE_URL, ...overrides };
}

const runningChildren = new Set<ChildProcessWithoutNullStreams>();
// Created at spawn time so a later waitForClose cannot miss an early 'close' event.
const closePromises = new WeakMap<ChildProcessWithoutNullStreams, Promise<ExitResult>>();

export interface SpawnOptions {
  env?: Record<string, string>;
  cwd?: string;
}

/** Spawns `node <entry> ...args`; the child is killed by killLeftoverChildren if still alive. */
export function spawnEntry(
  entry: string,
  args: readonly string[] = [],
  options: SpawnOptions = {},
): ChildProcessWithoutNullStreams {
  const child = spawn(process.execPath, [entry, ...args], {
    cwd: options.cwd ?? REPO_ROOT,
    env: buildEnv(options.env),
    stdio: 'pipe',
  });
  runningChildren.add(child);
  // 'close', not 'exit': 'exit' can fire while stdout/stderr still hold data, which makes
  // exact-output assertions flaky.
  const closed = once(child, 'close').then((eventArgs): ExitResult => {
    const [code, signal] = eventArgs as [number | null, NodeJS.Signals | null];
    runningChildren.delete(child);
    return { code, signal };
  });
  closePromises.set(child, closed);
  return child;
}

/** For afterEach: a failed or timed-out test must not leave a server process behind. */
export function killLeftoverChildren(): void {
  for (const child of runningChildren) {
    child.kill('SIGKILL');
  }
  runningChildren.clear();
}

export interface ExitResult {
  code: number | null;
  signal: NodeJS.Signals | null;
}

/** Resolves once the child has exited and its output streams are closed. */
export function waitForClose(child: ChildProcessWithoutNullStreams): Promise<ExitResult> {
  const closed = closePromises.get(child);
  if (closed === undefined) {
    throw new Error('waitForClose only works for children started with spawnEntry');
  }
  return closed;
}

export interface RunResult extends ExitResult {
  stdout: string;
  stderr: string;
}

export interface RunOptions extends SpawnOptions {
  /** Runs once stderr contains `trigger`; without it, stdin is closed right away. */
  afterOutput?: { trigger: string; action: (child: ChildProcessWithoutNullStreams) => void };
}

/** Runs `node <entry> ...args` to completion and collects its output. */
export async function runEntry(
  entry: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<RunResult> {
  const child = spawnEntry(entry, args, options);
  let stdout = '';
  let stderr = '';
  let pending = options.afterOutput;
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
    if (pending !== undefined && stderr.includes(pending.trigger)) {
      const { action } = pending;
      pending = undefined;
      action(child);
    }
  });
  if (pending === undefined) {
    child.stdin.end();
  }
  const { code, signal } = await waitForClose(child);
  return { code, signal, stdout, stderr };
}
