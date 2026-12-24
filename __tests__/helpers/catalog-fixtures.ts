// What the catalog tests share: a squad, its build options and a host runner with nothing configured.
import type { BuildCatalogOptions } from "../../src/control-ui/data/catalog.js";
import type { SquadListItem } from "../../src/control-ui/panel/panel-data.js";
import { type SquadManifest, parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";

export function manifest(): SquadManifest {
  const r = parseSquadManifest({
    schemaVersion: 1, id: "squad-a", sharedDir: "/s/shared", privateRoot: "/s/private",
    coordinator: { id: "atlas" }, specialists: [{ id: "vale", domain: "delivery" }],
  });
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.manifest;
}

export const baseOptions = (over: Partial<BuildCatalogOptions> = {}): BuildCatalogOptions => ({
  manifest: null,
  squads: [] as SquadListItem[],
  squadMembers: {},
  squadsDir: "/s",
  home: "",
  presets: [],
  ...over,
});

export const ok = (obj: unknown): ClawCommandResult => ({ code: 0, stdout: JSON.stringify(obj), stderr: "" });

export const cfgUnset = (path: string): ClawCommandResult => ({
  code: 1,
  stdout: JSON.stringify({ ok: false, error: { type: "cli_error", message: `Config path is valid but unset: ${path}.` } }),
  stderr: "",
});

export const fail = (message: string): ClawCommandResult => ({ code: 1, stdout: "", stderr: JSON.stringify({ error: { message } }) });

/** Keyed like live-data's test runner, except `config get <path>` is matched on the full path so
 * the three defaults calls (model/sandbox/workspace) can each answer differently. */
export function runner(handlers: Record<string, ClawCommandResult | ((args: string[]) => ClawCommandResult | Promise<ClawCommandResult>)>) {
  const calls: string[][] = [];
  return {
    calls,
    run: async (args: string[]): Promise<ClawCommandResult> => {
      calls.push(args);
      const key = args[0] === "config" && args[1] === "get" ? `config get ${args[2]}` : args.slice(0, 2).join(" ");
      const hit = handlers[key];
      if (!hit) return { code: 1, stdout: "", stderr: JSON.stringify({ error: { message: `unhandled ${args.join(" ")}` } }) };
      return typeof hit === "function" ? await hit(args) : hit;
    },
  };
}

export const defaultsUnset = {
  "config get agents.defaults.model": cfgUnset("agents.defaults.model"),
  "config get agents.defaults.sandbox": cfgUnset("agents.defaults.sandbox"),
  "config get agents.defaults.workspace": cfgUnset("agents.defaults.workspace"),
  "config get plugins.entries.openshell": cfgUnset("plugins.entries.openshell"),
};

export const modelsDoc = (...keys: string[]) =>
  ok({ models: keys.map((key) => ({ key, name: key, available: true, local: false, tags: ["configured"] })) });

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

/** Resolves to "pending" when `promise` is still unsettled after the microtask queue drains. */
export async function settledOrPending<T>(promise: Promise<T>): Promise<T | "pending"> {
  return Promise.race([promise, new Promise<"pending">((r) => setTimeout(() => r("pending"), 20))]);
}
