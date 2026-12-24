import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ClawCommandRunner } from "../src/runners/claws-add-runner.js";
import { openLedger } from "../src/ledger/store.js";
import {
  applyMemberConfigPatch,
  patchHasPendingBindAllowlist,
  removeMemberConfigPatch,
  type HostConfigDraft,
  type SquadMemberConfigPatch,
} from "../src/squad/squad-config-patch.js";
import { MEMBER_GRANTED_TOOLS } from "../src/squad/squad-tools.js";
import { cliHarness } from "./helpers/cli-harness.js";

// Agent-level alsoAllow enables the optional Workboard worker tools for the agent at all; the
// sandbox-level one is what the sandbox allowlist (and Workboard's confinement check) reads.
const GRANT = {
  alsoAllow: [...MEMBER_GRANTED_TOOLS],
  sandbox: { tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS] } },
};

function patchFor(ids: string[]): SquadMemberConfigPatch {
  const entries: SquadMemberConfigPatch["agents"]["entries"] = {};
  for (const id of ids) {
    entries[id] = {
      sandbox: {
        docker: { binds: ["/srv/shared:/squad:rw"], allowedBindSources: ["/srv/shared"] },
      },
      tools: structuredClone(GRANT),
    };
  }
  return { agents: { entries } };
}

/** An unsandboxed member: no sandbox block, only the agent-level grant. */
function unsandboxedPatchFor(ids: string[]): SquadMemberConfigPatch {
  const entries: SquadMemberConfigPatch["agents"]["entries"] = {};
  for (const id of ids) {
    entries[id] = { tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS] } };
  }
  return { agents: { entries } };
}

describe("apply member config patch to config", () => {
  it("writes the delegation allowlist, and removes exactly it, leaving an operator's own keys", () => {
    const draft: HostConfigDraft = {
      agents: { entries: { "member-one": { subagents: { requireAgentId: true } } } },
    };
    const patch = unsandboxedPatchFor(["member-one"]);
    patch.agents.entries["member-one"]!.subagents = {
      allowAgents: ["member-two"],
      delegationMode: "prefer",
    };
    applyMemberConfigPatch(draft, patch);
    expect(draft.agents?.entries?.["member-one"]?.subagents).toEqual({
      requireAgentId: true,
      allowAgents: ["member-two"],
      delegationMode: "prefer",
    });
    removeMemberConfigPatch(draft, ["member-one"]);
    expect(draft.agents?.entries?.["member-one"]?.subagents).toEqual({ requireAgentId: true });
  });

  it("drops a stale delegationMode when the member no longer carries one", () => {
    const draft: HostConfigDraft = {};
    const withMode = unsandboxedPatchFor(["member-one"]);
    withMode.agents.entries["member-one"]!.subagents = {
      allowAgents: ["member-two"],
      delegationMode: "prefer",
    };
    applyMemberConfigPatch(draft, withMode);
    const closed = unsandboxedPatchFor(["member-one"]);
    closed.agents.entries["member-one"]!.subagents = { allowAgents: [] };
    applyMemberConfigPatch(draft, closed);
    expect(draft.agents?.entries?.["member-one"]?.subagents).toEqual({ allowAgents: [] });
  });

  it("writes each member's docker binds into an empty draft", () => {
    const draft: HostConfigDraft = {};
    applyMemberConfigPatch(draft, patchFor(["member-one", "member-two"]));
    expect(draft.agents?.entries?.["member-one"]?.sandbox?.docker).toEqual({
      binds: ["/srv/shared:/squad:rw"],
    });
    expect(Object.keys(draft.agents!.entries!)).toEqual(["member-one", "member-two"]);
  });

  it("does not write the bind allowlist unless told the host schema accepts it", () => {
    const patch = patchFor(["member-one"]);
    expect(patchHasPendingBindAllowlist(patch)).toBe(true);
    const draft: HostConfigDraft = {};
    applyMemberConfigPatch(draft, patch);
    expect(draft.agents?.entries?.["member-one"]?.sandbox?.docker).not.toHaveProperty(
      "allowedBindSources",
    );
  });

  it("writes the bind allowlist next to the binds on a host whose schema lists it", () => {
    // openclaw#116175 hosts merge agents.entries.<id>.sandbox.docker.allowedBindSources with the
    // global list, so the shared root becomes a valid bind source without disabling bind checks.
    const draft: HostConfigDraft = {};
    applyMemberConfigPatch(draft, patchFor(["member-one"]), { writeBindAllowlist: true });
    expect(draft.agents?.entries?.["member-one"]?.sandbox?.docker).toEqual({
      binds: ["/srv/shared:/squad:rw"],
      allowedBindSources: ["/srv/shared"],
    });
  });

  it("stays idempotent with the bind allowlist written", () => {
    const draft: HostConfigDraft = {};
    applyMemberConfigPatch(draft, patchFor(["member-one"]), { writeBindAllowlist: true });
    const once = structuredClone(draft);
    applyMemberConfigPatch(draft, patchFor(["member-one"]), { writeBindAllowlist: true });
    expect(draft).toEqual(once);
  });

  it("is idempotent", () => {
    const draft: HostConfigDraft = {};
    applyMemberConfigPatch(draft, patchFor(["member-one"]));
    const once = structuredClone(draft);
    applyMemberConfigPatch(draft, patchFor(["member-one"]));
    expect(draft).toEqual(once);
  });

  it("preserves other config on an agent entry the host created", () => {
    const draft: HostConfigDraft = {
      agents: { entries: { "member-one": { workspace: "/srv/private/member-one" } } },
    };
    applyMemberConfigPatch(draft, patchFor(["member-one"]));
    const entry = draft.agents!.entries!["member-one"]!;
    expect(entry.workspace).toBe("/srv/private/member-one");
    expect(entry.sandbox?.docker?.binds).toEqual(["/srv/shared:/squad:rw"]);
  });

  it("grants each member its squad tools at the sandbox layer, additively", () => {
    // A sandboxed agent only gets the sandbox default allowlist (core tools), so without this a
    // member cannot call squad_roster or squad_assign as itself. alsoAllow keeps the defaults.
    const draft: HostConfigDraft = {};
    applyMemberConfigPatch(draft, patchFor(["member-one"]));
    expect(draft.agents?.entries?.["member-one"]?.tools).toEqual(GRANT);
  });

  it("keeps an operator's own sandbox tool policy next to the grant", () => {
    const draft: HostConfigDraft = {
      agents: { entries: { "member-one": { tools: { sandbox: { tools: { deny: ["browser"] } } } } } },
    };
    applyMemberConfigPatch(draft, patchFor(["member-one"]));
    expect(draft.agents?.entries?.["member-one"]?.tools).toEqual({
      alsoAllow: [...MEMBER_GRANTED_TOOLS],
      sandbox: { tools: { deny: ["browser"], alsoAllow: [...MEMBER_GRANTED_TOOLS] } },
    });
  });

  it("grants an unsandboxed member the agent-level tools and writes no sandbox keys", () => {
    // Workboard's worker tools are optional plugin tools: without an agent-level alsoAllow an
    // unsandboxed member never sees workboard_complete, so a dispatched card can never be finished.
    const draft: HostConfigDraft = { agents: { entries: { "member-one": { workspace: "/srv/w" } } } };
    applyMemberConfigPatch(draft, unsandboxedPatchFor(["member-one"]));
    expect(draft.agents?.entries?.["member-one"]).toEqual({
      workspace: "/srv/w",
      tools: { alsoAllow: [...MEMBER_GRANTED_TOOLS] },
    });
  });

  it("keeps an operator's own agent-level tools.allow next to the grant", () => {
    const draft: HostConfigDraft = {
      agents: { entries: { "member-one": { tools: { allow: ["*"] } } } },
    };
    applyMemberConfigPatch(draft, unsandboxedPatchFor(["member-one"]));
    expect(draft.agents?.entries?.["member-one"]?.tools).toEqual({
      allow: ["*"],
      alsoAllow: [...MEMBER_GRANTED_TOOLS],
    });
  });
});

describe("up's writeback", () => {
  // Task 8: the tab and squad_* tools now read the manifest from the registry (squadsDir), never
  // from plugins.entries.clawsquads.config.manifestPath — `up` must leave that key alone.
  it("writes the per-member tool grant but never plugins.entries.clawsquads.config.manifestPath", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-writeback-")));
    const manifestPath = path.join(root, "squad.json");
    await fs.writeFile(
      manifestPath,
      JSON.stringify({
        schemaVersion: 1,
        id: "squad-alpha",
        sharedDir: path.join(root, "shared"),
        privateRoot: path.join(root, "private"),
        coordinator: { id: "member-one", role: "planner" },
        specialists: [],
      }),
    );
    // An orphan-adopt scenario: the workspace is already on disk, the roster only picks the member
    // up on the second read, so `up` finishes clean and its writeback always runs.
    await fs.mkdir(path.join(root, "private", "member-one"), { recursive: true });
    let agentsListCalls = 0;
    const run: ClawCommandRunner = async (args) => {
      if (args[0] === "agents" && args[1] === "list") {
        agentsListCalls += 1;
        return { code: 0, stdout: agentsListCalls === 1 ? "[]" : '[{"id":"member-one"}]', stderr: "" };
      }
      if (args[0] === "agents" && (args[1] === "add" || args[1] === "set-identity")) {
        return { code: 0, stdout: "{}", stderr: "" };
      }
      if (args[0] === "config" && args[1] === "get") {
        return { code: 0, stdout: '{"id":"x"}', stderr: "" };
      }
      // Ledger-sampler calls after a complete install: best-effort, never checked here.
      return { code: 1, stdout: "", stderr: `unhandled ${args.join(" ")}` };
    };
    const draft: HostConfigDraft = {};
    const ledger = openLedger(path.join(root, "ledger.sqlite"));
    const cli = cliHarness(
      {
        writeJson: () => {},
        runClawCommand: run,
        ledger,
        mutateConfig: async (params) => {
          await params.mutate(draft as never, {} as never);
          return { changed: true, persistedSourceConfig: draft } as never;
        },
      },
      { squadsDir: path.join(root, "squads") },
      draft,
    );
    await cli.run("clawsquads up", { manifest: manifestPath, json: true });
    ledger.close();
    await fs.rm(root, { recursive: true, force: true });

    // member-one is the coordinator: gets `lobster` (default on) and `dashboard`.
    expect(draft.agents?.entries?.["member-one"]?.tools?.alsoAllow).toEqual([...MEMBER_GRANTED_TOOLS, "lobster", "dashboard"]);
    expect(draft.plugins?.entries?.clawsquads?.config?.manifestPath).toBeUndefined();
    expect(draft.plugins).toBeUndefined();
  });
});

describe("remove member config patch from config", () => {
  it("strips the binds but leaves the roster entry, which the host owns", () => {
    const draft: HostConfigDraft = {};
    applyMemberConfigPatch(draft, patchFor(["member-one", "member-two"]));
    removeMemberConfigPatch(draft, ["member-one", "member-two"], "/srv/shared");
    expect(draft.agents?.entries).toEqual({ "member-one": {}, "member-two": {} });
  });

  it("keeps other config on an entry, dropping only the binds", () => {
    const draft: HostConfigDraft = {
      agents: { entries: { "member-one": { workspace: "/srv/x" } } },
    };
    applyMemberConfigPatch(draft, patchFor(["member-one", "member-two"]));
    removeMemberConfigPatch(draft, ["member-one", "member-two"], "/srv/shared");
    expect(draft.agents!.entries!["member-one"]).toEqual({ workspace: "/srv/x" });
    expect(draft.agents!.entries!["member-two"]).toEqual({});
  });

  it("is a no-op when the config has no agents", () => {
    const draft: HostConfigDraft = {};
    removeMemberConfigPatch(draft, ["member-one"], "/srv/shared");
    expect(draft).toEqual({});
  });

  it("removes the squad-tool grant but keeps an operator's own sandbox tool policy", () => {
    const draft: HostConfigDraft = {
      agents: { entries: { "member-one": { tools: { sandbox: { tools: { deny: ["browser"] } } } } } },
    };
    applyMemberConfigPatch(draft, patchFor(["member-one"]));
    removeMemberConfigPatch(draft, ["member-one"], "/srv/shared");
    expect(draft.agents!.entries!["member-one"]).toEqual({
      tools: { sandbox: { tools: { deny: ["browser"] } } },
    });
  });

  it("removes the agent-level grant but keeps an operator's own tools.allow", () => {
    const draft: HostConfigDraft = {
      agents: { entries: { "member-one": { tools: { allow: ["*"] } } } },
    };
    applyMemberConfigPatch(draft, unsandboxedPatchFor(["member-one"]));
    removeMemberConfigPatch(draft, ["member-one"], "/srv/shared");
    expect(draft.agents!.entries!["member-one"]).toEqual({ tools: { allow: ["*"] } });
  });

  it("round-trips an unsandboxed member: apply then remove leaves the entry empty", () => {
    const draft: HostConfigDraft = {};
    applyMemberConfigPatch(draft, unsandboxedPatchFor(["member-one"]));
    removeMemberConfigPatch(draft, ["member-one"], "/srv/shared");
    expect(draft.agents?.entries).toEqual({ "member-one": {} });
  });

  it("round-trips: apply then remove leaves the entry stripped of binds", () => {
    const draft: HostConfigDraft = {};
    applyMemberConfigPatch(draft, patchFor(["member-one"]));
    removeMemberConfigPatch(draft, ["member-one"], "/srv/shared");
    expect(draft.agents?.entries).toEqual({ "member-one": {} });
  });

  it("removes the bind allowlist it wrote, and leaves an operator's other docker keys", () => {
    const draft: HostConfigDraft = {
      agents: { entries: { "member-one": { sandbox: { docker: { cpus: 2 } } } } },
    };
    applyMemberConfigPatch(draft, patchFor(["member-one"]), { writeBindAllowlist: true });
    removeMemberConfigPatch(draft, ["member-one"], "/srv/shared");
    expect(draft.agents?.entries?.["member-one"]).toEqual({ sandbox: { docker: { cpus: 2 } } });
  });
});
