import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { runSquadUp } from "../../src/actions/squad-actions.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { addBackingAgents, listEphemeralBackings } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import { registerEphemeralSpawnHook } from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { createSquadUpOps, execUp, type ExecUpContext } from "../../src/squad/lifecycle/squad-up-exec.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { checkProvisioning, resolveProvisioning } from "../../src/squad/lifecycle/squad-provisioning.js";
import { evaluateProposal, parseSquadProposalInput } from "../../src/squad/proposals/squad-proposals.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";

const primary = "acme/worker";
const reserved = "acme/lead";
const backingId = "team-eph-audit";
const profile = { id: "audit", purpose: "Review results", model: primary, modelWhy: "Verified tool support and low latency" };
const proposal = { id: "team", name: "Team", coordinator: { id: "lead", source: "host" as const, role: "Lead", why: "Reuse project owner" }, specialists: [] };

function fixture(root: string, tools?: { allow: string[] }, model: string | null = primary) {
  const parsed = parseSquadManifest({
    schemaVersion: 1, id: "team", sharedDir: path.join(root, "shared"), privateRoot: path.join(root, "private"),
    coordinator: { id: "lead", source: "host", role: "Lead" }, specialists: [], sandbox: { enabled: false },
    ephemerals: [{ id: profile.id, purpose: profile.purpose, ...(model ? { model } : {}), ...(tools ? { isolation: "backing", tools } : {}) }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("persistent identity review", () => {
  it("rejects model inheritance, blank rationales, and silent backing at proposal", () => {
    for (const entry of [
      { ...profile, model: undefined },
      { ...profile, modelWhy: "  " },
      { ...profile, isolation: "backing" as const, tools: { allow: ["read"] } },
    ]) {
      expect(parseSquadProposalInput({ goal: "Review", squad: { ...proposal, ephemerals: [entry] } })).toMatchObject({ ok: false });
    }
    expect(parseSquadProposalInput({ goal: "Review", squad: { ...proposal, ephemerals: [profile] } })).toMatchObject({ ok: true });
    expect(parseSquadProposalInput({ goal: "Review", squad: {
      ...proposal, ephemerals: [{ ...profile, isolation: "backing" as const, tools: { allow: ["read"] }, backingWhy: "No reusable reader; a prompt-only lane cannot enforce read-only tools." }],
    } })).toMatchObject({ ok: true });
  });

  it("rechecks an older pending proposal instead of allowing it to provision", async () => {
    const registry = createSquadRegistry({ squadsDir: path.join(os.tmpdir(), "clawsquads-nonexistent-identity-fixture") });
    const result = await evaluateProposal({ ...proposal, ephemerals: [{ ...profile, isolation: "backing", tools: { allow: ["read"] } }] }, { registry });
    expect(result.errors).toEqual(expect.arrayContaining([{ code: "proposal-policy", message: expect.stringContaining("backingWhy") }]));
  });

  it("refuses all provisioning writes before any command runs when a new backing is unapproved", async () => {
    await using tmp = await fs.mkdtempDisposable(path.join(os.tmpdir(), "clawsquads-guard-"));
    const manifest = fixture(tmp.path, { allow: ["read"] });
    const run = vi.fn();
    const mutateConfig = vi.fn();
    const ctx = {
      registry: createSquadRegistry({ squadsDir: tmp.path }), readHostConfig: () => ({ agents: { entries: { lead: {} } } }),
      runClawCommand: run, mutateConfig, approvedBackings: ["another-eph-audit"],
    } as unknown as ExecUpContext;
    await expect(execUp(path.join(tmp.path, "squad.json"), manifest, ctx)).rejects.toThrow(backingId);
    expect(run).not.toHaveBeenCalled();
    expect(mutateConfig).not.toHaveBeenCalled();
    expect(await fs.readdir(tmp.path)).toEqual([]);
  });

  it("accepts exact opt-in, prompt-only and already provisioned identities at the write preflight", async () => {
    await using tmp = await fs.mkdtempDisposable(path.join(os.tmpdir(), "clawsquads-guard-"));
    const registry = createSquadRegistry({ squadsDir: tmp.path });
    const run = vi.fn(async () => ({ code: 0, stdout: JSON.stringify([{ key: primary, available: true }]), stderr: "" }));
    const scoped = fixture(tmp.path, { allow: ["read"] }, null);
    const plain = fixture(tmp.path, undefined, null);
    const build = (manifest: typeof plain, entries: Record<string, unknown>) => resolveProvisioning(
      manifest, buildSquadPlan(manifest, { manifestDir: tmp.path }), { agents: { entries } },
    );
    const lead = { lead: {} };
    await expect(checkProvisioning(build(scoped, lead), run, registry, [backingId])).resolves.toBeUndefined();
    await expect(checkProvisioning(build(plain, lead), run, registry)).resolves.toBeUndefined();
    await expect(checkProvisioning(build(scoped, { ...lead, [backingId]: {
      workspace: path.join(scoped.privateRoot, backingId),
    } }), run, registry)).resolves.toBeUndefined();
    expect(await fs.readdir(tmp.path)).toEqual([]);
  });

  it("the actual registration helper only creates the exact approved ID", async () => {
    const [backing] = listEphemeralBackings(fixture(os.tmpdir(), { allow: ["read"] }));
    const run = vi.fn(async () => ({ code: 0, stdout: "", stderr: "" }));
    const roster = async () => [];
    await expect(addBackingAgents(run, [backing!], roster)).resolves.toMatchObject({ failed: { id: backingId }, created: [] });
    expect(run).not.toHaveBeenCalled();
    await expect(addBackingAgents(run, [backing!], roster, [backingId])).resolves.toEqual({ created: [backingId], existing: [] });
    expect(run).toHaveBeenCalledExactlyOnceWith(["agents", "add", backingId, "--non-interactive", "--workspace", backing!.workspace, "--model", primary, "--json"]);
  });

  it("generic tab confirmation cannot create an unreviewed backing", async () => {
    const manifest = fixture(os.tmpdir(), { allow: ["read"] });
    const run = vi.fn(async () => ({
      result: { failed: undefined, unwritten: [], missing: [], orphaned: [] }, stamp: undefined,
    }));
    const deps = {
      manifestPath: path.join(os.tmpdir(), "squad.json"), liveSwapRefusal: async () => undefined,
      squadUp: { plan: async () => ({ newBackings: [{ id: backingId }], backingReview: "review" }), run },
    } as unknown as Parameters<typeof runSquadUp>[0];
    await expect(runSquadUp(deps, manifest, { confirm: true })).resolves.toMatchObject({ ok: false });
    expect(run).not.toHaveBeenCalled();
    await expect(runSquadUp(deps, manifest, { confirm: true, approvedBackings: [backingId], backingReview: "stale" })).resolves.toMatchObject({ ok: false });
    expect(run).not.toHaveBeenCalled();
    await expect(runSquadUp(deps, manifest, { confirm: true, approvedBackings: [backingId], backingReview: "review" })).resolves.toMatchObject({ ok: true });
    expect(run).toHaveBeenCalledWith(deps.manifestPath, manifest, {
      acknowledgeTemplateRisk: false, approvedBackings: [backingId], backingReview: "review",
    });
  });

  it("rechecks the reviewed backing plan against the configuration used for setup", async () => {
    await using tmp = await fs.mkdtempDisposable(path.join(os.tmpdir(), "clawsquads-guard-"));
    const manifest = fixture(tmp.path, { allow: ["read"] });
    const manifestPath = path.join(tmp.path, "squad.json");
    let backend = "docker";
    const runClawCommand = vi.fn(async () => ({ code: 0, stdout: JSON.stringify([{ id: "lead" }]), stderr: "" }));
    const mutateConfig = vi.fn();
    const squadUp = createSquadUpOps({
      registry: createSquadRegistry({ squadsDir: tmp.path }),
      readHostConfig: () => ({ agents: { defaults: { sandbox: { backend } }, entries: { lead: {} } } }),
      runClawCommand, mutateConfig, canWriteBindAllowlist: async () => false,
      ledger: {} as never, logger: { info: vi.fn() },
    });
    const plan = await squadUp.plan(manifestPath, manifest);
    const deps = {
      manifestPath, liveSwapRefusal: async () => undefined,
      squadUp: { plan: squadUp.plan, run: (...args: Parameters<typeof squadUp.run>) => {
        backend = "openshell";
        runClawCommand.mockClear();
        return squadUp.run(...args);
      } },
    } as Parameters<typeof runSquadUp>[0];
    await expect(runSquadUp(deps, manifest, {
      confirm: true, approvedBackings: [backingId], backingReview: plan.backingReview,
    })).rejects.toThrow(/backing review.*changed/i);
    expect(runClawCommand).not.toHaveBeenCalled();
    expect(mutateConfig).not.toHaveBeenCalled();
    expect(await fs.readdir(tmp.path)).toEqual([]);
  });
});

describe("live lane model policy", () => {
  function dispatch(entry: Record<string, unknown>, model: string | null = primary, reservedModels = [reserved]) {
    const squad = fixture(os.tmpdir(), undefined, model);
    const on = vi.fn();
    registerEphemeralSpawnHook({ on, logger: { info: vi.fn(), warn: vi.fn() } } as unknown as OpenClawPluginApi, {
      router: { squadFor: () => squad } as never, listManifests: () => [squad], squadsForProfile: () => [squad],
      readHostConfig: () => ({ agents: { entries: { lead: entry } } }), reservedLaneModels: reservedModels,
    });
    return (params: Record<string, unknown> = {}) => on.mock.calls[0]![1](
      { toolName: "sessions_spawn", params: { label: "eph:audit", ...params } }, { agentId: "lead" },
    );
  }

  it("pins the reviewed model instead of inheriting the lead or accepting a caller override", () => {
    expect(dispatch({ model: reserved })({ model: reserved })).toMatchObject({ params: { model: primary } });
    expect(dispatch({ model: reserved }, null)()).toMatchObject({ block: true, blockReason: expect.stringContaining("explicit") });
  });

  it("blocks reserved primaries, prohibited eligible fallbacks, and the host allowlist", () => {
    expect(dispatch({ model: reserved }, reserved)()).toMatchObject({ block: true, blockReason: expect.stringContaining("reserved") });
    expect(dispatch({ model: { primary, fallbacks: [reserved] } })()).toMatchObject({ block: true, blockReason: expect.stringContaining("fallback") });
    expect(dispatch({ modelPolicy: { allow: [reserved] } }, primary, [])()).toMatchObject({ block: true, blockReason: expect.stringContaining("not allowed") });
  });
});
