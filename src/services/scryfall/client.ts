import { AppError } from '../../errors.ts';
import type { RateLimiter } from './rate-limiter.ts';
import {
  ScryfallCardResponse,
  ScryfallErrorResponse,
  type Clock,
  type FetchLike,
  type ScryfallCard,
  type Sleep,
} from './types.ts';

export interface ScryfallClientOptions {
  /** http(s) URL without a trailing slash, from loadConfig (no credentials, query or fragment). */
  baseUrl: string;
  timeoutMs: number;
  userAgent: string;
  fetchImpl: FetchLike;
  limiters: { default: RateLimiter; named: RateLimiter };
  sleep: Sleep;
  /** Clock for the 429 cooldown; defaults to Date.now. */
  now?: Clock;
  maxRetries?: number;
}

const DEFAULT_MAX_RETRIES = 2;
const BACKOFF_BASE_MS = 1_000;
// A card object is a few KB; anything far bigger is not a card and is not read into memory.
export const MAX_RESPONSE_BYTES = 512 * 1024;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_ERROR_MIN = 500;
const HTTP_SERVER_ERROR_MAX = 599;
const DOT_SEGMENT_PATTERN = /^\.{1,2}$/;

const RATE_LIMITED_MESSAGE = 'Scryfall rate limit reached; try again in a minute.';
const CANCELLED_MESSAGE = 'The request was cancelled.';
// Scryfall blocks a client for 30 s after a 429 (https://scryfall.com/docs/api/rate-limits,
// checked 2026-12-14). A longer Retry-After is honoured, up to an hour.
export const RATE_LIMIT_COOLDOWN_MS = 30_000;
const MAX_COOLDOWN_MS = 3_600_000;
const MS_PER_SECOND = 1_000;
const RETRY_AFTER_SECONDS_PATTERN = /^\d+$/;
const UNEXPECTED_RESPONSE_MESSAGE = 'Scryfall returned an unexpected response.';

/** A failure worth another attempt (5xx, timeout, network); `finalError` if none is left. */
class RetryableFailure extends Error {
  readonly finalError: AppError;

  constructor(finalError: AppError) {
    super(finalError.message);
    this.finalError = finalError;
  }
}

function unavailable(message: string): AppError {
  return new AppError('SCRYFALL_UNAVAILABLE', message);
}

/** Reads at most MAX_RESPONSE_BYTES of the body as text; throws if the body is larger. */
async function readLimitedText(response: Response): Promise<string> {
  const declaredLength = Number(response.headers.get('content-length') ?? Number.NaN);
  if (declaredLength > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw unavailable(UNEXPECTED_RESPONSE_MESSAGE);
  }
  if (response.body === null) {
    return '';
  }
  // Fetch bodies are byte streams; the DOM typings leave the chunk type open.
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    totalBytes += value.byteLength;
    if (totalBytes > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw unavailable(UNEXPECTED_RESPONSE_MESSAGE);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseRetryAfterMs(header: string | null): number {
  const value = header?.trim() ?? '';
  return RETRY_AFTER_SECONDS_PATTERN.test(value) ? Number(value) * MS_PER_SECOND : 0;
}

function isCancelled(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function cancelled(): AppError {
  return unavailable(CANCELLED_MESSAGE);
}

function rateLimited(): AppError {
  return new AppError('SCRYFALL_RATE_LIMITED', RATE_LIMITED_MESSAGE);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === 'TimeoutError';
}

/** Read-only Scryfall card lookups with rate limiting, a timeout and bounded retries. */
export class ScryfallClient {
  private readonly base: URL;
  private readonly options: ScryfallClientOptions;
  private readonly maxRetries: number;
  private readonly now: Clock;
  /** Shared by both endpoint groups: Scryfall's 429 block applies to the whole client. */
  private blockedUntil = Number.NEGATIVE_INFINITY;

  constructor(options: ScryfallClientOptions) {
    this.options = options;
    this.base = new URL(options.baseUrl);
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.now = options.now ?? Date.now;
  }

  getById(id: string, signal?: AbortSignal): Promise<ScryfallCard> {
    return this.request(['cards', id], undefined, this.options.limiters.default, signal);
  }

  getBySetNumber(setCode: string, number: string, signal?: AbortSignal): Promise<ScryfallCard> {
    const segments = ['cards', setCode, number];
    return this.request(segments, undefined, this.options.limiters.default, signal);
  }

  getByName(name: string, setCode: string | null, signal?: AbortSignal): Promise<ScryfallCard> {
    const query = new URLSearchParams({ exact: name });
    if (setCode !== null) {
      query.set('set', setCode);
    }
    return this.request(['cards', 'named'], query, this.options.limiters.named, signal);
  }

  /**
   * Joins encoded path segments onto the base URL and checks the result, so no input can
   * change the host or climb out of the base path ("." and ".." are normalized away by URL
   * parsing even when percent-encoded, so they are refused outright).
   */
  private buildUrl(segments: readonly string[], query?: URLSearchParams): URL {
    if (segments.some((segment) => DOT_SEGMENT_PATTERN.test(segment) || segment === '')) {
      throw new AppError('INVALID_INPUT', 'This card identifier cannot be looked up on Scryfall.');
    }
    const path = segments.map((segment) => encodeURIComponent(segment)).join('/');
    const basePath = this.base.pathname.replace(/\/$/, '');
    const expectedPath = `${basePath}/${path}`;
    const url = new URL(`${this.base.origin}${expectedPath}`);
    if (query !== undefined) {
      url.search = query.toString();
    }
    const keepsOrigin = url.origin === this.base.origin;
    const keepsPath = url.pathname === expectedPath;
    if (!keepsOrigin || !keepsPath) {
      throw new AppError('INVALID_INPUT', 'This card identifier cannot be looked up on Scryfall.');
    }
    return url;
  }

  private async request(
    segments: readonly string[],
    query: URLSearchParams | undefined,
    limiter: RateLimiter,
    signal: AbortSignal | undefined,
  ): Promise<ScryfallCard> {
    const url = this.buildUrl(segments, query);
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await limiter.schedule(() => this.attempt(url, signal), signal);
      } catch (error) {
        // Checked first: SDK 1.32.2 aborts with a plain string reason, which fetch rethrows
        // as is, so the thrown value alone cannot tell a cancel from a network error.
        if (isCancelled(signal)) {
          throw cancelled();
        }
        if (!(error instanceof RetryableFailure)) {
          throw error;
        }
        if (attempt >= this.maxRetries) {
          throw error.finalError;
        }
        await this.options.sleep(BACKOFF_BASE_MS * 2 ** attempt);
        if (isCancelled(signal)) {
          throw cancelled();
        }
      }
    }
  }

  private async attempt(url: URL, callerSignal: AbortSignal | undefined): Promise<ScryfallCard> {
    // During Scryfall's block every request would be another 429 and could extend the ban.
    if (this.now() < this.blockedUntil) {
      throw rateLimited();
    }
    const timeout = AbortSignal.timeout(this.options.timeoutMs);
    const signal = callerSignal === undefined ? timeout : AbortSignal.any([timeout, callerSignal]);
    try {
      const response = await this.options.fetchImpl(url.href, {
        method: 'GET',
        headers: { 'User-Agent': this.options.userAgent, Accept: 'application/json' },
        // A redirect could point anywhere; Scryfall's API does not redirect these endpoints.
        redirect: 'error',
        signal,
      });
      return await this.handleResponse(response);
    } catch (error) {
      if (isCancelled(callerSignal)) {
        throw cancelled();
      }
      throw this.classifyThrown(error);
    }
  }

  private async handleResponse(response: Response): Promise<ScryfallCard> {
    const { status } = response;
    if (status === HTTP_OK) {
      const parsed = ScryfallCardResponse.safeParse(parseJson(await readLimitedText(response)));
      if (!parsed.success) {
        throw unavailable(UNEXPECTED_RESPONSE_MESSAGE);
      }
      return parsed.data;
    }
    if (status === HTTP_NOT_FOUND) {
      const body = ScryfallErrorResponse.safeParse(
        parseJson(await readLimitedText(response).catch(() => '')),
      );
      const scryfallDetails = body.success ? body.data.details : undefined;
      throw new AppError(
        'SCRYFALL_NOT_FOUND',
        'Scryfall has no matching card.',
        scryfallDetails === undefined ? undefined : { scryfallDetails },
      );
    }
    await response.body?.cancel();
    const isServerError = status >= HTTP_SERVER_ERROR_MIN && status <= HTTP_SERVER_ERROR_MAX;
    if (status === HTTP_TOO_MANY_REQUESTS) {
      // Never retried (decision D10), and no request at all until the block is over.
      // PriceService serves a stale cached price instead, when it has one.
      const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
      const cooldownMs = Math.min(Math.max(RATE_LIMIT_COOLDOWN_MS, retryAfterMs), MAX_COOLDOWN_MS);
      this.blockedUntil = this.now() + cooldownMs;
      throw rateLimited();
    }
    if (isServerError) {
      throw new RetryableFailure(unavailable(`Scryfall returned HTTP ${status}.`));
    }
    throw unavailable(`Scryfall returned HTTP ${status}.`);
  }

  private classifyThrown(error: unknown): Error {
    const isOurs = error instanceof AppError || error instanceof RetryableFailure;
    if (isOurs) {
      return error;
    }
    if (isTimeoutError(error)) {
      const message = `Scryfall did not respond within ${this.options.timeoutMs} ms.`;
      return new RetryableFailure(unavailable(message));
    }
    const cause = error instanceof Error ? error.message : String(error);
    return new RetryableFailure(unavailable(`Scryfall network error: ${cause}`));
  }
}
