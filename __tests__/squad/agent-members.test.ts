import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { applyMemberConfigPatch, buildMemberConfigPatch, type HostConfigDraft } from "../../src/squad/squad-config-patch.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { applySquadPlan } from "../../src/squad/lifecycle/squad-apply.js";
import { resolveMemberWorkspace } from "../../src/host/member/member-folder.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { formatSquadStatus, readSquadStatus, type SquadStatus } from "../../src/squad/health/squad-status.js";
import { runUp, type AddAgentInput, type AddTemplateInput } from "../../src/squad/lifecycle/squad-up.js";

const roots: string[] = [];
async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-agent-members-")));
  roots.push(root);
  return root;
}
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

function manifestFor(root: string, overrides: Record<string, unknown> = {}): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    name: "Alpha",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "member-one", role: "planner", model: "acme/one", identity: { name: "Ada", emoji: "🦉" } },
    specialists: [{ id: "member-two", domain: "delivery" }],
    ...overrides,
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

describe("agent members: plan and apply", () => {
  it("plans an agent action per member with its soul, model and identity", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    const plan = buildSquadPlan(manifest);
    const agents = plan.actions.flatMap((action) => (action.kind === "agent" ? [action] : []));
    expect(agents.map((action) => action.agentId)).toEqual(["member-one", "member-two"]);
    expect(agents[0]).toMatchObject({
      tier: "coordinator",
      workspace: resolveMemberWorkspace(manifest, "member-one"),
      model: "acme/one",
      identity: { name: "Ada", emoji: "🦉" },
    });
    expect(agents[0]!.soul).toContain("`clawsquads-member` skill");
    expect(agents[0]!.soul).not.toContain("skills/clawsquads-member/SKILL.md");
    expect(agents[0]!.soul).not.toMatch(/Alpha|planner|coordinator/);
    expect(plan.actions.some((action) => action.kind === "template")).toBe(false);

    const applied = await applySquadPlan(plan);
    expect(applied.agents.map((action) => action.agentId)).toEqual(["member-one", "member-two"]);
    // Apply never creates an agent member's workspace: `up` seeds it right before `agents add`.
    await expect(fs.stat(resolveMemberWorkspace(manifest, "member-one"))).rejects.toThrow();
  });

  it("gives an agent member the delegation allowlist and, sandboxed, the session sandbox mode", async () => {
    const root = await tempRoot();
    const plan = buildSquadPlan(manifestFor(root, { sandbox: { enabled: true } }));
    const agents = plan.actions.flatMap((action) => (action.kind === "agent" ? [action] : []));
    const patch = buildMemberConfigPatch(agents, { sharedDir: path.join(root, "shared") });
    expect(patch.agents.entries["member-one"]?.subagents).toEqual({ allowAgents: ["member-two"], delegationMode: "prefer" });
    expect(patch.agents.entries["member-two"]?.subagents).toEqual({ allowAgents: [] });
    expect(patch.agents.entries["member-one"]?.sandbox).toMatchObject({ mode: "all", scope: "session", workspaceAccess: "rw" });

    const draft: HostConfigDraft = { agents: { entries: { "member-one": { sandbox: { docker: { image: "keep" } } } } } };
    applyMemberConfigPatch(draft, patch);
    expect(draft.agents?.entries?.["member-one"]?.sandbox).toMatchObject({ mode: "all", scope: "session", workspaceAccess: "rw" });
  });

  it("writes no sandbox block for an agent member of an unsandboxed squad", async () => {
    const root = await tempRoot();
    const plan = buildSquadPlan(manifestFor(root, { sandbox: { enabled: false } }));
    const agents = plan.actions.flatMap((action) => (action.kind === "agent" ? [action] : []));
    expect(buildMemberConfigPatch(agents).agents.entries["member-one"]?.sandbox).toBeUndefined();
  });
});

describe("agent members: status", () => {
  it("reports the roster's workspace once registered, the planned one until then", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    const elsewhere = path.join(root, "elsewhere");
    await fs.mkdir(elsewhere, { recursive: true });
    const status = await readSquadStatus(manifest, {
      listHostAgentIds: async () => [{ id: "member-one", workspace: elsewhere }],
    });
    expect(status.members[0]).toMatchObject({ source: "agent", workspace: elsewhere, workspaceState: "present", agentState: "registered" });
    expect(status.members[1]).toMatchObject({ source: "agent", workspace: resolveMemberWorkspace(manifest, "member-two"), workspaceState: "missing", agentState: "missing" });
    expect(formatSquadStatus(status)).toContain("    not installed yet: openclaw clawsquads up");
  });
});

describe("agent members: up", () => {
  function status(members: SquadStatus["members"]): SquadStatus {
    return {
      squadId: "squad-alpha", sharedDir: "/s", sharedState: "present", sharedMount: "/squad",
      members, ephemerals: [], installed: false, orphaned: [],
    };
  }
  const member = (id: string, workspaceState: "present" | "missing", agentState: "registered" | "missing") => ({
    id, tier: "specialist" as const, source: "agent" as const,
    workspace: `/w/${id}`, workspaceState, agentState,
  });

  it("creates a missing agent member with addAgent and never calls addTemplate", async () => {
    const agentCalls: AddAgentInput[] = [];
    const templateCalls: AddTemplateInput[] = [];
    let reads = 0;
    const result = await runUp({
      ensureFiles: async () => {},
      readStatus: async () =>
        reads++ === 0
          ? status([member("member-two", "missing", "missing"), member("member-three", "present", "missing")])
          : status([member("member-two", "present", "registered"), member("member-three", "present", "registered")]),
      addTemplate: async (input) => (templateCalls.push(input), { ok: true }),
      addAgent: async (input) => (agentCalls.push(input), { ok: true }),
    });
    expect(templateCalls).toEqual([]);
    expect(agentCalls).toEqual([
      { id: "member-two", workspace: "/w/member-two" },
      { id: "member-three", workspace: "/w/member-three", adoptExistingWorkspace: true },
    ]);
    expect(result).toMatchObject({ installed: ["member-two"], adopted: ["member-three"], installedComplete: true });
  });

  it("stops at a failed agent member and names it", async () => {
    const result = await runUp({
      ensureFiles: async () => {},
      readStatus: async () => status([member("member-two", "missing", "missing")]),
      addTemplate: async () => ({ ok: true }),
      addAgent: async () => ({ ok: false, errors: ["boom"] }),
    });
    expect(result.failed).toEqual({ id: "member-two", error: "boom" });
    expect(result.installedComplete).toBe(false);
  });

  it("reports an incomplete install when agents add succeeds without creating a workspace", async () => {
    const manifest = manifestFor(await tempRoot(), { specialists: [] });
    const roster: { id: string; workspace: string }[] = [];
    const readStatus = vi.fn(() => readSquadStatus(manifest, { listHostAgentIds: async () => roster }));
    const result = await runUp({
      ensureFiles: async () => { await applySquadPlan(buildSquadPlan(manifest)); },
      readStatus,
      addAgent: async ({ id, workspace }) => {
        roster.push({ id, workspace });
        return { ok: true };
      },
      addTemplate: async () => { throw new Error("unexpected template install"); },
    });

    expect(readStatus).toHaveBeenCalledTimes(2);
    expect(result.installed).toEqual(["member-one"]);
    expect(result.installedComplete).toBe(false);
    expect(result.missing).toEqual(["member-one"]);
  });
});
