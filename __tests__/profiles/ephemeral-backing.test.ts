import { resolveMemorySearchConfig } from "openclaw/plugin-sdk/memory-core-host-engine-foundation";
import { describe, expect, it, vi } from "vitest";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { addBackingAgents, appliedBackingIssue, applyBackingConfig, assertBackingMemoryScope, backingAgentId, listEphemeralBackings } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import { resolveMemberScope, writableScopes } from "../../src/squad/squad-memory.js";
import { decideSpawn } from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { buildMemberConfigPatch } from "../../src/squad/squad-config-patch.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { runUp, type RunUpDeps } from "../../src/squad/lifecycle/squad-up.js";

function manifest(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/alpha/shared",
    privateRoot: "/srv/alpha/private",
    coordinator: { id: "lead" },
    specialists: [{ id: "builder", domain: "build" }],
    ephemerals: [
      { id: "ableton", purpose: "drive Live", model: "mlx/qwen", isolation: "backing", tools: { allow: ["ableton__get_track_info", "ableton__set_tempo"], deny: ["exec"] } },
      { id: "scout", purpose: "survey" },
    ],
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

const ok = (stdout = "{}"): ClawCommandResult => ({ code: 0, stdout, stderr: "" });

describe("backingAgentId", () => {
  it("is <squad>-eph-<id>, and a hashed prefix within the host's 64-character id limit", () => {
    expect(backingAgentId("squad-alpha", "ableton")).toBe("squad-alpha-eph-ableton");
    const long = backingAgentId("s".repeat(48), "e".repeat(48));
    expect(long).toMatch(/^[a-z0-9][a-z0-9_-]{0,63}$/);
    expect(long).not.toBe(backingAgentId("s".repeat(48), `${"e".repeat(47)}f`));
  });
});

describe("listEphemeralBackings", () => {
  it("backs only an ephemeral that declares tools.allow, with a workspace under the private root", () => {
    expect(listEphemeralBackings(manifest())).toEqual([
      {
        ephemeralId: "ableton",
        agentId: "squad-alpha-eph-ableton",
        workspace: "/srv/alpha/private/squad-alpha-eph-ableton",
        toolsAllow: ["ableton__get_track_info", "ableton__set_tempo"],
        toolsDeny: ["exec"],
        model: "mlx/qwen",
      },
    ]);
  });
});

describe("addBackingAgents", () => {
  it("creates a missing backing agent with agents add and skips one the roster has", async () => {
    const run = vi.fn(async () => ok());
    const backings = listEphemeralBackings(manifest());
    expect(await addBackingAgents(run, backings, async () => [{ id: "lead" }])).toEqual({ created: ["squad-alpha-eph-ableton"], existing: [] });
    expect(run).toHaveBeenCalledWith([
      "agents", "add", "squad-alpha-eph-ableton", "--non-interactive",
      "--workspace", "/srv/alpha/private/squad-alpha-eph-ableton", "--model", "mlx/qwen", "--json",
    ]);
    run.mockClear();
    expect(await addBackingAgents(run, backings, async () => [{ id: backings[0]!.agentId, workspace: backings[0]!.workspace }])).toEqual({ created: [], existing: ["squad-alpha-eph-ableton"] });
    expect(run).not.toHaveBeenCalled();
  });

  it("reports the host's refusal", async () => {
    const run = vi.fn(async (): Promise<ClawCommandResult> => ({ code: 1, stdout: "", stderr: "agent id taken" }));
    const result = await addBackingAgents(run, listEphemeralBackings(manifest()), async () => []);
    expect(result.failed?.id).toBe("squad-alpha-eph-ableton");
    expect(result.failed?.error).toMatch(/agent id taken/);
  });
});

describe("applyBackingConfig", () => {
  const workspace = "/srv/alpha/private/squad-alpha-eph-ableton";
  it("requires the whole backing permission boundary and checks it without changing the host", () => {
    const [backing] = listEphemeralBackings(manifest());
    const entry = { workspace, tools: {} as Record<string, unknown>, sandbox: {} as Record<string, unknown>, subagents: {} as Record<string, unknown> };
    const cfg = { agents: { defaults: { sandbox: { backend: "openshell" } }, entries: { [backing!.agentId]: entry } } };
    const sandbox = { enabled: true };
    const apply = () => applyBackingConfig(cfg, [backing!], { sandbox, hostDefaultBackend: "openshell" });
    const issue = () => appliedBackingIssue(backing!, cfg, sandbox);
    apply();
    for (const patch of [
      { tools: { profile: "coding" } }, { tools: { alsoAllow: ["exec"] } }, { tools: { deny: [] } },
      { tools: { sandbox: { tools: { allow: ["*"] } } } },
      { sandbox: { mode: "off" } }, { sandbox: { scope: "shared" } }, { sandbox: { workspaceAccess: "none" } },
      { sandbox: { backend: "docker" } }, { sandbox: { docker: { binds: ["/old:/old:rw"] } } },
      { subagents: { allowAgents: ["*"] } }, { subagents: { allowAgents: undefined } },
    ]) {
      Object.assign(entry.tools, patch.tools);
      Object.assign(entry.sandbox, patch.sandbox);
      Object.assign(entry.subagents, patch.subagents);
      const before = structuredClone(entry);
      expect(issue()).toContain("clawsquads up");
      expect(entry).toEqual(before);
      apply();
      expect(issue()).toBeUndefined();
    }
    cfg.agents.defaults.sandbox.backend = "other";
    expect(issue()).toContain("Unsupported Gateway sandbox backend");
  });

  it("checks Docker and Off transitions, including stale Docker network, image and mounts", () => {
    const [backing] = listEphemeralBackings(manifest());
    const entry = { workspace, sandbox: { docker: { binds: ["/old:/old:rw"] } } };
    const cfg = { agents: { entries: { [backing!.agentId]: entry } } };
    const docker = { enabled: true, backend: "docker" as const, image: "test:1", network: "bridge" };
    applyBackingConfig(cfg, [backing!], { sandbox: docker });
    expect(entry.sandbox.docker).toEqual({ image: "test:1", network: "bridge" });
    for (const sandbox of [{ enabled: true, backend: "docker" as const }, { enabled: false }]) {
      expect(appliedBackingIssue(backing!, cfg, sandbox)).toContain("clawsquads up");
      applyBackingConfig(cfg, [backing!], { sandbox });
      expect(appliedBackingIssue(backing!, cfg, sandbox)).toBeUndefined();
    }
  });
  it("leaves a colliding host entry untouched", () => {
    const draft = { agents: { entries: { "squad-alpha-eph-ableton": { workspace: "/unrelated" } } } };
    const before = structuredClone(draft);
    expect(() => applyBackingConfig(draft, listEphemeralBackings(manifest()))).toThrow(/workspace/);
    expect(draft).toEqual(before);
  });
  it("writes the exact allowlist over a full profile without enabling native memory", () => {
    const draft = {
      agents: { entries: { "squad-alpha-eph-ableton": { workspace, tools: { alsoAllow: ["x"] } } as Record<string, unknown> } },
    };
    expect(applyBackingConfig(draft, listEphemeralBackings(manifest()))).toEqual(["squad-alpha-eph-ableton"]);
    expect(draft.agents.entries["squad-alpha-eph-ableton"]).toEqual({
      workspace,
      memory: { search: { enabled: false, rememberAcrossConversations: false } },
      tools: { profile: "full", swarm: false, allow: ["ableton__get_track_info", "ableton__set_tempo"], deny: ["exec"] },
      subagents: { allowAgents: [] },
    });
  });

  it("never creates an entry the host has not registered", () => {
    const draft = { agents: { entries: {} as Record<string, Record<string, unknown> | undefined> } };
    expect(applyBackingConfig(draft, listEphemeralBackings(manifest()))).toEqual([]);
    expect(draft.agents.entries).toEqual({});
  });

  it("applies OpenShell sandbox policy without docker keys and mirrors tools.sandbox.tools", () => {
    const draft = {
      agents: {
        entries: {
          "squad-alpha-eph-ableton": {
            workspace,
            sandbox: { docker: { binds: ["/old:/old:rw"] } },
          } as Record<string, unknown>,
        },
      },
    };
    applyBackingConfig(draft, listEphemeralBackings(manifest()), {
      sandbox: { enabled: true, backend: "openshell" },
    });
    expect(draft.agents.entries["squad-alpha-eph-ableton"]).toEqual({
      workspace,
      memory: { search: { enabled: false, rememberAcrossConversations: false } },
      sandbox: { mode: "all", scope: "session", workspaceAccess: "rw", backend: "openshell" },
      tools: {
        profile: "full",
        swarm: false,
        allow: ["ableton__get_track_info", "ableton__set_tempo"],
        deny: ["exec"],
        sandbox: {
          tools: {
            allow: ["ableton__get_track_info", "ableton__set_tempo"],
            deny: ["exec"],
          },
        },
      },
      subagents: { allowAgents: [] },
    });
  });

  it("inherits hostDefaultBackend='openshell' without emitting docker settings", () => {
    const draft = {
      agents: { entries: { "squad-alpha-eph-ableton": { workspace } as Record<string, unknown> } },
    };
    applyBackingConfig(draft, listEphemeralBackings(manifest()), {
      sandbox: { enabled: true, image: "ignored:1", network: "none" },
      hostDefaultBackend: "openshell",
    });
    const entry = draft.agents.entries["squad-alpha-eph-ableton"] as { sandbox?: Record<string, unknown> };
    expect(entry.sandbox).toEqual({ mode: "all", scope: "session", workspaceAccess: "rw" });
    expect("docker" in (entry.sandbox ?? {})).toBe(false);
  });
});

describe("owner-scoped private profile memory", () => {
  const tools = { allow: ["read", "write", "memory_search", "memory_get"] };
  const profile = { id: "editor", owner: "lead", purpose: "record private edit notes", memory: "private", tools } as const;
  const sandbox = { enabled: true, backend: "openshell" } as const;

  function privateSquad(owner = "lead") {
    const result = parseSquadManifest({ ...manifest(), ephemerals: [{ ...profile, owner }], sandbox });
    if (!result.ok) throw new Error(result.errors.join("; "));
    return result.manifest;
  }

  it("requires one owner and explicit permissions without silently expanding a role", () => {
    for (const changes of [
      { owner: undefined }, { owner: "stranger" }, { tools: undefined }, { tools: { allow: ["read", "write"] } },
      { tools: { ...tools, deny: ["memory_get"] } }, { tools: { allow: ["*"] } },
    ]) {
      expect(parseSquadManifest({ ...manifest(), ephemerals: [{ ...profile, ...changes }], sandbox }).ok).toBe(false);
    }
  });

  it("uses the native memory index for the backing workspace only, then disables it on reapply", () => {
    const m = privateSquad();
    const backing = listEphemeralBackings(m)[0]!;
    const target = { workspace: backing.workspace };
    const draft = {
      memory: { search: { provider: "openai", rememberAcrossConversations: true, experimental: { sessionMemory: true } } },
      agents: { entries: { [backing.agentId]: target } },
    };
    expect(backing.workspace).toBe("/srv/alpha/private/squad-alpha-eph-editor.owner-lead");
    applyBackingConfig(draft, [backing], { sandbox });
    expect(target).toMatchObject({
      sandbox: { mode: "all", scope: "session", backend: "openshell", workspaceAccess: "rw" },
      tools: { ...tools, fs: { workspaceOnly: true }, sandbox: { tools } },
      subagents: { allowAgents: [] },
    });
    expect(resolveMemorySearchConfig(draft, backing.agentId)).toMatchObject({
      enabled: true, sources: ["memory"], extraPaths: [], provider: "none", fallback: "none",
      rememberAcrossConversations: false, experimental: { sessionMemory: false },
    });
    expect(draft.memory.search.provider).toBe("openai");
    expect(resolveMemberScope(m, backing.agentId).ok).toBe(false);
    expect(writableScopes(m, backing.agentId)).toEqual([]);
    expect(writableScopes(m, profile.id)).toEqual([]);

    delete m.ephemerals[0]!.memory;
    m.ephemerals[0]!.isolation = "backing";
    applyBackingConfig(draft, listEphemeralBackings(m), { sandbox });
    expect(resolveMemorySearchConfig(draft, backing.agentId)).toBeNull();
    expect(target.workspace).toBe(backing.workspace);
  });

  it("prevents reassigning a private workspace through an owner change", () => {
    const first = listEphemeralBackings(privateSquad())[0]!;
    const otherOwner = listEphemeralBackings(privateSquad("builder"));
    const draft = { agents: { entries: { [first.agentId]: { workspace: first.workspace } } } };
    expect(() => applyBackingConfig(draft, otherOwner, { sandbox })).toThrow("does not own");
    expect(draft.agents.entries[first.agentId]).toEqual({ workspace: first.workspace });
  });

  it("blocks shared search roots, disabled memory, sandbox opt-out and a remote-only OpenShell workspace", () => {
    const backings = listEphemeralBackings(privateSquad());
    const [backing] = backings;
    expect(() => assertBackingMemoryScope(backings, undefined, sandbox)).not.toThrow();
    expect(() => assertBackingMemoryScope(backings, {}, { enabled: false })).toThrow("sandbox");
    const remote = { plugins: { entries: { openshell: { enabled: true, config: { mode: "remote" } } } } };
    expect(() => assertBackingMemoryScope(backings, remote, sandbox)).toThrow("mirror");
    expect(() => assertBackingMemoryScope(backings, remote, { enabled: true, backend: "docker" })).not.toThrow();
    expect(() => assertBackingMemoryScope(backings, { plugins: { slots: { memory: "none" } } }, sandbox)).toThrow("memory-core");
    const memory = { search: { extraPaths: ["/srv/other/shared"] } };
    const target = { workspace: backing!.workspace };
    const draft = { memory, agents: { entries: { [backing!.agentId]: target } } };
    expect(() => applyBackingConfig(draft, backings, { sandbox })).toThrow("extraPaths");
    expect(target).toEqual({ workspace: backing!.workspace });
    expect(() => assertBackingMemoryScope(backings, { agents: { entries: { [backing!.agentId]: { memory } } } }, sandbox)).toThrow("extraPaths");
  });
});

describe("backing agents in the member patch and the spawn hook", () => {
  it("lets every provisioned member spawn the backing agent", () => {
    const plan = buildSquadPlan(manifest());
    const actions = plan.actions.filter((a) => a.kind === "agent");
    const patch = buildMemberConfigPatch(actions, { backings: [{ agentId: "squad-alpha-eph-ableton" }] });
    expect(patch.agents.entries.lead?.subagents).toEqual({
      allowAgents: ["builder", "squad-alpha-eph-ableton"],
      delegationMode: "prefer",
      delegateToolsTo: ["squad-alpha-eph-ableton"],
      delegateToolsWithoutOwnAllowlist: true,
    });
    expect(patch.agents.entries.builder?.subagents).toEqual({
      allowAgents: ["squad-alpha-eph-ableton"],
      delegationMode: "prefer",
      delegateToolsTo: ["squad-alpha-eph-ableton"],
      delegateToolsWithoutOwnAllowlist: true,
    });
  });

  it("routes a tools.allow spawn to its backing agent and leaves an unscoped profile on the caller", () => {
    const scoped = decideSpawn(manifest(), { label: "eph:ableton", agentId: "lead", task: "set tempo" });
    expect(scoped).toMatchObject({ kind: "apply", params: { agentId: "squad-alpha-eph-ableton", model: "mlx/qwen", label: "ableton" } });
    const plain = decideSpawn(manifest(), { label: "eph:scout", task: "look" });
    expect(plain.kind === "apply" && "agentId" in plain.params).toBe(false);
  });
});

describe("runUp with backing agents", () => {
  function deps(overrides: Partial<RunUpDeps>): RunUpDeps {
    return {
      ensureFiles: async () => undefined,
      readStatus: async () => ({ members: [], orphaned: [] }) as unknown as Awaited<ReturnType<RunUpDeps["readStatus"]>>,
      addAgent: async () => ({ ok: true }),
      addTemplate: async () => ({ ok: true }),
      ...overrides,
    };
  }

  it("creates backing agents before writeback", async () => {
    const order: string[] = [];
    const result = await runUp(deps({
      addBackingAgents: async () => { order.push("backing"); return { created: ["squad-alpha-eph-ableton"], existing: [] }; },
      writeback: async () => { order.push("writeback"); return []; },
    }));
    expect(order).toEqual(["backing", "writeback"]);
    expect(result.backingCreated).toEqual(["squad-alpha-eph-ableton"]);
  });

  it("skips writeback when a backing agent cannot be created", async () => {
    const writeback = vi.fn(async () => []);
    const result = await runUp(deps({
      addBackingAgents: async () => ({ created: [], existing: [], failed: { id: "squad-alpha-eph-ableton", error: "refused" } }),
      writeback,
    }));
    expect(result.failed).toEqual({ id: "squad-alpha-eph-ableton", error: "refused" });
    expect(writeback).not.toHaveBeenCalled();
  });
});
