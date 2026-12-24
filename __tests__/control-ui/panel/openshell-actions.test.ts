import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openLedger } from "../../../src/ledger/store.js";
import { writeManifestAtomic } from "../../../src/manifest/manifest-write.js";
import { runPanelAction } from "../../../src/control-ui/panel/panel-actions.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { backingAgentId } from "../../../src/profiles/ephemeral/ephemeral-backing.js";
import { runSquadDoctor } from "../../../src/squad/health/squad-doctor.js";
import { createSquadRegistry } from "../../../src/squad/squad-registry.js";

const roots: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-os-act-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

function osManifest(sharedDir: string): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "os-squad",
    sharedDir,
    privateRoot: path.join(path.dirname(sharedDir), "private"),
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [
      { id: "dev", role: "builder", domain: "code", openshellPolicy: { presets: ["github"] } },
    ],
    sandbox: { enabled: true, backend: "openshell" },
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("OpenShell policy panel actions", () => {
  it("writes, lints, and applies OpenShell policies through runPanelAction", async () => {
    const root = await tempDir();
    const sharedDir = path.join(root, "shared");
    const manifest = osManifest(sharedDir);
    const execCalls: string[][] = [];
    const deps = {
      registry: createSquadRegistry({ squadsDir: root }),
      run: async () => ({
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          containers: [{ containerName: "sb-dev", backendId: "openshell", sessionKey: "agent:dev:main", running: true }],
        }),
      }),
      getManifest: () => manifest,
      manifestPath: path.join(root, "squad.json"),
      identitySet: async () => ({ ok: true as const, host: "skipped" as const }),
      upsertBoard: async () => ({ ok: true as const }),
      createCard: async () => ({ ok: true as const, cardId: "c1" }),
      createLinkedCard: async () => ({ ok: true as const, cardId: "c2" }),
      mkdir: async () => undefined,
      writeNewFile: async () => {},
      getLiveCards: async () => [],
      readHostConfig: () => ({ plugins: { entries: { openshell: { enabled: true, config: { command: "openshell" } } } } }),
      exec: async (_file: string, args: string[]) => {
        execCalls.push(args);
        if (args.includes("get")) return { stdout: JSON.stringify({ policy: { version: 1 } }), stderr: "" };
        return { stdout: "Policy is valid", stderr: "" };
      },
    };

    const written = await runPanelAction(deps, "openshell-policies-write", {});
    expect(written.ok).toBe(true);
    expect((written.files as string[]).length).toBe(3);

    const linted = await runPanelAction(deps, "openshell-policies-lint", {});
    expect(linted.ok).toBe(true);
    expect(linted.allPassed).toBe(true);
    expect((linted.results as Array<{ memberId: string }>).map((r) => r.memberId)).toEqual([
      "lead",
      "dev",
      "squad-policy",
    ]);

    const applied = await runPanelAction(deps, "openshell-policies-apply", {});
    expect(applied.ok).toBe(true);
    expect(applied.sandboxes).toBe(1);
    expect((applied.applied as unknown[]).length).toBe(1);
    expect(execCalls.at(-1)?.slice(0, 3)).toEqual(["policy", "set", "sb-dev"]);
  });
});

describe("openshell-allow", () => {
  const request = { member: "dev", sandbox: "sb-dev", host: "example.com", port: 443, binary: "/usr/bin/curl" };

  async function setup(reason = "transparent_tcp_policy_denied", ephemeral: false | "backed" | "unbacked" = false) {
    const root = await tempDir();
    const manifestPath = path.join(root, "squad.json");
    const manifest = osManifest(path.join(root, "shared"));
    if (ephemeral) {
      manifest.ephemerals.push({
        id: "scout", purpose: "Read-only survey",
        ...(ephemeral === "backed" ? { isolation: "backing" as const, tools: { allow: ["read"] } } : {}),
        openshellPolicy: { allowEndpoints: [{ host: "example.com", port: 443, binaries: ["/usr/bin/curl"], protocol: "rest", access: "read-only" }] },
      });
    }
    await writeManifestAtomic(manifestPath, manifest);
    const agent = ephemeral ? backingAgentId(manifest.id, "scout") : "dev";
    const execCalls: Array<[string, string[]]> = [];
    const ledger = openLedger(path.join(root, "ledger.sqlite"));
    ledger.recordGuardDenials([{ ...request, member: agent, at: 1_000, reason }]);
    const decisions = () => ledger.listGuardDenials([agent], 0).map((row) => row.decision);
    let writes = 0;
    const read = async () => {
      const parsed = parseSquadManifest(JSON.parse(await fs.readFile(manifestPath, "utf8")));
      if (!parsed.ok) throw new Error(parsed.errors.join("; "));
      return parsed.manifest;
    };
    const act = async (args: Record<string, unknown>, action = "openshell-allow") => {
      const manifest = await read();
      return runPanelAction({
        registry: createSquadRegistry({ squadsDir: root, extraManifestPaths: () => [manifestPath] }),
        run: async () => ({ code: 0, stderr: "", stdout: JSON.stringify({ containers: [{ containerName: "sb-dev", backendId: "openshell", sessionKey: `agent:${agent}:main`, running: true }] }) }),
        getManifest: () => manifest,
        manifestPath,
        identitySet: async () => ({ ok: true as const, host: "skipped" as const }),
        upsertBoard: async () => ({ ok: true as const }),
        createCard: async () => ({ ok: true as const, cardId: "c1" }),
        createLinkedCard: async () => ({ ok: true as const, cardId: "c2" }),
        mkdir: async () => undefined,
        writeNewFile: async () => {},
        getLiveCards: async () => [],
        readHostConfig: () => ({}),
        exec: async (file: string, argv: string[]) => {
          execCalls.push([file, argv]);
          return { stdout: argv.includes("get") ? JSON.stringify({ policy: { version: 1 } }) : "", stderr: "" };
        },
        writeManifest: async (target: string, next: SquadManifest) => { writes += 1; await writeManifestAtomic(target, next); },
        ledger,
      }, action, args);
    };
    return { manifestPath, execCalls, decisions, act, read, writes: () => writes };
  }

  it("stops manual policy changes before touching an agent claimed by another squad", async () => {
    const t = await setup();
    const dir = path.join(path.dirname(t.manifestPath), "other");
    await fs.mkdir(dir);
    const other = osManifest(path.join(dir, "shared"));
    other.id = "other";
    other.coordinator.id = "other-lead";
    await writeManifestAtomic(path.join(dir, "squad.json"), other);
    for (const action of ["openshell-policies-apply", "openshell-allow", "openshell-revoke"]) {
      const result = await t.act({ ...request, scope: "always" }, action);
      expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining("dev is already claimed by squad other")] });
    }
    expect(t.writes()).toBe(0);
    expect(t.execCalls).toEqual([]);
  });

  it("always writes the endpoint into that member only, once, and applies that member's policy", async () => {
    const t = await setup();
    const first = await t.act({ ...request, scope: "always" });
    expect(first).toMatchObject({ ok: true, scope: "always", endpoint: { host: "example.com", port: 443, binaries: ["/usr/bin/curl"] } });
    expect(first.applyErrors).toBeUndefined();
    const saved = await t.read();
    const endpoints = [{ host: "example.com", binaries: ["/usr/bin/curl"], port: 443, protocol: "rest", access: "read-only" }];
    expect(saved.specialists[0]!.openshellPolicy).toEqual({ presets: ["github"], allowEndpoints: endpoints });
    expect(saved.coordinator.openshellPolicy).toBeUndefined();
    const text = await fs.readFile(t.manifestPath, "utf8");
    expect((await t.act({ ...request, scope: "always" })).ok).toBe(true);
    expect(await fs.readFile(t.manifestPath, "utf8")).toBe(text);
    expect(t.execCalls.map(([, args]) => args.slice(0, 3))).toEqual([
      ["policy", "get", "sb-dev"],
      ["policy", "set", "sb-dev"],
      ["policy", "get", "sb-dev"],
      ["policy", "set", "sb-dev"],
    ]);
    expect(t.decisions()).toEqual(["allowed-always"]);
  });

  it("openshell-revoke removes the allowed endpoint from that member, applies the policy, and refuses one that is not allowed", async () => {
    const t = await setup();
    const before = await t.read();
    expect((await t.act({ ...request, scope: "always" })).ok).toBe(true);
    const execBefore = t.execCalls.length;
    const target = { member: "dev", host: "example.com", port: 443 };
    const revoked = await t.act(target, "openshell-revoke");
    expect(revoked).toMatchObject({ ok: true, ...target });
    expect(revoked.applyErrors).toBeUndefined();
    expect((await t.read()).specialists[0]!.openshellPolicy).toEqual(before.specialists[0]!.openshellPolicy);
    expect(t.execCalls.slice(execBefore).map(([, args]) => args.slice(0, 3))).toEqual([["policy", "get", "sb-dev"], ["policy", "set", "sb-dev"]]);
    const writes = t.writes();
    const again = await t.act(target, "openshell-revoke");
    expect(again.ok).toBe(false);
    expect(again.errors![0]).toContain("example.com:443");
    expect(t.writes()).toBe(writes);
  });

  it("applies a narrower policy when revoking an ephemeral's last endpoint", async () => {
    const t = await setup(undefined, "backed");
    const revoked = await t.act({ member: "scout", host: "example.com", port: 443 }, "openshell-revoke");
    expect(revoked).toMatchObject({ ok: true });
    expect(revoked.applyErrors).toBeUndefined();
    expect((await t.read()).ephemerals[0]?.openshellPolicy).toBeUndefined();
    expect(t.execCalls.map(([, args]) => args.slice(0, 3))).toEqual([["policy", "get", "sb-dev"], ["policy", "set", "sb-dev"]]);
  });

  it("removes an unbacked profile's grant without claiming to update a sandbox", async () => {
    const t = await setup(undefined, "unbacked");
    const revoked = await t.act({ member: "scout", host: "example.com", port: 443 }, "openshell-revoke");
    expect(revoked).toMatchObject({ ok: true, applyErrors: [expect.stringContaining("No enforceable OpenShell policy")] });
    expect((await t.read()).ephemerals[0]?.openshellPolicy).toBeUndefined();
    expect(t.execCalls).toHaveLength(0);
  });

  it("allows a backed role by its manifest id and records the decision for its native agent", async () => {
    const t = await setup(undefined, "backed");
    await t.act({ member: "scout", host: "example.com", port: 443 }, "openshell-revoke");
    expect(await t.act({ ...request, member: "scout", scope: "always" })).toMatchObject({ ok: true });
    expect((await t.read()).ephemerals[0]?.openshellPolicy?.allowEndpoints?.[0]?.host).toBe("example.com");
    expect(t.decisions()).toEqual(["allowed-always"]);
  });

  it("refuses an unbound one-off approval instead of changing the sandbox", async () => {
    const t = await setup();
    const before = await fs.readFile(t.manifestPath, "utf8");
    expect(await t.act({ ...request, scope: "once" })).toMatchObject({ ok: false });
    expect(t.execCalls).toEqual([]);
    expect(t.writes()).toBe(0);
    expect(await fs.readFile(t.manifestPath, "utf8")).toBe(before);
    expect(t.decisions()).toEqual([undefined]);
  });

  it("rejects a bad host with no exec and no write", async () => {
    const t = await setup();
    for (const scope of ["once", "always"]) {
      expect((await t.act({ ...request, host: "bad host", scope })).ok).toBe(false);
    }
    expect(t.execCalls).toEqual([]);
    expect(t.writes()).toBe(0);
    expect(t.decisions()).toEqual([undefined]);
  });

  it("rejects a denial that cannot be allowed, or was never stored, with no exec and no write", async () => {
    const mismatch = await setup("credential_endpoint_mismatch");
    const stored = await setup();
    const refusal = { ok: false, errors: ["OpenShell did not report this as a blocked connection that can be allowed"] };
    for (const scope of ["once", "always"]) {
      expect(await mismatch.act({ ...request, scope })).toEqual(refusal);
      expect(await stored.act({ ...request, host: "other.example", scope })).toEqual(refusal);
    }
    for (const t of [mismatch, stored]) {
      expect(t.execCalls).toEqual([]);
      expect(t.writes()).toBe(0);
      expect(t.decisions()).toEqual([undefined]);
    }
  });
});

describe("OpenShell policy doctor rules", () => {
  it("flags openshell-policy-missing and openshell-policy-invalid when host policy is missing or broken", async () => {
    const root = await tempDir();
    const manifest = osManifest(path.join(root, "shared"));
    const hostConfig = {
      plugins: { entries: { openshell: { enabled: true, config: { policy: "/missing/policy.yaml" } } } },
    };

    const missing = runSquadDoctor(manifest, { hostConfig, openshellPolicyExists: false });
    expect(missing.findings.some((f) => f.code === "openshell-policy-missing" && f.severity === "warn")).toBe(true);

    const invalid = runSquadDoctor(manifest, {
      hostConfig,
      openshellPolicyExists: true,
      openshellPolicyLintError: "unknown field",
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.findings.some((f) => f.code === "openshell-policy-invalid" && f.severity === "error")).toBe(true);
  });

  it("validates and persists optional access and protocol on openshell-allow", async () => {
    const root = await tempDir();
    const manifestPath = path.join(root, "squad.json");
    await writeManifestAtomic(manifestPath, osManifest(path.join(root, "shared")));
    const ledger = openLedger(path.join(root, "ledger.sqlite"));
    ledger.recordGuardDenials([{
      member: "dev",
      sandbox: "sb-dev",
      host: "ws.example.com",
      port: 443,
      binary: "/usr/bin/curl",
      at: 1_000,
      reason: "transparent_tcp_policy_denied",
    }]);
    const execCalls: string[][] = [];
    const manifest = parseSquadManifest(JSON.parse(await fs.readFile(manifestPath, "utf8")));
    if (!manifest.ok) throw new Error(manifest.errors.join("; "));
    const deps = {
      registry: createSquadRegistry({ squadsDir: root, extraManifestPaths: () => [manifestPath] }),
      run: async () => ({
        code: 0,
        stderr: "",
        stdout: JSON.stringify({ containers: [{ containerName: "sb-dev", backendId: "openshell", sessionKey: "agent:dev:main", running: true }] }),
      }),
      getManifest: () => manifest.manifest,
      manifestPath,
      identitySet: async () => ({ ok: true as const, host: "skipped" as const }),
      upsertBoard: async () => ({ ok: true as const }),
      createCard: async () => ({ ok: true as const, cardId: "c1" }),
      createLinkedCard: async () => ({ ok: true as const, cardId: "c2" }),
      mkdir: async () => undefined,
      writeNewFile: async () => {},
      getLiveCards: async () => [],
      readHostConfig: () => ({ plugins: { entries: { openshell: { enabled: true, config: { command: "openshell" } } } } }),
      writeManifest: writeManifestAtomic,
      ledger,
      exec: async (_file: string, args: string[]) => {
        execCalls.push(args);
        if (args.includes("get")) return { stdout: JSON.stringify({ policy: { version: 1 } }), stderr: "" };
        return { stdout: "ok", stderr: "" };
      },
    };
    const bad = await runPanelAction(deps, "openshell-allow", {
      member: "dev",
      sandbox: "sb-dev",
      host: "ws.example.com",
      port: 443,
      binary: "/usr/bin/curl",
      scope: "once",
      access: "root",
    });
    expect(bad.ok).toBe(false);

    const ok = await runPanelAction(deps, "openshell-allow", {
      member: "dev",
      sandbox: "sb-dev",
      host: "ws.example.com",
      port: 443,
      binary: "/usr/bin/curl",
      scope: "always",
      access: "read-write",
      protocol: "websocket",
    });
    expect(ok.ok).toBe(true);
    expect(ok.endpoint).toMatchObject({ host: "ws.example.com", port: 443, access: "read-write", protocol: "websocket" });
    const updated = parseSquadManifest(JSON.parse(await fs.readFile(manifestPath, "utf8")));
    if (!updated.ok) throw new Error(updated.errors.join("; "));
    ledger.recordGuardDenials([{
      member: "dev", sandbox: "sb-dev", host: "ws.example.com", port: 443, binary: "/usr/bin/node",
      at: 2_000, reason: "transparent_tcp_policy_denied",
    }]);
    const endpoint = { member: "dev", sandbox: "sb-dev", host: "ws.example.com", port: 443, binary: "/usr/bin/node", scope: "always" };
    const updatedDeps = { ...deps, getManifest: () => updated.manifest };
    expect(await runPanelAction(updatedDeps, "openshell-allow", { ...endpoint, access: "read-only" })).toMatchObject({ ok: false });
    expect(await runPanelAction(updatedDeps, "openshell-allow", endpoint)).toMatchObject({ ok: false });
    expect(await runPanelAction(updatedDeps, "openshell-allow", { ...endpoint, access: "read-write", protocol: "websocket" })).toMatchObject({
      ok: true,
      endpoint: { access: "read-write", protocol: "websocket", binaries: ["/usr/bin/curl", "/usr/bin/node"] },
    });
    ledger.close();
  });
});
