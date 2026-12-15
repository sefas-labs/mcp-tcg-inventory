// A scripted stand-in for fetch: each call consumes the next step of the script.
import type { FetchLike } from '../../src/services/scryfall/types.ts';

export interface FakeResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export type FakeStep = FakeResponse | Error;

export interface FakeFetchCall {
  url: string;
  headers: Headers;
  init: RequestInit;
}

export interface FakeFetch {
  fetch: FetchLike;
  calls: FakeFetchCall[];
}

export function createFakeFetch(script: readonly FakeStep[]): FakeFetch {
  const steps = [...script];
  const calls: FakeFetchCall[] = [];
  const fetch: FetchLike = (url, init) => {
    calls.push({ url, headers: new Headers(init.headers), init });
    const step = steps.shift();
    if (step === undefined) {
      return Promise.reject(new Error(`Unexpected extra fetch: ${url}`));
    }
    if (step instanceof Error) {
      return Promise.reject(step);
    }
    const body = typeof step.body === 'string' ? step.body : JSON.stringify(step.body ?? {});
    return Promise.resolve(
      new Response(body, {
        status: step.status,
        headers: { 'content-type': 'application/json', ...step.headers },
      }),
    );
  };
  return { fetch, calls };
}

export function timeoutError(): DOMException {
  return new DOMException('The operation was aborted due to timeout', 'TimeoutError');
}

export function networkError(): TypeError {
  return new TypeError('fetch failed');
}
