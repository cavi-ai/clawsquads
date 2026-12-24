// Per-squad async mutex and single-flight coalescing helpers so:
// - Concurrent writes to the same squad serialize cleanly (zero lost updates / stale overwrites).
// - Separate squads run completely in parallel (zero cross-squad blocking).
// - Duplicate concurrent workflow starts/approvals/grades share one execution.

export type KeyedMutex = {
  runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T>;
  isLocked(key: string): boolean;
};

export function createKeyedMutex(): KeyedMutex {
  const queues = new Map<string, Promise<unknown>>();
  return {
    async runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
      const prior = queues.get(key) ?? Promise.resolve();
      const next = prior.catch(() => undefined).then(fn);
      queues.set(key, next);
      try {
        return await next;
      } finally {
        if (queues.get(key) === next) queues.delete(key);
      }
    },
    isLocked(key: string): boolean {
      return queues.has(key);
    },
  };
}

export type SingleFlight = {
  run<T>(key: string, fn: () => Promise<T>): Promise<{ value: T; coalesced: boolean }>;
  inFlight(key: string): boolean;
};

export function createSingleFlight(): SingleFlight {
  const active = new Map<string, Promise<unknown>>();
  return {
    async run<T>(key: string, fn: () => Promise<T>): Promise<{ value: T; coalesced: boolean }> {
      const existing = active.get(key) as Promise<T> | undefined;
      if (existing) {
        return { value: await existing, coalesced: true };
      }
      let promise: Promise<T>;
      try {
        promise = fn();
      } catch (error) {
        return Promise.reject(error);
      }
      active.set(key, promise);
      try {
        return { value: await promise, coalesced: false };
      } finally {
        if (active.get(key) === promise) active.delete(key);
      }
    },
    inFlight(key: string): boolean {
      return active.has(key);
    },
  };
}
