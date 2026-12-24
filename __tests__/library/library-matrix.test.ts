import { describe, expect, it } from "vitest";

import { LIBRARY_APP_SOURCE } from "../../src/control-ui/library/library-app.js";
import { tabChunk } from "../helpers/tab-chunk.js";

const MATRIX_RUNTIME_SOURCE = tabChunk("library/library-app/matrix");

type Rnd = () => number;
type RainColumn = { x: number; row: number; every: number; tick: number; ch: string };
type Helpers = {
  matrixSeededRandom: (seed: number) => Rnd;
  matrixHash: (text: string) => number;
  matrixGlyphAt: (rnd: Rnd) => string;
  matrixRainColumns: (width: number, height: number, rnd: Rnd) => RainColumn[];
  matrixRainStep: (cols: RainColumn[], rows: number, rnd: Rnd) => Array<{ x: number; y: number; ch: string; head: boolean }>;
  matrixInitials: (label: unknown) => string;
  matrixCluster: (size: number, rnd: Rnd) => Array<{ ch: string; ox: number; oy: number }>;
  matrixDecryptFrame: (text: string, elapsedMs: number, rnd: Rnd) => string;
  matrixStaticField: (width: number, height: number, rnd: Rnd) => Array<{ x: number; y: number; ch: string }>;
};

const h = new Function(
  MATRIX_RUNTIME_SOURCE +
    "\nreturn { matrixSeededRandom: matrixSeededRandom, matrixHash: matrixHash, matrixGlyphAt: matrixGlyphAt, matrixRainColumns: matrixRainColumns, matrixRainStep: matrixRainStep, matrixInitials: matrixInitials, matrixCluster: matrixCluster, matrixDecryptFrame: matrixDecryptFrame, matrixStaticField: matrixStaticField };",
)() as Helpers;

const GLYPH = /^[0-9ｦ-ﾝ]$/;

describe("matrix runtime source", () => {
  it("is part of the library runtime", () => {
    expect(LIBRARY_APP_SOURCE).toContain("function matrixDecryptFrame(");
    expect(LIBRARY_APP_SOURCE).toContain("function libraryDrawRain(");
    expect(LIBRARY_APP_SOURCE).toContain("function libraryDrawMatrixBody(");
  });
});

describe("matrixSeededRandom", () => {
  it("repeats for a seed, differs across seeds, stays in [0,1)", () => {
    const a = h.matrixSeededRandom(7);
    const b = h.matrixSeededRandom(7);
    const seqA = Array.from({ length: 20 }, () => a());
    expect(seqA).toEqual(Array.from({ length: 20 }, () => b()));
    const other = h.matrixSeededRandom(8);
    expect(seqA).not.toEqual(Array.from({ length: 20 }, () => other()));
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
    expect(h.matrixHash("member:a")).toBe(h.matrixHash("member:a"));
    expect(h.matrixHash("member:a")).not.toBe(h.matrixHash("member:b"));
  });
});

describe("matrixGlyphAt", () => {
  it("only yields half-width katakana and digits, and covers both", () => {
    const rnd = h.matrixSeededRandom(1);
    const seen = Array.from({ length: 600 }, () => h.matrixGlyphAt(rnd));
    expect(seen.every((g) => GLYPH.test(g))).toBe(true);
    expect(seen.some((g) => /[0-9]/.test(g))).toBe(true);
    expect(seen.some((g) => /[ｦ-ﾝ]/.test(g))).toBe(true);
  });
});

describe("matrixRainColumns", () => {
  it("has one column per 16 px slot, each starting above the top with a glyph and a pace of one to three ticks", () => {
    const cols = h.matrixRainColumns(1280, 640, h.matrixSeededRandom(3));
    expect(cols).toHaveLength(80);
    cols.forEach((c, i) => {
      expect(c.x).toBe(i * 16);
      expect(c.row).toBeLessThanOrEqual(-1);
      expect(c.row).toBeGreaterThanOrEqual(-40);
      expect([1, 2, 3]).toContain(c.every);
      expect(c.tick).toBe(0);
      expect(GLYPH.test(c.ch)).toBe(true);
    });
  });
  it("is identical for a fixed seed, scales with width, caps at 160 columns and has none for a sliver", () => {
    expect(h.matrixRainColumns(640, 480, h.matrixSeededRandom(3))).toEqual(h.matrixRainColumns(640, 480, h.matrixSeededRandom(3)));
    expect(h.matrixRainColumns(640, 480, h.matrixSeededRandom(3))).toHaveLength(40);
    expect(h.matrixRainColumns(8000, 480, h.matrixSeededRandom(3))).toHaveLength(160);
    expect(h.matrixRainColumns(10, 480, h.matrixSeededRandom(3))).toEqual([]);
  });
});

describe("matrixRainStep", () => {
  it("moves a column one row down on its turn, painting the glyph it left and then its new head", () => {
    const cols: RainColumn[] = [{ x: 32, row: 3, every: 1, tick: 0, ch: "7" }];
    const draws = h.matrixRainStep(cols, 10, h.matrixSeededRandom(4));
    expect(draws).toHaveLength(2);
    expect(draws[0]).toEqual({ x: 32, y: 48, ch: "7", head: false });
    expect(draws[1]).toMatchObject({ x: 32, y: 64, head: true });
    expect(GLYPH.test(draws[1]!.ch)).toBe(true);
    expect(cols[0]).toMatchObject({ row: 4, ch: draws[1]!.ch, tick: 0 });
  });
  it("waits out a slower column's ticks before it moves", () => {
    const cols: RainColumn[] = [{ x: 0, row: 2, every: 3, tick: 0, ch: "7" }];
    const rnd = h.matrixSeededRandom(4);
    expect(h.matrixRainStep(cols, 10, rnd)).toEqual([]);
    expect(h.matrixRainStep(cols, 10, rnd)).toEqual([]);
    expect(cols[0]!.row).toBe(2);
    expect(h.matrixRainStep(cols, 10, rnd)).toHaveLength(2);
    expect(cols[0]!.row).toBe(3);
  });
  it("paints nothing above the top, and restarts a column that ran past the bottom above the top", () => {
    const above: RainColumn[] = [{ x: 0, row: -3, every: 1, tick: 0, ch: "7" }];
    expect(h.matrixRainStep(above, 10, h.matrixSeededRandom(4))).toEqual([]);
    expect(above[0]!.row).toBe(-2);
    const last: RainColumn[] = [{ x: 16, row: 9, every: 1, tick: 0, ch: "7" }];
    expect(h.matrixRainStep(last, 10, h.matrixSeededRandom(4))).toEqual([{ x: 16, y: 144, ch: "7", head: false }]);
    expect(last[0]!.row).toBeLessThan(0);
    expect(last[0]!.row).toBeGreaterThanOrEqual(-5);
    expect([1, 2, 3]).toContain(last[0]!.every);
  });
  it("paints at most two glyphs a column per tick, all on the 16 px grid inside the area, and keeps raining", () => {
    const rnd = h.matrixSeededRandom(6);
    const cols = h.matrixRainColumns(320, 160, rnd);
    let heads = 0;
    for (let tick = 0; tick < 300; tick += 1) {
      const draws = h.matrixRainStep(cols, 10, rnd);
      expect(draws.length).toBeLessThanOrEqual(cols.length * 2);
      for (const d of draws) {
        expect(d.x % 16).toBe(0);
        expect(d.x).toBeLessThan(320);
        expect(d.y % 16).toBe(0);
        expect(d.y).toBeGreaterThanOrEqual(0);
        expect(d.y).toBeLessThan(160);
        if (d.head) heads += 1;
      }
    }
    expect(heads).toBeGreaterThan(300);
  });
});

describe("matrixInitials", () => {
  it("takes the first letter of the first two words, or the first two letters of one word, in capitals", () => {
    expect(h.matrixInitials("Orion Lead")).toBe("OL");
    expect(h.matrixInitials("Brick")).toBe("BR");
    expect(h.matrixInitials("crew-atlas")).toBe("CA");
    expect(h.matrixInitials("plan.md")).toBe("PM");
    expect(h.matrixInitials("x")).toBe("X");
    expect(h.matrixInitials("7 seas")).toBe("7S");
  });
  it("answers ? for a label with no letter or digit", () => {
    expect(h.matrixInitials("")).toBe("?");
    expect(h.matrixInitials("  ·  ")).toBe("?");
    expect(h.matrixInitials(null)).toBe("?");
  });
});

describe("matrixCluster", () => {
  it("grows with body size between 3 and 40 glyphs, all inside the unit disc", () => {
    const small = h.matrixCluster(1, h.matrixSeededRandom(5));
    const big = h.matrixCluster(30, h.matrixSeededRandom(5));
    expect(small.length).toBe(6);
    expect(big.length).toBeGreaterThan(small.length);
    expect(h.matrixCluster(100000, h.matrixSeededRandom(5)).length).toBe(40);
    for (const g of big) {
      expect(GLYPH.test(g.ch)).toBe(true);
      expect(Math.hypot(g.ox, g.oy)).toBeLessThanOrEqual(1);
    }
    expect(h.matrixCluster(30, h.matrixSeededRandom(5))).toEqual(big);
  });
});

describe("matrixDecryptFrame", () => {
  const text = "Alpha beta gamma";
  const rnd = () => h.matrixSeededRandom(9);
  it("starts fully scrambled with whitespace kept, and equals the text from 500 ms on", () => {
    const first = h.matrixDecryptFrame(text, 0, rnd());
    expect(first).toHaveLength(text.length);
    expect(first).not.toBe(text);
    for (let i = 0; i < text.length; i++) {
      if (text[i] === " ") expect(first[i]).toBe(" ");
      else expect(GLYPH.test(first[i]!)).toBe(true);
    }
    expect(h.matrixDecryptFrame(text, 500, rnd())).toBe(text);
    expect(h.matrixDecryptFrame(text, 9000, rnd())).toBe(text);
  });
  it("resolves left to right: the prefix is final, the rest still scrambled", () => {
    const mid = h.matrixDecryptFrame(text, 250, rnd());
    const resolved = Math.floor(text.length / 2);
    expect(mid.slice(0, resolved)).toBe(text.slice(0, resolved));
    expect(mid.slice(resolved)).not.toBe(text.slice(resolved));
    const early = h.matrixDecryptFrame(text, 100, rnd());
    const later = h.matrixDecryptFrame(text, 400, rnd());
    expect(early.slice(0, 3)).toBe(text.slice(0, 3));
    expect(later.slice(0, 12)).toBe(text.slice(0, 12));
  });
});

describe("matrixStaticField", () => {
  it("is sparse, on the 16 px grid inside the area, capped at 400, and repeatable", () => {
    const field = h.matrixStaticField(1280, 960, h.matrixSeededRandom(2));
    expect(field.length).toBe(Math.floor(80 * 60 * 0.05));
    for (const f of field) {
      expect(f.x % 16).toBe(0);
      expect(f.x).toBeLessThan(1280);
      expect(f.y).toBeLessThanOrEqual(960);
      expect(GLYPH.test(f.ch)).toBe(true);
    }
    expect(h.matrixStaticField(1280, 960, h.matrixSeededRandom(2))).toEqual(field);
    expect(h.matrixStaticField(4000, 4000, h.matrixSeededRandom(2)).length).toBe(400);
  });
});
