import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { ClawCommandResult, ClawCommandRunner } from "../../../src/runners/claws-add-runner.js";
import { inferPrivateRoot, runInferenceAction, type DirState, type InferenceDeps } from "../../../src/control-ui/inference/inference.js";

const UNSET = (key: string): ClawCommandResult => ({
  code: 1,
  stdout: "",
  stderr: JSON.stringify({ ok: false, error: { message: `Config path is valid but unset: ${key}.` } }),
});
const OK = (value: unknown): ClawCommandResult => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });

type Config = { wiki?: unknown; squadsDir?: string; workspace?: string; activeWork?: Record<string, number> | "unreadable" };

function fakeRun(config: Config, log: string[][] = []): ClawCommandRunner {
  return async (args) => {
    log.push(args);
    if (args[2] === "config.get") return OK({ hash: "wiki-revision", config: { plugins: { entries: { "memory-wiki": config.wiki } } } });
    if (args[2] === "config.patch") return OK({ ok: true, config: JSON.parse(JSON.parse(args[4]!).raw) });
    if (args[0] === "gateway" && args[1] === "call" && args[2] === "status") {
      if (config.activeWork === "unreadable") return { code: 1, stdout: "", stderr: "connect ECONNREFUSED" };
      return OK({ shutdownBudget: { activeWork: config.activeWork ?? { rootRequests: 0, pluginCalls: 0 } } });
    }
    if (args[0] === "config" && args[1] === "get") {
      const key = args[2]!;
      if (key === "plugins.entries.memory-wiki") return config.wiki === undefined ? UNSET(key) : OK(config.wiki);
      if (key === "plugins.entries.clawsquads.config.squadsDir") return config.squadsDir === undefined ? UNSET(key) : OK(config.squadsDir);
      if (key === "agents.defaults.workspace") return config.workspace === undefined ? UNSET(key) : OK(config.workspace);
    }
    return { code: 0, stdout: "{}", stderr: "" };
  };
}

function deps(config: Config, over: Partial<InferenceDeps> = {}, dirs: Record<string, DirState> = {}, log: string[][] = []): InferenceDeps {
  return {
    run: fakeRun(config, log),
    dirState: async (p) => dirs[p] ?? "missing",
    mkdir: vi.fn(async () => undefined),
    runningSquadsDir: "/state/squads",
    stateDir: "/state",
    homedir: "/home/u",
    ...over,
  };
}

describe("inference-status", () => {
  it("reports the default library location, squads folder and no office when nothing is configured", async () => {
    const result = await runInferenceAction(deps({}), "inference-status", {});
    expect(result).toMatchObject({
      ok: true,
      status: {
        library: { enabled: false, vaultPath: "/state/wiki/main", source: "default location", scope: "global", exists: false },
        squadsDir: { path: "/state/squads", source: "default location", exists: false },
        office: {},
      },
    });
  });

  it("names memory-wiki config as the source when vault.path is set, and flags an existing vault", async () => {
    const wiki = { enabled: true, config: { vault: { path: "~/notes" } } };
    const result = await runInferenceAction(deps({ wiki }, {}, { "/home/u/notes": "dir" }), "inference-status", {});
    expect(result).toMatchObject({ ok: true, status: { library: { enabled: true, vaultPath: "/home/u/notes", source: "memory-wiki config", exists: true } } });
  });

  it("reads the squads folder source and a saved path that differs from the running one", async () => {
    const result = await runInferenceAction(deps({ squadsDir: "/elsewhere/squads" }, {}, { "/state/squads": "dir" }), "inference-status", {});
    expect(result).toMatchObject({ ok: true, status: { squadsDir: { path: "/state/squads", source: "plugin config", exists: true, savedPath: "/elsewhere/squads" } } });
  });

  it("infers the office root from agents.defaults.workspace", async () => {
    const result = await runInferenceAction(deps({ workspace: "~/agents" }), "inference-status", {});
    expect(result).toMatchObject({ ok: true, status: { office: { hostWorkspace: "/home/u/agents", source: "agents.defaults.workspace" } } });
  });

  it("hands the memory-wiki config it read to onWikiConfig", async () => {
    const onWikiConfig = vi.fn();
    const wiki = { enabled: true };
    await runInferenceAction(deps({ wiki }, { onWikiConfig }), "inference-status", {});
    expect(onWikiConfig).toHaveBeenCalledWith({ plugins: { entries: { "memory-wiki": wiki } } });
  });
});

describe("inferPrivateRoot", () => {
  it("is <agents.defaults.workspace>/<squadId>, or undefined when unset or unreadable", async () => {
    expect(await inferPrivateRoot(fakeRun({ workspace: "/w/agents" }), "crew")).toBe("/w/agents/crew");
    expect(await inferPrivateRoot(fakeRun({}), "crew")).toBeUndefined();
    expect(await inferPrivateRoot(async () => ({ code: 1, stdout: "", stderr: "boom" }), "crew")).toBeUndefined();
  });
});

describe("library-link", () => {
  const wiki = { enabled: true, config: {} };
  const dirs: Record<string, DirState> = { "/lib/mine": "dir", "/lib/file": "file" };

  it("refuses without confirm, a relative path, a file and a missing folder", async () => {
    const d = deps({ wiki }, {}, dirs);
    expect(await runInferenceAction(d, "library-link", { path: "/lib/mine" })).toEqual({ ok: false, errors: ["library-link needs confirm:true"] });
    expect(await runInferenceAction(d, "library-link", { path: "lib/mine", confirm: true })).toEqual({ ok: false, errors: ["library-link path must be absolute"] });
    expect(await runInferenceAction(d, "library-link", { confirm: true })).toEqual({ ok: false, errors: ["library-link needs path"] });
    expect(await runInferenceAction(d, "library-link", { path: "/lib/file", confirm: true })).toEqual({ ok: false, errors: ["library-link path is a file, not a folder"] });
    expect(await runInferenceAction(d, "library-link", { path: "/lib/nope", confirm: true })).toEqual({ ok: false, errors: ["library-link folder not found"] });
    expect(await runInferenceAction(d, "library-link", { path: "/x".repeat(1100), confirm: true })).toMatchObject({ ok: false });
  });

  it("patches only the vault path on an enabled wiki with the gateway lease", async () => {
    const log: string[][] = [];
    const result = await runInferenceAction(deps({ wiki }, {}, dirs, log), "library-link", { path: "/lib/mine", confirm: true });
    expect(result).toMatchObject({ ok: true, key: "plugins.entries.memory-wiki.config.vault.path", value: "/lib/mine",
      status: { library: { vaultPath: "/lib/mine", enabled: true } } });
    const patch = JSON.parse(log.find((a) => a[2] === "config.patch")![4]!);
    expect(patch.baseHash).toBe("wiki-revision");
    expect(JSON.parse(patch.raw)).toEqual({ plugins: { entries: { "memory-wiki": { config: { vault: { path: "/lib/mine" } } } } } });
  });

  it("refuses a disabled memory-wiki unless enable:true, then enables and links it in one write", async () => {
    const off = { wiki: { enabled: false } };
    expect(await runInferenceAction(deps(off, {}, dirs), "library-link", { path: "/lib/mine", confirm: true })).toEqual({
      ok: false,
      errors: ["library-link: memory-wiki is disabled; confirm enabling it (enable:true) to continue"],
    });
    const log: string[][] = [];
    await runInferenceAction(deps(off, {}, dirs, log), "library-link", { path: "/lib/mine", confirm: true, enable: true });
    const patches = log.filter((a) => a[2] === "config.patch");
    expect(patches).toHaveLength(1);
    expect(JSON.parse(JSON.parse(patches[0]![4]!).raw).plugins.entries["memory-wiki"]).toEqual({
      enabled: true, config: { vault: { path: "/lib/mine" } },
    });
    expect(log.some((a) => a[1] === "enable" || a[1] === "set")).toBe(false);
  });

  it("returns a patch error without a second write", async () => {
    const run: ClawCommandRunner = async (args) =>
      args[2] === "config.patch" ? { code: 1, stdout: "", stderr: "schema refused" } : fakeRun({ wiki })(args);
    const result = await runInferenceAction(deps({ wiki }, { run }, dirs), "library-link", { path: "/lib/mine", confirm: true });
    expect(result).toMatchObject({ ok: false });
  });

  it("does not mutate an already linked vault or override host restrictions", async () => {
    const args = { path: "/lib/mine", confirm: true, enable: true };
    const log: string[][] = [];
    const linked = { enabled: true, config: { vault: { path: args.path } } };
    expect(await runInferenceAction(deps({ wiki: linked }, {}, dirs, log), "library-link", args)).toMatchObject({ ok: true });
    expect(log.map((a) => a[2])).toEqual(["status", "config.get"]);
    const restricted = deps({}, { callGateway: async () => ({ hash: "base", config: { plugins: { deny: ["memory-wiki"] } } }) as never }, dirs);
    expect(await runInferenceAction(restricted, "library-link", args)).toEqual({ ok: false, errors: ["library-link: memory-wiki is blocked by host plugin policy"] });
  });
});

describe("library-init", () => {
  it("does not enable the plugin if a per-agent vault has no target members", async () => {
    const log: string[][] = [];
    const wiki = { enabled: false, config: { vault: { scope: "agent" } } };
    expect(await runInferenceAction(deps({ wiki }, {}, {}, log), "library-init", { confirm: true, enable: true })).toMatchObject({ ok: false });
    expect(log.some((a) => a[1] === "enable" || a[0] === "wiki")).toBe(false);
  });

  it("refuses without confirm and without enable when memory-wiki is off", async () => {
    expect(await runInferenceAction(deps({}), "library-init", {})).toEqual({ ok: false, errors: ["library-init needs confirm:true"] });
    expect(await runInferenceAction(deps({}), "library-init", { confirm: true })).toMatchObject({ ok: false });
  });

  it("runs wiki init once for a global vault, after enabling memory-wiki when asked", async () => {
    const log: string[][] = [];
    const result = await runInferenceAction(deps({}, {}, {}, log), "library-init", { confirm: true, enable: true });
    expect(result).toMatchObject({ ok: true, initialized: 1 });
    expect(log).toContainEqual(["plugins", "enable", "memory-wiki"]);
    expect(log.filter((a) => a[0] === "wiki")).toEqual([["wiki", "init", "--json"]]);
  });

  it("runs wiki init per squad member for a per-agent vault, and refuses with no members", async () => {
    const wiki = { enabled: true, config: { vault: { scope: "agent" } } };
    const log: string[][] = [];
    await runInferenceAction(deps({ wiki }, { memberIds: () => ["a", "b"] }, {}, log), "library-init", { confirm: true });
    expect(log.filter((a) => a[0] === "wiki")).toEqual([
      ["wiki", "init", "--agent", "a", "--json"],
      ["wiki", "init", "--agent", "b", "--json"],
    ]);
    expect(await runInferenceAction(deps({ wiki }), "library-init", { confirm: true })).toMatchObject({ ok: false });
  });

  it("retries a global init with the squad's first member when the host has no default agent", async () => {
    const log: string[][] = [];
    const base = fakeRun({ wiki: { enabled: true } }, log);
    const run: ClawCommandRunner = async (args) =>
      args[0] === "wiki" && !args.includes("--agent")
        ? (log.push(args), { code: 1, stdout: "", stderr: "No default memory-wiki agent is configured. Pass --agent <id>" })
        : base(args);
    const result = await runInferenceAction(deps({}, { run, memberIds: () => ["lead", "b"] }), "library-init", { confirm: true });
    expect(result).toMatchObject({ ok: true });
    expect(log.filter((a) => a[0] === "wiki")).toEqual([
      ["wiki", "init", "--json"],
      ["wiki", "init", "--agent", "lead", "--json"],
    ]);
  });

  it("does not retry with no squad: the host's refusal is the answer", async () => {
    const run: ClawCommandRunner = async (args) =>
      args[0] === "wiki" ? { code: 1, stdout: "", stderr: "No default memory-wiki agent is configured." } : fakeRun({ wiki: { enabled: true } })(args);
    expect(await runInferenceAction(deps({}, { run }), "library-init", { confirm: true })).toEqual({
      ok: false,
      errors: [expect.stringContaining("No default memory-wiki agent")],
    });
  });

  it("reports a failed wiki init", async () => {
    const run: ClawCommandRunner = async (args) =>
      args[0] === "wiki" ? { code: 1, stdout: "", stderr: "init failed" } : fakeRun({ wiki: { enabled: true } })(args);
    expect(await runInferenceAction(deps({}, { run }), "library-init", { confirm: true })).toMatchObject({ ok: false });
  });
});

describe("squads-dir-set", () => {
  it("creates the folder first, then writes plugins.entries.clawsquads.config.squadsDir", async () => {
    const order: string[] = [];
    const log: string[][] = [];
    const d = deps({}, { mkdir: vi.fn(async (dir: string) => { order.push(`mkdir ${dir}`); return dir; }) }, {}, log);
    const baseRun = d.run;
    d.run = async (args) => {
      if (args[1] === "set") order.push("config set");
      return baseRun(args);
    };
    const result = await runInferenceAction(d, "squads-dir-set", { path: "/new/squads", confirm: true });
    expect(result).toMatchObject({ ok: true, key: "plugins.entries.clawsquads.config.squadsDir", value: "/new/squads" });
    expect(order).toEqual(["mkdir /new/squads", "config set"]);
    expect(log).toContainEqual(["config", "set", "plugins.entries.clawsquads.config.squadsDir", '"/new/squads"', "--strict-json"]);
  });

  it("refuses without confirm, a relative path, a NUL and a file; creates nothing", async () => {
    const mkdir = vi.fn(async () => undefined);
    const d = deps({}, { mkdir }, { "/f": "file" });
    expect(await runInferenceAction(d, "squads-dir-set", { path: "/a" })).toEqual({ ok: false, errors: ["squads-dir-set needs confirm:true"] });
    expect(await runInferenceAction(d, "squads-dir-set", { path: "a/b", confirm: true })).toEqual({ ok: false, errors: ["squads-dir-set path must be absolute"] });
    expect(await runInferenceAction(d, "squads-dir-set", { path: "/a\0b", confirm: true })).toMatchObject({ ok: false });
    expect(await runInferenceAction(d, "squads-dir-set", { path: "/f", confirm: true })).toEqual({ ok: false, errors: ["squads-dir-set path is a file, not a folder"] });
    expect(mkdir).not.toHaveBeenCalled();
  });

  // The host saves the key but defers the plugin reload while the previous generation retires; its CLI
  // then exits non-zero. The key reads back as saved, so the write is reported done, with the host's note.
  it("reports a save the host deferred as saved, and a refused save as an error", async () => {
    const DEFERRED = "config.patch saved but deferred: Plugin clawsquads reload is waiting for retained work";
    const run = (saved: boolean): ClawCommandRunner => {
      const base = fakeRun({});
      let written: string | undefined;
      return async (args) => {
        if (args[0] === "config" && args[1] === "set") {
          if (saved) written = JSON.parse(args[3]!) as string;
          return { code: 1, stdout: "", stderr: saved ? DEFERRED : "config.patch refused" };
        }
        if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.config.squadsDir" && written) return OK(written);
        return base(args);
      };
    };
    expect(await runInferenceAction(deps({}, { run: run(true) }), "squads-dir-set", { path: "/new/squads", confirm: true }))
      .toMatchObject({ ok: true, value: "/new/squads", deferred: expect.stringContaining("saved but deferred") });
    expect(await runInferenceAction(deps({}, { run: run(false) }), "squads-dir-set", { path: "/new/squads", confirm: true }))
      .toMatchObject({ ok: false, errors: [expect.stringContaining("refused")] });
  });

  it("does not touch existing squads: only mkdir and config set run", async () => {
    const log: string[][] = [];
    await runInferenceAction(deps({}, {}, {}, log), "squads-dir-set", { path: path.join("/", "n"), confirm: true });
    expect(log.map((a) => a[0] + " " + a[1]).filter((c) => !c.startsWith("config get") && !c.startsWith("gateway call"))).toEqual(["config set"]);
  });
});

describe("live plugin swap guard", () => {
  const dirs: Record<string, DirState> = { "/lib/mine": "dir" };
  const wiki = { enabled: true, config: {} };
  const writes = (log: string[][]) => log.filter((a) => a[2] === "config.patch" || (a[0] === "config" && a[1] === "set") || (a[0] === "plugins" && a[1] === "enable"));
  const BUSY = "gateway has work in flight (rootRequests=1); nothing written — try again when it is idle";

  it("library-link refuses with work in flight: no enable, no config set", async () => {
    const log: string[][] = [];
    const off = { wiki: { enabled: false }, activeWork: { rootRequests: 1, pluginCalls: 0 } };
    expect(await runInferenceAction(deps(off, {}, dirs, log), "library-link", { path: "/lib/mine", confirm: true, enable: true })).toEqual({ ok: false, errors: [BUSY] });
    expect(writes(log)).toEqual([]);
    expect(await runInferenceAction(deps({ wiki, activeWork: { rootRequests: 1 } }, {}, dirs, log), "library-link", { path: "/lib/mine", confirm: true })).toEqual({ ok: false, errors: [BUSY] });
    expect(writes(log)).toEqual([]);
  });

  it("squads-dir-set refuses with work in flight: no mkdir, no config set", async () => {
    const mkdir = vi.fn(async () => undefined);
    const log: string[][] = [];
    expect(await runInferenceAction(deps({ activeWork: { rootRequests: 1 } }, { mkdir }, {}, log), "squads-dir-set", { path: "/new/squads", confirm: true })).toEqual({ ok: false, errors: [BUSY] });
    expect(mkdir).not.toHaveBeenCalled();
    expect(writes(log)).toEqual([]);
  });

  it("library-init refuses to enable memory-wiki with work in flight, and runs wiki init on an enabled one", async () => {
    const log: string[][] = [];
    expect(await runInferenceAction(deps({ wiki: { enabled: false }, activeWork: { pluginCalls: 2 } }, {}, {}, log), "library-init", { confirm: true, enable: true })).toEqual({
      ok: false,
      errors: ["gateway has work in flight (pluginCalls=2); nothing written — try again when it is idle"],
    });
    expect(log.some((a) => a[0] === "wiki" || (a[0] === "plugins" && a[1] === "enable"))).toBe(false);
    const busyLog: string[][] = [];
    const busyEnabled = await runInferenceAction(deps({ wiki, activeWork: { rootRequests: 3 } }, {}, {}, busyLog), "library-init", { confirm: true });
    expect(busyEnabled).toMatchObject({ ok: true });
    expect(busyLog.some((a) => a[0] === "wiki" && a[1] === "init")).toBe(true);
  });

  it("discounts the panel's own request: one root request with one own request in flight is idle", async () => {
    const log: string[][] = [];
    const own = { ownRootRequests: () => 1 };
    expect(await runInferenceAction(deps({ wiki, activeWork: { rootRequests: 1 } }, own, dirs, log), "library-link", { path: "/lib/mine", confirm: true })).toMatchObject({ ok: true });
    expect(await runInferenceAction(deps({ wiki, activeWork: { rootRequests: 2 } }, own, dirs, log), "library-link", { path: "/lib/mine", confirm: true })).toEqual({
      ok: false,
      errors: [BUSY],
    });
  });

  it("an unreadable gateway status refuses the write", async () => {
    const log: string[][] = [];
    const result = await runInferenceAction(deps({ wiki, activeWork: "unreadable" }, {}, dirs, log), "library-link", { path: "/lib/mine", confirm: true });
    expect(result).toEqual({ ok: false, errors: ["gateway has work in flight (active work unreadable: gateway call status exited 1); nothing written — try again when it is idle"] });
    expect(writes(log)).toEqual([]);
  });

  it("an idle gateway lets library-link, library-init --enable and squads-dir-set write", async () => {
    const log: string[][] = [];
    const off = { wiki: { enabled: false } };
    expect(await runInferenceAction(deps(off, {}, dirs, log), "library-link", { path: "/lib/mine", confirm: true, enable: true })).toMatchObject({ ok: true });
    expect(await runInferenceAction(deps({}, {}, {}, log), "squads-dir-set", { path: "/new/squads", confirm: true })).toMatchObject({ ok: true });
    expect(writes(log).map((a) => a.slice(0, 3).join(" "))).toEqual(["gateway call config.patch", "config set plugins.entries.clawsquads.config.squadsDir"]);
  });
});

it("rejects an unknown action", async () => {
  expect(await runInferenceAction(deps({}), "nope", {})).toEqual({ ok: false, errors: ["unknown action"] });
});
