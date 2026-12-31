// Per-page write capability for the panel. A nonce is minted only inside a gateway-authenticated GET,
// lives ten minutes, is bound to the manifest it was minted for, and is spent on first use — so a
// POST from the sandboxed frame proves it came from a page the operator loaded, without ambient auth.
import { randomBytes, timingSafeEqual } from "node:crypto";

export const NONCE_TTL_MS = 600_000;
export const NONCE_MAX_PER_KEY = 128;

export type NonceStore = {
  mint(key: string): string;
  consume(key: string, nonce: string): boolean;
  /** Same checks as `consume` (length, timing-safe compare, TTL pruning) but does not remove the entry. */
  peek(key: string, token: string): boolean;
  size(key: string): number;
};

export function createNonceStore(o: { ttlMs?: number; max?: number; now?: () => number; random?: () => string } = {}): NonceStore {
  const ttl = o.ttlMs ?? NONCE_TTL_MS, max = o.max ?? NONCE_MAX_PER_KEY, now = o.now ?? Date.now;
  const random = o.random ?? (() => randomBytes(32).toString("base64url"));
  const byKey = new Map<string, Array<{ nonce: string; exp: number }>>();
  const prune = (key: string) => {
    const list = (byKey.get(key) ?? []).filter((e) => e.exp > now());
    while (list.length > max) list.shift();
    byKey.set(key, list);
    return list;
  };
  const matches = (expected: string, actual: string) => {
    if (expected.length !== actual.length) return false;
    const a = Buffer.from(expected);
    const b = Buffer.from(actual);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  return {
    mint(key) { const nonce = random(); prune(key).push({ nonce, exp: now() + ttl }); prune(key); return nonce; },
    consume(key, nonce) {
      if (typeof nonce !== "string" || nonce.length < 32) return false;
      const list = prune(key);
      const idx = list.findIndex((e) => matches(e.nonce, nonce));
      if (idx < 0) return false;
      list.splice(idx, 1);
      return true;
    },
    peek(key, token) {
      if (typeof token !== "string" || token.length < 32) return false;
      const list = prune(key);
      return list.some((e) => matches(e.nonce, token));
    },
    size(key) { return prune(key).length; },
  };
}
