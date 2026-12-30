import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { runSquadProposalAction } from "../../src/actions/squad-actions.js";
import { registerOpsCommands } from "../../src/cli/commands/cmd-ops.js";
import { registerSetupCommands } from "../../src/cli/commands/cmd-setup.js";
import type { CliCommand, CliContext } from "../../src/cli/helpers.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { applyBackingConfig, listEphemeralBackings } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import { registerEphemeralSpawnHook } from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { createSquadUpOps } from "../../src/squad/lifecycle/squad-up-exec.js";
import { createSquadProposalStore, evaluateProposal, parseSquadProposalInput } from "../../src/squad/proposals/squad-proposals.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";

const model = "acme/worker";
const backingId = "crew-eph-review";
const leader = { id: "lead", role: "coordinator", source: "host" as const, why: "Reuse the project owner" };
const profile = { id: "review", purpose: "Review deliverables", model, isolation: "backing" as const, tools: { allow: ["read"] } };
const proposal = { id: "crew", name: "Crew", coordinator: leader, specialists: [], ephemerals: [profile], sandbox: { enabled: false } };

function manifest(root: string) {
  const parsed = parseSquadManifest({
    schemaVersion: 1, ...proposal, coordinator: { id: leader.id, role: leader.role, source: leader.source },
    sharedDir: path.join(root, "shared"), privateRoot: path.join(root, "private"),
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  return parsed.manifest;
}

// Capture the registered actions, without a Gateway or real command runner.
function cliActions(root: string) {
  const registered = new Map<string, (opts: Record<string, unknown>) => Promise<unknown>>();
  function branch(name: string) {
    const wrapped = {
      command: branch, description: () => wrapped, option: () => wrapped, requiredOption: () => wrapped,
      action(fn: (opts: Record<string, unknown>) => Promise<unknown>) { registered.set(name, fn); return wrapped; },
    };
    return wrapped;
  }
  const command = branch("clawsquads") as unknown as CliCommand;
  const mutateConfig = vi.fn();
  const run = vi.fn(async (_args: string[]) => ({ code: 0, stdout: "[]", stderr: "" }));
  const ctx = {
    api: { config: { agents: { entries: { lead: {} } } }, logger: { info: vi.fn() } },
    pluginConfig: {}, deps: {}, registry: createSquadRegistry({ squadsDir: root }),
    runClawCommand: run, mutateConfig,
  } as unknown as CliContext;
  registerOpsCommands(command, ctx);
  registerSetupCommands(command, ctx);
  return { registered, run, mutateConfig };
}

describe("identity guard at public boundaries", () => {
  it("CLI up and apply refuse an unapproved ID before commands, config, or workspace writes", async () => {
    await using tmp = await fs.mkdtempDisposable(path.join(os.tmpdir(), "identity-cli-up-"));
    const manifestPath = path.join(tmp.path, "squad.json");
    await fs.writeFile(manifestPath, JSON.stringify(manifest(tmp.path)));
    const { registered, run, mutateConfig } = cliActions(tmp.path);
    for (const command of ["up", "apply"]) {
      await expect(registered.get(command)!({ manifest: manifestPath, approveBacking: ["wrong-id"] })).rejects.toThrow(backingId);
    }
    expect(run).not.toHaveBeenCalled();
    expect(mutateConfig).not.toHaveBeenCalled();
    expect(await fs.readdir(tmp.path)).toEqual(["squad.json"]);
  });

  it("initializes Media Studio without extra backing agents", async () => {
    await using tmp = await fs.mkdtempDisposable(path.join(os.tmpdir(), "identity-cli-init-"));
    const { registered, run, mutateConfig } = cliActions(tmp.path);
    await registered.get("init")!({ id: "crew", preset: "media-studio" });
    const parsed = parseSquadManifest(JSON.parse(await fs.readFile(path.join(tmp.path, "crew", "squad.json"), "utf8")));
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    expect(listEphemeralBackings(parsed.manifest)).toEqual([]);
    expect(run.mock.calls.every(([args]) => !["add", "set"].includes(args[1] ?? ""))).toBe(true);
    expect(mutateConfig).not.toHaveBeenCalled();
  });

  it("stores an old draft, warns at entry, and refuses approval before planning or writing", async () => {
    await using tmp = await fs.mkdtempDisposable(path.join(os.tmpdir(), "identity-draft-"));
    const registry = createSquadRegistry({ squadsDir: tmp.path });
    const store = createSquadProposalStore(tmp.path);
    const older = { ...proposal, ephemerals: [{ ...profile, model: undefined }] };
    const draft = parseSquadProposalInput({ goal: "Review", squad: older });
    if (!draft.ok) throw new Error(draft.errors.join("\n"));
    const posted = await evaluateProposal(draft.squad, { registry, draft: true });
    expect(posted.errors).not.toContainEqual(expect.objectContaining({ code: "proposal-policy" }));
    expect(posted.warnings.filter((issue) => issue.code === "proposal-policy").map((issue) => issue.message).join("\n"))
      .toMatch(/\.backingWhy:/);
    const stored = await store.put(draft, "lead");
    const plan = vi.fn();
    const createSquad = vi.fn();
    const run = vi.fn();
    const result = await runSquadProposalAction({
      registry, proposals: store, run, createSquad, squadUp: { plan, run },
      liveSwapRefusal: async () => undefined,
    }, "squad-proposal-approve", { id: stored.id, confirm: true });
    expect(result).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining("backingWhy")]) });
    expect(plan).not.toHaveBeenCalled();
    expect(createSquad).not.toHaveBeenCalled();
    expect(await store.get(stored.id)).toMatchObject({ status: "pending" });
  });

  it("runtime up cannot take the trusted executor's omitted-approval path", async () => {
    await using tmp = await fs.mkdtempDisposable(path.join(os.tmpdir(), "identity-ui-up-"));
    const run = vi.fn();
    const mutateConfig = vi.fn();
    const up = createSquadUpOps({
      registry: createSquadRegistry({ squadsDir: tmp.path }),
      readHostConfig: () => ({ agents: { entries: { lead: {} } } }), runClawCommand: run, mutateConfig,
      canWriteBindAllowlist: async () => false, ledger: {} as never, logger: { info: vi.fn() },
    });
    await expect(up.run(path.join(tmp.path, "squad.json"), manifest(tmp.path), { acknowledgeTemplateRisk: false }))
      .rejects.toThrow(backingId);
    expect(run).not.toHaveBeenCalled();
    expect(mutateConfig).not.toHaveBeenCalled();
    expect(await fs.readdir(tmp.path)).toEqual([]);
  });

  it("direct spawn leaves a configured route alone and sessions_create refuses a missing route", () => {
    const squad = manifest(os.tmpdir());
    const backing = listEphemeralBackings(squad)[0]!;
    const entry: { workspace: string; model?: string } = { workspace: backing.workspace };
    const config = { agents: { entries: { lead: {}, [backingId]: entry } } };
    applyBackingConfig(config, [backing], { sandbox: squad.sandbox });
    const on = vi.fn();
    registerEphemeralSpawnHook({ on, logger: { info: vi.fn(), warn: vi.fn() } } as unknown as OpenClawPluginApi, {
      router: { squadFor: () => squad } as never, listManifests: () => [squad], squadsForProfile: () => [squad],
      readHostConfig: () => config,
    });
    const dispatch = (toolName: string, params: Record<string, unknown> = {}) => on.mock.calls[0]![1](
      { toolName, params: { agentId: backingId, ...params } }, { agentId: "lead" },
    );
    expect(dispatch("sessions_create")).toMatchObject({ block: true });
    entry.model = model;
    expect(dispatch("sessions_create")).toBeUndefined();
    expect(dispatch("sessions_spawn")).toBeUndefined();
    expect(dispatch("sessions_spawn", { model })).toBeUndefined();
    vi.stubEnv("CLAWSQUADS_RESERVED_LANE_MODELS", model);
    try {
      expect(dispatch("sessions_spawn")).toMatchObject({ block: true, blockReason: expect.stringContaining("reserved") });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
