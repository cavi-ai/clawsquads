import { describe, expect, it, vi } from "vitest";
import { createNonceStore } from "../../../src/control-ui/data/stores/nonce-store.js";

describe("createNonceStore", () => {
  it("mints 43+ char url-safe nonces that consume exactly once", () => {
    const s = createNonceStore();
    const n = s.mint("/m.json");
    expect(n).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(s.consume("/m.json", n)).toBe(true);
    expect(s.consume("/m.json", n)).toBe(false);
  });
  it("binds a nonce to its key", () => {
    const s = createNonceStore();
    const n = s.mint("/a.json");
    expect(s.consume("/b.json", n)).toBe(false);
    expect(s.consume("/a.json", n)).toBe(true);
  });
  it("expires after the TTL", () => {
    let t = 0;
    const s = createNonceStore({ ttlMs: 100, now: () => t });
    const n = s.mint("k");
    t = 101;
    expect(s.consume("k", n)).toBe(false);
  });
  it("caps outstanding nonces per key, evicting the oldest", () => {
    const s = createNonceStore({ max: 2 });
    const a = s.mint("k"), b = s.mint("k"), c = s.mint("k");
    expect(s.size("k")).toBe(2);
    expect(s.consume("k", a)).toBe(false);
    expect(s.consume("k", b)).toBe(true);
    expect(s.consume("k", c)).toBe(true);
  });
  it("retains up to 128 live nonces per key by default", () => {
    const s = createNonceStore();
    const minted = Array.from({ length: 129 }, () => s.mint("default-key"));
    expect(s.size("default-key")).toBe(128);
    expect(s.consume("default-key", minted[0]!)).toBe(false);
    expect(s.consume("default-key", minted[1]!)).toBe(true);
    expect(s.consume("default-key", minted[128]!)).toBe(true);
  });
  it("rejects garbage", () => {
    const s = createNonceStore();
    expect(s.consume("k", "")).toBe(false);
    expect(s.consume("k", "x".repeat(10))).toBe(false);
  });

  it("rejects same-char-length non-ASCII strings without throwing RangeError", () => {
    const s = createNonceStore();
    const minted = s.mint("k");
    const nonAscii = "é".repeat(minted.length);
    expect(nonAscii.length).toBe(minted.length);
    expect(Buffer.byteLength(nonAscii)).toBeGreaterThan(Buffer.byteLength(minted));
    expect(s.peek("k", nonAscii)).toBe(false);
    expect(s.consume("k", nonAscii)).toBe(false);
    expect(s.consume("k", minted)).toBe(true);
  });

  it("rejects oversized input without encoding it", () => {
    const store = createNonceStore();
    const valid = store.mint("k");
    const oversized = "a".repeat(256 * 1024);
    const encode = vi.spyOn(Buffer, "from");
    try {
      expect(store.peek("k", oversized)).toBe(false);
      expect(store.consume("k", oversized)).toBe(false);
      expect(encode.mock.calls.some(([input]) => input === oversized)).toBe(false);
    } finally {
      encode.mockRestore();
    }
    expect(store.consume("k", valid)).toBe(true);
  });

  describe("peek", () => {
    it("returns true for a live token without consuming it", () => {
      const s = createNonceStore();
      const n = s.mint("/m.json");
      expect(s.peek("/m.json", n)).toBe(true);
      expect(s.peek("/m.json", n)).toBe(true);
      expect(s.consume("/m.json", n)).toBe(true);
    });
    it("returns false for an unknown token", () => {
      const s = createNonceStore();
      s.mint("/m.json");
      expect(s.peek("/m.json", "z".repeat(43))).toBe(false);
    });
    it("returns false for an expired token", () => {
      let t = 0;
      const s = createNonceStore({ ttlMs: 100, now: () => t });
      const n = s.mint("k");
      t = 101;
      expect(s.peek("k", n)).toBe(false);
    });
    it("returns false for the wrong key", () => {
      const s = createNonceStore();
      const n = s.mint("/a.json");
      expect(s.peek("/b.json", n)).toBe(false);
    });
    it("returns false for garbage", () => {
      const s = createNonceStore();
      s.mint("k");
      expect(s.peek("k", "")).toBe(false);
      expect(s.peek("k", "x".repeat(10))).toBe(false);
    });
  });
});
