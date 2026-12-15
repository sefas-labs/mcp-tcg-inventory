import { AppError } from '../../errors.ts';
import { defaultSleep, type Clock, type Sleep } from './types.ts';

// A model looping on price_lookup must not build an ever-growing queue of waiting requests.
export const DEFAULT_MAX_PENDING = 20;

/**
 * Spaces the *starts* of scheduled calls at least `minIntervalMs` apart, in FIFO order.
 * Scryfall's limits are per endpoint group (checked 2026-12-14 at
 * https://scryfall.com/docs/api/rate-limits): 500 ms for /cards/named, 100 ms for the
 * endpoints used otherwise. One limiter per group per process.
 */
export class RateLimiter {
  private readonly minIntervalMs: number;
  private readonly now: Clock;
  private readonly sleep: Sleep;
  private readonly maxPending: number;
  private nextStartAt = Number.NEGATIVE_INFINITY;
  private pending = 0;
  private tail: Promise<void> = Promise.resolve();

  constructor(
    minIntervalMs: number,
    now: Clock = Date.now,
    sleep: Sleep = defaultSleep,
    maxPending: number = DEFAULT_MAX_PENDING,
  ) {
    this.minIntervalMs = minIntervalMs;
    this.now = now;
    this.sleep = sleep;
    this.maxPending = maxPending;
  }

  /**
   * Runs `fn` once its slot comes. Rejects at once when too many calls are waiting, and
   * with the signal's reason when `signal` aborts before the slot (the slot is not used).
   */
  schedule<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.pending >= this.maxPending) {
      return Promise.reject(
        new AppError(
          'SCRYFALL_RATE_LIMITED',
          'Too many Scryfall lookups are waiting; try again shortly.',
        ),
      );
    }
    this.pending += 1;
    const started = this.tail.then(() => {
      signal?.throwIfAborted();
      return this.waitForSlot();
    });
    // The chain only waits for slots, never for fn, and never stays rejected, so a slow,
    // failing or cancelled call cannot block the calls behind it.
    this.tail = started.catch(() => undefined);
    // fn runs in the very next step after its slot, so the spacing holds for its start.
    return started.then(
      () => {
        this.pending -= 1;
        return fn();
      },
      (error: unknown) => {
        this.pending -= 1;
        throw error;
      },
    );
  }

  private async waitForSlot(): Promise<void> {
    const wait = this.nextStartAt - this.now();
    if (wait > 0) {
      await this.sleep(wait);
    }
    this.nextStartAt = this.now() + this.minIntervalMs;
  }
}
