import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runPanelAction, runSquadProposalAction } from "../../src/control-ui/panel/panel-actions.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { applyMemberConfigPatch, buildMemberConfigPatch } from "../../src/squad/squad-config-patch.js";
import { listHostModelsFull, runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { buildSquadPlanContext, registerSquadPlanContextTool } from "../../src/squad/lifecycle/squad-plan-context.js";
import {
  createSquadProposalStore,
  parseSquadProposalInput,
  resolveSquadProposalsDir,
} from "../../src/squad/proposals/squad-proposals.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { openLedger } from "../../src/ledger/store.js";
import { createSquadUpOps } from "../../src/squad/lifecycle/squad-up-exec.js";
import { resolveProvisioning } from "../../src/squad/lifecycle/squad-provisioning.js";
import { instantiatePreset, loadPreset } from "../../src/templates/presets.js";

const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });
const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function tempRoot(prefix = "clawsquads-m1-"): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  roots.push(dir);
  return dir;
}

describe("M1 multi-agent model discovery", () => {
  it("retries with --agent when models list exits 0 with a multi-agent owner error", async () => {
    const calls: string[][] = [];
    const run = vi.fn(async (args: string[]): Promise<ClawCommandResult> => {
      calls.push(args);
      if (args[0] === "models" && !args.includes("--agent")) {
        return ok(
          JSON.stringify({
            ok: false,
            error: {
              type: "cli_error",
              message: "Multiple agents are configured, but this Gateway request has no explicit owner. Set agentId to one of the configured agents.",
            },
          }),
        );
      }
      if (args[0] === "models" && args.includes("--agent")) {
        return ok(JSON.stringify({ models: [{ key: "google/gemini-fast", available: true, local: false, tags: [] }] }));
      }
      return ok(JSON.stringify([{ id: "lead", isDefault: true }]));
    });
    const models = await listHostModelsFull(run);
    expect(models.map((m) => m.key)).toEqual(["google/gemini-fast"]);
    expect(calls.some((c) => c[0] === "models" && c.includes("--agent") && c.includes("lead"))).toBe(true);
  });
});

describe("M1 doctor rules", () => {
  const baseManifest = (extra: Record<string, unknown> = {}) => {
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "alpha",
      sharedDir: "/tmp/alpha/shared",
      privateRoot: "/tmp/alpha/private",
      coordinator: { id: "lead", source: "template", template: "stock:coordinator", role: "coordinator", model: "openai/gpt-6.2-sol", identity: { name: "Lead" } },
      specialists: [
        { id: "builder", source: "template", template: "stock:builder", role: "builder", domain: "delivery", model: "anthropic/claude-sonnet-5", identity: { name: "Builder" } },
        { id: "reviewer", source: "template", template: "stock:reviewer", role: "reviewer", domain: "review", model: "google/gemini-4-neon", identity: { name: "Reviewer" } },
      ],
      ...extra,
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    return parsed.manifest;
  };

  it("id-collision allows installed template members on existing squads, still errors on create/proposal", () => {
    const m = baseManifest();
    const hostAgents = [{ id: "lead", workspace: "/openclaw/workspace/lead" }];
    const ctx = { hostAgents, otherSquadIds: [], registeredTemplates: { lead: "stock:coordinator" } };
    expect(runSquadDoctor(m, ctx).findings.map((f) => f.code)).not.toContain("id-collision");
    expect(runSquadDoctor(m, { ...ctx, pendingProvisioning: true }).findings.map((f) => f.code)).toContain("id-collision");
    expect(runSquadDoctor(m, { ...ctx, registeredTemplates: {} }).findings.map((f) => f.code)).toContain("id-collision");
  });

  it("sandbox-worker-tools checks WORKBOARD_WORKER_TOOLS and names exact missing tools", () => {
    const m = baseManifest();
    const okCfg = {
      agents: {
        defaults: { sandbox: { mode: "all" } },
        list: [
          { id: "lead", tools: { sandbox: { tools: { allow: ["workboard_heartbeat", "workboard_complete", "workboard_block"] } } } },
          { id: "builder", tools: { sandbox: { tools: { allow: ["workboard_heartbeat"] } } } },
          { id: "reviewer", tools: { sandbox: { tools: { allow: ["workboard_heartbeat", "workboard_complete", "workboard_block"] } } } },
        ],
      },
    };
    const found = runSquadDoctor(m, { hostConfig: okCfg }).findings.filter((f) => f.code === "sandbox-worker-tools");
    expect(found).toHaveLength(1);
    expect(found[0]?.path).toBe("members.builder");
    expect(found[0]?.message).toContain("workboard_complete, workboard_block");
  });

  it("checks attached workspaces without recruiting an agent whose directory matches the project", () => {
    const m = baseManifest({
      projects: [{ id: "app", path: "/projects/app" }],
      coordinator: { id: "lead", source: "host", role: "coordinator", model: "anthropic/claude-opus-5-5" },
      specialists: [
        { id: "inbox-bot", role: "inbox and records", domain: "inbox", model: "anthropic/claude-opus-5-5", identity: { name: "Inbox" } },
        { id: "other", source: "host", role: "helper", domain: "ops", model: "anthropic/claude-sonnet-5" },
      ],
    });
    const findings = runSquadDoctor(m, {
      hostAgents: [
        { id: "owner", workspace: "/projects/app" },
        { id: "lead", workspace: "/dead/lead", model: "anthropic/claude-opus-5-5" },
        { id: "other", workspace: "/teams/unrelated" },
      ],
      agentWorkspaceExists: { lead: false, other: true },
      modelsFull: [
        { key: "anthropic/claude-opus-5-5", available: true, local: false },
        { key: "anthropic/claude-sonnet-5", available: true, local: false },
        { key: "google/gemini-flash", available: true, local: false },
      ],
      models: [
        { key: "anthropic/claude-opus-5-5", available: true },
        { key: "anthropic/claude-sonnet-5", available: true },
        { key: "google/gemini-flash", available: true },
      ],
    }).findings;
    const codes = findings.map((f) => f.code);
    expect(codes).toContain("host-agent-dead");
    expect(codes).toContain("host-agent-unrelated");
    expect(findings.filter(finding => finding.message.includes('"owner"'))).toEqual([]);
  });
});

describe("M1 proposal validation, plan context, update, and transactional approve", () => {
  it("requires name for new standing members and modelWhy whenever model is set", () => {
    const missingName = parseSquadProposalInput({
      goal: "Test",
      squad: {
        id: "team-a",
        name: "Team A",
        coordinator: { id: "lead", role: "coordinator", why: "leads" },
        specialists: [],
      },
    });
    expect(missingName.ok).toBe(false);
    expect(!missingName.ok && missingName.errors.join(" ")).toContain("display name");

    const missingWhy = parseSquadProposalInput({
      goal: "Test",
      squad: {
        id: "team-a",
        name: "Team A",
        coordinator: { id: "lead", source: "host", role: "coordinator", model: "acme/one", why: "leads" },
        specialists: [],
      },
    });
    expect(missingWhy.ok).toBe(false);
    expect(!missingWhy.ok && missingWhy.errors.join(" ")).toContain("modelWhy");
  });

  it("buildSquadPlanContext classifies self, in-squad, missing-workspace, and active agents", async () => {
    const root = await tempRoot();
    const projDir = path.join(root, "proj");
    await fs.mkdir(projDir, { recursive: true });
    const squadsDir = path.join(root, "squads");
    await fs.mkdir(path.join(squadsDir, "existing"), { recursive: true });
    await fs.writeFile(
      path.join(squadsDir, "existing", "squad.json"),
      JSON.stringify({
        schemaVersion: 1,
        id: "existing",
        sharedDir: path.join(root, "s"),
        privateRoot: path.join(root, "p"),
        coordinator: { id: "taken", source: "host" },
        specialists: [],
      }),
    );
    const registry = createSquadRegistry({ squadsDir });
    const ctx = await buildSquadPlanContext(
      {
        registry,
        run: async (args) => {
          if (args[0] === "agents") {
            return ok(
              JSON.stringify([
                { id: "me", workspace: projDir, model: "acme/one" },
                { id: "taken", workspace: root },
                { id: "ghost", workspace: path.join(root, "gone") },
                { id: "peer", workspace: root },
              ]),
            );
          }
          return ok(JSON.stringify({ models: [{ key: "acme/one", available: true, local: false, tags: [] }, { key: "local/qwen", available: true, local: true, tags: [] }] }));
        },
      },
      { callerAgentId: "me", projectPath: projDir },
    );
    const byId = Object.fromEntries(ctx.agents.map((a) => [a.id, a]));
    expect(byId.me).toMatchObject({ status: "self", matchesProject: true });
    expect(byId.taken).toMatchObject({ status: "in-squad", inSquad: "existing" });
    expect(byId.ghost).toMatchObject({ status: "missing-workspace" });
    expect(byId.peer).toMatchObject({ status: "active" });
    expect(ctx.openshell).toEqual({ enabled: null, state: "unknown" });
    expect(byId.me?.sandbox).toEqual({ mode: "unknown", backend: null });
    expect(ctx.localModelsAvailable).toEqual(["local/qwen"]);
  });

  it("buildSquadPlanContext resolves host agents in-process from readHostConfig without spawning agents list", async () => {
    const seen: string[][] = [];
    const root = await tempRoot();
    const registry = createSquadRegistry({ squadsDir: path.join(root, "squads") });
    const ctx = await buildSquadPlanContext(
      {
        registry,
        run: async (args) => {
          seen.push(args);
          if (args[0] === "models") return ok(JSON.stringify({ models: [] }));
          return { code: 1, stdout: "", stderr: `unexpected CLI call: ${args.join(" ")}` };
        },
        readHostConfig: () => ({
          agents: {
            defaults: { sandbox: { mode: "non-main", backend: "openshell" } },
            entries: {
              lead: { workspace: root, identity: { name: "Lead" } },
              builder: { workspace: root, sandbox: { mode: "all", backend: "docker", docker: { binds: ["/private-data:/work:ro"] } } },
              auditor: { workspace: root, sandbox: { mode: "off" } },
            },
          },
          plugins: { entries: { openshell: { enabled: true, config: {
            command: path.join(root, "unavailable-openshell"), gatewayEndpoint: "https://private.example.org", policy: "/private-policy.yaml",
          } } } },
        }),
      },
      { callerAgentId: "lead" },
    );
    expect(seen.some((args) => args[0] === "agents")).toBe(false);
    expect(ctx.caller?.id).toBe("lead");
    expect(ctx.caller?.sandbox).toEqual({ mode: "non-main", backend: "openshell" });
    expect(ctx.agents.find((a) => a.id === "builder")?.sandbox).toEqual({ mode: "all", backend: "docker" });
    expect(ctx.agents.find((a) => a.id === "auditor")?.sandbox).toEqual({ mode: "off", backend: null });
    expect(ctx.openshell).toEqual({ enabled: true, state: "not-installed" });
    expect(JSON.stringify(ctx)).not.toMatch(/private\.example|private-data|private-policy|unavailable-openshell/);
  });

  it.each(["docker", "off"] as const)("accepts an explicit %s for new members of presets with role grants", async (backend) => {
    const root = await tempRoot();
    for (const squadId of ["guarded-crew"]) {
      const preset = await loadPreset(squadId);
      expect(preset.specialists?.some((member) => member.openshellPolicy?.presets?.length)).toBe(true);
      const parsed = parseSquadManifest(instantiatePreset(preset, {
        squadId, sharedDir: path.join(root, "shared"), privateRoot: path.join(root, "private"), backend,
      }));
      if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
      const { manifest } = parsed;
      const hostConfig = { agents: { defaults: { sandbox: { backend: "openshell" } } } };
      expect(manifest.specialists.every(member => member.openshellPolicy === undefined)).toBe(true);
      expect(runSquadDoctor(manifest, { hostConfig }).findings.filter((f) => f.severity === "error")).toEqual([]);
      const plan = resolveProvisioning(manifest, buildSquadPlan(manifest), hostConfig);
      expect(plan.baseline).toBeUndefined();
      for (const entry of Object.values(plan.patch.agents.entries)) {
        expect(entry.sandbox).toMatchObject(backend === "off" ? { mode: "off" } : { mode: "all", backend });
      }
    }
  });

  it("keeps proposal pending when execUp fails and supports inline proposal updates", async () => {
    const root = await tempRoot();
    const squadsDir = path.join(root, "squads");
    const registry = createSquadRegistry({ squadsDir });
    const store = createSquadProposalStore(resolveSquadProposalsDir(squadsDir));
    const stored = await store.put(
      {
        goal: "Ship feature",
        squad: {
          id: "retry-team",
          sandbox: { enabled: true, backend: "docker" },
          name: "Retry Team",
          coordinator: { id: "retry-lead", name: "Lead", role: "coordinator", why: "leads" },
          specialists: [],
        },
      },
      "main",
    );
    const run = async (args: string[]): Promise<ClawCommandResult> => {
      if (args[0] === "agents" && args[1] === "list") return ok("[]");
      if (args[0] === "models") return ok(JSON.stringify({ models: [{ key: "acme/one", available: true, local: false, tags: [] }] }));
      if (args[0] === "gateway") return ok(JSON.stringify({ shutdownBudget: { activeWork: { runs: 0 } } }));
      if (args[0] === "config") return ok("{}");
      return { code: 1, stdout: "", stderr: "boom" };
    };
    const squadUp = createSquadUpOps({
      registry,
      readHostConfig: () => ({}),
      runClawCommand: run,
      mutateConfig: (async () => ({ changed: true })) as never,
      canWriteBindAllowlist: async () => false,
      ledger: openLedger(path.join(root, "ledger.sqlite")),
      logger: { info: () => {} },
    });
    const updated = await runSquadProposalAction(
      { proposals: store, registry, run, squadUp },
      "squad-proposal-update",
      { id: stored.id, squad: { ...stored.squad, name: "Renamed Team" } },
    );
    expect(updated.ok).toBe(true);
    expect((await store.get(stored.id))?.squad.name).toBe("Renamed Team");

    const deps = { proposals: store, registry, run, squadUp };
    const preview = await runSquadProposalAction(deps, "squad-proposal-approve", { id: stored.id });
    if (!preview.ok) throw new Error(preview.errors.join("\n"));
    const approved = await runSquadProposalAction(deps, "squad-proposal-approve", { id: stored.id, confirm: true, proposalReview: preview.proposalReview });
    expect(approved.ok).toBe(false);
    expect(registry.get("retry-team")?.manifest?.name).toBe("Renamed Team");
    expect(await store.get(stored.id)).toBeDefined();
  });
});

describe("M1 template model/identity parity and remove-squad", () => {
  it("carries model and identity for template members into plan and config patch", () => {
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "tpl-squad",
      sharedDir: "/tmp/tpl/shared",
      privateRoot: "/tmp/tpl/private",
      coordinator: {
        id: "tpl-lead",
        source: "template",
        template: "stock:coordinator",
        role: "coordinator",
        model: "openai/gpt-6.2-sol",
        identity: { name: "Ada", emoji: "🧭" },
      },
      specialists: [],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const plan = buildSquadPlan(parsed.manifest);
    const tpl = plan.actions.find((a) => a.kind === "template");
    expect(tpl).toMatchObject({ model: "openai/gpt-6.2-sol", identity: { name: "Ada", emoji: "🧭" } });
    if (!tpl || tpl.kind !== "template") throw new Error("expected template action");
    const patch = buildMemberConfigPatch([tpl]);
    const draft = { agents: { entries: { "tpl-lead": { model: { primary: "old/model" } } } } };
    applyMemberConfigPatch(draft, patch);
    expect(draft.agents.entries["tpl-lead"].model).toEqual({ primary: "openai/gpt-6.2-sol" });
  });

  it("remove-squad deletes only inside squadsDir", async () => {
    const root = await tempRoot();
    const squadsDir = path.join(root, "squads");
    const sqDir = path.join(squadsDir, "bye");
    await fs.mkdir(sqDir, { recursive: true });
    const manifestPath = path.join(sqDir, "squad.json");
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "bye",
      sharedDir: path.join(sqDir, "shared"),
      privateRoot: path.join(sqDir, "private"),
      coordinator: { id: "bye-lead", source: "host" },
      specialists: [],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    await fs.writeFile(manifestPath, JSON.stringify(parsed.manifest));
    const registry = createSquadRegistry({ squadsDir });
    const deps = {
      run: async (args: string[]) => args[0] === "automations" ? ok('{"jobs":[]}') : ok("{}"),
      getManifest: () => parsed.manifest,
      manifestPath,
      registry,
      identitySet: async () => ({ ok: true as const, manifest: parsed.manifest, host: "written" }),
      upsertBoard: async () => ({ ok: true as const, board: { id: "bye" } }),
      createCard: async () => ({ ok: true as const, cardId: "c1" }),
      createLinkedCard: async () => ({ ok: true as const, cardId: "c1" }),
      mkdir: async () => undefined,
      writeNewFile: async () => {},
      getLiveCards: async () => [],
    };
    const outside = await runPanelAction({ ...deps, manifestPath: path.join(root, "outside", "squad.json") }, "remove-squad", { confirm: true });
    expect(outside.ok).toBe(false);
    const removed = await runPanelAction(deps, "remove-squad", { confirm: true });
    expect(removed).toMatchObject({ ok: true, removed: "bye", agents: ["bye-lead"], kept: [] });
    await expect(fs.stat(sqDir)).rejects.toThrow();
  });
});

describe("squad_plan_context picker guidance", () => {
  it("reports OpenClaw picker size and ephemeral-by-default guidance from squad_plan_context", async () => {
    const root = await tempRoot();
    const squadsDir = path.join(root, "squads");
    const registry = createSquadRegistry({ squadsDir });
    let capturedFactory: ((ctx: { agentId?: string }) => { execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }> }> }) | undefined;
    registerSquadPlanContextTool(
      {
        registerTool: (factory: unknown) => {
          capturedFactory = factory as typeof capturedFactory;
        },
      } as never,
      {
        registry,
        readHostConfig: () => ({ plugins: { entries: { openshell: { enabled: false } } } }),
        run: async (args) => {
          if (args[0] === "agents") return ok(JSON.stringify([{ id: "lead", workspace: root }, { id: "peer", workspace: root }]));
          return ok(JSON.stringify({ models: [{ key: "acme/fast", available: true, local: false, tags: [] }] }));
        },
      },
    );
    const tool = capturedFactory!({ agentId: "lead" });
    const out = await tool.execute("call-1", {});
    const text = out.content[0]!.text;
    expect(text).toContain("Current OpenClaw agent picker size: 2 agent(s).");
    expect(text).toContain("OpenShell probe: disabled");
    expect(text).toContain("New squads default to host runtime (sandbox: { enabled: false })");
    expect(text).toContain("Ephemeral model and modelWhy are optional");
    expect(text).toContain("sandbox=unknown");
    expect(text).toContain("Default to ephemerals");
    expect(text).toContain("persistent cross-session memory");
    expect(text).toContain("For a new squad, you coordinate the work.");
    expect(text).not.toContain("peer");
    expect(text).not.toContain("Ask whether");
    expect(text).toContain("Preserve current in squad.modelRouting");
    const roles = await tool.execute("call-roles", {
      roles: [{ id: "sources", role: "Check screenshots", needsMemory: true }], modelRouting: "local-only",
    });
    expect(roles).toMatchObject({ details: { modelRouting: "local-only", roleMatrix: [{
      id: "sources", tier: "hybrid", ownerRequired: true, inputs: ["text", "image"], model: null,
    }] } });
    expect(roles.content[0]!.text).toContain("Advisory role matrix (local-only)");
    expect(roles.content[0]!.text).toContain("No verified text + image input match");
  });
});
