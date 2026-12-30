import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { resolveHostSwarmConfig } from "../../src/host/swarm-config.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { DIRECTOR_ORCHESTRATOR_TOOLS } from "../../src/profiles/director-profiles.js";
import {
  appliedBackingIssue,
  applyBackingConfig,
  listEphemeralBackings,
} from "../../src/profiles/ephemeral/ephemeral-backing.js";
import {
  decideSpawn,
  laneBrief,
  registerEphemeralSpawnHook,
} from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import {
  evaluateDirectorToolCall,
  evaluateLaneToolCall,
  resolveDirectorToolsAllow,
} from "../../src/profiles/ephemeral/lane-runtime-enforce.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { squadReadiness } from "../../src/squad/health/squad-readiness.js";
import { resolveSquadPolicy } from "../../src/squad/lifecycle/squad-provisioning.js";
import { buildMemberConfigPatch } from "../../src/squad/squad-config-patch.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { MEMBER_GRANTED_TOOLS, MEMORY_HOST_TOOLS, SWARM_COLLECTOR_TOOLS } from "../../src/squad/squad-tools.js";
import { formatStepCardNotes, laneLine, parseStepCardNotes } from "../../src/squad/squad-workflow.js";
import { mustParse } from "../helpers/multi-team-squads.js";

type ToolHookHandler = (
  event: { toolName: string; params: Record<string, unknown> },
  ctx?: { agentId?: string; sessionKey?: string },
) => unknown;

function makeHookHarness(
  manifest: SquadManifest,
  hostConfig?: Record<string, unknown>,
  run?: ClawCommandRunner,
): ToolHookHandler {
  let handler: ToolHookHandler | undefined;
  const api = {
    logger: { info() {}, warn() {}, error() {} },
    on(name: string, fn: ToolHookHandler) {
      if (name === "before_tool_call") handler = fn;
    },
  } as unknown as OpenClawPluginApi;
  const router = createSquadRegistry({ squadsDir: "/tmp/unused-squads-dir" });
  const deps = {
    router: {
      ...router,
      squadFor: (agentId: string | undefined) =>
        agentId === manifest.coordinator.id || manifest.specialists.some((s) => s.id === agentId)
          ? manifest
          : null,
      squadIds: () => [manifest.id],
    },
    listManifests: () => [manifest],
    squadsForProfile: (profileId: string) =>
      manifest.ephemerals.some((e) => e.id === profileId) ? [manifest] : [],
    readHostConfig: () => hostConfig,
    onLaneSpawn: () => {},
    run,
  };
  registerEphemeralSpawnHook(api, deps);
  if (!handler) throw new Error("before_tool_call hook was not registered");
  return handler;
}

describe("OpenClaw Swarm collector integration", () => {
  it("resolves global and per-agent tools.swarm config and maxSpawnDepth", () => {
    expect(resolveHostSwarmConfig(undefined, "lead")).toEqual({ enabled: true, defaultAgentId: "" });
    expect(
      resolveHostSwarmConfig(
        {
          tools: { swarm: { enabled: false, defaultAgentId: " worker " } },
          agents: {
            defaults: { subagents: { maxSpawnDepth: 2 } },
            entries: { lead: { tools: { swarm: { enabled: true } } } },
          },
        },
        "lead",
      ),
    ).toEqual({ enabled: true, defaultAgentId: "worker", maxSpawnDepth: 2 });
    expect(resolveHostSwarmConfig({ tools: { swarm: false } }, "lead")).toEqual({
      enabled: false,
      defaultAgentId: "",
    });
  });

  it.each(["sessions_spawn", "sessions_*", "group:sessions"])("honors a %s denial before granting the collector reader", (deny) => {
    const manifest = mustParse({
      schemaVersion: 1,
      id: "swarm-squad",
      sharedDir: "/srv/swarm/shared",
      privateRoot: "/srv/swarm/private",
      sandbox: { enabled: true, backend: "openshell" },
      coordinator: { id: "lead", tools: { allow: ["read", "sessions_spawn"], deny: [deny] } },
    });
    const { tools } = resolveSquadPolicy(manifest, {}).patch.agents.entries.lead!;
    expect(tools.allow).not.toContain("agents_wait");
    expect(tools.sandbox?.tools.allow).not.toContain("agents_wait");
    expect(evaluateDirectorToolCall(manifest, manifest.coordinator, "agents_wait").allowed).toBe(false);

    if (deny === "sessions_spawn") {
      manifest.coordinator.tools!.allow!.push("agents_wait");
      expect(resolveSquadPolicy(manifest, {}).patch.agents.entries.lead?.tools.allow).toContain("agents_wait");
      expect(evaluateDirectorToolCall(manifest, manifest.coordinator, "agents_wait").allowed).toBe(true);
    }
  });

  it("grants agents_wait for sandboxed open members and narrow directors with sessions_spawn unless denied", () => {
    const sharedMountConfig = { binds: ["/shared:/squad:rw"], allowedBindSources: ["/shared"] };
    const open = buildMemberConfigPatch([{ kind: "template", agentId: "lead", tier: "coordinator", source: "/x", sharedMountConfig }]);
    expect(open.agents.entries.lead?.tools.alsoAllow).toEqual([...MEMBER_GRANTED_TOOLS, "lobster", "dashboard"]);
    expect(open.agents.entries.lead?.tools.sandbox?.tools.alsoAllow).toEqual([
      ...MEMBER_GRANTED_TOOLS,
      "lobster",
      "dashboard",
      ...MEMORY_HOST_TOOLS,
      ...SWARM_COLLECTOR_TOOLS,
    ]);

    const narrowDirector = buildMemberConfigPatch([
      { kind: "template", agentId: "lead", tier: "coordinator", source: "/x", sharedMountConfig, tools: { allow: [...DIRECTOR_ORCHESTRATOR_TOOLS] } },
    ]);
    expect(narrowDirector.agents.entries.lead?.tools.allow).toContain("agents_wait");
    expect(narrowDirector.agents.entries.lead?.tools.sandbox?.tools.allow).toContain("agents_wait");

    const denied = buildMemberConfigPatch([
      { kind: "template", agentId: "lead", tier: "coordinator", source: "/x", sharedMountConfig, tools: { allow: ["sessions_spawn"], deny: ["agents_wait"] } },
    ]);
    expect(denied.agents.entries.lead?.tools.allow).not.toContain("agents_wait");
    expect(denied.agents.entries.lead?.tools.sandbox?.tools.allow).not.toContain("agents_wait");

    const manifest = mustParse({
      schemaVersion: 1,
      id: "swarm-squad",
      sharedDir: "/srv/swarm/shared",
      privateRoot: "/srv/swarm/private",
      coordinator: { id: "lead", role: "director", tools: { allow: ["read", "sessions_spawn"] } },
      ephemerals: [{ id: "scout", purpose: "Research.", tools: { allow: ["read"] } }],
    });
    expect(resolveDirectorToolsAllow(manifest, manifest.coordinator)).toContain("agents_wait");
    expect(evaluateDirectorToolCall(manifest, manifest.coordinator, "agents_wait").allowed).toBe(true);
  });

  it("allows structured_output on runtime-scoped collector lanes and spawned director runs unless denied", () => {
    const manifest = mustParse({
      schemaVersion: 1,
      id: "struct-squad",
      sharedDir: "/srv/struct/shared",
      privateRoot: "/srv/struct/private",
      coordinator: { id: "lead", role: "director", tools: { allow: ["read", "sessions_spawn"] } },
      ephemerals: [
        { id: "open-lane", purpose: "Summarize.", tools: { allow: ["read"] } },
        { id: "no-struct", purpose: "Plain text only.", tools: { allow: ["read"], deny: ["structured_output"] } },
      ],
    });
    expect(evaluateLaneToolCall(manifest.ephemerals[0]!, "structured_output").allowed).toBe(true);
    expect(evaluateLaneToolCall(manifest.ephemerals[1]!, "structured_output").allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, manifest.coordinator, "structured_output", {}, false).allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, manifest.coordinator, "structured_output", {}, true).allowed).toBe(true);
  });

  it("sets tools.swarm: false on backing agents and flags drift in appliedBackingIssue and squadReadiness", () => {
    const manifest = mustParse({
      schemaVersion: 1,
      id: "backed-squad",
      sharedDir: "/srv/backed/shared",
      privateRoot: "/srv/backed/private",
      sandbox: { enabled: true, backend: "openshell" },
      coordinator: { id: "lead", role: "lead" },
      ephemerals: [
        {
          id: "worker",
          purpose: "Isolated worker.",
          isolation: "backing",
          tools: { allow: ["read"] },
        },
      ],
    });
    const [backing] = listEphemeralBackings(manifest);
    const workspace = backing!.workspace;
    const cfg: { agents: { entries: Record<string, Record<string, unknown>> } } = {
      agents: { entries: { [backing!.agentId]: { workspace, tools: {} } } },
    };
    applyBackingConfig(cfg, [backing!], { sandbox: manifest.sandbox });
    const tools = cfg.agents.entries[backing!.agentId]!.tools as Record<string, unknown>;
    expect(tools.swarm).toBe(false);
    expect(appliedBackingIssue(backing!, cfg, manifest.sandbox)).toBeUndefined();

    tools.swarm = true;
    expect(appliedBackingIssue(backing!, cfg, manifest.sandbox)).toContain("clawsquads up");
    const policy = resolveSquadPolicy(manifest, cfg);
    const readiness = squadReadiness(policy);
    const row = readiness.rows.find((entry) => entry.id === "worker");
    expect(row?.cells[3]?.issue).toBe("Swarm not disabled");
  });

  it("enforces collector target pinning, defaultAgentId checks, incompatible params, and collector brief", async () => {
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "hook-squad",
      sharedDir: "/srv/hook/shared",
      privateRoot: "/srv/hook/private",
      sandbox: { enabled: false },
      coordinator: { id: "lead", role: "lead" },
      ephemerals: [
        { id: "scout", purpose: "Check files.", tools: { allow: ["read"] } },
        { id: "acp-lane", purpose: "External ACP.", runtime: "acp" },
        { id: "priv", purpose: "Backing.", isolation: "backing", tools: { allow: ["read"] } },
      ],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const manifest = parsed.manifest;
    const [backing] = listEphemeralBackings(manifest);

    // Incompatible params and missing collect: true.
    expect(decideSpawn(manifest, { label: "eph:scout", task: "x", outputSchema: { type: "object" } }, "lead")).toMatchObject({
      kind: "block",
      reason: expect.stringContaining("require collect: true"),
    });
    expect(decideSpawn(manifest, { label: "eph:acp-lane", task: "x", collect: true }, "lead")).toMatchObject({
      kind: "block",
      reason: expect.stringContaining("incompatible with Swarm collector mode"),
    });
    for (const extra of [{ thread: true }, { visible: true }, { mode: "session" }]) {
      expect(decideSpawn(manifest, { label: "eph:scout", task: "x", collect: true, ...extra }, "lead")).toMatchObject({
        kind: "block",
        reason: expect.stringContaining("do not support thread, visible, or session mode"),
      });
    }

    // Collector brief contract vs ordinary announcing brief.
    const ordinaryBrief = laneBrief(manifest, manifest.ephemerals[0]!);
    expect(ordinaryBrief).not.toContain("Collector mode:");
    const collectorBrief = laneBrief(manifest, manifest.ephemerals[0]!, { collect: true, outputSchema: { type: "object" } });
    expect(collectorBrief).toContain("sessions_send is unsupported");
    expect(collectorBrief).toContain("operator approval prompts are disabled");
    expect(collectorBrief).toContain("100 KB");
    expect(collectorBrief).toContain("structured_output");

    // Pin runtime-scoped eph: collector spawn to ctx.agentId even when defaultAgentId is set.
    const hostWithWorkerDefault = { tools: { swarm: { enabled: true, defaultAgentId: "worker" } } };
    const handler = makeHookHarness(manifest, hostWithWorkerDefault);
    const pinned = await handler(
      { toolName: "sessions_spawn", params: { label: "eph:scout", task: "Read file", collect: true } },
      { agentId: "lead", sessionKey: "agent:lead:main" },
    ) as { params?: Record<string, unknown> };
    expect(pinned.params?.agentId).toBe("lead");
    expect(pinned.params?.task).toContain("Collector mode:");

    // Unlabelled collect: true inheriting a backing defaultAgentId must hit backingOwnerIssue.
    const hostWithBackingDefault = {
      tools: { swarm: { enabled: true, defaultAgentId: backing!.agentId } },
      agents: { entries: { [backing!.agentId]: { workspace: "/unrelated/workspace" } } },
    };
    const backingHandler = makeHookHarness(manifest, hostWithBackingDefault);
    const blocked = await backingHandler(
      { toolName: "sessions_spawn", params: { task: "Bypass", collect: true } },
      { agentId: "lead", sessionKey: "agent:lead:main" },
    ) as { block?: boolean; blockReason?: string };
    expect(blocked.block).toBe(true);
    expect(blocked.blockReason).toContain("workspace");

    const ctx = { agentId: "lead", sessionKey: "agent:lead:main" };
    const scoped = { label: "eph:scout", task: "Read file", collect: true, agentId: "   " };
    const implicit = await makeHookHarness(manifest)({ toolName: "sessions_spawn", params: scoped }, ctx);
    expect(implicit).toMatchObject({ params: { label: expect.stringContaining("scout") } });
    expect(implicit).not.toHaveProperty("params.agentId");
    expect(await backingHandler({ toolName: "sessions_spawn", params: scoped }, ctx))
      .toMatchObject({ params: { agentId: "lead" } });
    expect(await backingHandler({ toolName: "sessions_spawn", params: { ...scoped, agentId: backing!.agentId } }, ctx))
      .toMatchObject({ block: true, blockReason: expect.stringContaining("workspace") });

    expect(resolveSquadPolicy(manifest, hostWithBackingDefault).patch.agents.entries.lead?.subagents?.allowAgents)
      .toContain("lead");
    expect(resolveSquadPolicy(manifest, {}).patch.agents.entries.lead?.subagents?.allowAgents)
      .not.toContain("lead");
  });

  it("verifies the default worker for plain and labelled collectors in a local-only squad", async () => {
    const manifest = mustParse({
      schemaVersion: 1,
      id: "local-squad",
      sharedDir: "/srv/local/shared",
      privateRoot: "/srv/local/private",
      modelRouting: "local-only",
      coordinator: { id: "lead", model: "local/lead" },
      ephemerals: [{ id: "scout", purpose: "Research." }],
    });
    const run: ClawCommandRunner = async () => { throw new Error("Target must be admitted before consulting model routes."); };
    const handler = makeHookHarness(manifest, { tools: { swarm: { defaultAgentId: "outside-worker" } } }, run);
    for (const label of [undefined, "eph:scout"]) {
      expect(await handler({ toolName: "sessions_spawn", params: { task: "Research", label, collect: true } },
        { agentId: "lead", sessionKey: "agent:lead:main" }))
        .toMatchObject({ block: true, blockReason: "Local only requires a target in this squad." });
    }
  });

  it("pins the assigned local model for the inherited worker in prefer-local squads", () => {
    const manifest = mustParse({
      schemaVersion: 1,
      id: "prefer-local-squad",
      sharedDir: "/srv/prefer/shared",
      privateRoot: "/srv/prefer/private",
      modelRouting: "prefer-local",
      coordinator: { id: "lead", model: "local/lead" },
      specialists: [{ id: "builder", model: "local/code" }],
    });
    const handler = makeHookHarness(manifest, {
      tools: { swarm: { defaultAgentId: "builder" } },
      agents: { defaults: { subagents: { model: "remote/default" } }, entries: { builder: { model: "local/code" } } },
    });
    expect(handler({ toolName: "sessions_spawn", params: { task: "Build", collect: true } }, { agentId: "lead" }))
      .toMatchObject({ params: { agentId: "builder", model: "local/code" } });
  });

  it("applies the host's effective allowlist and roster to the Doctor default worker check", () => {
    const manifest = mustParse({
      schemaVersion: 1,
      id: "doc-squad",
      sharedDir: "/srv/doc/shared",
      privateRoot: "/srv/doc/private",
      coordinator: { id: "lead", role: "lead" },
    });
    const findIssue = (defaultAgentId: string, own?: string[], inherited?: string[]) => runSquadDoctor(manifest, {
      hostConfig: {
        tools: { swarm: { defaultAgentId } },
        agents: { defaults: { subagents: { allowAgents: inherited } }, entries: { lead: { subagents: { allowAgents: own } } } },
      },
      hostAgents: [{ id: "lead" }, { id: "helper" }],
    }).findings.find((finding) => finding.code === "swarm-default-agent-invalid");
    expect(findIssue("helper")?.message).toContain("subagents.allowAgents");
    expect(findIssue("helper", undefined, [" HELPER "])).toBeUndefined();
    expect(findIssue("lead", [], ["*"])?.message).toContain("subagents.allowAgents");
    expect(findIssue("helper", [" * "])).toBeUndefined();
    expect(findIssue("missing-worker", ["*"])?.message).toContain("agent registry");
  });

  it("reports swarm-disabled, swarm-default-agent-invalid, and swarm-spawn-depth warnings", () => {
    const manifest = mustParse({
      schemaVersion: 1,
      id: "doc-squad",
      sharedDir: "/srv/doc/shared",
      privateRoot: "/srv/doc/private",
      coordinator: { id: "lead", role: "lead" },
      ephemerals: [{ id: "scout", purpose: "Research." }],
    });
    const bad = runSquadDoctor(manifest, {
      hostConfig: {
        tools: { swarm: { enabled: false, defaultAgentId: "outside-worker" } },
        agents: {
          defaults: { subagents: { maxSpawnDepth: 3 } },
          entries: { lead: { subagents: { allowAgents: ["helper"] } } },
        },
      },
      hostDelegation: { lead: ["helper"] },
    });
    for (const code of ["swarm-disabled", "swarm-default-agent-invalid", "swarm-spawn-depth"]) {
      const finding = bad.findings.find((f) => f.code === code);
      expect(finding, code).toBeDefined();
      expect(finding?.path, code).toBe("");
    }

    const backingRef = runSquadDoctor(manifest, {
      hostConfig: { tools: { swarm: { enabled: true, defaultAgentId: "doc-squad-eph-scout" } } },
    });
    expect(backingRef.findings.some((f) => f.code === "swarm-default-agent-invalid")).toBe(true);

    for (const depth of [1, 2]) {
      const clean = runSquadDoctor(manifest, {
        hostConfig: {
          tools: { swarm: { enabled: true, defaultAgentId: "helper" } },
          agents: {
            defaults: { subagents: { maxSpawnDepth: depth } },
            entries: { lead: { subagents: { allowAgents: ["helper"] } } },
          },
        },
        hostDelegation: { lead: ["helper"] },
      });
      for (const code of ["swarm-disabled", "swarm-default-agent-invalid", "swarm-spawn-depth"]) {
        expect(clean.findings.some((f) => f.code === code)).toBe(false);
      }
    }
  });

  it("aligns clawsquads-member SKILL.md and workflow laneLine with collector rules", () => {
    const skill = fs.readFileSync(path.resolve("skills/clawsquads-member/SKILL.md"), "utf8");
    expect(skill).toContain("Promise.allSettled");
    expect(skill).not.toMatch(/Promise\.all\(\[agents\.run/);
    expect(skill).toContain("agents_wait");
    expect(skill).toContain("resultTruncated");
    expect(skill).toContain("maxSpawnDepth: 1");

    const line = laneLine("scout");
    expect(line).toContain("agents_wait");
    expect(line).toContain("never poll or sessions_send to a collector");
    const notes = formatStepCardNotes({ id: "s1", title: "Research", runner: "lead", ephemeral: "scout", inputs: ["a.md"], outputs: ["b.md"] });
    expect(parseStepCardNotes(notes ?? "")).toMatchObject({ profile: "scout", inputs: ["a.md"], outputs: ["b.md"] });
  });

  it("reads the Workboard lane marker independently of its instructions", () => {
    const prefix = 'Lane: the lane scout does this step, not you. Call sessions_spawn once with label exactly "eph:';
    const instructions = '". Wait for the lane and deliver its output.';
    const notes = `${prefix}scout${instructions}\nRead the report.\nInputs: report.md`;
    expect(parseStepCardNotes(notes)).toEqual({ profile: "scout", text: "Read the report.", inputs: ["report.md"] });
    const mismatch = `${prefix}other${instructions}`;
    expect(parseStepCardNotes(mismatch)).toEqual({ text: mismatch });
  });
});
