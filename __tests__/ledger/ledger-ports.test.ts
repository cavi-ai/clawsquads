import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openLedger } from "../../src/ledger/store.js";

const SRC = path.resolve(import.meta.dirname, "../../src");

function sourceLines(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceLines(full);
    if (!full.endsWith(".ts")) return [];
    return fs.readFileSync(full, "utf8").split("\n").map((text, index) => `${path.relative(SRC, full)}:${index + 1}: ${text.trim()}`);
  });
}

describe("ledger ports", () => {
  it("takes part of the ledger by port, with no pick of its methods and no method that may be missing", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-ports-"));
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));
    const methods = Object.entries(ledger).filter(([name, value]) => typeof value === "function" && name !== "close").map(([name]) => name);
    ledger.close();
    fs.rmSync(dir, { recursive: true, force: true });
    const names = methods.join("|");
    const optional = new RegExp(`\\b(${names})\\?(\\.\\(|\\(|: \\()|![\\w.?]*[lL]edger[\\w?]*\\.(${names})\\b(?!\\()`);
    const slices = sourceLines(SRC).filter((line) => /Pick<Ledger,|Partial<Ledger>/.test(line) || optional.test(line));
    expect(methods.length).toBeGreaterThan(20);
    expect(slices).toEqual([]);
  });
});
