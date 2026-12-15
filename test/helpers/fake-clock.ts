// A manual clock whose sleep advances time instantly, for deterministic timing tests.
export interface FakeClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  advance(ms: number): void;
  sleeps: number[];
}

export function createFakeClock(start = 1_000_000): FakeClock {
  let current = start;
  const sleeps: number[] = [];
  return {
    now: () => current,
    sleep: (ms) => {
      sleeps.push(ms);
      current += ms;
      return Promise.resolve();
    },
    advance: (ms) => {
      current += ms;
    },
    sleeps,
  };
}
