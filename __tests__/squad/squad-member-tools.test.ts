// Per-member tool loadouts: manifest shape, config patch shapes and their unwrite, the doctor rule,
// the tab snapshot field, and the member form round trip.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { buildPanelSnapshot } from "../../src/control-ui/panel/panel-data.js";
import { buildProposedManifest, formForMember } from "../../src/tab-rules/edit-model.js";
import {
  applyMemberConfigPatch,
  buildMemberConfigPatch,
  removeMemberConfigPatch,
  type HostConfigDraft,
} from "../../src/squad/squad-config-patch.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { runtimeLaneToolGrants } from "../../src/profiles/ephemeral/ephemeral-profile.js";
import { buildSquadPlan, type SquadAttachAction, type SquadTemplateAction } from "../../src/squad/lifecycle/squad-plan.js";
import { MEMBER_GRANTED_TOOLS, MEMORY_HOST_TOOLS, SQUAD_TOOL_NAMES, SWARM_COLLECTOR_TOOLS, WORKBOARD_WORKER_TOOLS } from "../../src/squad/squad-tools.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

function manifestWith(overrides: Record<string, unknown> = {}) {
  return parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/squad-alpha/shared",
    privateRoot: "/srv/squads/squad-alpha/private",
    coordinator: { id: "atlas", role: "planner", identity: { emoji: "A" } },
    specialists: [{ id: "vale", role: "builder", domain: "delivery", identity: { emoji: "V" } }],
    sandbox: { enabled: true },
    ...overrides,
  });
}

function parsed(overrides: Record<string, unknown> = {}): SquadManifest {
  const result = manifestWith(overrides);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

const template = (overrides: Partial<SquadTemplateAction> = {}): SquadTemplateAction => ({
  kind: "template",
  agentId: "atlas",
  tier: "coordinator",
  source: "/squad/templates/atlas",
  ...overrides,
});
const attach = (overrides: Partial<SquadAttachAction> = {}): SquadAttachAction => ({
  kind: "attach",
  agentId: "vale",
  tier: "specialist",
  ...overrides,
});
const sharedMountConfig = { binds: ["/shared:/squad:rw"], allowedBindSources: ["/shared"] };

describe("manifest: member tools", () => {
  it("accepts allow and deny on the coordinator and on a specialist", () => {
    const m = parsed({
      coordinator: { id: "atlas", role: "planner", tools: { allow: ["read"], deny: ["exec"] } },
      specialists: [{ id: "vale", role: "builder", domain: "delivery", tools: { deny: ["exec"] } }],
    });
    expect(m.coordinator.tools).toEqual({ allow: ["read"], deny: ["exec"] });
    expect(m.specialists[0]?.tools).toEqual({ deny: ["exec"] });
  });

  it("refuses an empty allow array, naming the path", () => {
    const result = manifestWith({ coordinator: { id: "atlas", role: "planner", tools: { allow: [] } } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toMatch(/coordinator\.tools\.allow/);
  });

  it("refuses an unknown key inside tools", () => {
    const result = manifestWith({ specialists: [{ id: "vale", role: "builder", domain: "delivery", tools: { allowed: ["x"] } }] });
    expect(result.ok).toBe(false);
  });
});

describe("config patch: narrow member", () => {
  it("writes profile full with allow = member list, then the squad grant, de-duplicated, and no alsoAllow", () => {
    const patch = buildMemberConfigPatch([
      template({ agentId: "vale", tier: "specialist", tools: { allow: ["read", "workboard_complete", "web_search"], deny: ["exec"] } }),
    ]);
    const tools = patch.agents.entries.vale?.tools;
    expect(tools).toEqual({
      profile: "full",
      allow: ["read", "workboard_complete", "web_search", ...SQUAD_TOOL_NAMES, "workboard_heartbeat", "workboard_block", "workboard_attachment_add"],
      deny: ["exec"],
    });
    expect(tools).not.toHaveProperty("alsoAllow");
  });

  it("lists the squad tools, the Workboard worker tools, lobster, then dashboard after the member's own for a coordinator", () => {
    const patch = buildMemberConfigPatch([template({ tools: { allow: ["read"] } })]);
    expect(patch.agents.entries.atlas?.tools.allow).toEqual(["read", ...SQUAD_TOOL_NAMES, ...WORKBOARD_WORKER_TOOLS, "workboard_attachment_add", "lobster", "dashboard"]);
  });

  it("follows the same rule in the sandbox scope, memory tools included", () => {
    const patch = buildMemberConfigPatch([template({ sharedMountConfig, tools: { allow: ["read"], deny: ["exec"] } })]);
    const tools = patch.agents.entries.atlas?.tools;
    expect(tools?.sandbox?.tools).toEqual({
      allow: ["read", ...MEMBER_GRANTED_TOOLS, "lobster", "dashboard", ...MEMORY_HOST_TOOLS],
      deny: ["exec"],
    });
    expect(tools?.sandbox?.tools).not.toHaveProperty("alsoAllow");
    expect(tools).not.toHaveProperty("alsoAllow");
  });

  it("carries tools.deny alongside additive alsoAllow for members without tools.allow", () => {
    const attached = buildMemberConfigPatch([attach({ tools: { deny: ["exec"] } })]);
    expect(attached.agents.entries.vale?.tools).toEqual({ alsoAllow: [...MEMBER_GRANTED_TOOLS], deny: ["exec"] });

    const managed = buildMemberConfigPatch([template({ sharedMountConfig, tools: { deny: ["exec"] } })]);
    expect(managed.agents.entries.atlas?.tools).toEqual({
      alsoAllow: [...MEMBER_GRANTED_TOOLS, "lobster", "dashboard"],
      deny: ["exec"],
      sandbox: { tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS, "lobster", "dashboard", ...MEMORY_HOST_TOOLS, ...SWARM_COLLECTOR_TOOLS], deny: ["exec"] } },
    });

    const draft: HostConfigDraft = { agents: { entries: {} } };
    applyMemberConfigPatch(draft, managed);
    expect(draft.agents?.entries?.atlas?.tools?.deny).toEqual(["exec"]);
    expect(draft.agents?.entries?.atlas?.tools?.sandbox?.tools?.deny).toEqual(["exec"]);

    // Switching deny-only -> open removes plugin-owned deny while keeping operator-authored deny.
    const withOp: HostConfigDraft = {
      agents: { entries: { atlas: { tools: { deny: ["browser"], sandbox: { tools: { deny: ["browser"] } } } } } },
    };
    applyMemberConfigPatch(withOp, managed);
    expect(withOp.agents?.entries?.atlas?.tools?.deny).toEqual(["browser", "exec"]);
    expect(withOp.agents?.entries?.atlas?.tools?.sandbox?.tools?.deny).toEqual(["browser", "exec"]);
    applyMemberConfigPatch(withOp, buildMemberConfigPatch([template({ sharedMountConfig })]));
    expect(withOp.agents?.entries?.atlas?.tools?.deny).toEqual(["browser"]);
    expect(withOp.agents?.entries?.atlas?.tools?.sandbox?.tools?.deny).toEqual(["browser"]);

    // Removing a deny-only managed member drops plugin-owned deny and preserves operator-authored deny.
    applyMemberConfigPatch(withOp, managed);
    removeMemberConfigPatch(withOp, ["atlas"]);
    expect(withOp.agents?.entries?.atlas?.tools).toEqual({
      deny: ["browser"],
      sandbox: { tools: { deny: ["browser"] } },
    });
    expect(withOp.plugins?.entries?.clawsquads?.config?.attachedToolChanges).toBeUndefined();
  });

  it("expands MCP tools and adds discovery/proxy control tools for narrow members and runtime-scoped lanes", () => {
    const memberPatch = buildMemberConfigPatch([
      template({ tools: { allow: ["read", "ableton__get_tempo", "ableton__bad"], deny: ["ableton__bad", "tool_describe"] } }),
    ]);
    expect(memberPatch.agents.entries.atlas?.tools.allow).toEqual(
      expect.arrayContaining(["read", "ableton__get_tempo", "mcp__ableton__get_tempo", "tool_search", "tool_call", "dispatch_action"]),
    );
    expect(memberPatch.agents.entries.atlas?.tools.allow).not.toContain("tool_describe");

    const directorPatch = buildMemberConfigPatch(
      [template({ tools: { allow: ["read", "sessions_spawn"] } })],
      {
        runtimeLaneTools: () => runtimeLaneToolGrants([
          { id: "daw", purpose: "DAW", tools: { allow: ["ableton__get_tempo", "ableton__bad"], deny: ["ableton__bad", "tool_describe"] } },
        ]),
      },
    );
    expect(directorPatch.agents.entries.atlas?.tools.allow).toEqual(
      expect.arrayContaining(["ableton__get_tempo", "mcp__ableton__get_tempo", "tool_search", "tool_call", "dispatch_action"]),
    );
    expect(directorPatch.agents.entries.atlas?.tools.allow).not.toContain("ableton__bad");
    expect(directorPatch.agents.entries.atlas?.tools.allow).not.toContain("tool_describe");
  });

  it("carries the manifest's loadout through the real plan into the patch", () => {
    const m = parsed({
      specialists: [{ id: "vale", role: "builder", domain: "delivery", source: "host", tools: { allow: ["read"] } }],
    });
    const plan = buildSquadPlan(m);
    const attaches = plan.actions.filter((action): action is SquadAttachAction => action.kind === "attach");
    expect(buildMemberConfigPatch(attaches).agents.entries.vale?.tools.allow?.[0]).toBe("read");
  });
});

describe("config writeback: narrow member", () => {
  const narrow = () =>
    buildMemberConfigPatch([template({ sharedMountConfig, tools: { allow: ["read"], deny: ["exec"] } })]);

  it("unwrites the narrow shape at both layers and leaves an operator's other keys", () => {
    const draft: HostConfigDraft = { agents: { entries: { atlas: { tools: { exec: { host: "gateway" } } } } } };
    applyMemberConfigPatch(draft, narrow());
    expect(draft.agents?.entries?.atlas?.tools).toMatchObject({ profile: "full", allow: expect.any(Array), deny: ["exec"] });
    removeMemberConfigPatch(draft, ["atlas"]);
    expect(draft.agents?.entries?.atlas?.tools).toEqual({ exec: { host: "gateway" } });
  });

  it("removes a plain additive grant too", () => {
    const draft: HostConfigDraft = { agents: { entries: {} } };
    applyMemberConfigPatch(draft, buildMemberConfigPatch([template({ sharedMountConfig })]));
    removeMemberConfigPatch(draft, ["atlas"]);
    expect(draft.agents?.entries?.atlas?.tools).toBeUndefined();
  });

  it("switching a member from narrow to open leaves only the additive grant, and back", () => {
    const draft: HostConfigDraft = { agents: { entries: {} } };
    applyMemberConfigPatch(draft, narrow());
    applyMemberConfigPatch(draft, buildMemberConfigPatch([template({ sharedMountConfig })]));
    expect(draft.agents?.entries?.atlas?.tools).toEqual({
      alsoAllow: [...MEMBER_GRANTED_TOOLS, "lobster", "dashboard"],
      sandbox: { tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS, "lobster", "dashboard", ...MEMORY_HOST_TOOLS, ...SWARM_COLLECTOR_TOOLS] } },
    });
    applyMemberConfigPatch(draft, narrow());
    const tools = draft.agents?.entries?.atlas?.tools;
    expect(tools).not.toHaveProperty("alsoAllow");
    expect(tools?.sandbox?.tools).not.toHaveProperty("alsoAllow");
    expect(tools?.allow).toContain("read");
  });
});

describe("doctor: loadout-conflict", () => {
  it("is an error naming each Workboard worker tool a member denies", () => {
    const m = parsed({
      specialists: [{ id: "vale", role: "builder", domain: "delivery", identity: { emoji: "V" }, tools: { deny: ["workboard_complete", "exec"] } }],
    });
    const found = runSquadDoctor(m).findings.filter((f) => f.code === "loadout-conflict");
    expect(found).toEqual([
      expect.objectContaining({ severity: "error", path: "specialists.0.tools.deny", message: expect.stringContaining("workboard_complete") }),
    ]);
    expect(runSquadDoctor(m).ok).toBe(false);
  });

  it("is silent for a deny list that leaves the worker tools alone", () => {
    const m = parsed({ coordinator: { id: "atlas", role: "planner", identity: { emoji: "A" }, tools: { deny: ["exec"] } } });
    expect(runSquadDoctor(m).findings.map((f) => f.code)).not.toContain("loadout-conflict");
  });
});

describe("tab snapshot: member loadout", () => {
  it("reports narrow with the tools the host will offer, and open with none", async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-loadout-")));
    roots.push(dir);
    const m = parsed({
      sharedDir: path.join(dir, "shared"),
      privateRoot: dir,
      coordinator: { id: "atlas", role: "planner", tools: { allow: ["read", "workboard_complete"], deny: ["exec"] } },
    });
    const snap = await buildPanelSnapshot({ manifest: m, squads: [], squadsDir: dir, presets: [], archetypes: async () => [] });
    if (!snap.configured) throw new Error("snapshot not configured");
    const grant = new Set([...MEMBER_GRANTED_TOOLS, "lobster", "dashboard", "read"]);
    expect(snap.members.find((member) => member.id === "atlas")?.loadout).toEqual({
      mode: "narrow",
      allow: ["read", "workboard_complete"],
      deny: ["exec"],
      count: grant.size,
    });
    expect(snap.members.find((member) => member.id === "vale")?.loadout).toEqual({ mode: "open", allow: [], deny: [], count: 0 });
  });
});

describe("member form: loadout", () => {
  const snapshot = (m: SquadManifest) => ({ manifest: m });

  it("round-trips tools through the form fields", () => {
    const m = parsed({ specialists: [{ id: "vale", role: "builder", domain: "delivery", tools: { allow: ["read"], deny: ["exec"] } }] });
    const form = formForMember(snapshot(m) as never, "vale");
    expect(form.fields.toolsAllow).toBe("read");
    expect(form.fields.toolsDeny).toBe("exec");
    const built = buildProposedManifest(snapshot(m) as never, { ...form, fields: { ...form.fields, toolsAllow: "read, web_search" } });
    expect("manifest" in built && built.manifest.specialists[0]?.tools).toEqual({ allow: ["read", "web_search"], deny: ["exec"] });
  });

  it("keeps a member's tools when the form carries no loadout fields, and clears them when blanked", () => {
    const m = parsed({ specialists: [{ id: "vale", role: "builder", domain: "delivery", tools: { allow: ["read"] } }] });
    const form = formForMember(snapshot(m) as never, "vale");
    const { toolsAllow: _a, toolsDeny: _d, ...bare } = form.fields;
    const kept = buildProposedManifest(snapshot(m) as never, { ...form, fields: bare });
    expect("manifest" in kept && kept.manifest.specialists[0]?.tools).toEqual({ allow: ["read"] });
    const cleared = buildProposedManifest(snapshot(m) as never, { ...form, fields: { ...form.fields, toolsAllow: "", toolsDeny: "" } });
    expect("manifest" in cleared && cleared.manifest.specialists[0]?.tools).toBeUndefined();
  });
});
