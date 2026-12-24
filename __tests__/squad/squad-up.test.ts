import { describe, expect, it, vi } from "vitest";

import { runUp, type AddAgentInput, type RunUpDeps } from "../../src/squad/lifecycle/squad-up.js";
import type { SquadAgentState, SquadMemberStatus, SquadStatus } from "../../src/squad/health/squad-status.js";

function member(
  id: string,
  workspaceState: "present" | "missing",
  agentState: SquadAgentState = "registered",
): SquadMemberStatus {
  return {
    id,
    tier: "specialist",
    source: "agent",
    workspace: `/ws/${id}`,
    workspaceState,
    agentState,
  };
}

function hostMember(id: string, agentState: SquadAgentState): SquadMemberStatus {
  return {
    id,
    tier: "specialist",
    source: "host",
    workspace: `/ws/${id}`,
    workspaceState: "present",
    agentState,
  };
}

function status(members: SquadMemberStatus[]): SquadStatus {
  return {
    squadId: "squad-alpha",
    sharedDir: "/shared",
    sharedState: "present",
    sharedMount: "/mnt/shared",
    members,
    ephemerals: [],
    installed: members.every((m) => m.workspaceState === "present" && m.agentState !== "missing"),
    orphaned: members
      .filter((m) => m.workspaceState === "present" && m.agentState === "missing")
      .map((m) => m.id),
  };
}

/** Every member reported present and registered, as the disk and host look after a successful install. */
function allPresent(before: SquadStatus): SquadStatus {
  return {
    ...before,
    members: before.members.map((m) => ({
      ...m,
      workspaceState: "present" as const,
      agentState: "registered" as const,
    })),
    installed: true,
    orphaned: [],
  };
}

/**
 * readStatus is read once to decide what to install and once more afterwards to verify. The fixture
 * serves `status` first, then `after` (defaulting to everything present, i.e. a truthful install).
 */
function deps(over: Partial<RunUpDeps> & { status: SquadStatus; after?: SquadStatus }): RunUpDeps {
  const reads = [over.status, over.after ?? allPresent(over.status)];
  let call = 0;
  return {
    ensureFiles: over.ensureFiles ?? vi.fn(async () => {}),
    readStatus: over.readStatus ?? (async () => reads[Math.min(call++, reads.length - 1)]!),
    addAgent: over.addAgent ?? (async () => ({ ok: true })),
    addTemplate: over.addTemplate ?? (async () => ({ ok: true })),
    ...(over.writeback ? { writeback: over.writeback } : {}),
    ...(over.verifyWritten ? { verifyWritten: over.verifyWritten } : {}),
    ...(over.writePipelines ? { writePipelines: over.writePipelines } : {}),
    ...(over.writeMemberSkills ? { writeMemberSkills: over.writeMemberSkills } : {}),
  };
}

describe("runUp", () => {
  it("writes the squad files before installing, in that order", async () => {
    const calls: string[] = [];
    const ensureFiles = vi.fn(async () => {
      calls.push("files");
    });
    const addAgent = vi.fn(async () => {
      calls.push("add");
      return { ok: true } as const;
    });
    await runUp(deps({ status: status([member("m1", "missing")]), ensureFiles, addAgent }));
    expect(calls).toEqual(["files", "add"]);
  });

  it("installs every member whose workspace is missing", async () => {
    const added: string[] = [];
    const addAgent = vi.fn(async (m: { id: string }) => {
      added.push(m.id);
      return { ok: true } as const;
    });
    const result = await runUp(
      deps({ status: status([member("m1", "missing"), member("m2", "missing")]), addAgent }),
    );
    expect(added).toEqual(["m1", "m2"]);
    expect(result.installed).toEqual(["m1", "m2"]);
    expect(result.skipped).toEqual([]);
    expect(result.installedComplete).toBe(true);
    expect(result.missing).toEqual([]);
  });

  it("skips a member that is already installed, so a re-run is idempotent", async () => {
    const addAgent = vi.fn(async () => ({ ok: true }) as const);
    const result = await runUp(
      deps({ status: status([member("m1", "present"), member("m2", "missing")]), addAgent }),
    );
    expect(addAgent).toHaveBeenCalledTimes(1);
    expect(result.skipped).toEqual(["m1"]);
    expect(result.installed).toEqual(["m2"]);
    expect(result.installedComplete).toBe(true);
  });

  it("stops at the first failing member and reports who was installed", async () => {
    const addAgent = vi.fn(async (m: { id: string }) =>
      m.id === "m2" ? ({ ok: false, errors: ["boom"] } as const) : ({ ok: true } as const),
    );
    const writeback = vi.fn(async () => ["m1"]);
    const result = await runUp(
      deps({
        status: status([member("m1", "missing"), member("m2", "missing"), member("m3", "missing")]),
        addAgent,
        writeback,
      }),
    );
    expect(result.installed).toEqual(["m1"]);
    expect(result.failed).toEqual({ id: "m2", error: "boom" });
    expect(result.installedComplete).toBe(false);
    // m3 is never attempted, and a partial squad is never written back.
    expect(addAgent).toHaveBeenCalledTimes(2);
    expect(writeback).not.toHaveBeenCalled();
  });

  it("verifies on disk after installing: an agents add that returns 0 but leaves no workspace is not 'up'", async () => {
    const before = status([member("m1", "missing")]);
    const readStatus = vi.fn<() => Promise<SquadStatus>>()
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(before); // still missing after the install claimed success
    const result = await runUp(deps({ status: before, readStatus }));
    expect(readStatus).toHaveBeenCalledTimes(2);
    expect(result.installed).toEqual(["m1"]);
    expect(result.installedComplete).toBe(false);
    expect(result.missing).toEqual(["m1"]);
  });

  it("writes the config back only after every member installs cleanly", async () => {
    const writeback = vi.fn(async () => ["m1"]);
    const result = await runUp(
      deps({ status: status([member("m1", "missing")]), writeback }),
    );
    expect(writeback).toHaveBeenCalledOnce();
    expect(result.written).toEqual(["m1"]);
  });

  it("re-adds an orphaned member with adoptExistingWorkspace, reported only in adopted", async () => {
    const addAgent = vi.fn(async () => ({ ok: true }) as const);
    const st = status([member("m1", "present", "missing")]);
    const result = await runUp(deps({ status: st, addAgent }));
    expect(addAgent).toHaveBeenCalledWith({
      id: "m1",
      workspace: "/ws/m1",
      adoptExistingWorkspace: true,
    });
    expect(result.adopted).toEqual(["m1"]);
    expect(result.installed).toEqual([]);
    expect(result.skipped).toEqual([]);
  });

  it("skips a member the host roster already registers, workspace and all", async () => {
    const addAgent = vi.fn(async () => ({ ok: true }) as const);
    const st = status([member("m1", "present", "registered")]);
    const result = await runUp(deps({ status: st, addAgent }));
    expect(addAgent).not.toHaveBeenCalled();
    expect(result.skipped).toEqual(["m1"]);
    expect(result.adopted).toEqual([]);
  });

  it("installs a fresh member with no adoptExistingWorkspace key at all", async () => {
    let seenKeys: string[] = [];
    const addAgent = vi.fn(async (input: AddAgentInput) => {
      seenKeys = Object.keys(input);
      return { ok: true } as const;
    });
    const st = status([member("m1", "missing")]);
    await runUp(deps({ status: st, addAgent }));
    expect(seenKeys).not.toContain("adoptExistingWorkspace");
  });

  it("stops the run when an orphan re-add fails, naming the member", async () => {
    const addAgent = vi.fn(async () => ({ ok: false, errors: ["boom"] }) as const);
    const st = status([member("m1", "present", "missing"), member("m2", "missing")]);
    const result = await runUp(deps({ status: st, addAgent }));
    expect(result.failed).toEqual({ id: "m1", error: "boom" });
    expect(addAgent).toHaveBeenCalledTimes(1);
    expect(result.adopted).toEqual([]);
  });

  it("reports unwritten ids from verifyWritten, and installedComplete is false", async () => {
    const writeback = vi.fn(async () => ["m1"]);
    const verifyWritten = vi.fn(async () => ["m1"]);
    const st = status([member("m1", "missing")]);
    const result = await runUp(deps({ status: st, writeback, verifyWritten }));
    expect(verifyWritten).toHaveBeenCalledWith(["m1"]);
    expect(result.unwritten).toEqual(["m1"]);
    expect(result.installedComplete).toBe(false);
  });

  it("does not call verifyWritten when writeback did not run", async () => {
    const verifyWritten = vi.fn(async () => []);
    const st = status([member("m1", "missing")]);
    const result = await runUp(deps({ status: st, verifyWritten }));
    expect(verifyWritten).not.toHaveBeenCalled();
    expect(result.unwritten).toEqual([]);
  });

  it("keeps installedComplete false, and lists orphaned, when the post-run status is still orphaned", async () => {
    const before = status([member("m1", "missing")]);
    const after = status([member("m1", "present", "missing")]);
    const result = await runUp(deps({ status: before, after }));
    expect(result.orphaned).toEqual(["m1"]);
    expect(result.installedComplete).toBe(false);
  });

  it("carries the roster error through when the host roster could not be read", async () => {
    // Every member unknown: the orphan check was skipped, and the result must say so instead of
    // reading as a verified install.
    const before = { ...status([member("m1", "present", "unknown")]), rosterError: "agents list: boom" };
    const result = await runUp(deps({ status: before, after: before }));
    expect(result.skipped).toEqual(["m1"]);
    expect(result.rosterError).toBe("agents list: boom");
    expect(result.installedComplete).toBe(true);
  });

  it("attaches a host-source member the roster already registers, never calling addAgent for it", async () => {
    const addAgent = vi.fn(async () => ({ ok: true }) as const);
    const st = status([hostMember("m1", "registered")]);
    const result = await runUp(deps({ status: st, addAgent }));
    expect(addAgent).not.toHaveBeenCalled();
    expect(result.attached).toEqual(["m1"]);
    expect(result.installed).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.adopted).toEqual([]);
  });

  it("fails a host-source member the roster does not have, naming it and never calling addAgent", async () => {
    const addAgent = vi.fn(async () => ({ ok: true }) as const);
    const st = status([hostMember("m1", "missing")]);
    const result = await runUp(deps({ status: st, addAgent }));
    expect(addAgent).not.toHaveBeenCalled();
    expect(result.failed).toEqual({
      id: "m1",
      error: 'host agent "m1" is not in the roster (agents list)',
    });
    expect(result.attached).toEqual([]);
  });

  it("fails a host-source member with the roster error when the roster could not be read", async () => {
    const addAgent = vi.fn(async () => ({ ok: true }) as const);
    const st = { ...status([hostMember("m1", "unknown")]), rosterError: "agents list: boom" };
    const result = await runUp(deps({ status: st, addAgent }));
    expect(addAgent).not.toHaveBeenCalled();
    expect(result.failed).toEqual({ id: "m1", error: "agents list: boom" });
  });

  it("stops at a failing host member without attempting members after it", async () => {
    const addAgent = vi.fn(async () => ({ ok: true }) as const);
    const st = status([hostMember("m1", "missing"), member("m2", "missing")]);
    const result = await runUp(deps({ status: st, addAgent }));
    expect(addAgent).not.toHaveBeenCalled();
    expect(result.failed?.id).toBe("m1");
    expect(result.installed).toEqual([]);
  });

  it("attaches host members alongside installing agent members in one run", async () => {
    const addAgent = vi.fn(async () => ({ ok: true }) as const);
    const st = status([hostMember("m1", "registered"), member("m2", "missing")]);
    const result = await runUp(deps({ status: st, addAgent }));
    expect(result.attached).toEqual(["m1"]);
    expect(result.installed).toEqual(["m2"]);
  });
});

describe("runUp: template members", () => {
  function templateMember(id: string, agentState: SquadAgentState): SquadMemberStatus {
    return {
      id,
      tier: "specialist",
      source: "template",
      templateSource: `/squad/templates/${id}`,
      workspace: agentState === "registered" ? `/host/workspace-${id}` : "",
      workspaceState: agentState === "registered" ? "present" : "missing",
      agentState,
    };
  }

  it("adds an unregistered template member from its source, never through agents add", async () => {
    const addAgent = vi.fn(async () => ({ ok: true }) as const);
    const addTemplate = vi.fn(async () => ({ ok: true }) as const);
    const result = await runUp(deps({ status: status([templateMember("m1", "missing")]), addAgent, addTemplate }));
    expect(addTemplate).toHaveBeenCalledWith({ id: "m1", source: "/squad/templates/m1" });
    expect(addAgent).not.toHaveBeenCalled();
    expect(result.installed).toEqual(["m1"]);
  });

  it("skips a template member the roster already registers: Add is one-way", async () => {
    const addTemplate = vi.fn(async () => ({ ok: true }) as const);
    const result = await runUp(deps({ status: status([templateMember("m1", "registered")]), addTemplate }));
    expect(addTemplate).not.toHaveBeenCalled();
    expect(result.skipped).toEqual(["m1"]);
  });

  it("stops at a refused Add with the host's reason", async () => {
    const addTemplate = vi.fn(async () => ({ ok: false, errors: ["plugin capabilities need consent"] }) as const);
    const result = await runUp(
      deps({ status: status([templateMember("m1", "missing"), member("m2", "missing")]), addTemplate }),
    );
    expect(result.failed).toEqual({ id: "m1", error: "plugin capabilities need consent" });
    expect(result.installed).toEqual([]);
  });
});

describe("runUp: writePipelines (spec slice 5)", () => {
  it("calls writePipelines and reports the workflow ids it wrote", async () => {
    const writePipelines = vi.fn(async () => ({ written: ["wf1", "wf2"], skipped: [] }));
    const result = await runUp(deps({ status: status([member("m1", "present")]), writePipelines }));
    expect(writePipelines).toHaveBeenCalledTimes(1);
    expect(result.pipelinesWritten).toEqual(["wf1", "wf2"]);
  });

  it("never calls writePipelines when a member install failed", async () => {
    const writePipelines = vi.fn(async () => ({ written: ["wf1"], skipped: [] }));
    const addAgent = vi.fn(async () => ({ ok: false, errors: ["boom"] }) as const);
    const result = await runUp(deps({ status: status([member("m1", "missing")]), addAgent, writePipelines }));
    expect(result.failed).toBeDefined();
    expect(writePipelines).not.toHaveBeenCalled();
    expect(result.pipelinesWritten).toEqual([]);
  });

  it("defaults pipelinesWritten to empty when writePipelines is not given", async () => {
    const result = await runUp(deps({ status: status([member("m1", "present")]) }));
    expect(result.pipelinesWritten).toEqual([]);
  });

  it("writes member skills after install and reports what was written and skipped", async () => {
    const calls: string[] = [];
    const addAgent = vi.fn(async () => {
      calls.push("add");
      return { ok: true } as const;
    });
    const writeMemberSkills = vi.fn(async () => {
      calls.push("skills");
      return { written: ["m1"], skipped: [{ id: "h1", reason: "foreign SKILL.md" }] };
    });
    const result = await runUp(
      deps({ status: status([member("m1", "missing")]), addAgent, writeMemberSkills }),
    );
    expect(calls).toEqual(["add", "skills"]);
    expect(result.skillsWritten).toEqual(["m1"]);
    expect(result.skillsSkipped).toEqual([{ id: "h1", reason: "foreign SKILL.md" }]);
  });

  it("writes no member skills when an install failed", async () => {
    const writeMemberSkills = vi.fn(async () => ({ written: [], skipped: [] }));
    const result = await runUp(
      deps({
        status: status([member("m1", "missing")]),
        addAgent: async () => ({ ok: false, errors: ["boom"] }),
        writeMemberSkills,
      }),
    );
    expect(writeMemberSkills).not.toHaveBeenCalled();
    expect(result.skillsWritten).toEqual([]);
  });
});
