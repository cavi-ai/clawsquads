import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { runSquadProposalAction, type SquadProposalActionDeps } from "../../src/actions/squad-actions.js";
import { openLedger } from "../../src/ledger/store.js";
import { listManifestHistory } from "../../src/manifest/squad-history.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { registerSquadApplyTool } from "../../src/squad/lifecycle/squad-apply-tool.js";
import { createSquadUpOps, type SquadUpOps } from "../../src/squad/lifecycle/squad-up-exec.js";
import { registerSquadProposalTool } from "../../src/squad/proposals/squad-proposal-tool.js";
import {
  createSquadProposalStore,
  evaluateProposal,
  resolveSquadProposalsDir,
  viewSquadProposals,
} from "../../src/squad/proposals/squad-proposals.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { installApplySkill } from "../../src/squad/system-agent.js";
import { specialist } from "../helpers/member-fixtures.js";

const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });
const fail = (stderr: string): ClawCommandResult => ({ code: 1, stdout: "", stderr });

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function makeTempRoot(prefix = "clawsquads-upg-"): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  roots.push(root);
  return root;
}

async function seedSquad(
  squadsDir: string,
  root: string,
  id: string,
  overrides: Record<string, unknown> = {},
) {
  const squadDir = path.join(squadsDir, id);
  const sharedDir = path.join(root, id, "shared");
  const privateRoot = path.join(root, id, "private");
  await fs.mkdir(squadDir, { recursive: true });
  await fs.mkdir(sharedDir, { recursive: true });
  await fs.mkdir(privateRoot, { recursive: true });
  const manifest = {
    schemaVersion: 1,
    version: "1.0.0",
    id,
    name: "Studio Lab",
    sharedDir,
    privateRoot,
    sharedMount: "/squad",
    ui: { skin: "studio-dark", dashboards: ["overview"], namingTheme: "arcade" },
    sandbox: { enabled: true, backend: "docker", image: "node:22-slim", network: "none" },
    budget: { tokens: 100_000, period: "day" },
    memory: { adapter: "knowledge" },
    board: { adapter: "internal" },
    audit: { enabled: true, schedule: "manual", maxAuditsPerDay: 2 },
    sharedMembers: [{ id: "shared-helper", homeSquad: "alpha-ops", role: "helper" }],
    coordinator: {
      id: `${id}-lead`,
      role: "coordinator",
      source: "template",
      template: "stock:coordinator",
      model: "acme/one",
      identity: { name: "Atlas", emoji: "🧭", avatar: "stock-avatar:atlas", theme: "arcade" },
      lobster: true,
      extraSharedRoots: [path.join(root, id, "extra")],
    },
    specialists: [
      {
        id: `${id}-brick`,
        role: "builder",
        domain: "delivery",
        source: "template",
        template: "stock:builder",
        model: "acme/one",
        identity: { name: "Brick", emoji: "🧱", theme: "arcade" },
        tools: { allow: ["read", "write"] },
        sharedWith: ["alpha-ops"],
      },
    ],
    ephemerals: [
      {
        id: "scout",
        purpose: "Inspect repository files",
        domain: "delivery",
        model: "acme/one",
        tools: { allow: ["read", "grep"], deny: ["write"] },
        identity: { name: "Scout", avatar: "stock-avatar:scout" },
      },
      {
        id: "writer",
        purpose: "Draft release summaries",
        tools: { allow: ["write"], deny: ["exec"] },
      },
    ],
    workflows: [
      {
        id: "ship",
        name: "Ship",
        steps: [{ id: "plan", title: "Plan", runner: `${id}-lead` }],
      },
    ],
    ...overrides,
  };
  await fs.writeFile(path.join(squadDir, "squad.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

async function upgradeWorld(options: { hostAgents?: string[]; externalManifest?: boolean } = {}) {
  const root = await makeTempRoot();
  const squadsDir = path.join(root, "squads");
  await fs.mkdir(squadsDir, { recursive: true });
  await seedSquad(squadsDir, root, "alpha-ops", {
    sharedMembers: undefined,
    coordinator: { id: "alpha-ops-lead", role: "coordinator", source: "agent" },
    specialists: [{ id: "shared-helper", role: "helper", domain: "ops", source: "agent", sharedWith: ["*"] }],
    ephemerals: [],
    workflows: [],
  });
  await seedSquad(squadsDir, root, "studio-lab");
  const externalPath = path.join(root, "external-crew", "squad.json");
  if (options.externalManifest) {
    await seedSquad(root, root, "ext-crew");
    await fs.rename(path.join(root, "ext-crew"), path.dirname(externalPath));
  }
  const registry = createSquadRegistry({
    squadsDir,
    ...(options.externalManifest ? { extraManifestPaths: () => [externalPath] } : {}),
  });
  const store = createSquadProposalStore(resolveSquadProposalsDir(squadsDir));
  const roster = new Map<string, string>(
    (options.hostAgents ?? ["studio-lab-lead", "studio-lab-brick"]).map((id) => [id, path.join(root, "host", id)]),
  );
  for (const dir of roster.values()) await fs.mkdir(dir, { recursive: true });
  const calls: string[][] = [];
  const draft = { agents: { entries: {} } };
  const run = vi.fn(async (args: string[]): Promise<ClawCommandResult> => {
    calls.push(args);
    const [a, b] = args;
    if (a === "agents" && b === "list") {
      return ok(JSON.stringify([...roster].map(([id, workspace]) => ({ id, workspace }))));
    }
    if (a === "agents" && b === "add") {
      const id = args[2]!;
      const ws = args[args.indexOf("--workspace") + 1]!;
      await fs.mkdir(ws, { recursive: true });
      roster.set(id, ws);
      return ok(JSON.stringify({ agentId: id }));
    }
    if (a === "agents" && b === "set-identity") return ok("{}");
    if (a === "models") return ok(JSON.stringify({ models: [{ key: "acme/one", available: true }, { key: "acme/two", available: true }] }));
    if (a === "templates" && b === "add") {
      if (args.includes("--dry-run")) return ok("{}");
      const id = args[args.indexOf("--agent-id") + 1]!;
      const ws = path.join(root, "template-workspaces", id);
      await fs.mkdir(ws, { recursive: true });
      roster.set(id, ws);
      return ok(JSON.stringify({ agentId: id }));
    }
    if (a === "gateway" && b === "call") return ok(JSON.stringify({ shutdownBudget: { activeWork: { runs: 0 } } }));
    if (a === "config" && b === "get" && args[2] === "agents.entries") return ok(JSON.stringify(draft.agents.entries));
    if (a === "config" && b === "get" && args[2] === "plugins.entries.clawsquads.hooks") {
      return ok('{"allowConversationAccess":true}');
    }
    if (a === "config" && b === "get") return ok('{"id":"x"}');
    return fail(`unhandled ${args.join(" ")}`);
  });
  const squadUp = createSquadUpOps({
    registry,
    readHostConfig: () => draft,
    runClawCommand: run,
    mutateConfig: (async (params: { mutate: (draft: never, ctx: never) => unknown }) => {
      await params.mutate(draft as never, {} as never);
      return { changed: true };
    }) as never,
    canWriteBindAllowlist: async () => false,
    ledger: openLedger(path.join(root, "ledger.sqlite")),
    logger: { info: () => {} },
  });
  const outcomeCalls: Array<{ id: string; text: string; local: boolean }> = [];
  const deps: SquadProposalActionDeps = {
    proposals: store,
    registry,
    run,
    squadUp,
    proposalOutcome: async (id, text, local) => {
      outcomeCalls.push({ id, text, local });
    },
  };
  return { root, squadsDir, registry, store, run, squadUp, deps, calls, roster, draft, outcomeCalls };
}

const upgradeProposal = (overrides: Record<string, unknown> = {}) => ({
  goal: "Upgrade studio-lab with a second specialist and refreshed lanes",
  squad: {
    id: "studio-lab",
    name: "Studio Lab v2",
    version: "1.1.0",
    coordinator: {
      id: "studio-lab-lead",
      role: "coordinator",
      template: "stock:coordinator",
      name: "Atlas",
      emoji: "🧭",
      why: "routes work",
    },
    specialists: [
      specialist("studio-lab-brick", "builder", "delivery", { name: "Brick", emoji: "🧱", model: "acme/two", modelWhy: "stronger coding model", tools: { allow: ["read", "write"] } }),
      specialist("studio-lab-hawk", "reviewer", "review", { name: "Hawk", model: "acme/one", modelWhy: "fast review" }),
    ],
    ephemerals: [
      {
        id: "scout",
        purpose: "Inspect repository files",
        // omit model & tools to confirm omitted fields clear instead of resurrecting from current
      },
      {
        id: "auditor",
        purpose: "Check quality gates",
        model: "acme/two",
        modelWhy: "thorough checks",
        tools: { allow: ["read", "exec", "grep"], deny: ["write"] },
      },
    ],
    ...overrides,
  },
});

describe("evaluateProposal upgrade vs collision invariant", () => {
  it("switches to upgrade mode for same coordinator, preserves manifest-only fields, clears omitted ones, and computes diff", async () => {
    const w = await upgradeWorld();
    const workflowsDir = await fs.mkdtemp(path.join(os.homedir(), ".clawsquads-workflows-"));
    roots.push(workflowsDir);
    await seedSquad(w.squadsDir, w.root, "studio-lab", { workflowsDir });
    const res = await evaluateProposal(upgradeProposal().squad as never, {
      registry: w.registry,
      run: w.run,
    });

    expect(res.mode).toBe("upgrade");
    expect(res.errors).toEqual([]);
    expect(res.manifest).toBeDefined();
    const m = res.manifest!;
    // Preserved top-level immutable and unproposed fields
    expect(m.sharedDir).toBe(path.join(w.root, "studio-lab", "shared"));
    expect(m.privateRoot).toBe(path.join(w.root, "studio-lab", "private"));
    expect(m.workflowsDir).toBe(workflowsDir);
    expect(m.ui).toEqual({ skin: "studio-dark", dashboards: ["overview"], namingTheme: "arcade" });
    expect(m.sandbox).toEqual({ enabled: true, backend: "docker", image: "node:22-slim", network: "none" });
    expect(m.budget).toEqual({ tokens: 100_000, period: "day" });
    expect(m.memory).toEqual({ adapter: "knowledge" });
    expect(m.board).toEqual({ adapter: "internal" });
    expect(m.audit).toEqual({ enabled: true, schedule: "manual", maxAuditsPerDay: 2 });
    expect(m.sharedMembers).toEqual([{ id: "shared-helper", homeSquad: "alpha-ops", role: "helper" }]);
    expect(m.workflows).toHaveLength(1);

    // Preserved manifest-only member fields while clearing omitted model
    expect(m.coordinator.model).toBeUndefined();
    expect(m.coordinator.lobster).toBe(true);
    expect(m.coordinator.extraSharedRoots).toEqual([path.join(w.root, "studio-lab", "extra")]);
    expect(m.coordinator.identity?.avatar).toBe("stock-avatar:atlas");
    expect(m.specialists[0]!.sharedWith).toEqual(["alpha-ops"]);

    // Preserved manifest-only ephemeral fields while clearing omitted model and tools
    const scout = m.ephemerals.find((e) => e.id === "scout")!;
    expect(scout.domain).toBe("delivery");
    expect(scout.identity?.avatar).toBe("stock-avatar:scout");
    expect(scout.model).toBeUndefined();
    expect(scout.tools).toBeUndefined();

    // Structured diff
    expect(res.upgradeDiff).toEqual({
      hasChanges: true,
      settingsChanged: ["name", "version"],
      members: [
        { id: "studio-lab-lead", name: "Atlas", change: "updated", beforeModel: "acme/one", fields: ["model"] },
        { id: "studio-lab-brick", name: "Brick", change: "updated", beforeModel: "acme/one", afterModel: "acme/two", fields: ["model"] },
        { id: "studio-lab-hawk", name: "Hawk", change: "added", afterModel: "acme/one", fields: [] },
      ],
      profiles: [
        {
          id: "scout",
          name: "Scout",
          change: "updated",
          beforeModel: "acme/one",
          beforeToolCount: 2,
          beforeDenyCount: 1,
          fields: ["model", "tools", "identity"],
        },
        {
          id: "auditor",
          change: "added",
          afterModel: "acme/two",
          afterToolCount: 3,
          afterDenyCount: 1,
          fields: [],
        },
        {
          id: "writer",
          change: "removed",
          beforeToolCount: 1,
          beforeDenyCount: 1,
          fields: [],
        },
      ],
      workflows: [],
      unchangedCounts: { members: 0, profiles: 0, workflows: 1 },
    });
  });

  it("refuses removing a provisioned standing member via applyManifestEdit", async () => {
    const w = await upgradeWorld();
    const res = await evaluateProposal(
      upgradeProposal({ specialists: [] }).squad as never,
      { registry: w.registry, run: w.run },
    );
    expect(res.mode).toBe("upgrade");
    expect(res.errors.some((e) => e.code === "manifest" && e.message.includes('"studio-lab-brick" is provisioned'))).toBe(true);
  });

  it("suppresses persistent-backings/identities warnings for already-registered ephemeral backings", async () => {
    const root = await makeTempRoot();
    const squadsDir = path.join(root, "squads");
    await fs.mkdir(squadsDir, { recursive: true });
    await seedSquad(squadsDir, root, "studio-lab", {
      ephemerals: [
        {
          id: "vault-runner",
          purpose: "Run backed tasks",
          isolation: "backing",
          tools: { allow: ["read"] },
        },
      ],
    });
    const registry = createSquadRegistry({ squadsDir });
    const res = await evaluateProposal(
      {
        id: "studio-lab",
        name: "Studio Lab",
        coordinator: { id: "studio-lab-lead", role: "coordinator", template: "stock:coordinator", name: "Atlas", why: "routes" },
        specialists: [specialist("studio-lab-brick", "builder", "delivery")],
        ephemerals: [
          {
            id: "vault-runner",
            purpose: "Run backed tasks updated",
            isolation: "backing",
            tools: { allow: ["read", "grep"] },
            backingWhy: "needs persistent state",
          },
        ],
      } as never,
      {
        registry,
        hostContext: {
          hostAgents: [
            { id: "studio-lab-lead", workspace: path.join(root, "host", "lead") },
            { id: "studio-lab-brick", workspace: path.join(root, "host", "brick") },
            { id: "studio-lab-eph-vault-runner", workspace: path.join(root, "studio-lab", "private", "eph-vault-runner") },
          ],
        },
      },
    );
    expect(res.mode).toBe("upgrade");
    expect(res.warnings.filter((issue) => issue.code === "persistent-backings")).toEqual([]);
    expect(res.warnings.filter((issue) => issue.code === "persistent-identities")).toEqual([]);
  });

  it("stays in create mode and emits squad-exists for distinct coordinator or corrupt squad.json", async () => {
    const w = await upgradeWorld();
    const diffCoord = await evaluateProposal(
      {
        ...upgradeProposal().squad,
        coordinator: { id: "other-lead", role: "coordinator", template: "stock:coordinator", name: "Other", why: "routes" },
      } as never,
      { registry: w.registry },
    );
    expect(diffCoord.mode).toBe("create");
    expect(diffCoord.errors.map((e) => e.code)).toContain("squad-exists");

    await fs.writeFile(path.join(w.squadsDir, "studio-lab", "squad.json"), "{corrupt");
    w.registry.invalidate();
    const corrupt = await evaluateProposal(upgradeProposal().squad as never, { registry: w.registry });
    expect(corrupt.mode).toBe("create");
    expect(corrupt.errors.map((e) => e.code)).toContain("squad-exists");
  });
});

describe("squad-proposal-update & squad-proposal-approve in upgrade mode", () => {
  it("saves edits with approval blockers and returns them as errors", async () => {
    const w = await upgradeWorld();
    const profile = { id: "scout", purpose: "Inspect files", isolation: "backing", tools: { allow: ["read"] } };
    const stored = await w.store.put(upgradeProposal({ ephemerals: [{ ...profile, backingWhy: "Keeps project notes" }] }) as never, "main");
    const squad = { ...stored.squad, ephemerals: [profile] };
    const updated = await runSquadProposalAction(w.deps, "squad-proposal-update", { id: stored.id, squad });
    const blocker = expect.objectContaining({ code: "proposal-policy", message: expect.stringContaining("backingWhy") });
    expect(updated).toMatchObject({ ok: true, proposal: { doctor: { errors: expect.arrayContaining([blocker]) } } });
    expect((await w.store.get(stored.id))?.squad.ephemerals).toEqual([profile]);
    expect(await runSquadProposalAction(w.deps, "squad-proposal-approve", { id: stored.id })).toMatchObject({
      ok: false, errors: expect.arrayContaining([expect.stringContaining("backingWhy")]),
    });
  });

  it("squad-proposal-update clears bad model and overlapping deny entries, returning mode and upgradeDiff", async () => {
    const w = await upgradeWorld();
    const stored = await w.store.put(
      upgradeProposal({
        specialists: [
          specialist("studio-lab-brick", "builder", "delivery", { model: "missing/model", modelWhy: "broken" }),
        ],
        ephemerals: [
          {
            id: "scout",
            purpose: "Inspect repository files",
            tools: { allow: ["mcp__*"], deny: ["mcp__delete"] },
          },
        ],
      }) as never,
      "main",
    );

    const views = await viewSquadProposals(w.store, { registry: w.registry, run: w.run });
    expect(views[0]!.mode).toBe("upgrade");
    expect(views[0]!.upgradeDiff?.hasChanges).toBe(true);
    expect(views[0]!.doctor.errors.some((e) => e.code === "model-unknown" && e.path === "specialists.0.model")).toBe(true);
    expect(views[0]!.doctor.warnings.some((warn) => warn.code === "tool-deny-overlaps-wildcard" && warn.path === "ephemerals.0.tools.deny.0")).toBe(true);

    const updated = await runSquadProposalAction(w.deps, "squad-proposal-update", {
      id: stored.id,
      squad: upgradeProposal({
        specialists: [specialist("studio-lab-brick", "builder", "delivery")],
        ephemerals: [
          {
            id: "scout",
            purpose: "Inspect repository files",
            tools: { allow: ["mcp__*"] },
          },
        ],
      }).squad,
    });
    expect(updated).toMatchObject({
      ok: true,
      proposal: {
        id: stored.id,
        mode: "upgrade",
        upgradeDiff: { hasChanges: true },
        doctor: { errors: [] },
      },
    });
    expect((updated as { proposal: { doctor: { warnings: Array<{ code: string }> } } }).proposal.doctor.warnings.some((x) => x.code === "tool-deny-overlaps-wildcard")).toBe(false);
  });

  it("applies a reviewed workflow change on the squad's idle internal board", async () => {
    const w = await upgradeWorld();
    const workflow = { id: "ship", name: "Ship", steps: [{ id: "plan", title: "Plan delivery", runner: "studio-lab-lead" }] };
    const stored = await w.store.put(upgradeProposal({ workflows: [workflow] }) as never, "main");
    const args = { id: stored.id };
    const action = "squad-proposal-approve";
    const review = await runSquadProposalAction(w.deps, action, args);
    if (!review.ok) throw new Error(review.errors.join("\n"));
    const applied = await runSquadProposalAction(w.deps, action, {
      ...args, confirm: true, proposalReview: review.proposalReview, acknowledgeTemplateRisk: true,
    });
    if (!applied.ok) throw new Error(applied.errors.join("\n"));
    expect(applied).toMatchObject({ ok: true });
    expect(w.registry.get("studio-lab")?.manifest?.workflows).toMatchObject([workflow]);
    expect(await w.store.get(stored.id)).toBeUndefined();
  });

  it("squad-proposal-approve plans, writes manifest atomically with history, provisions, resolves, and retries cleanly", async () => {
    const w = await upgradeWorld();
    Object.assign(w.draft.agents.entries, { "studio-lab-brick": { model: "acme/one" } });
    const deps = { ...w.deps, hostConfig: () => w.draft };
    const stored = await w.store.put(
      upgradeProposal({
        specialists: [
          specialist("studio-lab-brick", "builder", "delivery", { name: "Brick", emoji: "🧱", model: "acme/two", modelWhy: "stronger coding model", tools: { allow: ["read", "write"] } }),
          { id: "studio-lab-hawk", name: "Hawk", role: "reviewer", domain: "review", source: "agent", model: "acme/one", modelWhy: "fast review", why: "reviews work" },
        ],
      }) as never,
      "main",
    );

    const planned = await runSquadProposalAction(deps, "squad-proposal-approve", { id: stored.id, confirm: false });
    if (!planned.ok) throw new Error(planned.errors.join("\n"));
    expect(planned).toMatchObject({
      ok: true,
      mode: "upgrade",
      upgradeDiff: {
        hasChanges: true,
        settingsChanged: ["name", "version"],
        members: expect.arrayContaining([expect.objectContaining({ id: "studio-lab-brick", afterModel: "acme/two", retainedModel: "acme/one" })]),
      },
      plan: { members: expect.any(Array) },
    });

    // Simulate a failure during squadUp.run on first attempt so retry path is also verified
    const failOnce: SquadUpOps = {
      plan: w.squadUp.plan,
      run: async () => ({
        result: { failed: true, installed: [], attached: [], installedComplete: false, steps: [], error: "transient error" } as never,
        stamp: undefined,
      }),
    };
    const failingDeps: SquadProposalActionDeps = { ...deps, squadUp: failOnce };
    const firstAttempt = await runSquadProposalAction(failingDeps, "squad-proposal-approve", {
      id: stored.id,
      confirm: true,
      proposalReview: planned.proposalReview,
      acknowledgeTemplateRisk: true,
    });
    expect(firstAttempt).toMatchObject({
      ok: false,
      errors: [expect.stringContaining("upgrade is saved but proposal stays pending for retry")],
    });
    expect(await w.store.get(stored.id)).toBeDefined();

    // Retry succeeds via resumeSaved
    const retry = await runSquadProposalAction(deps, "squad-proposal-approve", { id: stored.id });
    if (!retry.ok) throw new Error(retry.errors.join("\n"));
    const secondAttempt = await runSquadProposalAction(deps, "squad-proposal-approve", {
      id: stored.id,
      confirm: true,
      proposalReview: retry.proposalReview,
      acknowledgeTemplateRisk: true,
    });
    expect(secondAttempt).toEqual(
      expect.objectContaining({
        ok: true,
        mode: "upgrade",
        squad: "studio-lab",
        served: true,
      }),
    );
    expect(await w.store.get(stored.id)).toBeUndefined();
    expect(w.outcomeCalls).toEqual([{ id: stored.id, text: "Squad studio-lab was upgraded.", local: false }]);

    const manifestPath = path.join(w.squadsDir, "studio-lab", "squad.json");
    const saved = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    expect(saved.name).toBe("Studio Lab v2");
    expect(saved.version).toBe("1.1.0");
    expect(saved.coordinator.model).toBeUndefined();
    expect(saved.specialists[0].model).toBe("acme/two");
    expect(w.draft.agents.entries).toMatchObject({ "studio-lab-brick": { model: "acme/one" } });
    const history = await listManifestHistory(manifestPath);
    expect(history.current?.actor).toBe("proposal-approve");
    expect(history.revisions.length).toBeGreaterThanOrEqual(1);
  });

  it("preserves a manifest edit made during provisioning planning", async () => {
    const w = await upgradeWorld();
    const stored = await w.store.put(upgradeProposal() as never, "main");
    const planned = await runSquadProposalAction(w.deps, "squad-proposal-approve", { id: stored.id });
    if (!planned.ok) throw new Error(planned.errors.join("\n"));
    const deps = {
      ...w.deps,
      squadUp: {
        ...w.squadUp,
        async plan(...args: Parameters<SquadUpOps["plan"]>) {
          const plan = await w.squadUp.plan(...args);
          await seedSquad(w.squadsDir, w.root, "studio-lab", { name: "Studio Lab Operations" });
          return plan;
        },
      },
    };
    const result = await runSquadProposalAction(deps, "squad-proposal-approve", {
      id: stored.id, confirm: true, proposalReview: planned.proposalReview, acknowledgeTemplateRisk: true,
    });
    expect(result).toMatchObject({ ok: false, reviewRequired: true });
    expect(w.registry.get("studio-lab")?.manifest?.name).toBe("Studio Lab Operations");
    expect(await w.store.get(stored.id)).toBeDefined();
  });

  it("refuses upgrading an unmanaged (external) squad directory", async () => {
    const w = await upgradeWorld({ externalManifest: true });
    const stored = await w.store.put({
      goal: "Upgrade external squad",
      squad: {
        id: "ext-crew",
        name: "Ext Crew v2",
        coordinator: { id: "ext-crew-lead", role: "coordinator", template: "stock:coordinator", name: "Atlas", why: "routes" },
        specialists: [specialist("ext-crew-brick", "builder", "delivery")],
      },
    } as never, "main");
    const res = await runSquadProposalAction(w.deps, "squad-proposal-approve", { id: stored.id, confirm: true, acknowledgeTemplateRisk: true });
    expect(res).toEqual({ ok: false, errors: ["refusing to upgrade an unmanaged squad directory"] });
  });
});

describe("squad_propose and squad_apply upgrade UX", () => {
  it("squad_propose reports upgrade mode and upgradeDiff in text and details", async () => {
    const w = await upgradeWorld();
    let factory: ((ctx: { agentId?: string }) => { execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }> }) | undefined;
    registerSquadProposalTool({ registerTool: (f: typeof factory) => { factory = f; } } as unknown as OpenClawPluginApi, {
      registry: w.registry,
      store: w.store,
      run: w.run,
    });
    const res = await factory!({ agentId: "main" }).execute("t1", upgradeProposal());
    expect(res.content[0]!.text).toContain("Upgrade proposal ");
    expect(res.content[0]!.text).toContain("stored for existing squad Studio Lab v2 (studio-lab)");
    expect(res.details).toMatchObject({
      ok: true,
      mode: "upgrade",
      upgradeDiff: { hasChanges: true, settingsChanged: ["name", "version"] },
    });
  });

  it.each([false, true])("squad_apply verifies the reviewed revision on turn end (manifest edited: %s)", async (edited) => {
    const w = await upgradeWorld();
    const hostConfig = { agents: { defaults: { systemAgent: { agentId: "ops" } } } };
    const opsWorkspace = path.join(w.root, "ops-workspace");
    await installApplySkill(opsWorkspace);
    const handlers: Record<string, (event: unknown, ctx: Record<string, unknown>) => unknown> = {};
    let factory: ((ctx: Record<string, unknown>) => { execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }> }) | undefined;
    const apply = registerSquadApplyTool(
      {
        on: (name: string, fn: (event: unknown, ctx: Record<string, unknown>) => unknown) => {
          handlers[name] = fn;
        },
        registerTool: (fn: typeof factory) => {
          factory = fn;
        },
      } as unknown as OpenClawPluginApi,
      {
        proposals: { ...w.deps, hostConfig: () => hostConfig },
        readHostConfig: () => hostConfig,
        workspaceFor: (id) => (id === "ops" ? opsWorkspace : undefined),
      },
    );
    const agentTurns: string[] = [];
    w.run.mockImplementation(async (args: string[]) => {
      if (args[0] === "agent") {
        agentTurns.push(args[args.indexOf("--message") + 1]!);
        return ok(JSON.stringify({ status: "ok" }));
      }
      if (args[0] === "agents" && args[1] === "list") {
        return ok(JSON.stringify([...w.roster].map(([id, workspace]) => ({ id, workspace }))));
      }
      if (args[0] === "agents" && args[1] === "set-identity") return ok("{}");
      if (args[0] === "models") return ok(JSON.stringify({ models: [{ key: "acme/one", available: true }, { key: "acme/two", available: true }] }));
      if (args[0] === "agents" && args[1] === "add") {
        const id = args[2]!;
        const ws = args[args.indexOf("--workspace") + 1]!;
        await fs.mkdir(ws, { recursive: true });
        w.roster.set(id, ws);
        return ok(JSON.stringify({ agentId: id }));
      }
      if (args[0] === "gateway" && args[1] === "call") return ok(JSON.stringify({ shutdownBudget: { activeWork: { runs: 0 } } }));
      if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return ok(JSON.stringify(w.draft.agents.entries));
      if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return ok('{"allowConversationAccess":true}');
      return ok('{"id":"x"}');
    });

    const stored = await w.store.put(
      upgradeProposal({
        specialists: [
          specialist("studio-lab-brick", "builder", "delivery", { name: "Brick", emoji: "🧱", model: "acme/two", modelWhy: "stronger coding model", tools: { allow: ["read", "write"] } }),
          { id: "studio-lab-hawk", name: "Hawk", role: "reviewer", domain: "review", source: "agent", model: "acme/one", modelWhy: "fast review", why: "reviews work" },
        ],
      }) as never,
      "main",
    );
    const sessionKey = "agent:ops:clawsquads:studio-lab:apply";
    const hook = (await handlers.before_tool_call!(
      { toolName: "squad_apply", toolCallId: "call-1", params: { proposalId: stored.id } },
      { agentId: "ops", sessionKey, runId: "run-1" },
    )) as { requireApproval?: { title: string; description: string; onResolution: (d: string) => void } };

    expect(hook.requireApproval?.title).toBe("Upgrade squad Studio Lab v2 (studio-lab)");
    expect(hook.requireApproval?.description).toContain("Allowing upgrades the squad");
    hook.requireApproval!.onResolution("allow-once");

    const execRes = await factory!({ agentId: "ops", sessionKey, runId: "run-1" }).execute("call-1", { proposalId: stored.id });
    expect(execRes.content[0]!.text).toContain("ClawSquads upgrades squad studio-lab");
    expect(execRes.details.mode).toBe("upgrade");

    if (edited) await seedSquad(w.squadsDir, w.root, "studio-lab", { name: "Studio Lab Operations" });
    handlers.agent_end!({ success: true, messages: [] }, { agentId: "ops", sessionKey, runId: "run-1" });
    await apply.idle();
    if (edited) {
      expect(agentTurns[0]).toContain("changed after it was approved");
      expect(w.registry.get("studio-lab")?.manifest?.name).toBe("Studio Lab Operations");
      expect(await w.store.get(stored.id)).toBeDefined();
    } else {
      expect(agentTurns[0]).toContain(`ClawSquads: squad studio-lab was upgraded from proposal ${stored.id}.`);
    }
  });
});
