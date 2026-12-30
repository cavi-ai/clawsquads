import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { buildMemberConfigPatch } from "../../src/squad/squad-config-patch.js";
import { resolveMemberWorkspace } from "../../src/host/member/member-folder.js";
import { buildSquadPlan, formatSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { MEMBER_GRANTED_TOOLS, MEMORY_HOST_TOOLS, SWARM_COLLECTOR_TOOLS } from "../../src/squad/squad-tools.js";

function manifestInput(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one", role: "planner" },
    specialists: [{ id: "member-two" }],
    ...overrides,
  };
}

function parsed(overrides: Record<string, unknown> = {}): SquadManifest {
  const result = parseSquadManifest(manifestInput(overrides));
  if (!result.ok) {
    throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  }
  return result.manifest;
}

function agentsOf(manifest: SquadManifest) {
  return buildSquadPlan(manifest).actions.flatMap((action) =>
    action.kind === "agent" ? [action] : [],
  );
}

function attachesOf(manifest: SquadManifest) {
  return buildSquadPlan(manifest).actions.flatMap((action) =>
    action.kind === "attach" ? [action] : [],
  );
}

describe("squad manifest", () => {
  it("defaults the shared mount, sandbox, specialists, and ephemerals", () => {
    const manifest = parsed();
    expect(manifest.sharedMount).toBe("/squad");
    expect(manifest.sandbox.enabled).toBe(false);
    expect(manifest.ephemerals).toEqual([]);
  });

  it("requires a coordinator", () => {
    const input = manifestInput();
    delete (input as Record<string, unknown>).coordinator;
    expect(parseSquadManifest(input).ok).toBe(false);
  });

  it("rejects a specialist that reuses the coordinator id", () => {
    const result = parseSquadManifest(manifestInput({ specialists: [{ id: "member-one" }] }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("already used by coordinator");
    }
  });

  it("rejects an ephemeral that shadows a standing member id", () => {
    const result = parseSquadManifest(
      manifestInput({ ephemerals: [{ id: "member-two", purpose: "shadow" }] }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("already used by a specialist");
    }
  });

  it("rejects ids that are not lower-kebab", () => {
    expect(parseSquadManifest(manifestInput({ coordinator: { id: "Member_One" } })).ok).toBe(false);
  });

  it("rejects unknown manifest keys", () => {
    expect(parseSquadManifest(manifestInput({ sharedWorkspace: "/srv/oops" })).ok).toBe(false);
  });

  it("rejects an ephemeral without a purpose", () => {
    expect(parseSquadManifest(manifestInput({ ephemerals: [{ id: "scout" }] })).ok).toBe(false);
  });

  it("rejects a relative sharedDir, privateRoot, or sharedMount", () => {
    // Every one of these is a host or container path the docstrings promise is absolute; a relative
    // value silently resolves against process.cwd() at provision time, so the parser must refuse it.
    expect(parseSquadManifest(manifestInput({ sharedDir: "shared/dir" })).ok).toBe(false);
    expect(parseSquadManifest(manifestInput({ privateRoot: "private/root" })).ok).toBe(false);
    expect(parseSquadManifest(manifestInput({ sharedMount: "squad" })).ok).toBe(false);
  });

  it("rejects a relative extra shared root, which would land in the mount allowlist", () => {
    const result = parseSquadManifest(
      manifestInput({ coordinator: { id: "member-one", extraSharedRoots: ["./ref"] } }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("absolute");
    }
  });

  it("rejects a relative shared root on an ephemeral", () => {
    const result = parseSquadManifest(
      manifestInput({ ephemerals: [{ id: "scout", purpose: "survey", sharedRoots: ["ref"] }] }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("absolute");
    }
  });

  it("accepts absolute paths for every host-path field", () => {
    const result = parseSquadManifest(
      manifestInput({
        sharedMount: "/squad",
        coordinator: { id: "member-one", extraSharedRoots: ["/srv/ref"] },
        ephemerals: [{ id: "scout", purpose: "survey", sharedRoots: ["/srv/eph"] }],
      }),
    );
    expect(result.ok).toBe(true);
  });
});

describe("squad plan", () => {
  it("gives every standing member a private workspace under the private root", () => {
    const manifest = parsed();
    const workspaces = agentsOf(manifest).map((member) => member.workspace);
    expect(workspaces).toEqual([
      path.resolve("/srv/squads/alpha/private/member-one"),
      path.resolve("/srv/squads/alpha/private/member-two"),
    ]);
    expect(resolveMemberWorkspace(manifest, "member-one")).toBe(workspaces[0]);
  });

  it("marks the coordinator tier first, then specialists", () => {
    expect(agentsOf(parsed()).map((member) => [member.agentId, member.tier])).toEqual([
      ["member-one", "coordinator"],
      ["member-two", "specialist"],
    ]);
  });

  it("gives ephemerals no workspace, no directory, and no agent entry", () => {
    const manifest = parsed({
      ephemerals: [{ id: "scout", purpose: "read-only survey of a codebase" }],
    });
    const plan = buildSquadPlan(manifest);
    // The charter text does name profiles on purpose; what must never exist is a provisioned
    // directory or an agent entry for one.
    const provisioned = plan.actions.filter(
      (action) => action.kind === "directory" || action.kind === "agent",
    );
    expect(provisioned.some((action) => JSON.stringify(action).includes("scout"))).toBe(false);
    expect(agentsOf(manifest).map((member) => member.agentId)).toEqual([
      "member-one",
      "member-two",
    ]);
  });

  it("never places a private workspace inside the shared directory", () => {
    const plan = buildSquadPlan(parsed());
    for (const action of plan.actions) {
      if (action.kind === "agent") {
        expect(action.workspace.startsWith(plan.sharedDir)).toBe(false);
      }
    }
  });

  it("mounts the shared directory read-write and allowlists only that root", () => {
    for (const member of agentsOf(parsed({ sandbox: { enabled: true } }))) {
      expect(member.sharedMountConfig?.binds).toEqual([
        `${path.resolve("/srv/squads/alpha/shared")}:/squad:rw`,
      ]);
      expect(member.sharedMountConfig?.allowedBindSources).toEqual([
        path.resolve("/srv/squads/alpha/shared"),
      ]);
    }
  });

  it("never allowlists another member's workspace", () => {
    const members = agentsOf(parsed());
    const workspaces = members.map((member) => member.workspace);
    for (const member of members) {
      const peers = workspaces.filter((workspace) => workspace !== member.workspace);
      for (const root of member.sharedMountConfig?.allowedBindSources ?? []) {
        expect(peers).not.toContain(root);
      }
    }
  });

  it("adds member-scoped extra roots without widening other members", () => {
    const members = agentsOf(
      parsed({
        sandbox: { enabled: true },
        coordinator: { id: "member-one", extraSharedRoots: ["/srv/reference"] },
        specialists: [{ id: "member-two" }],
      }),
    );
    expect(members[0]?.sharedMountConfig?.allowedBindSources).toContain(path.resolve("/srv/reference"));
    expect(members[1]?.sharedMountConfig?.allowedBindSources).not.toContain(
      path.resolve("/srv/reference"),
    );
  });

  it("omits sandbox wiring when the squad disables it", () => {
    expect(
      agentsOf(parsed({ sandbox: { enabled: false } })).every(
        (member) => member.sharedMountConfig === undefined,
      ),
    ).toBe(true);
  });

  it("creates each directory before the files inside it", () => {
    const order = buildSquadPlan(parsed()).actions.flatMap((action) =>
      action.kind === "directory" || action.kind === "file"
        ? [{ kind: action.kind, target: action.target }]
        : [],
    );
    for (const [index, entry] of order.entries()) {
      if (entry.kind !== "file") {
        continue;
      }
      expect(
        order
          .slice(0, index)
          .some((prior) => prior.kind === "directory" && prior.target === path.dirname(entry.target)),
      ).toBe(true);
    }
  });

  it("seeds a charter naming standing members and ephemeral profiles distinctly", () => {
    const plan = buildSquadPlan(
      parsed({ ephemerals: [{ id: "scout", purpose: "survey a codebase" }] }),
    );
    const charter = plan.actions.find(
      (action) => action.kind === "file" && action.target.endsWith("SQUAD.md"),
    );
    expect(charter?.kind).toBe("file");
    if (charter?.kind === "file" && "contents" in charter) {
      expect(charter.contents).toContain("member-one");
      expect(charter.contents).toContain("planner");
      expect(charter.contents).toContain("Ephemeral profiles");
      expect(charter.contents).toContain("scout");
      expect(charter.contents).toContain("enforced at runtime with zero backing agents");
      expect(charter.contents).not.toContain("mounted at");
    }
  });

  it("carries an avatar file as a seed for the member's own workspace", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "membersquads-plan-")));
    try {
      await fs.writeFile(path.join(root, "ada.png"), "png-bytes");
      const manifest = parsed({
        coordinator: { id: "member-one", role: "planner", identity: { avatar: "ada.png" } },
      });
      const [coordinator] = buildSquadPlan(manifest, { manifestDir: root }).actions.flatMap((action) =>
        action.kind === "agent" ? [action] : [],
      );
      expect(coordinator?.avatarFile).toEqual({ sourcePath: path.join(root, "ada.png"), workspacePath: "avatars/avatar.png" });
      expect(coordinator?.identity?.avatar).toBe("avatars/avatar.png");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("template member plan", () => {
  it("plans templates add from the source resolved against the manifest directory, with no workspace of its own", () => {
    const manifest = parsed({
      sandbox: { enabled: true },
      specialists: [
        { id: "member-two", source: "template", template: "./templates/researcher" },
        { id: "member-three", source: "template", template: "@publisher/writer" },
      ],
    });
    const plan = buildSquadPlan(manifest, { manifestDir: "/srv/squads/alpha" });
    const templates = plan.actions.flatMap((action) => (action.kind === "template" ? [action] : []));
    expect(templates.map((action) => [action.agentId, action.source])).toEqual([
      ["member-two", "/srv/squads/alpha/templates/researcher"],
      ["member-three", "@publisher/writer"],
    ]);
    expect(templates.every((action) => !("workspace" in action))).toBe(true);
    expect(formatSquadPlan(plan)).toContain("template   member-two [specialist] <- /srv/squads/alpha/templates/researcher");
    expect(templates[0]?.sharedMountConfig?.binds).toEqual(["/srv/squads/alpha/shared:/squad:rw"]);
  });

  it("refuses a template member with no source, and a source on any other member", () => {
    const missing = parseSquadManifest(manifestInput({ specialists: [{ id: "member-two", source: "template" }] }));
    expect(missing.ok).toBe(false);
    expect(!missing.ok && missing.errors.join("; ")).toMatch(/source "template" needs a template/);
    const stray = parseSquadManifest(manifestInput({ specialists: [{ id: "member-two", template: "/pkg" }] }));
    expect(stray.ok).toBe(false);
    expect(!stray.ok && stray.errors.join("; ")).toMatch(/template is only valid with source "template"/);
  });
});

describe("shared mount patch", () => {
  it("keys the mount config by standing member id", () => {
    const patch = buildMemberConfigPatch(agentsOf(parsed({ sandbox: { enabled: true } })));
    expect(Object.keys(patch.agents.entries)).toEqual(["member-one", "member-two"]);
    expect(patch.agents.entries["member-one"]?.sandbox?.docker.binds).toEqual([
      `${path.resolve("/srv/squads/alpha/shared")}:/squad:rw`,
    ]);
  });

  it("keeps ephemerals out of agents.entries entirely", () => {
    const patch = buildMemberConfigPatch(
      agentsOf(parsed({ ephemerals: [{ id: "scout", purpose: "survey" }] })),
    );
    expect(Object.keys(patch.agents.entries)).not.toContain("scout");
  });

  it("carries image and network overrides when the squad declares them", () => {
    const patch = buildMemberConfigPatch(
      agentsOf(parsed({ sandbox: { enabled: true, image: "squad-image:latest", network: "bridge" } })),
    );
    expect(patch.agents.entries["member-one"]?.sandbox?.docker.image).toBe("squad-image:latest");
    expect(patch.agents.entries["member-one"]?.sandbox?.docker.network).toBe("bridge");
  });

  it("an OpenShell squad carries the backend and drops the Docker image and network", () => {
    const [first] = agentsOf(parsed({ sandbox: { enabled: true, backend: "openshell", image: "squad-image:latest", network: "bridge" } }));
    expect(first?.sharedMountConfig).toEqual({
      binds: [],
      allowedBindSources: [],
      backend: "openshell",
    });
    const patch = buildMemberConfigPatch(agentsOf(parsed({ sandbox: { enabled: true, backend: "openshell" } })));
    expect(patch.agents.entries["member-one"]?.sandbox).toEqual({ mode: "all", scope: "session", workspaceAccess: "rw", backend: "openshell" });
  });

  it("a squad that names no backend carries none", () => {
    const [first] = agentsOf(parsed({ sandbox: { enabled: true } }));
    expect(first?.sharedMountConfig).not.toHaveProperty("backend");
  });

  it("grants every sandboxed member its own squad tools at the sandbox layer, plus lobster for the coordinator", () => {
    // Sandboxed agents get only the core default allowlist; without this grant a member cannot
    // call squad_roster or squad_assign as itself. alsoAllow adds to the defaults, never narrows.
    // member-one is the coordinator (spec slice 5): unset `lobster` defaults to on for it, off for
    // the specialist member-two.
    const patch = buildMemberConfigPatch(agentsOf(parsed({ sandbox: { enabled: true } })));
    expect(patch.agents.entries["member-one"]?.tools).toEqual({
      alsoAllow: [...MEMBER_GRANTED_TOOLS, "lobster", "dashboard"],
      sandbox: { tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS, "lobster", "dashboard", ...MEMORY_HOST_TOOLS, ...SWARM_COLLECTOR_TOOLS] } },
    });
    expect(patch.agents.entries["member-two"]?.tools).toEqual({
      alsoAllow: [...MEMBER_GRANTED_TOOLS],
      sandbox: { tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS, ...MEMORY_HOST_TOOLS, ...SWARM_COLLECTOR_TOOLS] } },
    });
  });

  it("grants every standing member its tools even when the squad is unsandboxed, with no sandbox keys", () => {
    // Unsandboxed members have no sandbox allowlist, but Workboard's worker tools are optional plugin
    // tools that still need an agent-level alsoAllow before a member can finish a dispatched card.
    const patch = buildMemberConfigPatch(agentsOf(parsed({ sandbox: { enabled: false } })));
    expect(Object.keys(patch.agents.entries)).toEqual(["member-one", "member-two"]);
    expect(patch.agents.entries["member-one"]).toEqual({
      subagents: { allowAgents: ["member-two"], delegationMode: "prefer" },
      tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS, "lobster", "dashboard"] },
    });
    expect(patch.agents.entries["member-two"]).toEqual({
      subagents: { allowAgents: [] },
      tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS] },
    });
  });
});

describe("host-source member plan", () => {
  function withHostSpecialist(overrides: Record<string, unknown> = {}) {
    return parsed({ specialists: [{ id: "member-two", source: "host" }], ...overrides });
  }

  it("sorts the coordinator's allowlist, so the previewed patch matches the written one", () => {
    // `plan` walks the roster; `apply` groups created members before attaches. Same members, different order.
    const manifest = parsed({
      specialists: [
        { id: "member-zz", source: "host" },
        { id: "member-aa" },
      ],
    });
    const plan = buildSquadPlan(manifest);
    const inRosterOrder = plan.actions.flatMap((action) =>
      action.kind === "agent" || action.kind === "attach" ? [action] : [],
    );
    const grouped = [...agentsOf(manifest), ...attachesOf(manifest)];
    const leaderOf = (actions: typeof inRosterOrder) =>
      buildMemberConfigPatch(actions).agents.entries["member-one"]?.subagents;
    expect(leaderOf(inRosterOrder)).toEqual({
      allowAgents: ["member-aa", "member-zz"],
      delegationMode: "prefer",
    });
    expect(leaderOf(grouped)).toEqual(leaderOf(inRosterOrder));
  });

  it("gives a host member no allowlist, and still names it as a coordinator's delegation target", () => {
    const manifest = withHostSpecialist();
    const plan = buildSquadPlan(manifest);
    const standing = plan.actions.flatMap((action) =>
      action.kind === "agent" || action.kind === "attach" ? [action] : [],
    );
    const patch = buildMemberConfigPatch(standing);
    // The plugin does not own a host agent's subagent policy, the same boundary its sandbox
    // setting sits behind; the coordinator's own entry is this plugin's, so the target is named there.
    expect(patch.agents.entries["member-two"]?.subagents).toBeUndefined();
    expect(patch.agents.entries["member-one"]?.subagents).toEqual({
      allowAgents: ["member-two"],
      delegationMode: "prefer",
    });
  });

  it("yields exactly one attach action and no package for a host-source member", () => {
    const manifest = withHostSpecialist({ sandbox: { enabled: true } });
    const plan = buildSquadPlan(manifest);
    const attaches = attachesOf(manifest);
    const sharedDir = path.resolve("/srv/squads/alpha/shared");
    expect(attaches).toEqual([
      {
        kind: "attach",
        agentId: "member-two",
        tier: "specialist",
        sharedMountConfig: { binds: [`${sharedDir}:/squad:rw`], allowedBindSources: [sharedDir] },
      },
    ]);
    expect(agentsOf(manifest).map((member) => member.agentId)).toEqual(["member-one"]);
    // No directory or agent was provisioned for the host member; the charter naming it is fine.
    const provisioned = plan.actions.filter(
      (action) => action.kind === "directory" || action.kind === "agent",
    );
    expect(provisioned.some((action) => JSON.stringify(action).includes("member-two"))).toBe(false);
  });

  it("carries role, domain, and sandbox wiring on the attach action like a created member", () => {
    const manifest = withHostSpecialist({
      sandbox: { enabled: true },
      specialists: [{ id: "member-two", source: "host", role: "reviewer", domain: "qa" }],
    });
    const [attach] = attachesOf(manifest);
    expect(attach?.role).toBe("reviewer");
    expect(attach?.domain).toBe("qa");
    expect(attach?.sharedMountConfig?.binds).toEqual([
      `${path.resolve("/srv/squads/alpha/shared")}:/squad:rw`,
    ]);
  });

  it("omits sharedMountConfig on the attach action when the squad disables the sandbox", () => {
    const manifest = withHostSpecialist({ sandbox: { enabled: false } });
    const [attach] = attachesOf(manifest);
    expect(attach?.sharedMountConfig).toBeUndefined();
  });

  it("marks the charter roster line '(host agent)' for a host-source member", () => {
    const manifest = withHostSpecialist();
    const plan = buildSquadPlan(manifest);
    const charter = plan.actions.find(
      (action) => action.kind === "file" && action.target.endsWith("SQUAD.md"),
    );
    if (charter?.kind === "file" && "contents" in charter) {
      expect(charter.contents).toContain("`member-two` (specialist) (host agent)");
    } else {
      throw new Error("expected the charter file action");
    }
  });

  it("prints 'attach <id> — host agent, nothing to write' in the human plan", () => {
    const manifest = withHostSpecialist();
    const lines = formatSquadPlan(buildSquadPlan(manifest));
    expect(lines).toContain("attach     member-two — host agent, nothing to write");
  });
});

describe("host-source member config patch", () => {
  it("gets the tool grant with no sandbox block by default", () => {
    const manifest = parsed({ specialists: [{ id: "member-two", source: "host" }] });
    const patch = buildMemberConfigPatch(attachesOf(manifest));
    expect(patch.agents.entries["member-two"]).toEqual({ tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS] } });
  });

  it("writes the sandbox block only when hostSandboxed says the host already sandboxes it", () => {
    const manifest = parsed({ sandbox: { enabled: true }, specialists: [{ id: "member-two", source: "host" }] });
    const patch = buildMemberConfigPatch(attachesOf(manifest), { hostSandboxed: () => true });
    expect(patch.agents.entries["member-two"]?.sandbox?.docker.binds).toEqual([
      `${path.resolve("/srv/squads/alpha/shared")}:/squad:rw`,
    ]);
  });

  it("never writes a sandbox block when the squad itself is unsandboxed, even if hostSandboxed says yes", () => {
    const manifest = parsed({
      specialists: [{ id: "member-two", source: "host" }],
      sandbox: { enabled: false },
    });
    const patch = buildMemberConfigPatch(attachesOf(manifest), { hostSandboxed: () => true });
    expect(patch.agents.entries["member-two"]?.sandbox).toBeUndefined();
  });
});
