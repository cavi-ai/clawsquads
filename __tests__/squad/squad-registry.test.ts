import { statSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createOpenShellPolicyEnforcer } from "../../src/host/openshell/openshell-enforce.js";
import { resolveOpenShellRuntime } from "../../src/host/openshell/openshell-runtime.js";
import { backingOwnerIssue } from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { openclawCliRunner } from "../../src/runners/claws-add-runner.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { checkProvisioning, resolveProvisioning } from "../../src/squad/lifecycle/squad-provisioning.js";
import { assertUniqueAgentClaims, createSquadRegistry, doctorContextFrom, routerFor } from "../../src/squad/squad-registry.js";

const roots: string[] = [];
async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-registry-")));
  roots.push(root);
  return root;
}
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

function squadJson(id: string, members: string[], ephemerals: string[] = []): string {
  return JSON.stringify({
    schemaVersion: 1,
    id,
    sharedDir: `/srv/squads/${id}/shared`,
    privateRoot: `/srv/squads/${id}/private`,
    coordinator: { id: members[0], role: "planner" },
    specialists: members.slice(1).map((m) => ({ id: m, domain: m })),
    ephemerals: ephemerals.map((e) => ({ id: e, purpose: "survey" })),
  });
}

async function home(root: string, squads: Record<string, string>): Promise<string> {
  const dir = path.join(root, "squads");
  for (const [name, body] of Object.entries(squads)) {
    await fs.mkdir(path.join(dir, name), { recursive: true });
    await fs.writeFile(path.join(dir, name, "squad.json"), body);
  }
  return dir;
}

describe("native agent ownership", () => {
  const agentId = "alpha-eph-beta-eph-notes";
  const backed = (id: string, profile: string, lead = `${id}-lead`) => JSON.stringify({
    ...JSON.parse(squadJson(id, [lead])),
    ephemerals: [{ id: profile, purpose: "Review notes", isolation: "backing", tools: { allow: ["read"] } }],
  });

  it.each([
    ["two backed profiles", backed("alpha-eph-beta", "notes")],
    ["a backing and a standing member", squadJson("bravo", [agentId])],
  ])("rejects %s before either squad provisions, in both orders", async (_, other) => {
    const squadsDir = await home(await tempRoot(), { alpha: backed("alpha", "beta-eph-notes"), other });
    const registry = createSquadRegistry({ squadsDir });
    const manifests = registry.list().map((entry) => entry.manifest!);
    expect(manifests).toHaveLength(2);
    expect(registry.byMember(agentId)).toBeUndefined();
    expect(registry.byMember("alpha-lead")?.id).toBe("alpha");
    for (const manifest of manifests) {
      const ctx = doctorContextFrom(registry, manifest.id);
      const report = runSquadDoctor(manifest, ctx);
      expect(report.findings).toContainEqual(expect.objectContaining({
        severity: "error", code: manifest.coordinator.id === agentId ? "member-taken-by-squad" : "backing-conflict",
        message: expect.stringContaining(agentId),
      }));
      const plan = resolveProvisioning(manifest, buildSquadPlan(manifest), {});
      await expect(checkProvisioning(plan, openclawCliRunner([]), registry)).rejects.toThrow(agentId);
    }
    for (const order of [manifests, [...manifests].reverse()]) {
      const enforcer = createOpenShellPolicyEnforcer({
        listManifests: () => order, readHostConfig: () => ({}), resolveRuntime: resolveOpenShellRuntime,
      });
      expect(await enforcer.ensureBefore(agentId, `agent:${agentId}:main`)).toMatchObject({
        state: "failed", error: expect.stringContaining(agentId),
      });
      expect(backingOwnerIssue(order, agentId)).toContain(agentId);
    }
  });

  it("rejects a standing member sharing its own squad's backing id, and ignores unbacked profiles", async () => {
    const squadsDir = await home(await tempRoot(), {
      alpha: backed("alpha", "beta-eph-notes", agentId),
      bravo: squadJson("bravo", ["bravo-lead"], ["notes"]),
      charlie: squadJson("charlie", ["bravo-eph-notes"]),
    });
    const registry = createSquadRegistry({ squadsDir });
    const alpha = registry.get("alpha")!.manifest!;
    expect(() => assertUniqueAgentClaims(alpha, registry)).toThrow(agentId);
    expect(registry.byMember(agentId)).toBeUndefined();
    expect(registry.byMember("bravo-eph-notes")?.id).toBe("charlie");
    expect(() => assertUniqueAgentClaims(registry.get("charlie")!.manifest!, registry)).not.toThrow();
  });
});

describe("createSquadRegistry", () => {
  it("lists every <squadsDir>/*/squad.json, sorted by id, and ignores other directories and files", async () => {
    const root = await tempRoot();
    const dir = await home(root, { beta: squadJson("beta", ["b1", "b2"]), alpha: squadJson("alpha", ["a1"], ["scout"]) });
    await fs.mkdir(path.join(dir, "not-a-squad"));
    await fs.writeFile(path.join(dir, "stray.json"), "{}");
    const registry = createSquadRegistry({ squadsDir: dir });
    expect(registry.list().map((e) => [e.id, e.external, e.manifest?.id])).toEqual([["alpha", false, "alpha"], ["beta", false, "beta"]]);
    expect(registry.get("beta")?.path).toBe(path.join(dir, "beta", "squad.json"));
  });

  it("isolates a broken manifest as parseError and keeps routing the others", async () => {
    const root = await tempRoot();
    const dir = await home(root, { alpha: squadJson("alpha", ["a1"]), broken: "{ not json" });
    const registry = createSquadRegistry({ squadsDir: dir });
    const broken = registry.get("broken");
    expect(broken?.manifest).toBeNull();
    expect(broken?.parseError).toMatch(/not valid JSON/);
    expect(broken?.problem).toMatchObject({ kind: "not-json", settings: [] });
    expect(registry.byMember("a1")?.id).toBe("alpha");
  });

  it("names the settings of a squad file that does not fit", async () => {
    const root = await tempRoot();
    const { schemaVersion: _schemaVersion, ...rest } = JSON.parse(squadJson("misfit", ["m1"]));
    const dir = await home(root, { misfit: JSON.stringify({ ...rest, version: 1 }) });
    const entry = createSquadRegistry({ squadsDir: dir }).get("misfit");
    expect(entry?.manifest).toBeNull();
    expect(entry?.problem).toEqual({
      kind: "invalid",
      errors: ["schemaVersion: Invalid input: expected 1", "version: Invalid input: expected string, received number"],
      settings: ["schemaVersion", "version"],
    });
  });

  it("routes byMember and byEphemeral, and an unknown agent belongs to no squad", async () => {
    const root = await tempRoot();
    const dir = await home(root, { alpha: squadJson("alpha", ["a1", "a2"], ["scout"]), beta: squadJson("beta", ["b1"], ["scout", "probe"]) });
    const registry = createSquadRegistry({ squadsDir: dir });
    expect(registry.byMember("a2")?.id).toBe("alpha");
    expect(registry.byMember("b1")?.id).toBe("beta");
    expect(registry.byMember("scout")).toBeUndefined();
    expect(registry.byMember("nobody")).toBeUndefined();
    expect(registry.byEphemeral("scout").map((e) => e.id)).toEqual(["alpha", "beta"]);
    expect(registry.byEphemeral("probe").map((e) => e.id)).toEqual(["beta"]);
    const router = routerFor(registry);
    expect(router.squadFor("a1")?.id).toBe("alpha");
    expect(router.squadFor(undefined)).toBeNull();
    expect(router.squadIds()).toEqual(["alpha", "beta"]);
  });

  it("includes external manifests from extraManifestPaths, deduplicated against the home", async () => {
    const root = await tempRoot();
    const dir = await home(root, { alpha: squadJson("alpha", ["a1"]) });
    const external = path.join(root, "elsewhere", "squad.json");
    await fs.mkdir(path.dirname(external), { recursive: true });
    await fs.writeFile(external, squadJson("gamma", ["g1"]));
    const registry = createSquadRegistry({ squadsDir: dir, extraManifestPaths: () => [external, path.join(dir, "alpha", "squad.json"), undefined, "  "] });
    expect(registry.list().map((e) => [e.id, e.external])).toEqual([["alpha", false], ["gamma", true]]);
    expect(registry.byMember("g1")?.id).toBe("gamma");
  });

  it("marks a duplicate squad id as a parse error and keeps the first", async () => {
    const root = await tempRoot();
    const dir = await home(root, { alpha: squadJson("alpha", ["a1"]) });
    const twin = path.join(root, "twin", "squad.json");
    await fs.mkdir(path.dirname(twin), { recursive: true });
    await fs.writeFile(twin, squadJson("alpha", ["z1"]));
    const registry = createSquadRegistry({ squadsDir: dir, extraManifestPaths: () => [twin] });
    const entries = registry.list();
    expect(entries.map((e) => e.id)).toEqual(["alpha", "alpha"]);
    expect(entries[1]!.parseError).toMatch(/duplicate squad id "alpha"/);
    expect(registry.byMember("z1")).toBeUndefined();
    expect(registry.get("alpha")?.path).toBe(path.join(dir, "alpha", "squad.json"));
  });

  it("sees a squad created after the first listing once the home's mtime changes, and on invalidate", async () => {
    const root = await tempRoot();
    const dir = await home(root, { alpha: squadJson("alpha", ["a1"]) });
    let tick = 1;
    const registry = createSquadRegistry({
      squadsDir: dir,
      // The home's mtime is scripted; every other path is the real filesystem.
      stat: (p) => {
        if (p === dir) return { mtimeMs: tick, size: 0 };
        try {
          const s = statSync(p);
          return { mtimeMs: s.mtimeMs, size: s.size };
        } catch {
          return undefined;
        }
      },
    });
    expect(registry.list().map((e) => e.id)).toEqual(["alpha"]);
    await home(root, { beta: squadJson("beta", ["b1"]) });
    expect(registry.list().map((e) => e.id)).toEqual(["alpha"]);
    tick = 2;
    expect(registry.list().map((e) => e.id)).toEqual(["alpha", "beta"]);
    await home(root, { gamma: squadJson("gamma", ["g1"]) });
    registry.invalidate();
    expect(registry.list().map((e) => e.id)).toEqual(["alpha", "beta", "gamma"]);
  });

  it("re-reads a manifest whose file changed, without invalidate", async () => {
    const root = await tempRoot();
    const dir = await home(root, { alpha: squadJson("alpha", ["a1"]) });
    const registry = createSquadRegistry({ squadsDir: dir });
    expect(registry.byMember("a9")).toBeUndefined();
    await fs.writeFile(path.join(dir, "alpha", "squad.json"), squadJson("alpha", ["a1", "a9"]) + "\n");
    expect(registry.byMember("a9")?.id).toBe("alpha");
  });

  it("re-reads a manifest atomically replaced with the same size and mtime", async () => {
    const root = await tempRoot();
    const dir = await home(root, { alpha: squadJson("alpha", ["a1", "a2"]) });
    const target = path.join(dir, "alpha", "squad.json");
    const replacement = path.join(root, "alpha-next.json");
    const registry = createSquadRegistry({ squadsDir: dir });
    expect(registry.byMember("a2")?.id).toBe("alpha");
    const originalStat = await fs.stat(target);
    await fs.writeFile(replacement, squadJson("alpha", ["a1", "b2"]));
    await fs.utimes(replacement, originalStat.atime, originalStat.mtime);
    await fs.rename(replacement, target);
    expect(registry.byMember("b2")?.id).toBe("alpha");
    expect(registry.byMember("a2")).toBeUndefined();
  });

  it("discovers squad.json added later inside a pre-existing empty directory without invalidate", async () => {
    const root = await tempRoot();
    const dir = await home(root, { alpha: squadJson("alpha", ["a1"]) });
    const empty = path.join(dir, "future");
    await fs.mkdir(empty, { recursive: true });
    const registry = createSquadRegistry({ squadsDir: dir });
    expect(registry.list().map((e) => e.id)).toEqual(["alpha"]);
    await fs.writeFile(path.join(empty, "squad.json"), squadJson("future", ["f1"]));
    expect(registry.list().map((e) => e.id)).toEqual(["alpha", "future"]);
  });

  it("an absent home is an empty registry, not an error", () => {
    const registry = createSquadRegistry({ squadsDir: "/nonexistent/clawsquads-home" });
    expect(registry.list()).toEqual([]);
    expect(routerFor(registry).squadIds()).toEqual([]);
  });
});
