// What the live-data tests share: a squad, a host runner and a ledger held in memory.
import { onTestFinished } from "vitest";
import { openLedger, type Ledger } from "../../src/ledger/store.js";
import { type SquadManifest, parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";

export function testLedger(): Ledger {
  const ledger = openLedger(":memory:");
  onTestFinished(() => ledger.close());
  return ledger;
}

export function manifest(): SquadManifest {
  const r = parseSquadManifest({ schemaVersion: 1, id: "delivery-team", sharedDir: "/s/shared", privateRoot: "/s/private",
    coordinator: { id: "atlas" }, specialists: [{ id: "vale", domain: "delivery" }], ephemerals: [{ id: "scout", purpose: "p" }] });
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.manifest;
}

export const ok = (obj: unknown): ClawCommandResult => ({ code: 0, stdout: `[plugins] noise\n${JSON.stringify(obj)}`, stderr: "" });

export const workspaces = { atlas: "/s/private/atlas", vale: "/s/private/vale" };

export function runner(map: Record<string, ClawCommandResult | ((args: string[]) => ClawCommandResult | Promise<ClawCommandResult>)>) {
  const calls: string[][] = [];
  return {
    calls,
    run: async (args: string[]) => {
      calls.push(args);
      const key = args.slice(0, 2).join(" ");
      const hit = map[key] ?? map[args.join(" ")];
      if (!hit) return { code: 1, stdout: "", stderr: JSON.stringify({ error: { message: `unhandled ${args.join(" ")}` } }) };
      return typeof hit === "function" ? await hit(args) : hit;
    },
  };
}
