import { describe, expect, it } from "vitest";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { buildLiveData } from "../../src/control-ui/data/live-data.js";
import { buildOpenShellAllowArgs, buildOpenShellHttpAllowArgs, httpRequestOf, parseDenials, readGuard, readSandboxDenials } from "../../src/host/openshell/openshell-guard.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";

const DENIED = "[1797801327.166] [sandbox] [OCSF ] [ocsf] NET:OPEN [MED] DENIED /usr/bin/curl(51) -> example.com:443 [policy:- engine:opa] [reason:endpoint example.com:443 is not allowed by any policy]";
const NOISE = [
  "[1797801326.438] [sandbox] [OCSF ] [ocsf] SSH:OPEN [INFO] ALLOWED",
  "[1797801326.407] [sandbox] [OCSF ] [ocsf] NET:OPEN [INFO] host.openshell.internal:17670",
  "[1797801326.391] [sandbox] [OCSF ] [ocsf] NET:LISTEN [INFO] 10.200.0.1:3128",
  "[1797801326.287] [sandbox] [OCSF ] [ocsf] CONFIG:VALIDATED [MED] L7 policy validation warning: claude_code.endpoints[0]: 'tls: terminate' is deprecated; TLS termination is now automatic. Use 'tls: skip' to disable.",
];
const LOG = [...NOISE, DENIED].join("\n");
const plugin = { command: "openshell" };
const ok = (obj: unknown): ClawCommandResult => ({ code: 0, stdout: JSON.stringify(obj), stderr: "" });
const container = (name: string, agent: string, backendId: string, lastUsedAtMs = 1) => ({ containerName: name, backendId, sessionKey: `agent:${agent}:main`, createdAtMs: 1, lastUsedAtMs, image: "i", running: false });

describe("parseDenials", () => {
  it("returns the one denied connection among the real log lines", () => {
    expect(parseDenials(LOG)).toEqual([
      { at: 1797801327166, binary: "/usr/bin/curl", host: "example.com", port: 443, reason: "endpoint example.com:443 is not allowed by any policy" },
    ]);
  });

  it("shows one curl that tried two addresses as one denial", () => {
    const log = [
      "[1797810540.862] [sandbox] [OCSF ] [ocsf] NET:REFUSE [MED] DENIED example.com [reason:policy_dns_ineligible]",
      "[1797810540.862] [sandbox] [OCSF ] [ocsf] NET:REFUSE [MED] DENIED example.com [reason:policy_dns_ineligible]",
      "[1797810540.868] [sandbox] [OCSF ] [ocsf] NET:OPEN [MED] DENIED /usr/bin/curl(139) -> example.com:443 [policy:- engine:opa] [reason:transparent_tcp_policy_denied]",
      "[1797810540.874] [sandbox] [OCSF ] [ocsf] NET:OPEN [MED] DENIED /usr/bin/curl(139) -> example.com:443 [policy:- engine:opa] [reason:transparent_tcp_policy_denied]",
      "[1797809976.456] [sandbox] [OCSF ] [ocsf] NET:REFUSE [LOW] DENIED api.github.com [reason:policy_dns_upstream_no_data]",
      "[1797809977.507] [sandbox] [OCSF ] [ocsf] NET:OPEN [INFO] ALLOWED /usr/bin/curl(78) -> api.github.com:443 [policy:github_read engine:opa]",
    ].join("\n");
    expect(parseDenials(log)).toEqual([
      { at: 1797810540868, binary: "/usr/bin/curl", host: "example.com", port: 443, reason: "transparent_tcp_policy_denied" },
    ]);
  });

  it("keeps denials that are far apart or from different programs", () => {
    const line = (t: string, bin: string) => `[${t}] [sandbox] [OCSF ] [ocsf] NET:OPEN [MED] DENIED ${bin}(1) -> example.com:443 [policy:- engine:opa] [reason:x]`;
    expect(parseDenials([line("1797810540.000", "/usr/bin/curl"), line("1797810545.000", "/usr/bin/curl")].join("\n"))).toHaveLength(2);
    expect(parseDenials([line("1797810540.000", "/usr/bin/curl"), line("1797810541.000", "/usr/bin/wget")].join("\n"))).toHaveLength(2);
  });

  it("returns a refused HTTP request with its method and path, and no allow rule", () => {
    const log = [
      "[1797988238.393] [sandbox] [OCSF ] [ocsf] HTTP:GET [INFO] ALLOWED GET https://api.github.com/zen [policy:custom_egress_1 engine:l7] [http_event_kind:decision request_sequence:1]",
      "[1797988309.048] [sandbox] [OCSF ] [ocsf] HTTP:POST [MED] DENIED POST https://api.github.com/markdown/raw?token=sample [policy:- engine:l7] [http_event_kind:decision request_sequence:1 reason=L7_REQUEST deny POST api.github.com:443/markdown/raw?token=sample]",
    ].join("\n");
    const denials = parseDenials(log);
    expect(denials).toEqual([
      {
        at: 1797988309048,
        binary: "",
        host: "api.github.com",
        port: 443,
        reason: "L7_REQUEST deny POST api.github.com:443/markdown/raw",
        method: "POST",
        path: "/markdown/raw",
      },
    ]);
    expect(buildOpenShellAllowArgs({ ...denials[0]!, sandbox: "oc-1" }, plugin)).toBeNull();
    expect(httpRequestOf(denials[0]!.reason)).toEqual({ method: "POST", path: "/markdown/raw" });
  });

  it("strips colour codes and ignores garbage", () => {
    const coloured = `\x1b[2m[1797801327.166]\x1b[0m [sandbox] [OCSF ] [ocsf] \x1b[33mNET:OPEN\x1b[0m [MED] DENIED /usr/bin/curl(51) -> example.com:443 [policy:- engine:opa] [reason:endpoint example.com:443 is not allowed by any policy]`;
    expect(parseDenials(coloured)).toHaveLength(1);
    expect(parseDenials("not a log\n\x00\nDENIED -> :")).toEqual([]);
  });
});

describe("readSandboxDenials", () => {
  it("returns one sandbox's denials with the member and session that own it", async () => {
    const calls: string[][] = [];
    const events = await readSandboxDenials(
      {
        exec: async (_file, args) => {
          calls.push(args);
          return { stdout: LOG, stderr: "" };
        },
        plugin,
      },
      { name: "sbx-1", member: "scout", sessionKey: "agent:scout:card-1" },
    );
    expect(calls).toEqual([["logs", "sbx-1", "--source", "sandbox", "--since", "24h", "-n", "400"]]);
    expect(events).toEqual([
      {
        at: 1797801327166,
        binary: "/usr/bin/curl",
        host: "example.com",
        port: 443,
        reason: "endpoint example.com:443 is not allowed by any policy",
        member: "scout",
        sandbox: "sbx-1",
        sessionKey: "agent:scout:card-1",
        allowable: true,
      },
    ]);
  });
});

describe("readGuard", () => {
  it("reads only the openshell sandboxes of the squad's members", async () => {
    const run = async () => ok({ containers: [container("sbx-docker", "atlas", "docker"), container("sbx-atlas", "atlas", "openshell"), container("sbx-other", "stranger", "openshell")] });
    const calls: string[][] = [];
    const exec = async (_file: string, args: string[]) => { calls.push(args); return { stdout: LOG, stderr: "" }; };
    const data = await readGuard({ run, exec, plugin, memberIds: ["atlas"] });
    expect(data.sandboxes).toBe(1);
    expect(data.events).toEqual([{
      at: 1797801327166, binary: "/usr/bin/curl", host: "example.com", port: 443,
      reason: "endpoint example.com:443 is not allowed by any policy", member: "atlas", sandbox: "sbx-atlas",
      sessionKey: "agent:atlas:main", allowable: true,
    }]);
    expect(calls).toEqual([["logs", "sbx-atlas", "--source", "sandbox", "--since", "24h", "-n", "400"]]);
  });

  it("passes the gateway and workspace through and keeps going when one sandbox fails", async () => {
    const run = async () => ok({ containers: [container("sbx-a", "atlas", "openshell", 2), container("sbx-b", "vale", "openshell", 1)] });
    const calls: string[][] = [];
    const exec = async (_file: string, args: string[]) => {
      calls.push(args);
      if (args.includes("sbx-a")) throw new Error("gateway unreachable");
      return { stdout: LOG, stderr: "" };
    };
    const data = await readGuard({ run, exec, plugin: { command: "openshell", gateway: "gw", workspace: "ws" }, memberIds: ["atlas", "vale"] });
    expect(data.sandboxes).toBe(2);
    expect(data.events.map((e) => [e.member, e.sandbox])).toEqual([["vale", "sbx-b"]]);
    expect(calls[0]!.slice(0, 5)).toEqual(["--gateway", "gw", "--workspace", "ws", "logs"]);
  });

  it("throws the command's message when the registry cannot be listed", async () => {
    const run = async () => ({ code: 1, stdout: "", stderr: JSON.stringify({ error: { message: "gateway down" } }) });
    await expect(readGuard({ run, exec: async () => ({ stdout: "", stderr: "" }), plugin, memberIds: ["atlas"] })).rejects.toThrow("gateway down");
  });

  it("picks up updated OpenShell gateway/workspace from a dynamic plugin resolver", async () => {
    let gw = "old";
    const run = async () => ok({ containers: [container("sbx-a", "atlas", "openshell", 2)] });
    const seen: string[][] = [];
    const exec = async (_file: string, args: string[]) => { seen.push(args); return { stdout: LOG, stderr: "" }; };
    const resolver = async () => ({ command: "openshell", gateway: gw });
    await readGuard({ run, exec, plugin: resolver, memberIds: ["atlas"] });
    gw = "new";
    await readGuard({ run, exec, plugin: resolver, memberIds: ["atlas"] });
    expect(seen[0]!.slice(0, 2)).toEqual(["--gateway", "old"]);
    expect(seen[1]!.slice(0, 2)).toEqual(["--gateway", "new"]);
  });

  it("forwards --gateway-endpoint to the log read and builds safe allow arguments", async () => {
    const run = async () => ok({ containers: [container("sbx-a", "atlas", "openshell", 2)] });
    const seen: string[][] = [];
    const exec = async (_file: string, args: string[]) => { seen.push(args); return { stdout: LOG, stderr: "" }; };
    const remote = { command: "/usr/local/bin/openshell", gatewayEndpoint: "https://gw.local:17670", workspace: "ws" };
    await readGuard({ run, exec, plugin: remote, memberIds: ["atlas"] });
    expect(seen[0]!.slice(0, 5)).toEqual(["--gateway-endpoint", "https://gw.local:17670", "--workspace", "ws", "logs"]);
    const event = { sandbox: "sbx-a", host: "example.com", port: 443, binary: "/usr/bin/curl", reason: "transparent_tcp_policy_denied" };
    expect(buildOpenShellAllowArgs(event, remote)).toEqual([
      "--gateway-endpoint", "https://gw.local:17670", "--workspace", "ws", "policy", "update", "sbx-a",
      "--binary", "/usr/bin/curl", "--add-endpoint", "example.com:443:read-only:rest:enforce", "--wait",
    ]);
    for (const bad of [{ host: "bad host" }, { binary: "curl" }, { port: 70000 }, { sandbox: "-x" }, { reason: "credential_endpoint_mismatch" }]) {
      expect(buildOpenShellAllowArgs({ ...event, ...bad }, remote)).toBeNull();
    }
  });
});

function manifest(): SquadManifest {
  const r = parseSquadManifest({ schemaVersion: 1, id: "delivery-team", sharedDir: "/s/shared", privateRoot: "/s/private", coordinator: { id: "atlas" }, specialists: [{ id: "vale", domain: "delivery" }] });
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.manifest;
}
const empty = async (args: string[]): Promise<ClawCommandResult> => {
  if (args[0] === "agents") return ok({ agents: [] });
  if (args[0] === "workboard") return ok({ cards: [] });
  return ok({});
};
const workspaces = { atlas: "/s/private/atlas", vale: "/s/private/vale" };

describe("live data guard source", () => {
  it("has no guard key without an openshell member", async () => {
    let called = 0;
    const hostConfig = { agents: { defaults: { sandbox: { mode: "all", docker: { image: "img:1" } } } } };
    const live = await buildLiveData(manifest(), workspaces, { run: empty, hostConfig: () => hostConfig, probeImage: async () => true, readGuard: async () => { called += 1; return { events: [], sandboxes: 0 }; } });
    expect("guard" in live).toBe(false);
    expect(called).toBe(0);
  });

  it("carries the blocked actions when a member runs in openshell, and reuses them for 60 seconds", async () => {
    let called = 0;
    let t = 1_000_000;
    const hostConfig = { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } };
    const readGuardStub = async (ids: string[]) => { called += 1; return { events: parseDenials(LOG).map((d) => ({ ...d, member: ids[0]!, sandbox: "sbx" })), sandboxes: 1 }; };
    const deps = { run: empty, now: () => t, hostConfig: () => hostConfig, probeImage: async () => true, probeOpenShell: async () => "ready" as const, readGuard: readGuardStub };
    const live = await buildLiveData(manifest(), workspaces, deps);
    expect(live.guard).toMatchObject({ ok: true, data: { sandboxes: 1, events: [{ member: "atlas", host: "example.com" }] } });
    t += 30_000;
    await buildLiveData(manifest(), workspaces, deps);
    expect(called).toBe(1);
    t += 31_000;
    await buildLiveData(manifest(), workspaces, deps);
    expect(called).toBe(2);
  });

  it("a failing guard read degrades only the guard source", async () => {
    const hostConfig = { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } };
    const live = await buildLiveData(manifest(), workspaces, { run: empty, hostConfig: () => hostConfig, probeImage: async () => true, probeOpenShell: async () => "ready", readGuard: async () => { throw new Error("boom"); } });
    expect(live.guard).toMatchObject({ ok: false, reason: "boom" });
    expect(live.cards.ok).toBe(true);
  });
});

describe("buildOpenShellAllowArgs options & buildOpenShellHttpAllowArgs", () => {
  it("supports optional access and protocol on buildOpenShellAllowArgs", () => {
    const event = { sandbox: "sbx-a", host: "api.example.com", port: 443, binary: "/usr/bin/curl", reason: "transparent_tcp_policy_denied" };
    expect(buildOpenShellAllowArgs(event, plugin, { access: "read-write", protocol: "websocket" })).toEqual([
      "policy",
      "update",
      "sbx-a",
      "--binary",
      "/usr/bin/curl",
      "--add-endpoint",
      "api.example.com:443:read-write:websocket:enforce",
      "--wait",
    ]);
  });

  it("builds safe L7 HTTP allow args and rejects injection/traversal inputs", () => {
    const base = {
      sandbox: "sbx-a",
      host: "api.github.com",
      port: 443,
      method: "POST",
      path: "/repos/org/repo/issues",
      reason: "L7_REQUEST deny POST api.github.com:443/repos/org/repo/issues",
    };
    expect(buildOpenShellHttpAllowArgs(base, plugin, { ruleName: "github_api", binaries: ["/usr/bin/gh"] })).toEqual([
      "policy",
      "update",
      "sbx-a",
      "--rule-name",
      "github_api",
      "--binary",
      "/usr/bin/gh",
      "--add-allow",
      "api.github.com:443:POST:/repos/org/repo/issues",
      "--wait",
    ]);
    expect(buildOpenShellHttpAllowArgs(base, plugin, { ruleName: "github_api", anyBinary: true })).toContain("--any-binary");
    expect(buildOpenShellHttpAllowArgs(base, plugin, { ruleName: "github_api" })).toBeNull();
    expect(buildOpenShellHttpAllowArgs(base, plugin, { ruleName: "bad rule", anyBinary: true })).toBeNull();
    expect(buildOpenShellHttpAllowArgs({ ...base, path: "/repos/../admin" }, plugin, { ruleName: "r1", anyBinary: true })).toBeNull();
    expect(buildOpenShellHttpAllowArgs({ ...base, path: "/repos/x?token=1" }, plugin, { ruleName: "r1", anyBinary: true })).toBeNull();
    expect(buildOpenShellHttpAllowArgs({
      ...base,
      path: "/repos/*",
      reason: "L7_REQUEST deny POST api.github.com:443/repos/*",
    }, plugin, { ruleName: "r1", binaries: ["/usr/bin/gh"] })).toBeNull();
    expect(buildOpenShellHttpAllowArgs({ ...base, reason: "unrelated event" }, plugin, {
      ruleName: "r1", binaries: ["/usr/bin/gh"],
    })).toBeNull();
    expect(buildOpenShellHttpAllowArgs({ ...base, method: "TRACE" }, plugin, { ruleName: "r1", anyBinary: true })).toBeNull();
  });
});
