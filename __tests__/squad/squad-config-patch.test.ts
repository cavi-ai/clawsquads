// buildMemberConfigPatch's own coverage: the agent path is exercised end to end via squad-plan.test.ts
// and squad-apply.test.ts already; this file is for the attach-action path (a `source: "host"`
// member) and the template-action path that those do not own.
import { describe, expect, it } from "vitest";
import {
  applyMemberConfigPatch,
  buildMemberConfigPatch,
  removeMemberConfigPatch,
  type HostConfigDraft,
} from "../../src/squad/squad-config-patch.js";
import type { SquadAttachAction, SquadTemplateAction } from "../../src/squad/lifecycle/squad-plan.js";
import { resolveSquadPolicy } from "../../src/squad/lifecycle/squad-provisioning.js";
import { MEMBER_GRANTED_TOOLS, MEMORY_HOST_TOOLS, SWARM_COLLECTOR_TOOLS } from "../../src/squad/squad-tools.js";
import { mustParse } from "../helpers/multi-team-squads.js";

function attach(overrides: Partial<SquadAttachAction> = {}): SquadAttachAction {
  return { kind: "attach", agentId: "vale", tier: "specialist", ...overrides };
}

function template(overrides: Partial<SquadTemplateAction> = {}): SquadTemplateAction {
  return {
    kind: "template",
    agentId: "atlas",
    tier: "coordinator",
    source: "/squad/templates/atlas",
    ...overrides,
  };
}

const sharedMountConfig = { binds: ["/shared:/squad:rw"], allowedBindSources: ["/shared"] };

it.each([true, false])("writes the planned template primary only on initial install (registered: %s)", (registered) => {
  const manifest = mustParse({
    schemaVersion: 1, id: "crew", sharedDir: "/srv/crew/shared", privateRoot: "/srv/crew/private",
    coordinator: { id: "atlas", source: "template", template: "stock:coordinator", model: "provider/planned" },
  });
  const preview = { agents: { entries: registered ? { atlas: {} } : {} } };
  const { patch } = resolveSquadPolicy(manifest, preview);
  const draft = { agents: { entries: { atlas: { model: "provider/new" } } } };
  applyMemberConfigPatch(draft, patch);
  expect(draft.agents.entries.atlas.model).toBe(registered ? "provider/new" : "provider/planned");
});

describe("buildMemberConfigPatch: attach action", () => {
  it("grants the tool set with no sandbox block when hostSandboxed is not given", () => {
    const patch = buildMemberConfigPatch([attach({ sharedMountConfig })]);
    expect(patch.agents.entries.vale).toEqual({ tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS] } });
  });

  it("grants the tool set with no sandbox block when hostSandboxed returns false", () => {
    const patch = buildMemberConfigPatch([attach({ sharedMountConfig })], { hostSandboxed: () => false });
    expect(patch.agents.entries.vale).toEqual({ tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS] } });
  });

  it("writes the sandbox block and its own tool grant when hostSandboxed returns true", () => {
    const patch = buildMemberConfigPatch([attach({ sharedMountConfig })], { hostSandboxed: () => true });
    expect(patch.agents.entries.vale).toEqual({
      sandbox: { docker: sharedMountConfig },
      tools: {
        alsoAllow: [...MEMBER_GRANTED_TOOLS],
        sandbox: { tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS, ...MEMORY_HOST_TOOLS, ...SWARM_COLLECTOR_TOOLS] } },
      },
    });
  });

  it("never writes a sandbox block when the action carries no sharedMountConfig, but still grants the sandbox layer", () => {
    const patch = buildMemberConfigPatch([attach()], { hostSandboxed: () => true });
    expect(patch.agents.entries.vale).toEqual({
      tools: {
        alsoAllow: [...MEMBER_GRANTED_TOOLS],
        sandbox: { tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS, ...MEMORY_HOST_TOOLS, ...SWARM_COLLECTOR_TOOLS] } },
      },
    });
  });

  it("calls hostSandboxed with the attach action's own agent id, not any other member's", () => {
    const seen: string[] = [];
    buildMemberConfigPatch([attach({ agentId: "vale", sharedMountConfig })], {
      hostSandboxed: (id) => {
        seen.push(id);
        return false;
      },
    });
    expect(seen).toEqual(["vale"]);
  });

  it("mixes template and attach actions in one patch, each keeping its own sandbox rule", () => {
    const patch = buildMemberConfigPatch(
      [template({ sharedMountConfig }), attach({ agentId: "vale", sharedMountConfig })],
      { hostSandboxed: () => false },
    );
    expect(Object.keys(patch.agents.entries)).toEqual(["atlas", "vale"]);
    expect(patch.agents.entries.atlas?.sandbox).toEqual({
      mode: "all",
      scope: "session",
      workspaceAccess: "rw",
      docker: sharedMountConfig,
    });
    expect(patch.agents.entries.vale?.sandbox).toBeUndefined();
  });

  it("never consults hostSandboxed for a template action", () => {
    let calls = 0;
    buildMemberConfigPatch([template({ sharedMountConfig })], {
      hostSandboxed: () => {
        calls += 1;
        return true;
      },
    });
    expect(calls).toBe(0);
  });
});

describe("buildMemberConfigPatch: memory.search.extraPaths", () => {
  it("carries the shared dir for every standing member when sharedDir is given", () => {
    const patch = buildMemberConfigPatch([template(), attach({ agentId: "vale" })], {
      sharedDir: "/srv/squads/alpha/shared",
    });
    expect(patch.agents.entries.atlas?.memory).toEqual({ search: { extraPaths: ["/srv/squads/alpha/shared"] } });
    expect(patch.agents.entries.vale?.memory).toEqual({ search: { extraPaths: ["/srv/squads/alpha/shared"] } });
  });

  it("writes no memory field when sharedDir is not given", () => {
    const patch = buildMemberConfigPatch([template()]);
    expect(patch.agents.entries.atlas?.memory).toBeUndefined();
  });
});

describe("applyMemberConfigPatch: memory.search.extraPaths", () => {
  it("adds the shared dir to an operator's existing extraPaths instead of replacing them", () => {
    const patch = buildMemberConfigPatch([template()], { sharedDir: "/srv/squads/alpha/shared" });
    const draft: HostConfigDraft = {
      agents: { entries: { atlas: { memory: { search: { extraPaths: ["/operator/own-notes"] } } } } },
    };
    applyMemberConfigPatch(draft, patch);
    expect(draft.agents?.entries?.atlas?.memory?.search?.extraPaths).toEqual([
      "/operator/own-notes",
      "/srv/squads/alpha/shared",
    ]);
  });

  it("is idempotent: re-applying does not duplicate the shared dir", () => {
    const patch = buildMemberConfigPatch([template()], { sharedDir: "/srv/squads/alpha/shared" });
    const draft: HostConfigDraft = { agents: { entries: {} } };
    applyMemberConfigPatch(draft, patch);
    applyMemberConfigPatch(draft, patch);
    expect(draft.agents?.entries?.atlas?.memory?.search?.extraPaths).toEqual(["/srv/squads/alpha/shared"]);
  });
});

describe("removeMemberConfigPatch: memory.search.extraPaths", () => {
  it("drops exactly the shared dir and keeps an operator's other extraPaths", () => {
    const draft: HostConfigDraft = {
      agents: {
        entries: {
          atlas: {
            memory: { search: { extraPaths: ["/operator/own-notes", "/srv/squads/alpha/shared"] } },
            tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS] },
          },
        },
      },
    };
    removeMemberConfigPatch(draft, ["atlas"], "/srv/squads/alpha/shared");
    expect(draft.agents?.entries?.atlas?.memory?.search?.extraPaths).toEqual(["/operator/own-notes"]);
  });

  it("deletes the memory.search key once the list is empty", () => {
    const draft: HostConfigDraft = {
      agents: {
        entries: {
          atlas: {
            memory: { search: { extraPaths: ["/srv/squads/alpha/shared"] } },
            tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS] },
          },
        },
      },
    };
    removeMemberConfigPatch(draft, ["atlas"], "/srv/squads/alpha/shared");
    expect(draft.agents?.entries?.atlas?.memory).toBeUndefined();
  });

  it("leaves extraPaths untouched when no sharedDir is passed", () => {
    const draft: HostConfigDraft = {
      agents: {
        entries: {
          atlas: {
            memory: { search: { extraPaths: ["/srv/squads/alpha/shared"] } },
            tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS] },
          },
        },
      },
    };
    removeMemberConfigPatch(draft, ["atlas"]);
    expect(draft.agents?.entries?.atlas?.memory?.search?.extraPaths).toEqual(["/srv/squads/alpha/shared"]);
  });
});

describe("buildMemberConfigPatch: lobster grant (spec slice 5)", () => {
  it("grants lobster to the coordinator by default", () => {
    const patch = buildMemberConfigPatch([template()]);
    expect(patch.agents.entries.atlas?.tools.alsoAllow).toEqual([...MEMBER_GRANTED_TOOLS, "lobster", "dashboard"]);
  });

  it("does not grant lobster to a specialist by default", () => {
    const patch = buildMemberConfigPatch([template({ agentId: "vale", tier: "specialist" })]);
    expect(patch.agents.entries.vale?.tools.alsoAllow).toEqual([...MEMBER_GRANTED_TOOLS]);
  });

  it("withholds lobster from the coordinator when the manifest sets lobster: false but keeps dashboard", () => {
    const patch = buildMemberConfigPatch([template({ lobster: false })]);
    expect(patch.agents.entries.atlas?.tools.alsoAllow).toEqual([...MEMBER_GRANTED_TOOLS, "dashboard"]);
  });

  it("grants lobster to a specialist when the manifest sets lobster: true without granting dashboard", () => {
    const patch = buildMemberConfigPatch([template({ agentId: "vale", tier: "specialist", lobster: true })]);
    expect(patch.agents.entries.vale?.tools.alsoAllow).toEqual([...MEMBER_GRANTED_TOOLS, "lobster"]);
  });

  it("applies the same matrix to an attach action", () => {
    const coordinatorAttach = buildMemberConfigPatch([attach({ agentId: "atlas", tier: "coordinator" })]);
    expect(coordinatorAttach.agents.entries.atlas?.tools.alsoAllow).toEqual([...MEMBER_GRANTED_TOOLS, "lobster", "dashboard"]);

    const specialistAttach = buildMemberConfigPatch([attach({ lobster: true })]);
    expect(specialistAttach.agents.entries.vale?.tools.alsoAllow).toEqual([...MEMBER_GRANTED_TOOLS, "lobster"]);
  });
});

describe("buildMemberConfigPatch: memory_search/memory_get for sandboxed members", () => {
  it("grants MEMORY_HOST_TOOLS in the sandbox-layer alsoAllow only, not the agent-level one", () => {
    const patch = buildMemberConfigPatch([template({ sharedMountConfig })]);
    const tools = patch.agents.entries.atlas?.tools;
    expect(tools?.alsoAllow).toEqual([...MEMBER_GRANTED_TOOLS, "lobster", "dashboard"]);
    expect(tools?.sandbox?.tools.alsoAllow).toEqual([...MEMBER_GRANTED_TOOLS, "lobster", "dashboard", ...MEMORY_HOST_TOOLS, ...SWARM_COLLECTOR_TOOLS]);
  });

  it("applies an explicit opt-out only to managed agents", () => {
    const patch = buildMemberConfigPatch([template(), attach()], { sandboxEnabled: false });
    expect(patch.agents.entries.atlas?.sandbox).toEqual({ mode: "off" });
    expect(patch.agents.entries.vale?.sandbox).toBeUndefined();
  });

  it("leaves an unsandboxed member's grant unchanged (no sandbox block, no memory tools)", () => {
    const patch = buildMemberConfigPatch([template()]);
    expect(patch.agents.entries.atlas).toEqual({
      subagents: { allowAgents: [] },
      tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS, "lobster", "dashboard"] },
    });
  });

  it("removeMemberConfigPatch unwrites the sandbox alsoAllow, MEMORY_HOST_TOOLS included", () => {
    const draft: HostConfigDraft = {
      agents: {
        entries: {
          atlas: {
            tools: {
              alsoAllow: [...MEMBER_GRANTED_TOOLS],
              sandbox: { tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS, ...MEMORY_HOST_TOOLS] } },
            },
          },
        },
      },
    };
    removeMemberConfigPatch(draft, ["atlas"]);
    expect(draft.agents?.entries?.atlas?.tools).toBeUndefined();
  });
});

describe("OpenShell and host-owned sandbox settings", () => {
  const openshellMount = { binds: ["/shared:/squad:rw"], allowedBindSources: ["/shared"], backend: "openshell" as const };

  it("a provisioned member on OpenShell gets the session sandbox and the backend, with no docker key", () => {
    const patch = buildMemberConfigPatch([template({ sharedMountConfig: openshellMount })]);
    expect(patch.agents.entries.atlas?.sandbox).toEqual({ mode: "all", scope: "session", workspaceAccess: "rw", backend: "openshell" });
  });

  it("applying an OpenShell member over a draft with this plugin's docker settings removes them and keeps the operator's other docker keys", () => {
    const draft: HostConfigDraft = {
      agents: { entries: { atlas: { sandbox: { mode: "all", docker: { binds: ["/shared:/squad:rw"], image: "img:1", network: "bridge", cpus: 2 } } }, vale: { sandbox: { docker: { binds: ["/shared:/squad:rw"], image: "img:1" } } } } },
    };
    const patch = buildMemberConfigPatch([template({ sharedMountConfig: openshellMount }), template({ agentId: "vale", tier: "specialist", sharedMountConfig: openshellMount })]);
    applyMemberConfigPatch(draft, patch);
    expect(draft.agents?.entries?.atlas?.sandbox).toEqual({ mode: "all", scope: "session", workspaceAccess: "rw", backend: "openshell", docker: { cpus: 2 } });
    expect(draft.agents?.entries?.vale?.sandbox).toEqual({ mode: "all", scope: "session", workspaceAccess: "rw", backend: "openshell" });
  });

  it("a provisioned member switched back to docker loses the backend key the squad wrote", () => {
    const draft: HostConfigDraft = {};
    applyMemberConfigPatch(draft, buildMemberConfigPatch([template({ sharedMountConfig: openshellMount })]));
    applyMemberConfigPatch(draft, buildMemberConfigPatch([template({ sharedMountConfig })]));
    expect(draft.agents?.entries?.atlas?.sandbox).not.toHaveProperty("backend");
    expect(draft.agents?.entries?.atlas?.sandbox?.docker).toEqual({ binds: ["/shared:/squad:rw"] });
  });

  it("a provisioned member whose manifest names docker writes backend docker", () => {
    const patch = buildMemberConfigPatch([template({ sharedMountConfig: { ...sharedMountConfig, backend: "docker" } })]);
    expect(patch.agents.entries.atlas?.sandbox).toMatchObject({ backend: "docker", docker: { binds: ["/shared:/squad:rw"] } });
  });

  it("an attached sandboxed member keeps its own binds and image and gains the squad bind once", () => {
    const own = { binds: ["/own/a:/a:rw", "/own/b:/b:ro"], image: "own:1", network: "none" };
    const draft: HostConfigDraft = { agents: { entries: { vale: { sandbox: { mode: "all", scope: "agent", backend: "docker", docker: structuredClone(own) } } } } };
    const patch = buildMemberConfigPatch([attach({ sharedMountConfig: { ...sharedMountConfig, image: "squad:1", network: "bridge" } })], { hostSandboxed: () => true });
    expect(patch.agents.entries.vale?.sandbox).toEqual({ docker: sharedMountConfig });
    applyMemberConfigPatch(draft, patch, { attachedIds: new Set(["vale"]) });
    applyMemberConfigPatch(draft, patch, { attachedIds: new Set(["vale"]) });
    expect(draft.agents?.entries?.vale?.sandbox).toEqual({
      mode: "all",
      scope: "agent",
      backend: "docker",
      docker: { binds: [...own.binds, "/shared:/squad:rw"], image: "own:1", network: "none" },
    });
  });

  it("an attached member's allowlist merges additively only when the host schema takes it", () => {
    const draft: HostConfigDraft = { agents: { entries: { vale: { sandbox: { docker: { allowedBindSources: ["/own"] } } } } } };
    const patch = buildMemberConfigPatch([attach({ sharedMountConfig })], { hostSandboxed: () => true });
    applyMemberConfigPatch(draft, patch, { attachedIds: new Set(["vale"]) });
    expect(draft.agents?.entries?.vale?.sandbox?.docker).toEqual({ allowedBindSources: ["/own"], binds: ["/shared:/squad:rw"] });
    applyMemberConfigPatch(draft, patch, { attachedIds: new Set(["vale"]), writeBindAllowlist: true });
    expect(draft.agents?.entries?.vale?.sandbox?.docker).toEqual({ allowedBindSources: ["/own", "/shared"], binds: ["/shared:/squad:rw"] });
  });

  it("an attached sandboxed member of a squad with the sandbox off still gets the sandbox-layer tool grant", () => {
    const patch = buildMemberConfigPatch([attach()], { hostSandboxed: () => true });
    expect(patch.agents.entries.vale?.tools.sandbox?.tools.alsoAllow).toEqual(expect.arrayContaining([...MEMBER_GRANTED_TOOLS]));
    expect(patch.agents.entries.vale).not.toHaveProperty("sandbox");
    const draft: HostConfigDraft = {};
    applyMemberConfigPatch(draft, patch, { attachedIds: new Set(["vale"]) });
    expect(draft.agents?.entries?.vale?.tools?.sandbox?.tools?.alsoAllow).toEqual(expect.arrayContaining([...MEMBER_GRANTED_TOOLS]));
    expect(draft.agents?.entries?.vale).not.toHaveProperty("sandbox");
  });

  it("an attached member on an OpenShell host gets no sandbox block but keeps the tool grant", () => {
    const patch = buildMemberConfigPatch([attach({ sharedMountConfig })], { hostSandboxed: () => true, hostBackend: () => "openshell" });
    expect(patch.agents.entries.vale).not.toHaveProperty("sandbox");
    expect(patch.agents.entries.vale?.tools.sandbox?.tools.alsoAllow).toEqual(expect.arrayContaining([...MEMBER_GRANTED_TOOLS]));
  });

  it("an attached member without a sandbox entry keeps its sandbox object untouched", () => {
    const draft: HostConfigDraft = { agents: { entries: { vale: { sandbox: { mode: "all", docker: { binds: ["/own:/own"] } } } } } };
    applyMemberConfigPatch(draft, buildMemberConfigPatch([attach()]), { attachedIds: new Set(["vale"]) });
    expect(draft.agents?.entries?.vale?.sandbox).toEqual({ mode: "all", docker: { binds: ["/own:/own"] } });
  });
});

describe("removeMemberConfigPatch: binds the squad does not own", () => {
  it("preserves an attached agent's image, network and allowlist when removing its only bind", () => {
    const own = { image: "own:1", network: "none", allowedBindSources: ["/own"] };
    const draft: HostConfigDraft = { agents: { entries: { vale: { sandbox: { docker: structuredClone(own) } } } } };
    const attachedIds = new Set(["vale"]);
    const patch = buildMemberConfigPatch([attach({ sharedMountConfig })], { hostSandboxed: () => true });
    applyMemberConfigPatch(draft, patch, { attachedIds, writeBindAllowlist: true });
    expect(draft.agents?.entries?.vale?.sandbox?.docker?.binds).toEqual(["/shared:/squad:rw"]);

    removeMemberConfigPatch(draft, ["vale"], "/shared", attachedIds);

    expect(draft.agents?.entries?.vale?.sandbox?.docker).toEqual(own);
  });

  it("keeps an agent's own binds and image and removes only the squad bind", () => {
    const draft: HostConfigDraft = {
      agents: { entries: { vale: { sandbox: { docker: { binds: ["/own/a:/a:rw", "/srv/shared:/squad:rw", "/own/b:/b:ro"], image: "own:1", network: "none", allowedBindSources: ["/own", "/srv/shared"] } } } } },
    };
    removeMemberConfigPatch(draft, ["vale"], "/srv/shared");
    expect(draft.agents?.entries?.vale?.sandbox?.docker).toEqual({ binds: ["/own/a:/a:rw", "/own/b:/b:ro"], image: "own:1", network: "none", allowedBindSources: ["/own"] });
  });

  it("leaves an agent with an image but no squad bind exactly as it was", () => {
    const draft: HostConfigDraft = { agents: { entries: { vale: { sandbox: { docker: { image: "own:1", binds: ["/own:/own"] } } } } } };
    removeMemberConfigPatch(draft, ["vale"], "/srv/shared");
    expect(draft.agents?.entries?.vale?.sandbox?.docker).toEqual({ image: "own:1", binds: ["/own:/own"] });
  });
});

describe("applyMemberConfigPatch: safe attached host config preservation", () => {
  it("merges squad grants into an attached host's existing allow shape at both policy layers", () => {
    const patch = buildMemberConfigPatch([attach({ agentId: "lead", tier: "coordinator" })], { hostSandboxed: () => true });
    const draft: HostConfigDraft = {
      agents: {
        entries: {
          lead: {
            tools: {
              profile: "coding",
              allow: ["read", "exec"],
              deny: ["browser", "lobster"],
              sandbox: { tools: { allow: ["read"], deny: ["lobster"] } },
            },
          },
        },
      },
    };
    applyMemberConfigPatch(draft, patch, { attachedIds: new Set(["lead"]) });
    const tools = draft.agents?.entries?.lead?.tools;
    expect(tools?.profile).toBe("coding");
    expect(tools?.deny).toEqual(["browser", "lobster"]);
    expect(tools?.allow).toEqual(expect.arrayContaining(["read", "exec", "squad_assign", "dashboard"]));
    expect(tools?.allow).not.toContain("lobster");
    expect(tools?.alsoAllow).toBeUndefined();
    expect(tools?.sandbox?.tools?.allow).toEqual(expect.arrayContaining(["read", "squad_assign", "memory_search"]));
    expect(tools?.sandbox?.tools?.allow).not.toContain("lobster");
    expect(tools?.sandbox?.tools?.alsoAllow).toBeUndefined();
  });

  it("keeps the host profile when a manifest allow list is applied to an additive policy", () => {
    const patch = buildMemberConfigPatch([attach({ agentId: "lead", tier: "coordinator", tools: { allow: ["read"], deny: ["exec"] } })]);
    const draft: HostConfigDraft = {
      agents: { entries: { lead: { tools: { profile: "coding", alsoAllow: ["existing_tool"], deny: ["lobster"] } } } },
    };
    applyMemberConfigPatch(draft, patch, { attachedIds: new Set(["lead"]) });
    const tools = draft.agents?.entries?.lead?.tools;
    expect(tools?.profile).toBe("coding");
    expect(tools?.allow).toEqual(expect.arrayContaining(["existing_tool", "read", "squad_assign"]));
    expect(tools?.allow).not.toContain("lobster");
    expect(tools?.deny).toEqual(["lobster", "exec"]);
    expect(tools?.alsoAllow).toBeUndefined();
    removeMemberConfigPatch(draft, ["lead"], undefined, new Set(["lead"]));
    expect(tools).toEqual({ profile: "coding", alsoAllow: ["existing_tool"], deny: ["lobster"] });
  });

  it("replaces old squad grants on reapply and detaches without deleting operator changes", () => {
    const attachedIds = new Set(["lead"]);
    const original = { profile: "full", allow: ["read", "workboard_claim"], deny: ["browser"], sandbox: { tools: { alsoAllow: ["read"] } } };
    const tools = structuredClone(original);
    const lead = { tools, subagents: { allowAgents: ["operator-helper"] } };
    const draft: HostConfigDraft = { agents: { entries: { lead } } };
    const withLobster = buildMemberConfigPatch([attach({ agentId: "lead", tier: "coordinator" })], { hostSandboxed: () => true });
    const withoutLobster = buildMemberConfigPatch([attach({ agentId: "lead", tier: "coordinator", lobster: false })]);
    applyMemberConfigPatch(draft, withLobster, { attachedIds });
    expect(tools.allow).toContain("lobster");
    tools.allow.push("operator-tool");
    applyMemberConfigPatch(draft, withoutLobster, { attachedIds });
    expect(tools.allow).not.toContain("lobster");
    expect(tools.sandbox).toEqual(original.sandbox);
    removeMemberConfigPatch(draft, ["lead"], undefined, attachedIds);
    expect(lead).toEqual({ tools: { ...original, allow: [...original.allow, "operator-tool"] }, subagents: { allowAgents: ["operator-helper"] } });
    expect(draft.plugins?.entries?.clawsquads?.config).not.toHaveProperty("attachedToolChanges");
  });

  it("preserves object entries in memory.search.extraPaths when appending sharedDir", () => {
    const patch = buildMemberConfigPatch([attach({ agentId: "lead", tier: "coordinator" })], {
      sharedDir: "/srv/squads/media/shared",
    });
    const promoted = { path: "/team/library/promoted", pattern: "**/*.md" };
    const draft: HostConfigDraft = {
      agents: { entries: { lead: { memory: { search: { extraPaths: [promoted] } } } } },
    };
    applyMemberConfigPatch(draft, patch, { attachedIds: new Set(["lead"]) });
    expect(draft.agents?.entries?.lead?.memory?.search?.extraPaths).toEqual([
      promoted,
      "/srv/squads/media/shared",
    ]);
  });

  it("leaves memory.search.extraPaths untouched on an attached host agent when it contains env references", () => {
    const patch = buildMemberConfigPatch([attach({ agentId: "lead", tier: "coordinator" })], {
      sharedDir: "/srv/squads/media/shared",
    });
    const originalExtraPaths = [
      { path: "/team/library/promoted", pattern: "**/*.md" },
      { path: "${OPENCLAW_STATE_DIR}/workspace/memory/reference", pattern: "**/*.md" },
    ];
    const draft: HostConfigDraft = {
      agents: { entries: { lead: { memory: { search: { extraPaths: originalExtraPaths } } } } },
    };
    applyMemberConfigPatch(draft, patch, { attachedIds: new Set(["lead"]) });
    expect(draft.agents?.entries?.lead?.memory?.search?.extraPaths).toBe(originalExtraPaths);
    expect(draft.agents?.entries?.lead?.memory?.search?.extraPaths).toEqual(originalExtraPaths);
  });

  it("preserves an operator's matching object-form memory path through apply and remove", () => {
    const sharedDir = "/srv/squads/media/shared";
    const keep = { path: "/team/library/promoted", pattern: "**/*.md" };
    const custom = { path: sharedDir, pattern: "notes/*.md" };
    const draft: HostConfigDraft = {
      agents: { entries: { lead: { memory: { search: { extraPaths: [keep, custom] } } } } },
    };
    const attached = new Set(["lead"]);
    applyMemberConfigPatch(draft, buildMemberConfigPatch([attach({ agentId: "lead", tier: "coordinator" })], { sharedDir }), { attachedIds: attached });
    expect(draft.agents?.entries?.lead?.memory?.search?.extraPaths).toEqual([keep, custom]);
    removeMemberConfigPatch(draft, ["lead"], sharedDir, attached);
    expect(draft.agents?.entries?.lead?.memory?.search?.extraPaths).toEqual([keep, custom]);
  });
});
