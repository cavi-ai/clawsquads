import { describe, expect, it } from "vitest";

import { PANEL_APP_SOURCE } from "../../src/control-ui/panel/panel-app.js";
import { buildProposedManifest, formForMember } from "../../src/tab-rules/edit-model.js";
import { TAB_RULES_SOURCE } from "../../src/tab-rules/index.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { applyBackingConfig, listEphemeralBackings } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import { backingOwnerIssue, decideSpawn } from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { buildSquadBrief, renderSquadRouting, squadBriefSchema } from "../../src/squad/health/squad-brief.js";
import {
  SQUAD_CONTEXT_MAX_CHARS,
  SQUAD_COORDINATOR_CONTEXT_MAX_CHARS,
  squadContextFor,
} from "../../src/squad/squad-context-hook.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { resolveSquadPolicy } from "../../src/squad/lifecycle/squad-provisioning.js";
import { squadReadiness } from "../../src/squad/health/squad-readiness.js";
import { verifyWorkflowRoutes } from "../../src/squad/routing/model-routing.js";
import { acpDispatchIssue } from "../../src/squad/member-runtime.js";
import { openclawCliRunner } from "../../src/runners/claws-add-runner.js";
import { extractFunction } from "../helpers/runtime-source.js";

function baseManifest(over: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "swarm-lab",
    sharedDir: "/srv/swarm/shared",
    privateRoot: "/srv/swarm/private",
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [{ id: "builder", role: "engineer", domain: "engineering" }],
    ephemerals: [{ id: "worker", purpose: "run scoped task" }],
    ...over,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("ACP runtime manifest schema", () => {
  it("accepts vendor-agnostic ACP configs and ephemeral runtime enums", () => {
    for (const agent of ["antigravity", "claude-code", "codex", "opencode"]) {
      const parsed = parseSquadManifest({
        schemaVersion: 1,
        id: "acp-squad",
        sharedDir: "/srv/acp/shared",
        privateRoot: "/srv/acp/private",
        coordinator: {
          id: "lead",
          role: "lead",
          runtime: {
            type: "acp",
            acp: { agent, backend: "acpx", model: "default-model", cwd: "/srv/acp/work", swarm: true },
          },
        },
        specialists: [{ id: "dev", role: "dev", domain: "code", runtime: { type: "native" } }],
        ephemerals: [
          { id: "acp-lane", purpose: "ACP lane", runtime: "acp" },
          { id: "sub-lane", purpose: "Subagent lane", runtime: "subagent" },
        ],
      });
      expect(parsed.ok).toBe(true);
    }
  });

  it("rejects mismatched, relative-cwd, invalid-id, and control-char ACP configs", () => {
    const base = {
      schemaVersion: 1,
      id: "acp-bad",
      sharedDir: "/srv/acp/shared",
      privateRoot: "/srv/acp/private",
      specialists: [],
      ephemerals: [],
    };
    expect(parseSquadManifest({ ...base, coordinator: { id: "lead", runtime: { type: "acp" } } }).ok).toBe(false);
    expect(
      parseSquadManifest({
        ...base,
        coordinator: { id: "lead", runtime: { type: "native", acp: { agent: "codex" } } },
      }).ok,
    ).toBe(false);
    expect(
      parseSquadManifest({
        ...base,
        coordinator: { id: "lead", runtime: { type: "acp", acp: { agent: "bad agent!" } } },
      }).ok,
    ).toBe(false);
    expect(
      parseSquadManifest({
        ...base,
        coordinator: { id: "lead", runtime: { type: "acp", acp: { agent: "codex", model: "x\n" } } },
      }).ok,
    ).toBe(false);
    expect(
      parseSquadManifest({
        ...base,
        coordinator: { id: "lead", runtime: { type: "acp", acp: { agent: "codex", cwd: "relative/dir" } } },
      }).ok,
    ).toBe(false);
    expect(
      parseSquadManifest({
        ...base,
        coordinator: { id: "lead" },
        ephemerals: [{ id: "lane", purpose: "bad", runtime: "docker" }],
      }).ok,
    ).toBe(false);
  });
});

describe("ACP runtime brief and context injection", () => {
  it("records runtime metadata on briefMemberSchema and emits swarm routing for ACP leads", () => {
    const manifest = baseManifest({
      coordinator: {
        id: "lead",
        role: "coordinator",
        runtime: { type: "acp", acp: { agent: "antigravity", backend: "acpx", swarm: true } },
      },
      specialists: [
        { id: "dev", role: "engineer", domain: "code", runtime: { type: "acp", acp: { agent: "codex" } } },
      ],
    });
    const brief = buildSquadBrief(manifest, "lead")!;
    expect(squadBriefSchema.parse(brief)).toEqual(brief);
    expect(brief.self.runtime).toEqual({ type: "acp", agent: "antigravity", backend: "acpx", swarm: true });
    expect(brief.members[0]?.runtime).toEqual({ type: "acp", agent: "codex" });

    const routing = renderSquadRouting(brief, 1800, { swarmDir: "/srv/swarm/shared/swarms/" });
    expect(routing).toContain("ACP runtime (`antigravity`)");
    expect(routing).toContain("/srv/swarm/shared/swarms/");
    expect(routing).toContain("ACP codex");

    const ctx = squadContextFor({ squadForMember: () => manifest, readHostConfig: () => ({}) }, "lead", false)!;
    expect(ctx.length).toBeLessThanOrEqual(SQUAD_COORDINATOR_CONTEXT_MAX_CHARS);
    expect(ctx).toContain("/srv/swarm/shared/swarms/");

    const specCtx = squadContextFor({ squadForMember: () => manifest, readHostConfig: () => ({}) }, "dev", false)!;
    expect(specCtx.length).toBeLessThanOrEqual(SQUAD_CONTEXT_MAX_CHARS);
    expect(specCtx).toContain("ACP runtime (`codex`).");
    expect(specCtx).not.toContain("Swarm files");
  });

  it("emits the ACP swarm line even when a coordinator has no other members or workflows", () => {
    const manifest = baseManifest({
      coordinator: {
        id: "lead",
        role: "coordinator",
        runtime: { type: "acp", acp: { agent: "claude-code", swarm: true } },
      },
      specialists: [],
      ephemerals: [],
    });
    const ctx = squadContextFor({ squadForMember: () => manifest, readHostConfig: () => ({}) }, "lead", false)!;
    expect(ctx.length).toBeLessThanOrEqual(SQUAD_COORDINATOR_CONTEXT_MAX_CHARS);
    expect(ctx).toContain("ACP runtime (`claude-code`)");
    expect(ctx).toContain("/srv/swarm/shared/swarms/");
  });
});

describe("ephemeral-spawn-hook ACP enforcement", () => {
  it("allows params.runtime=\"acp\" when declared and denies it otherwise", () => {
    const manifest = baseManifest({
      sandbox: { enabled: false },
      ephemerals: [
        { id: "acp-lane", purpose: "ACP work", runtime: "acp" },
        { id: "sub-lane", purpose: "Subagent work" },
      ],
    });

    const allowed = decideSpawn(manifest, { label: "eph:acp-lane", task: "Run task", runtime: "acp" }, "lead");
    expect(allowed.kind).toBe("apply");
    if (allowed.kind === "apply") {
      expect(allowed.params.runtime).toBe("acp");
      expect(allowed.applied).toContain("runtime=acp");
    }

    const autoApplied = decideSpawn(manifest, { label: "eph:acp-lane", task: "Run task" }, "lead");
    expect(autoApplied.kind).toBe("apply");
    if (autoApplied.kind === "apply") {
      expect(autoApplied.params.runtime).toBe("acp");
    }

    const denied = decideSpawn(manifest, { label: "eph:sub-lane", task: "Run task", runtime: "acp" }, "lead");
    expect(denied.kind).toBe("block");
    if (denied.kind === "block") {
      expect(denied.reason).toContain('does not allow runtime "acp"');
    }
  });

  it("keeps private-memory profiles on the native runtime even when ACP was declared", () => {
    const tools = ["memory_search", "memory_get", "write"];
    const manifest = baseManifest({
      sandbox: { enabled: true, backend: "docker" },
      ephemerals: [
        {
          id: "priv-acp",
          purpose: "Private ACP notes",
          owner: "lead",
          memory: "private",
          runtime: "acp",
          tools: { allow: tools },
        },
        {
          id: "priv-sub",
          purpose: "Private subagent notes",
          owner: "lead",
          memory: "private",
          tools: { allow: tools },
        },
      ],
    });
    const backings = listEphemeralBackings(manifest);
    const acpBacking = backings.find((entry) => entry.ephemeralId === "priv-acp")!;
    const subBacking = backings.find((entry) => entry.ephemeralId === "priv-sub")!;
    const acpAgentId = acpBacking.agentId;
    const subAgentId = subBacking.agentId;
    const hostConfig = {
      agents: {
        defaults: {
          sandbox: { mode: "all", backend: "docker" },
        },
        entries: {
          [acpAgentId]: { workspace: acpBacking.workspace },
          [subAgentId]: { workspace: subBacking.workspace },
        },
      },
    };
    applyBackingConfig(hostConfig, backings, { sandbox: { enabled: true, backend: "docker" } });

    expect(
      backingOwnerIssue([manifest], acpAgentId, "lead", hostConfig, {
        tool: "sessions_spawn",
        params: { runtime: "acp", placement: { kind: "local" } },
      }),
    ).toContain("needs the native subagent runtime");

    expect(
      backingOwnerIssue([manifest], acpAgentId, "lead", hostConfig, {
        tool: "sessions_spawn",
        params: { runtime: "acp", cwd: "/tmp/escape" },
      }),
    ).toContain("needs the native subagent runtime");
    expect(decideSpawn(manifest, { label: "eph:priv-acp", runtime: "acp", task: "Read private notes" }, "lead")).toMatchObject({
      kind: "block",
      reason: expect.stringContaining("needs the native subagent runtime"),
    });

    expect(
      backingOwnerIssue([manifest], subAgentId, "lead", hostConfig, {
        tool: "sessions_spawn",
        params: { runtime: "acp", placement: { kind: "local" } },
      }),
    ).toContain('does not allow runtime "acp"');
  });
});

describe("squad-doctor ACP host checks", () => {
  it("reports explicitly disabled ACP or dispatch and notes backend mismatch", () => {
    const manifest = baseManifest({
      coordinator: {
        id: "lead",
        role: "coordinator",
        runtime: { type: "acp", acp: { agent: "antigravity", backend: "custom-acp", swarm: true } },
      },
    });
    const disabled = runSquadDoctor(manifest, { hostConfig: { acp: { enabled: false, dispatch: { enabled: false }, backend: "acpx" } } });
    expect(disabled.ok).toBe(false);
    expect(disabled.findings.find((f) => f.code === "acp-disabled")?.message).toContain("acpx");
    expect(disabled.findings.find((f) => f.code === "acp-dispatch-disabled")?.severity).toBe("error");
    expect(disabled.findings.find((f) => f.code === "acp-backend-mismatch")?.severity).toBe("warn");
    expect(disabled.findings.find((f) => f.code === "acp-member-runtime-mismatch")?.severity).toBe("warn");

    const ok = runSquadDoctor(manifest, {
      hostConfig: {
        acp: { enabled: true, dispatch: { enabled: true }, backend: "custom-acp" },
        agents: { entries: { lead: { runtime: { type: "acp", acp: { agent: "antigravity" } } } } },
      },
    });
    expect(ok.findings.filter((f) => f.code.startsWith("acp-"))).toEqual([]);
  });

  it("compares ACP to the effective per-agent settings and guards only the selected runners", async () => {
    const acp = { agent: "codex", backend: "custom", cwd: "/srv/project", model: "code-large" };
    const manifest = baseManifest({
      coordinator: { id: "lead", role: "coordinator", runtime: { type: "acp", acp } },
    });
    const entry = {
      runtime: { type: "acp", acp: { agent: "codex", backend: "custom", cwd: "/srv/project" } },
      model: { primary: "code-large" },
    };
    const hostConfig = { acp: { backend: "global" }, agents: { entries: { lead: entry } } };
    const findings = () => runSquadDoctor(manifest, { hostConfig }).findings.filter(f => f.code.startsWith("acp-"));
    expect(findings()).toEqual([]);
    const readiness = () => squadReadiness(resolveSquadPolicy(manifest, hostConfig)).rows[0]!;
    expect(readiness().cells[0]).toMatchObject({ planned: expect.stringContaining("code-large") });
    await expect(acpDispatchIssue(manifest, ["lead"], hostConfig, "config")).resolves.toBeUndefined();
    const restricted = { ...hostConfig, acp: { ...hostConfig.acp, allowedAgents: ["other"] } };
    await expect(acpDispatchIssue(manifest, ["lead"], restricted)).resolves.toMatch(/codex.*not allowed|not allowed.*codex/i);
    entry.model.primary = "code-small";
    entry.runtime.acp.cwd = "/srv/other";
    expect(findings().map(f => f.code)).toEqual(["acp-model-mismatch", "acp-cwd-mismatch"]);
    expect(readiness()).toMatchObject({ state: "Review", cells: expect.arrayContaining([expect.objectContaining({
      issue: expect.stringContaining("code-small"),
    })]) });
    const workflow = (runner: string) => ({ id: "work", steps: [{ id: "review", title: "Review", runner }] });
    await expect(verifyWorkflowRoutes(manifest, workflow("lead"), openclawCliRunner(), hostConfig)).rejects.toThrow("code-small");
    await expect(verifyWorkflowRoutes(manifest, workflow("lead"), openclawCliRunner(), {})).rejects.toThrow("codex");
    await expect(verifyWorkflowRoutes(manifest, workflow("builder"), openclawCliRunner(), hostConfig)).resolves.toBeUndefined();
  });

  it("skips ACP host checks when no member uses ACP or when hostConfig is absent", () => {
    const acpManifest = baseManifest({
      coordinator: { id: "lead", role: "coordinator", runtime: { type: "acp", acp: { agent: "codex" } } },
    });
    expect(runSquadDoctor(acpManifest, {}).findings.filter((f) => f.code.startsWith("acp-"))).toEqual([]);
    expect(
      runSquadDoctor(baseManifest(), { hostConfig: { acp: { enabled: false } } }).findings.filter((f) =>
        f.code.startsWith("acp-"),
      ),
    ).toEqual([]);
  });
});

describe("Member Settings ACP runtime form round-trip", () => {
  function loadRuntimeMemberHelpers() {
    const src = `
      ${TAB_RULES_SOURCE}
      var FIELD_LABELS = {};
      var CHOICES = {};
      var HIDDEN_FIELDS = {};
      var DECLARED_NOT_ENFORCED = {};
      var SNAPSHOT = { manifest: {} };
      var state = { draft: null, live: null, catalog: null };
      function esc(v) { return String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
      function fieldFindings() { return []; }
      ${extractFunction(PANEL_APP_SOURCE, "fieldMarkup")}
      ${extractFunction(PANEL_APP_SOURCE, "drawerSections")}
      return { formForMember, buildProposedManifest, fieldMarkup, drawerSections, state };
    `;
    return new Function(src)() as {
      formForMember: (snap: unknown, id: string) => { kind: string; id: string; isNew: boolean; fields: Record<string, string> };
      buildProposedManifest: (snap: unknown, form: unknown) => { manifest?: SquadManifest; errors?: string[] };
      fieldMarkup: (key: string, value: string, form: unknown) => string;
      drawerSections: (form: unknown) => { simple: string[]; advanced: string[] };
      state: { draft: Record<string, string> | null };
    };
  }

  it("round-trips ACP runtime fields in TS and browser runtime while preserving cwd", () => {
    const manifest = baseManifest({
      coordinator: {
        id: "lead",
        role: "coordinator",
        runtime: {
          type: "acp",
          acp: { agent: "antigravity", backend: "acpx", model: "default", cwd: "/srv/swarm/work", swarm: true },
        },
      },
    });
    const snap = { manifest, members: [], ephemerals: [] };
    const rt = loadRuntimeMemberHelpers();

    const tsForm = formForMember(snap, "lead");
    const rtForm = rt.formForMember(snap, "lead");
    expect(tsForm.fields.runtimeType).toBe("acp");
    expect(rtForm.fields.runtimeType).toBe("acp");
    expect(tsForm.fields.acpAgent).toBe("antigravity");
    expect(rtForm.fields.acpAgent).toBe("antigravity");
    expect(tsForm.fields.acpSwarm).toBe("1");
    expect(rtForm.fields.acpSwarm).toBe("1");

    const edited = { ...tsForm, fields: { ...tsForm.fields, acpAgent: "codex", acpSwarm: "" } };
    const tsOut = buildProposedManifest(snap, edited) as { manifest: SquadManifest };
    const rtOut = rt.buildProposedManifest(snap, edited) as { manifest: SquadManifest };
    expect(tsOut.manifest.coordinator.runtime).toEqual({
      type: "acp",
      acp: { agent: "codex", backend: "acpx", model: "default", cwd: "/srv/swarm/work" },
    });
    expect(rtOut.manifest.coordinator.runtime).toEqual(tsOut.manifest.coordinator.runtime);

    const switched = { ...tsForm, fields: { ...tsForm.fields, runtimeType: "native" } };
    expect((buildProposedManifest(snap, switched) as { manifest: SquadManifest }).manifest.coordinator.runtime).toBeUndefined();
    expect((rt.buildProposedManifest(snap, switched) as { manifest: SquadManifest }).manifest.coordinator.runtime).toBeUndefined();

    const invalid = { ...tsForm, fields: { ...tsForm.fields, acpAgent: "" } };
    expect("errors" in buildProposedManifest(snap, invalid)).toBe(true);
    expect(rt.buildProposedManifest(snap, invalid).errors).toEqual(
      (buildProposedManifest(snap, invalid) as { errors: string[] }).errors,
    );

    expect(rt.drawerSections(tsForm).advanced).toEqual(
      expect.arrayContaining(["runtimeType", "acpAgent", "acpBackend", "acpModel", "acpSwarm"]),
    );
    expect(rt.fieldMarkup("acpAgent", "antigravity", tsForm)).not.toContain(" hidden");
    const nativeForm = { ...tsForm, fields: { ...tsForm.fields, runtimeType: "native" } };
    expect(rt.fieldMarkup("acpAgent", "", nativeForm)).toContain(" hidden");
  });
});
