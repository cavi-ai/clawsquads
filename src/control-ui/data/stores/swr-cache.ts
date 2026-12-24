/** Stale-while-revalidate cache keyed by string. A value is fresh for `ttlMs` after its build
 * FINISHED (a build slower than the TTL is still served from cache once it lands). Past the TTL the
 * last good value is returned at once and one background rebuild runs per key.
 *
 * A result `usable` rejects (the source was down) is never the good value; it is kept as the
 * `fallback` with the time it landed. With no good value, the fallback is served for `ttlMs` with no
 * rebuild, so a down source is probed once per TTL, not once per call. A good value is served stale
 * only while it is younger than `maxStaleMs`; past that the newest fallback is served when it is
 * newer than the good value (the outage becomes visible), else the caller awaits a rebuild. With
 * `keepServing` that last case serves the good value once more while the rebuild runs behind it, so
 * only a key with no value, or an expired one, makes the caller wait.
 * A rebuild that throws keeps whatever was served before. A key with nothing to serve shares one
 * in-flight build between all callers, and that build's result (or error) goes to each of them.
 * A value is only ever served for the key it was built for.
 *
 * `expire(key)` makes the next `get` await a build that starts after the call; a build already in
 * flight is dropped (only the newest started build of a key may store its result). */
export type SwrCache<T> = {
  get(key: string): Promise<T>;
  /** The last good value for `key`, at any age; never starts a build. */
  peek(key: string): T | undefined;
  /** A non-polling reader must await a current result once a source expires. */
  getFresh(key: string): Promise<T>;
  peekFresh(key: string): T | undefined;
  /** The next `get` of `key` waits for a fresh build; `peek` keeps the last good value. */
  expire(key: string): void;
  /** Requires a fresh build for every previously requested key. */
  expireAll(): void;
};

export function createSwrCache<T>(
  ttlMs: number,
  build: (key: string) => Promise<T>,
  now: () => number = Date.now,
  usable: (value: T) => boolean = () => true,
  maxStaleMs: number = Infinity,
  keepServing: boolean = false,
): SwrCache<T> {
  type Stamped = { value: T; at: number };
  type Entry = { good?: Stamped; fallback?: Stamped; inflight?: Promise<T>; expired?: boolean };
  const entries = new Map<string, Entry>();
  const expire = (entry: Entry): void => {
    entry.expired = true;
    entry.inflight = undefined;
  };

  const start = (key: string, entry: Entry): Promise<T> => {
    let pending: Promise<T>;
    try {
      pending = build(key);
    } catch (error) {
      pending = Promise.reject(error);
    }
    entry.inflight = pending;
    const settle = () => {
      if (entry.inflight === pending) entry.inflight = undefined;
    };
    pending.then(
      (value) => {
        const newest = entry.inflight === pending;
        settle();
        if (!newest) return;
        if (entry.expired) entry.good = undefined;
        entry.expired = false;
        if (usable(value)) {
          entry.good = { value, at: now() };
          entry.fallback = undefined;
        } else {
          entry.fallback = { value, at: now() };
        }
      },
      settle,
    );
    return pending;
  };

  const peekFresh = (key: string) => {
    const entry = entries.get(key);
    return !entry?.expired && entry?.good && now() - entry.good.at < ttlMs ? entry.good.value : undefined;
  };
  return {
    peekFresh,
    getFresh(key) {
      const entry = entries.get(key);
      if (!entry) return this.get(key);
      const fresh = peekFresh(key);
      if (fresh !== undefined) return Promise.resolve(fresh);
      if (!entry.expired && entry.fallback && now() - entry.fallback.at < ttlMs) return Promise.resolve(entry.fallback.value);
      return entry.inflight ?? start(key, entry);
    },
    get(key) {
      let entry = entries.get(key);
      if (!entry) {
        entry = {};
        entries.set(key, entry);
      }
      const t = now();
      const { good, fallback } = entry;
      if (entry.expired) return entry.inflight ?? start(key, entry);
      if (good) {
        const last = fallback && fallback.at > good.at ? fallback : good;
        if (t - last.at >= ttlMs && !entry.inflight) {
          // The caller already has a value; a failed rebuild must not surface anywhere.
          start(key, entry).catch(() => undefined);
        }
        if (t - good.at < maxStaleMs) return Promise.resolve(good.value);
        if (fallback && fallback.at > good.at) return Promise.resolve(fallback.value);
        if (keepServing) return Promise.resolve(good.value);
        return entry.inflight ?? start(key, entry);
      }
      if (fallback && t - fallback.at < ttlMs) return Promise.resolve(fallback.value);
      return entry.inflight ?? start(key, entry);
    },
    peek(key) {
      return entries.get(key)?.good?.value;
    },
    expire(key) {
      const entry = entries.get(key);
      if (entry) expire(entry);
    },
    expireAll() {
      for (const entry of entries.values()) expire(entry);
    },
  };
}
