import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { inspectSquadOpenShellStatus } from "../../src/host/openshell/openshell-policy.js";
import { backingAgentId } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import { workboardPort } from "../../src/host/host-port.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../../src/runners/gateway-rpc.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { MEMBER_GRANTED_TOOLS } from "../../src/squad/squad-tools.js";
import {
  doctorFactsFromConfig,
  buildSyncContext,
  probeOpenShellPolicy,
  probeProjectDirs,
  runSquadDoctor,
  syncDoctorFields,
} from "../../src/squad/health/squad-doctor.js";
import { good, codes } from "../helpers/squad-doctor-fixtures.js";

describe("buildSyncContext: board facts (F3/F9c)", () => {
  /** `run` stub for the two calls `fetchBoardFacts` makes: `workboard list --board <id> --json`
   * (cards) and `gateway call workboard.boards.list --json` (board identity). */
  function boardRun(boards: unknown[], cards: unknown[] = []): ClawCommandRunner {
    return async (args) => {
      if (args[0] === "workboard" && args[1] === "list") return { code: 0, stdout: JSON.stringify({ cards }), stderr: "" };
      if (args[0] === "gateway" && args[1] === "call" && args[2] === "workboard.boards.list") {
        return { code: 0, stdout: JSON.stringify({ boards }), stderr: "" };
      }
      return { code: 1, stdout: "", stderr: `unexpected ${args.join(" ")}` };
    };
  }

  it("exists: false when the squad's id is absent from workboard.boards.list entirely — never created", async () => {
    const ctx = await buildSyncContext(boardRun([]), good());
    expect(ctx.board).toEqual({ exists: false, cardAssignees: [] });
  });

  it("F3: exists: true with no `name` key at all — the live shape a board gets from a card alone, before any upsert lands — is not read as absent", async () => {
    // Matches `openclaw gateway call workboard.boards.list --json` on a real gateway: an entry with
    // `id` and no `name` field, plus one live card. Run 2026-09-16 against a real delivery-team
    // board: exactly this shape.
    const ctx = await buildSyncContext(
      boardRun([{ id: "squad-alpha" }], [{ id: "c1", agentId: "vale", status: "ready" }]),
      good(),
    );
    expect(ctx.board).toEqual({ exists: true, cardAssignees: ["vale"] });
    expect(ctx.board).not.toHaveProperty("name");
  });

  it("reads the board through the supplied Workboard port and starts no CLI process", async () => {
    const started: string[][] = [];
    const run: ClawCommandRunner = async (args) => {
      started.push(args);
      return { code: 1, stdout: "", stderr: "no CLI in this test" };
    };
    const callGateway = (async (method: string) =>
      method === "workboard.boards.list"
        ? { boards: [{ id: "squad-alpha", name: "Alpha Squad" }] }
        : { cards: [{ id: "c1", agentId: "vale", status: "ready" }] }) as GatewayRpcCaller;
    const ctx = await buildSyncContext(run, good(), { workboard: workboardPort(run, callGateway) });
    expect(ctx.board).toEqual({ exists: true, name: "Alpha Squad", cardAssignees: ["vale"] });
    expect(started).toEqual([]);
  });

  it("still reports the board's real name when one was upserted", async () => {
    const ctx = await buildSyncContext(boardRun([{ id: "squad-alpha", name: "Alpha Squad" }]), good());
    expect(ctx.board).toEqual({ exists: true, name: "Alpha Squad", cardAssignees: [] });
  });

  it("F9c: an archived card's assignee is dropped from cardAssignees — a long-closed card must not keep warning about a departed member forever", async () => {
    const ctx = await buildSyncContext(
      boardRun(
        [{ id: "squad-alpha", name: "Alpha Squad" }],
        [
          { id: "c1", agentId: "vale", status: "ready" },
          { id: "c2", agentId: "ghost", status: "blocked", metadata: { archivedAt: 1784397597094 } },
        ],
      ),
      good(),
    );
    expect(ctx.board).toEqual({ exists: true, name: "Alpha Squad", cardAssignees: ["vale"] });
  });
});

describe("hooks-consent-missing (spec slice 5's Step 5b)", () => {
  it("is skipped when no hostPluginHooks context is given", () => {
    expect(codes(good())).not.toContain("hooks-consent-missing");
  });

  it("warns when allowConversationAccess is false", () => {
    expect(codes(good(), { hostPluginHooks: { allowConversationAccess: false } })).toContain("hooks-consent-missing");
  });

  it("warns when allowConversationAccess is absent from an otherwise-present hostPluginHooks", () => {
    expect(codes(good(), { hostPluginHooks: {} })).toContain("hooks-consent-missing");
  });

  it("is silent when allowConversationAccess is true", () => {
    expect(codes(good(), { hostPluginHooks: { allowConversationAccess: true } })).not.toContain("hooks-consent-missing");
  });

  it("names the exact fix command", () => {
    const finding = runSquadDoctor(good(), { hostPluginHooks: { allowConversationAccess: false } }).findings.find(
      (f) => f.code === "hooks-consent-missing",
    );
    expect(finding?.fix).toBe("openclaw config set plugins.entries.clawsquads.hooks.allowConversationAccess true");
  });
});

describe("prompt-brief-blocked", () => {
  it("warns, with the command that fixes it, when the host blocks this plugin's prompt additions", () => {
    const finding = runSquadDoctor(good(), { hostPluginHooks: { allowConversationAccess: true, allowPromptModification: false } }).findings.find(
      (f) => f.code === "prompt-brief-blocked",
    );
    expect(finding).toMatchObject({ severity: "warn", message: expect.stringContaining("a new session does not know its squad") });
    expect(finding?.fix).toBe("openclaw config set plugins.entries.clawsquads.hooks.allowPromptModification true");
  });

  it("is silent when the flag is unset or true, which the host treats as allowed, and when the host config was not read", () => {
    expect(codes(good(), { hostPluginHooks: { allowConversationAccess: true } })).not.toContain("prompt-brief-blocked");
    expect(codes(good(), { hostPluginHooks: { allowConversationAccess: true, allowPromptModification: true } })).not.toContain("prompt-brief-blocked");
    expect(codes(good())).not.toContain("prompt-brief-blocked");
  });

  it("reads the flag from the host config the gateway supplies", () => {
    const facts = doctorFactsFromConfig({ plugins: { entries: { clawsquads: { hooks: { allowConversationAccess: true, allowPromptModification: false, timeoutMs: 5 } } } } });
    expect(facts.hostPluginHooks).toEqual({ allowConversationAccess: true, allowPromptModification: false });
  });
});

describe("syncDoctorFields", () => {
  it("drops memoryTree when the directory does not exist yet — a brand-new squad reads as nothing to sync, not a warning", () => {
    expect(syncDoctorFields({ memoryTree: { dirExists: false, memberIdsOnDisk: [] } })).toEqual({});
  });

  it("forwards memoryTree once the directory exists, orphan scope included", () => {
    const tree = { memoryTree: { dirExists: true, memberIdsOnDisk: ["ghost"] } };
    expect(syncDoctorFields(tree)).toEqual(tree);
  });

  it("F5: drops board when it does not exist yet — the same 'nothing to sync' treatment as the memory tree", () => {
    expect(syncDoctorFields({ board: { exists: false, cardAssignees: [] } })).toEqual({});
  });

  it("forwards board once it exists, even with no name yet", () => {
    const board = { board: { exists: true, cardAssignees: ["vale"] } };
    expect(syncDoctorFields(board)).toEqual(board);
  });

  it("never forwards hostErrors — a failed sync fetch must not be mistaken for the roster/model rules being skipped", () => {
    expect(
      syncDoctorFields({
        board: { exists: true, name: "Alpha Squad", cardAssignees: [] },
        memoryTree: { dirExists: true, memberIdsOnDisk: [] },
        hostErrors: ["memory tree: boom"],
      }),
    ).toEqual({ board: { exists: true, name: "Alpha Squad", cardAssignees: [] }, memoryTree: { dirExists: true, memberIdsOnDisk: [] } });
  });
});

describe("OpenShell and sandbox worker-tool rules", () => {
  const grant = [...MEMBER_GRANTED_TOOLS];
  const openshellHost = (extra: Record<string, unknown> = {}) => ({
    plugins: { entries: { openshell: { enabled: true } } },
    tools: { sandbox: { tools: { alsoAllow: grant } } },
    agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } }, list: [] },
    ...extra,
  });
  const findings = (m: SquadManifest, hostConfig: unknown, code: string, extra: Parameters<typeof runSquadDoctor>[1] = {}) =>
    runSquadDoctor(m, { hostConfig, ...extra }).findings.filter((f) => f.code === code);
  const withHostMembers = () =>
    good({ coordinator: { id: "atlas", source: "host" }, specialists: [{ id: "vale", source: "host", domain: "delivery" }, { id: "rue", source: "host", domain: "review" }], ephemerals: [] });

  it("openshell-shared-scope: rejects a shared OpenShell attachment and respects per-agent scope and backend", () => {
    const config = openshellHost({
      agents: {
        defaults: { sandbox: { mode: "all", backend: "openshell", scope: "shared" } },
        entries: {
          atlas: {},
          vale: { sandbox: { scope: "agent" } },
          rue: { sandbox: { backend: "docker" } },
        },
      },
    });
    expect(findings(withHostMembers(), config, "openshell-shared-scope")).toEqual([
      expect.objectContaining({ severity: "error", path: "members.atlas" }),
    ]);
    expect(findings(good(), config, "openshell-shared-scope")).toEqual([]);
    expect(findings(withHostMembers(), openshellHost(), "openshell-shared-scope")).toEqual([]);
  });

  it("openshell-binds: an error when an OpenShell member resolves to Docker binds", () => {
    const m = good({ sandbox: { enabled: true, backend: "openshell" } });
    const cfg = openshellHost({ agents: { defaults: { sandbox: { mode: "all", docker: { binds: ["/a:/a", "/b:/b"] } } }, list: [] } });
    const found = findings(m, cfg, "openshell-binds");
    expect(found.map((f) => f.path)).toEqual(["members.atlas", "members.vale", "members.rue"]);
    expect(found[0]).toMatchObject({
      severity: "error",
      message: "atlas is set to run in OpenShell, and this gateway's sandbox settings give it 2 Docker binds. OpenShell refuses to start a sandbox that has binds.",
      fix: "remove the binds from agents.defaults.sandbox.docker.binds and the member's own sandbox, or set sandbox.backend to docker",
    });
  });

  it("openshell-binds: a host member follows the gateway's backend, and no binds or another backend is clean", () => {
    const hostBinds = { agents: { defaults: { sandbox: { mode: "all", backend: "openshell", docker: { binds: ["/a:/a"] } } }, list: [] } };
    const found = findings(withHostMembers(), openshellHost(hostBinds), "openshell-binds");
    expect(found).toHaveLength(3);
    expect(found[0]!.message).toContain("1 Docker bind.");
    expect(findings(withHostMembers(), openshellHost(), "openshell-binds")).toEqual([]);
    expect(findings(good({ sandbox: { enabled: true, backend: "docker" } }), openshellHost(hostBinds), "openshell-binds")).toEqual([]);
    expect(findings(good({ sandbox: { enabled: true, backend: "openshell" } }), undefined, "openshell-binds")).toEqual([]);
  });

  it("openshell-policy-not-baseline: a warning when new sandboxes start on a policy other than the no-network baseline", () => {
    const m = good({ sandbox: { enabled: true, backend: "openshell" } });
    const baseline = "/state/clawsquads/openshell/baseline.yaml";
    const extra = { openshellBaselinePath: baseline };
    const host = (policy?: string) =>
      openshellHost({ plugins: { entries: { openshell: { enabled: true, ...(policy ? { config: { policy } } : {}) } } } });
    const found = findings(m, host("/etc/openshell/host.yaml"), "openshell-policy-not-baseline", extra);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      severity: "warn",
      path: "sandbox.backend",
      message: "New OpenShell sandboxes use the custom creation policy at /etc/openshell/host.yaml. It must deny network access until the member policy is applied.",
      fix: "set plugins.entries.openshell.config.policy to /state/clawsquads/openshell/baseline.yaml",
    });
    expect(findings(m, host(baseline), "openshell-policy-not-baseline", extra)).toEqual([]);
    expect(findings(m, host(), "openshell-policy-not-baseline", extra)).toEqual([]);
    expect(findings(good(), host("/etc/openshell/host.yaml"), "openshell-policy-not-baseline", extra)).toHaveLength(1);
    expect(findings(good({ sandbox: { enabled: true, backend: "docker" } }), host("/etc/openshell/host.yaml"), "openshell-policy-not-baseline", extra)).toEqual([]);
  });

  it("openshell-policy-unapplied: a warning for each session of a squad member whose policy was not applied", () => {
    const failure = (agentId: string) => ({ agentId, sessionKey: `agent:${agentId}:card-1`, error: "gateway refused", at: 1 });
    const found = findings(good(), openshellHost(), "openshell-policy-unapplied", {
      openshellUnapplied: [failure("vale"), failure("stranger"), failure(backingAgentId("squad-alpha", "scout"))],
    });
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({
      severity: "warn",
      path: "sandbox.backend",
      message: "vale's OpenShell policy is not applied to agent:vale:card-1: gateway refused. Its sandboxed commands are blocked.",
      fix: "openclaw clawsquads openshell-policy --squad squad-alpha --apply",
    });
    expect(found[1]!.message).toContain(`${backingAgentId("squad-alpha", "scout")}'s OpenShell policy is not applied`);
    expect(findings(good(), openshellHost(), "openshell-policy-unapplied")).toEqual([]);
  });

  it("openshell-plugin-off: an error only when the squad is set to OpenShell and the plugin is not enabled", () => {
    const m = good({ sandbox: { enabled: true, backend: "openshell" } });
    const off = findings(m, { plugins: { entries: { openshell: { enabled: false } } } }, "openshell-plugin-off");
    expect(off).toEqual([expect.objectContaining({ severity: "error", path: "sandbox.backend", fix: expect.stringContaining("openclaw plugins install @openclaw/openshell-sandbox") })]);
    expect(findings(m, openshellHost(), "openshell-plugin-off")).toEqual([]);
    expect(findings(good({ sandbox: { enabled: true } }), {}, "openshell-plugin-off")).toEqual([]);
    expect(findings(good({ sandbox: { enabled: false, backend: "openshell" } }), {}, "openshell-plugin-off")).toEqual([]);
    expect(findings(m, undefined, "openshell-plugin-off")).toEqual([]);
  });

  it("openshell-image-unset: a warning only while the gateway's OpenShell image is unset", () => {
    const m = good({ sandbox: { enabled: true, backend: "openshell" } });
    expect(findings(m, openshellHost(), "openshell-image-unset")).toEqual([
      expect.objectContaining({ severity: "warn", path: "sandbox.backend", message: expect.stringContaining("pinned NVIDIA OpenClaw image") }),
    ]);
    const withImage = openshellHost({ plugins: { entries: { openshell: { enabled: true, config: { from: "img:1" } } } } });
    expect(findings(m, withImage, "openshell-image-unset")).toEqual([]);
    expect(findings(good({ sandbox: { enabled: true } }), openshellHost(), "openshell-image-unset")).toHaveLength(1);
  });

  it("openshell-docker-fields: an error for each Docker field an OpenShell squad sets", () => {
    const m = good({ sandbox: { enabled: true, backend: "openshell", image: "img:1", network: "bridge" } });
    const found = runSquadDoctor(m).findings.filter((f) => f.code === "openshell-docker-fields");
    expect(found.map((f) => [f.severity, f.path])).toEqual([["error", "sandbox.image"], ["error", "sandbox.network"]]);
    expect(found[0]).toMatchObject({ message: "Sandbox image and network are Docker settings. OpenShell ignores them.", fix: "remove the field, or set sandbox.backend to docker" });
    expect(runSquadDoctor(good({ sandbox: { enabled: true, backend: "docker", image: "img:1" } })).findings.map((f) => f.code)).not.toContain("openshell-docker-fields");
    expect(runSquadDoctor(good({ sandbox: { enabled: true, image: "img:1" } })).findings.map((f) => f.code)).not.toContain("openshell-docker-fields");
  });

  it("sandbox-worker-tools: a warning for a sandboxed member whose sandbox lacks the worker tools", () => {
    const cfg = { agents: { defaults: { sandbox: { mode: "non-main" } }, list: [{ id: "vale", tools: { sandbox: { tools: { alsoAllow: grant } } } }] } };
    const found = findings(good(), cfg, "sandbox-worker-tools");
    expect(found.map((f) => f.path)).toEqual(["members.atlas", "members.rue"]);
    expect(found[0]).toMatchObject({
      severity: "warn",
      message: "atlas runs in a sandbox on this gateway, and that sandbox is missing required Workboard worker tools (workboard_heartbeat, workboard_complete, workboard_block), so atlas cannot finish its own cards.",
      fix: "clawsquads up",
    });
  });

  it("sandbox-worker-tools: clean when the sandbox allows every tool, the member is unsandboxed, or there is no host config", () => {
    expect(findings(good(), { tools: { sandbox: { tools: { alsoAllow: grant } } }, agents: { defaults: { sandbox: { mode: "all" } } } }, "sandbox-worker-tools")).toEqual([]);
    expect(findings(good(), { agents: { defaults: { sandbox: { mode: "off" } } } }, "sandbox-worker-tools")).toEqual([]);
    expect(findings(good(), undefined, "sandbox-worker-tools")).toEqual([]);
  });
});

describe("a path the doctor cannot read is never reported as missing", () => {
  const offline: ClawCommandRunner = async () => ({ code: 1, stdout: "", stderr: "no host" });
  /** A path inside a folder this process may not enter: stat fails with EACCES, not ENOENT. */
  function locked(): { inside: string; open: () => void } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-locked-"));
    const vault = path.join(root, "vault");
    fs.mkdirSync(vault);
    fs.chmodSync(vault, 0o000);
    return {
      inside: path.join(vault, "inner"),
      open: () => {
        fs.chmodSync(vault, 0o700);
        fs.rmSync(root, { recursive: true, force: true });
      },
    };
  }

  it("a project path", async () => {
    const { inside, open } = locked();
    try {
      const m = good({ projects: [{ id: "web", path: inside }] });
      const projectDirs = await probeProjectDirs(m);
      expect(projectDirs).toEqual({ [inside]: { unreadable: "EACCES" } });
      const found = runSquadDoctor(m, { projectDirs }).findings.filter((f) => f.code === "workflow-project-missing");
      expect(found.map((f) => f.message)).toEqual([`project "web"'s path ${inside} could not be read (EACCES)`]);
    } finally {
      open();
    }
  });

  it("the configured OpenShell policy file", async () => {
    const { inside, open } = locked();
    try {
      const hostConfig = { plugins: { entries: { openshell: { enabled: true, config: { policy: inside } } } } };
      const probed = await probeOpenShellPolicy(hostConfig);
      expect(probed).toEqual({ openshellPolicyUnreadable: "EACCES" });
      const m = good({ sandbox: { enabled: true, backend: "openshell" } });
      const found = runSquadDoctor(m, { hostConfig, ...probed }).findings.filter((f) => f.code === "openshell-policy-missing");
      expect(found.map((f) => f.message)).toEqual([`OpenShell policy file ${inside} could not be read (EACCES).`]);
    } finally {
      open();
    }
  });

  it("the memory tree", async () => {
    const { inside, open } = locked();
    try {
      const sync = await buildSyncContext(offline, good(), { memoryDir: inside });
      expect(sync.memoryTree).toEqual({ dirExists: true, unreadable: "EACCES", memberIdsOnDisk: [] });
      const found = runSquadDoctor(good(), syncDoctorFields(sync)).findings.filter((f) => f.code === "memory-sync");
      expect(found.map((f) => f.message)).toEqual(["the squad's memory tree directory could not be read (EACCES)"]);
    } finally {
      open();
    }
  });

  it("the OpenShell baseline policy", async () => {
    const { inside, open } = locked();
    try {
      const status = await inspectSquadOpenShellStatus(good(), { hostConfig: {}, run: offline, root: inside, probe: async () => "unreachable" });
      expect(status).toMatchObject({ baselinePolicyExists: false, baselinePolicyUnreadable: "EACCES" });
    } finally {
      open();
    }
  });
});
