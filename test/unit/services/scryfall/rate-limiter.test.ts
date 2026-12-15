import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../../../../src/services/scryfall/rate-limiter.ts';
import { createFakeClock } from '../../../helpers/fake-clock.ts';

function gaps(times: number[]): number[] {
  return times.slice(1).map((time, index) => time - (times[index] ?? 0));
}

describe('RateLimiter', () => {
  it.each([100, 500])('starts calls at least %d ms apart, in order', async (interval) => {
    const clock = createFakeClock();
    const limiter = new RateLimiter(interval, clock.now, clock.sleep);
    const starts: { index: number; at: number }[] = [];
    await Promise.all(
      [0, 1, 2, 3, 4].map((index) =>
        limiter.schedule(() => {
          starts.push({ index, at: clock.now() });
          return Promise.resolve(index);
        }),
      ),
    );
    expect(starts.map((start) => start.index)).toEqual([0, 1, 2, 3, 4]);
    for (const gap of gaps(starts.map((start) => start.at))) {
      expect(gap).toBeGreaterThanOrEqual(interval);
    }
  });

  it('does not wait when the interval has already passed', async () => {
    const clock = createFakeClock();
    const limiter = new RateLimiter(100, clock.now, clock.sleep);
    await limiter.schedule(() => Promise.resolve());
    clock.advance(250);
    await limiter.schedule(() => Promise.resolve());
    expect(clock.sleeps).toEqual([]);
  });

  it('only waits for the remaining part of the interval', async () => {
    const clock = createFakeClock();
    const limiter = new RateLimiter(100, clock.now, clock.sleep);
    await limiter.schedule(() => Promise.resolve());
    clock.advance(30);
    await limiter.schedule(() => Promise.resolve());
    expect(clock.sleeps).toEqual([70]);
  });

  it('keeps going after a rejected call', async () => {
    const clock = createFakeClock();
    const limiter = new RateLimiter(100, clock.now, clock.sleep);
    const failing = limiter.schedule(() => Promise.reject(new Error('boom')));
    const next = limiter.schedule(() => Promise.resolve('ok'));
    await expect(failing).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ok');
  });

  it('returns the value of the scheduled call', async () => {
    const limiter = new RateLimiter(100);
    await expect(limiter.schedule(() => Promise.resolve(42))).resolves.toBe(42);
  });
});

describe('RateLimiter queue limits', () => {
  it('drops a waiter whose signal aborted, without using its slot', async () => {
    const clock = createFakeClock();
    const limiter = new RateLimiter(100, clock.now, clock.sleep);
    const controller = new AbortController();
    const calls: string[] = [];
    const first = limiter.schedule(() => Promise.resolve(calls.push('first')));
    const cancelled = limiter.schedule(
      () => Promise.resolve(calls.push('cancelled')),
      controller.signal,
    );
    controller.abort('client cancelled');
    const third = limiter.schedule(() => Promise.resolve(calls.push('third')));
    await first;
    await expect(cancelled).rejects.toBe('client cancelled');
    await third;
    expect(calls).toEqual(['first', 'third']);
    // Only one 100 ms wait: the cancelled waiter took no slot.
    expect(clock.sleeps).toEqual([100]);
  });

  it('rejects with SCRYFALL_RATE_LIMITED when too many calls are waiting', async () => {
    const limiter = new RateLimiter(
      100,
      () => 0,
      () => new Promise(() => {}),
      2,
    );
    void limiter.schedule(() => Promise.resolve());
    void limiter.schedule(() => Promise.resolve());
    await expect(limiter.schedule(() => Promise.resolve())).rejects.toMatchObject({
      code: 'SCRYFALL_RATE_LIMITED',
    });
  });
});
