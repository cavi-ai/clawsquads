import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { SQUAD_METHOD } from "../../src/squad/squad-method.js";
import { resolveMemberWorkspace } from "../../src/squad/lifecycle/squad-plan.js";
import {
  buildDoctorContext,
  doctorFactsFromConfig,
  probeProjectDirs,
  formatDoctorFindings,
  listHostModels,
  listHostModelsFull,
  readHostDelegation,
  runSquadDoctor,
} from "../../src/squad/health/squad-doctor.js";
import { good, codes } from "../helpers/squad-doctor-fixtures.js";

describe("runSquadDoctor", () => {
  it("requires native delegation for an attached private profile owner and respects explicit empty overrides", () => {
    const m = good({
      coordinator: { id: "atlas", role: "planner", source: "host" },
      ephemerals: [{ id: "notes", purpose: "Track approved edits", owner: "atlas", memory: "private",
        tools: { allow: ["write", "memory_search", "memory_get"] } }],
    });
    const host = (allowAgents?: string[], defaults?: string[]) => ({
      hostConfig: { agents: { entries: { atlas: { subagents: { allowAgents } } }, defaults: { subagents: { allowAgents: defaults } } } },
    });
    expect(codes(m)).not.toContain("profile-memory");
    expect(codes(m, host())).toContain("profile-memory");
    expect(codes(m, host([], ["*"]))).toContain("profile-memory");
    expect(codes(m, host(undefined, ["*"]))).not.toContain("profile-memory");
    expect(codes(m, host(["SQUAD-ALPHA-EPH-NOTES"]))).not.toContain("profile-memory");
  });
  it("approves the fixture with no findings", () => {
    const result = runSquadDoctor(good({
      ephemerals: [{
        id: "scout",
        purpose: "read-only survey",
        model: "anthropic/claude-sonnet-4-6",
        tools: { allow: ["read"] },
        runTimeoutSeconds: 120,
        identity: { emoji: "🛰️" },
      }],
    }));
    expect(result).toEqual({ ok: true, findings: [] });
  });

  it("every rule in SQUAD_METHOD has a unique code and a summary", () => {
    const seen = new Set(SQUAD_METHOD.map((r) => r.code));
    expect(seen.size).toBe(SQUAD_METHOD.length);
    for (const rule of SQUAD_METHOD) expect(rule.summary.length).toBeGreaterThan(0);
  });

  it("coordinator-role: error when the coordinator has no role", () => {
    const m = good({ coordinator: { id: "atlas", identity: { emoji: "🧭" } } });
    const r = runSquadDoctor(m);
    expect(r.ok).toBe(false);
    expect(r.findings).toContainEqual(expect.objectContaining({ code: "coordinator-role", severity: "error", path: "coordinator.role" }));
  });

  it("coordinator-role: a coordinator from a host role Template takes its role from it", () => {
    expect(codes(good({ coordinator: { id: "atlas", source: "template", template: "role:coordinator", identity: { emoji: "🧭" } } }))).not.toContain("coordinator-role");
    expect(codes(good({ coordinator: { id: "atlas", source: "template", template: "./templates/atlas", identity: { emoji: "🧭" } } }))).toContain("coordinator-role");
  });

  it("specialist-domain: error per specialist without a domain, pathed by index", () => {
    const m = good({ specialists: [{ id: "vale", role: "builder", identity: { emoji: "🔨" } }, { id: "rue", role: "reviewer", domain: "review", identity: { emoji: "🔍" } }] });
    expect(runSquadDoctor(m).findings).toContainEqual(expect.objectContaining({ code: "specialist-domain", path: "specialists.0.domain" }));
    expect(codes(m).filter((c) => c === "specialist-domain")).toHaveLength(1);
  });

  it("specialist-count: warn below 2 and above 5, silent at 2 and 5", () => {
    expect(codes(good({ specialists: [{ id: "rue", role: "reviewer", domain: "review", identity: { emoji: "🔍" } }] }))).toContain("specialist-count");
    const six = Array.from({ length: 6 }, (_, i) => ({ id: `l${i}`, role: i === 0 ? "reviewer" : "builder", domain: `d${i}`, identity: { emoji: "x" } }));
    expect(codes(good({ specialists: six }))).toContain("specialist-count");
    expect(codes(good({ specialists: six.slice(0, 5) }))).not.toContain("specialist-count");
    expect(codes(good())).not.toContain("specialist-count");
  });

  it("domain-unique: warn on the second specialist sharing a domain", () => {
    const m = good({ specialists: [
      { id: "vale", role: "builder", domain: "delivery", identity: { emoji: "🔨" } },
      { id: "rue", role: "reviewer", domain: "delivery", identity: { emoji: "🔍" } },
    ] });
    expect(runSquadDoctor(m).findings).toContainEqual(expect.objectContaining({ code: "domain-unique", severity: "warn", path: "specialists.1.domain" }));
  });

  it("review-role: warn when no member reviews, silent for qa/critic/audit roles", () => {
    expect(codes(good({ specialists: [{ id: "vale", role: "builder", domain: "delivery", identity: { emoji: "🔨" } }, { id: "rue", role: "builder", domain: "b", identity: { emoji: "🔍" } }] }))).toContain("review-role");
    for (const role of ["QA specialist", "Critic", "code audit"]) {
      expect(codes(good({ specialists: [{ id: "vale", role: "builder", domain: "delivery", identity: { emoji: "🔨" } }, { id: "rue", role, domain: "b", identity: { emoji: "🔍" } }] }))).not.toContain("review-role");
    }
  });

  it("id-collision: error for a claw member whose id the host owns; host members exempt; skipped without hostAgents", () => {
    const ctx = { hostAgents: [{ id: "vale" }, { id: "tony" }] };
    const r = runSquadDoctor(good(), ctx);
    expect(r.findings).toContainEqual(expect.objectContaining({ code: "id-collision", severity: "error", path: "specialists.0.id" }));
    const attached = good({ specialists: [{ id: "vale", role: "builder", domain: "delivery", source: "host", identity: { emoji: "🔨" } }, { id: "rue", role: "reviewer", domain: "review", identity: { emoji: "🔍" } }] });
    expect(codes(attached, ctx)).not.toContain("id-collision");
    expect(codes(good())).not.toContain("id-collision");
  });

  it("id-collision: exempt when the host agent's workspace is this squad's own member workspace", () => {
    const ownWorkspace = resolveMemberWorkspace(good(), "vale");
    expect(codes(good(), { hostAgents: [{ id: "vale", workspace: ownWorkspace }] })).not.toContain("id-collision");
  });

  it("id-collision: still fires when the host agent's workspace is a different path", () => {
    const r = runSquadDoctor(good(), { hostAgents: [{ id: "vale", workspace: "/elsewhere/vale" }] });
    expect(r.findings).toContainEqual(expect.objectContaining({ code: "id-collision", severity: "error", path: "specialists.0.id" }));
  });

  it("id-collision: still fires when the host agent has no workspace field at all", () => {
    expect(codes(good(), { hostAgents: [{ id: "vale" }] })).toContain("id-collision");
  });

  it("ephemeral-id-collision: warn when an ephemeral id is a host agent", () => {
    expect(runSquadDoctor(good(), { hostAgents: [{ id: "scout" }] }).findings).toContainEqual(expect.objectContaining({ code: "ephemeral-id-collision", severity: "warn", path: "ephemerals.0.id" }));
  });

  it("host-member-missing: error when a host member is not in the roster", () => {
    const m = good({ coordinator: { id: "tony", role: "planner", source: "host", identity: { emoji: "🧭" } } });
    expect(runSquadDoctor(m, { hostAgents: [{ id: "vale" }] }).findings).toContainEqual(expect.objectContaining({ code: "host-member-missing", severity: "error", path: "coordinator.id" }));
    expect(codes(m, { hostAgents: [{ id: "tony" }] })).not.toContain("host-member-missing");
  });

  it("host-unsandboxed: warn when a host member's sandbox mode is off and the squad sandboxes", () => {
    const m = good({ coordinator: { id: "tony", role: "planner", source: "host", identity: { emoji: "🧭" } } });
    expect(codes(m, { hostSandboxModes: { tony: "off" } })).toContain("host-unsandboxed");
    expect(codes(m, { hostSandboxModes: { tony: "all" } })).not.toContain("host-unsandboxed");
    expect(codes(good({ ...m, sandbox: { enabled: false } }), { hostSandboxModes: { tony: "off" } })).toContain("host-unsandboxed");
    expect(codes(m, { hostSandboxModes: { tony: "non-main" } })).toContain("host-unsandboxed");
  });

  it("model rules skip an EMPTY catalog: unresolved is not proof the model does not exist", () => {
    // `models list` serves a local cache and answers {count: 0, models: []} on a host that never
    // refreshed. Reading that as truth made every manifest model an error and blocked provisioning.
    const m = good({ coordinator: { id: "atlas", role: "planner", model: "acme/none", identity: { emoji: "🧭" } } });
    expect(codes(m, { models: [] })).not.toContain("model-unknown");
    expect(codes(m, { models: [] })).not.toContain("model-unavailable");
    // A catalog with entries still judges, exactly as before.
    expect(codes(m, { models: [{ key: "acme/other", available: true }] })).toContain("model-unknown");
  });

  it("coordinator-undelegated: warn when an installed coordinator's allowlist misses its specialists", () => {
    const installed = { hostAgents: [{ id: "atlas" }, { id: "vale" }, { id: "rue" }] };
    // Unset: upstream resolves that to self-spawn only, so the coordinator cannot reach either specialist.
    const r = runSquadDoctor(good(), { ...installed, hostDelegation: {} });
    expect(r.findings).toContainEqual(
      expect.objectContaining({
        code: "coordinator-undelegated",
        severity: "warn",
        path: "coordinator.id",
        fix: "re-run clawsquads apply: the per-member config patch writes the coordinator's allowlist",
      }),
    );
    expect(codes(good(), { ...installed, hostDelegation: { atlas: ["vale", "rue"] } })).not.toContain("coordinator-undelegated");
    expect(codes(good(), { ...installed, hostDelegation: { atlas: ["*"] } })).not.toContain("coordinator-undelegated");
    // Partial coverage is still a gap, and only the unreachable specialist is named.
    const partial = runSquadDoctor(good(), { ...installed, hostDelegation: { atlas: ["vale"] } });
    expect(partial.findings.find((f) => f.code === "coordinator-undelegated")?.message).toContain('"rue"');
  });

  it("coordinator-undelegated: skipped without the host's delegation, and for a coordinator not installed yet", () => {
    expect(codes(good(), { hostAgents: [{ id: "atlas" }] })).not.toContain("coordinator-undelegated");
    expect(codes(good(), { hostDelegation: {} })).not.toContain("coordinator-undelegated");
    // Provisioned but never installed: nothing to report against the host's config yet.
    expect(codes(good(), { hostAgents: [{ id: "vale" }], hostDelegation: {} })).not.toContain("coordinator-undelegated");
  });

  it("coordinator-undelegated: a host coordinator is told to set the config itself, never re-apply", () => {
    const m = good({ coordinator: { id: "atlas", role: "planner", source: "host", identity: { emoji: "🧭" } } });
    const finding = runSquadDoctor(m, {
      hostAgents: [{ id: "atlas" }, { id: "vale" }, { id: "rue" }],
      hostDelegation: {},
    }).findings.find((f) => f.code === "coordinator-undelegated");
    expect(finding?.fix).toBe(
      'on the host, set agents.entries.atlas.subagents.allowAgents to ["vale","rue"] and delegationMode to "prefer"',
    );
  });

  it("model-unknown / model-unavailable: errors for members and ephemerals, skipped without models", () => {
    const m = good({
      coordinator: { id: "atlas", role: "planner", model: "acme/none", identity: { emoji: "🧭" } },
      ephemerals: [{ id: "scout", purpose: "survey", model: "acme/off", identity: { emoji: "🛰️" } }],
    });
    const r = runSquadDoctor(m, { models: [{ key: "acme/off", available: false }, { key: "acme/on", available: true }] });
    expect(r.findings).toContainEqual(expect.objectContaining({ code: "model-unknown", path: "coordinator.model" }));
    expect(r.findings).toContainEqual(expect.objectContaining({ code: "model-unavailable", path: "ephemerals.0.model" }));
    expect(codes(m)).not.toContain("model-unknown");
  });

  it("sandbox-off: warn", () => {
    expect(codes(good({ sandbox: { enabled: false } }))).toContain("sandbox-off");
  });

  it("dirs-nested: error when one root contains the other or they are equal", () => {
    expect(codes(good({ privateRoot: "/srv/squads/squad-alpha/shared/private" }))).toContain("dirs-nested");
    expect(codes(good({ sharedDir: "/srv/squads/squad-alpha/private/shared" }))).toContain("dirs-nested");
    expect(codes(good({ sharedDir: "/srv/x", privateRoot: "/srv/x" }))).toContain("dirs-nested");
    expect(codes(good({ sharedDir: "/srv/squads/squad-alpha/shared", privateRoot: "/srv/squads/squad-alpha/shared-2" }))).not.toContain("dirs-nested");
  });

  it("dirs-outside-home: warn per root outside <squadsDir>/<id>, skipped without squadsDir", () => {
    const r = runSquadDoctor(good({ sharedDir: "/elsewhere/shared" }), { squadsDir: "/srv/squads" });
    expect(r.findings.filter((f) => f.code === "dirs-outside-home").map((f) => f.path)).toEqual(["sharedDir"]);
    expect(codes(good(), { squadsDir: "/srv/squads" })).not.toContain("dirs-outside-home");
    expect(codes(good({ sharedDir: "/elsewhere/shared" }))).not.toContain("dirs-outside-home");
  });

  it("dirs-outside-home: fix names the same two options as the served/not-served note", () => {
    const r = runSquadDoctor(good({ sharedDir: "/elsewhere/shared" }), { squadsDir: "/srv/squads" });
    const finding = r.findings.find((f) => f.code === "dirs-outside-home");
    expect(finding?.fix).toBe(
      "not served by the gateway: move it under /srv/squads or set plugins.entries.clawsquads.config.manifestPath",
    );
  });

  it("squad-id-taken and member-taken-by-squad: errors from the registry context", () => {
    const r = runSquadDoctor(good(), { otherSquadIds: ["squad-alpha"], otherSquadMembers: { rue: "squad-beta" } });
    expect(r.findings).toContainEqual(expect.objectContaining({ code: "squad-id-taken", path: "id" }));
    expect(r.findings).toContainEqual(expect.objectContaining({ code: "member-taken-by-squad", path: "specialists.1.id", message: expect.stringContaining("squad-beta") }));
  });

  it("identity-missing and no-profile: warnings", () => {
    const m = good({ coordinator: { id: "atlas", role: "planner" }, ephemerals: [] });
    const c = codes(m);
    expect(c).toContain("identity-missing");
    expect(c).toContain("no-profile");
    expect(runSquadDoctor(m).ok).toBe(true);
  });

  it("D5: an all-host squad skips specialist-count, review-role, no-profile, and sandbox-off", () => {
    const m = parseSquadManifest({
      schemaVersion: 1,
      id: "host-squad",
      sharedDir: "/srv/squads/host-squad/shared",
      privateRoot: "/srv/squads/host-squad/private",
      coordinator: { id: "atlas", role: "planner", source: "host" },
      specialists: [{ id: "vale", role: "member", domain: "marketing", source: "host" }],
      ephemerals: [],
      sandbox: { enabled: false },
    });
    if (!m.ok) throw new Error(m.errors.join("; "));
    const c = codes(m.manifest);
    expect(c).not.toContain("specialist-count");
    expect(c).not.toContain("review-role");
    expect(c).not.toContain("no-profile");
    expect(c).not.toContain("sandbox-off");
  });

  it("D5: a mixed template/host squad still gets specialist-count, review-role, no-profile, and sandbox-off", () => {
    const m = parseSquadManifest({
      schemaVersion: 1,
      id: "mixed-squad",
      sharedDir: "/srv/squads/mixed-squad/shared",
      privateRoot: "/srv/squads/mixed-squad/private",
      coordinator: { id: "atlas", role: "planner", source: "host" },
      specialists: [{ id: "quill", role: "builder", domain: "research", source: "template", template: "@publisher/quill" }],
      ephemerals: [],
      sandbox: { enabled: false },
    });
    if (!m.ok) throw new Error(m.errors.join("; "));
    const c = codes(m.manifest);
    expect(c).toContain("specialist-count");
    expect(c).toContain("review-role");
    expect(c).toContain("no-profile");
    expect(c).toContain("sandbox-off");
  });

  it("D5: identity-missing skips a host member when the roster is not in context (every panel snapshot)", () => {
    const m = good({
      coordinator: { id: "tony", role: "planner", source: "host" },
      specialists: [{ id: "wes", role: "member", domain: "trading", source: "host" }, { id: "rue", role: "reviewer", domain: "review", identity: { emoji: "🔍" } }],
    });
    const paths = runSquadDoctor(m, {}).findings.filter((f) => f.code === "identity-missing").map((f) => f.path);
    expect(paths).toEqual([]);
    const claw = good({ coordinator: { id: "atlas", role: "planner" } });
    expect(runSquadDoctor(claw, {}).findings.filter((f) => f.code === "identity-missing").map((f) => f.path)).toEqual(["coordinator.identity"]);
  });

  it("D5: identity-missing is satisfied by the roster's identityName/identityEmoji for a host member", () => {
    const m = good({
      coordinator: { id: "tony", role: "planner", source: "host" },
      specialists: [{ id: "vale", role: "builder", domain: "delivery", source: "host", identity: { emoji: "🔨" } }],
      ephemerals: [],
    });
    const ctx = { hostAgents: [{ id: "tony", identityName: "Tony" }, { id: "vale" }] };
    expect(codes(m, ctx)).not.toContain("identity-missing");
  });

  it("D5: identity-missing still fires for a host member the roster lists without a name or emoji, and skips it with no roster in context", () => {
    const m = good({
      coordinator: { id: "tony", role: "planner", source: "host" },
      specialists: [{ id: "vale", role: "builder", domain: "delivery", source: "host", identity: { emoji: "🔨" } }],
      ephemerals: [],
    });
    expect(codes(m, { hostAgents: [{ id: "tony" }, { id: "vale" }] })).toContain("identity-missing");
    expect(codes(m)).not.toContain("identity-missing");
  });

  it("D5: a two-host-member squad with roster identities yields zero findings", () => {
    const m = parseSquadManifest({
      schemaVersion: 1,
      id: "clean-host-squad",
      sharedDir: "/srv/squads/clean-host-squad/shared",
      privateRoot: "/srv/squads/clean-host-squad/private",
      coordinator: { id: "atlas", role: "planner", source: "host" },
      specialists: [{ id: "vale", role: "member", domain: "marketing", source: "host" }],
      ephemerals: [],
      sandbox: { enabled: false },
    });
    if (!m.ok) throw new Error(m.errors.join("; "));
    const ctx = { hostAgents: [{ id: "atlas", identityName: "Atlas" }, { id: "vale", identityEmoji: "🔨" }], squadsDir: "/srv/squads" };
    expect(runSquadDoctor(m.manifest, ctx)).toEqual({ ok: true, findings: [] });
  });

  it("workflow rules: an all-host squad with no workflows produces no new findings at all", () => {
    const m = parseSquadManifest({
      schemaVersion: 1,
      id: "host-squad",
      sharedDir: "/srv/squads/host-squad/shared",
      privateRoot: "/srv/squads/host-squad/private",
      coordinator: { id: "atlas", role: "planner", source: "host" },
      specialists: [{ id: "vale", role: "member", domain: "marketing", source: "host" }],
      ephemerals: [],
      sandbox: { enabled: false },
    });
    if (!m.ok) throw new Error(m.errors.join("; "));
    const c = codes(m.manifest, { hostAgents: [{ id: "atlas" }, { id: "vale" }] });
    expect(c).not.toContain("workflow-cycle");
    expect(c).not.toContain("workflow-orphan-step");
    expect(c).not.toContain("workflow-unknown-runner");
    expect(c).not.toContain("workflow-runner-offline");
  });

  it("workflow-cycle: error naming the cycle in order, silent on an acyclic workflow", () => {
    const cyclic = good({
      workflows: [
        {
          id: "wf-one",
          steps: [
            { id: "a", title: "Step A", runner: "vale", needs: ["b"] },
            { id: "b", title: "Step B", runner: "rue", needs: ["a"] },
          ],
        },
      ],
    });
    const r = runSquadDoctor(cyclic);
    expect(r.findings).toContainEqual(
      expect.objectContaining({ code: "workflow-cycle", severity: "error", path: "workflows.0", message: expect.stringContaining("a -> b -> a") }),
    );
    const acyclic = good({
      workflows: [
        {
          id: "wf-one",
          steps: [
            { id: "a", title: "Step A", runner: "vale" },
            { id: "b", title: "Step B", runner: "rue", needs: ["a"] },
          ],
        },
      ],
    });
    expect(codes(acyclic)).not.toContain("workflow-cycle");
  });

  it("workflow-orphan-step: error naming the step and the missing needs", () => {
    const m = good({
      workflows: [
        {
          id: "wf-one",
          steps: [{ id: "a", title: "Step A", runner: "vale", needs: ["ghost"] }],
        },
      ],
    });
    expect(runSquadDoctor(m).findings).toContainEqual(
      expect.objectContaining({
        code: "workflow-orphan-step",
        severity: "error",
        path: "workflows.0.steps.0.needs",
        message: expect.stringContaining('"ghost"'),
      }),
    );
  });

  it("workflow-unknown-runner: error for a runner that is neither a member nor an ephemeral", () => {
    const m = good({
      workflows: [
        {
          id: "wf-one",
          steps: [{ id: "a", title: "Step A", runner: "nobody" }],
        },
      ],
    });
    expect(runSquadDoctor(m).findings).toContainEqual(
      expect.objectContaining({ code: "workflow-unknown-runner", severity: "error", path: "workflows.0.steps.0.runner" }),
    );
    const ephemeralRunner = good({
      workflows: [{ id: "wf-one", steps: [{ id: "a", title: "Step A", runner: "scout" }] }],
    });
    expect(codes(ephemeralRunner)).not.toContain("workflow-unknown-runner");
  });

  it("workflow-unknown-ephemeral: error for a step ephemeral missing from squad.ephemerals", () => {
    const missing = good({
      workflows: [{ id: "wf-one", steps: [{ id: "a", title: "Step A", runner: "vale", ephemeral: "ghost" }] }],
    });
    expect(runSquadDoctor(missing).findings).toContainEqual(
      expect.objectContaining({ code: "workflow-unknown-ephemeral", severity: "error", path: "workflows.0.steps.0.ephemeral" }),
    );
    const valid = good({
      workflows: [{ id: "wf-one", steps: [{ id: "a", title: "Step A", runner: "vale", ephemeral: "scout" }] }],
    });
    expect(codes(valid)).not.toContain("workflow-unknown-ephemeral");
  });

  it("workflow-runner-offline: warn for a member runner absent from hostAgents, skipped without hostAgents, never for an ephemeral runner", () => {
    const memberRunner = good({
      workflows: [{ id: "wf-one", steps: [{ id: "a", title: "Step A", runner: "vale" }] }],
    });
    expect(codes(memberRunner, { hostAgents: [{ id: "atlas" }] })).toContain("workflow-runner-offline");
    expect(codes(memberRunner, { hostAgents: [{ id: "atlas" }], pendingProvisioning: true })).not.toContain("workflow-runner-offline");
    expect(codes(memberRunner, { hostAgents: [{ id: "vale" }] })).not.toContain("workflow-runner-offline");
    expect(codes(memberRunner)).not.toContain("workflow-runner-offline");

    const ephemeralRunner = good({
      workflows: [{ id: "wf-one", steps: [{ id: "a", title: "Step A", runner: "scout" }] }],
    });
    expect(codes(ephemeralRunner, { hostAgents: [{ id: "atlas" }] })).not.toContain("workflow-runner-offline");

    const attachedRunner = good({
      specialists: [{ id: "vale", domain: "delivery", source: "host" }],
      workflows: [{ id: "wf-one", steps: [{ id: "a", title: "Step A", runner: "vale" }] }],
    });
    expect(codes(attachedRunner, { hostAgents: [{ id: "atlas" }], pendingProvisioning: true })).toContain("workflow-runner-offline");
  });

  it("board-sync: warn when absent, misnamed, or assigned to a former member; silent when in sync; skipped without context", () => {
    expect(codes(good())).not.toContain("board-sync");
    expect(runSquadDoctor(good(), { board: { exists: false, cardAssignees: [] } }).findings).toContainEqual(
      expect.objectContaining({ code: "board-sync", severity: "warn", message: expect.stringContaining("no Workboard board exists") }),
    );
    expect(runSquadDoctor(good(), { board: { exists: true, name: "wrong-name", cardAssignees: [] } }).findings).toContainEqual(
      expect.objectContaining({ code: "board-sync", message: expect.stringContaining('"wrong-name"') }),
    );
    expect(runSquadDoctor(good(), { board: { exists: true, name: "squad-alpha", cardAssignees: ["ghost"] } }).findings).toContainEqual(
      expect.objectContaining({ code: "board-sync", message: expect.stringContaining('"ghost"') }),
    );
    expect(codes(good(), { board: { exists: true, name: "squad-alpha", cardAssignees: ["vale"] } })).not.toContain("board-sync");
  });

  it("board-sync: F3 — a board that exists but was never named (Workboard's own best-effort upsert can simply not have landed) is never read as 'no board exists'", () => {
    // Exactly the live shape `gateway call workboard.boards.list --json` returns for a board that
    // has never been upserted with a name: an entry with an `id` and no `name` key at all — not
    // `name: undefined` written out, the key is simply absent, same as JSON.parse produces it.
    expect(codes(good(), { board: { exists: true, cardAssignees: [] } })).not.toContain("board-sync");
    // An orphaned assignee is still a real problem on a board that was never named.
    expect(runSquadDoctor(good(), { board: { exists: true, cardAssignees: ["ghost"] } }).findings).toContainEqual(
      expect.objectContaining({ code: "board-sync", message: expect.stringContaining('"ghost"') }),
    );
  });

  it("workflow-project-missing: warn per project whose path is not a directory; skipped without projectDirs", () => {
    const m = good({ projects: [{ id: "web", path: "/work/web" }, { id: "api", path: "/work/api" }] });
    expect(codes(m)).not.toContain("workflow-project-missing");
    const found = runSquadDoctor(m, { projectDirs: { "/work/web": true, "/work/api": false } });
    expect(found.ok).toBe(true);
    expect(found.findings.filter((f) => f.code === "workflow-project-missing")).toEqual([
      expect.objectContaining({ severity: "warn", path: "projects.1.path", message: expect.stringContaining("/work/api") }),
    ]);
    expect(codes(m, { projectDirs: { "/work/web": true, "/work/api": true } })).not.toContain("workflow-project-missing");
    expect(codes(good(), { projectDirs: {} })).not.toContain("workflow-project-missing");
  });

  it("probeProjectDirs: true for a directory, false for a file and for a missing path", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-projects-"));
    const file = path.join(dir, "a-file");
    fs.writeFileSync(file, "x");
    const m = good({ projects: [{ id: "dir", path: dir }, { id: "file", path: file }, { id: "gone", path: path.join(dir, "nope") }] });
    try {
      expect(await probeProjectDirs(m)).toEqual({ [dir]: true, [file]: false, [path.join(dir, "nope")]: false });
      expect(await probeProjectDirs(good())).toEqual({});
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("memory-sync: warn when the tree is missing or holds a former member's scope; silent when in sync; skipped without context", () => {
    expect(codes(good())).not.toContain("memory-sync");
    expect(runSquadDoctor(good(), { memoryTree: { dirExists: false, memberIdsOnDisk: [] } }).findings).toContainEqual(
      expect.objectContaining({ code: "memory-sync", severity: "warn", message: expect.stringContaining("does not exist") }),
    );
    expect(runSquadDoctor(good(), { memoryTree: { dirExists: true, memberIdsOnDisk: ["ghost"] } }).findings).toContainEqual(
      expect.objectContaining({ code: "memory-sync", message: expect.stringContaining('"ghost"') }),
    );
    expect(codes(good(), { memoryTree: { dirExists: true, memberIdsOnDisk: ["vale", "rue"] } })).not.toContain("memory-sync");
  });

  it("host-unreachable: one warning per host error, ok stays true", () => {
    const r = runSquadDoctor(good(), { hostErrors: ["agents list: boom", "models list: bang"] });
    expect(r.ok).toBe(true);
    expect(r.findings.filter((f) => f.code === "host-unreachable")).toHaveLength(2);
  });

  it("sorts errors before warnings and formats one line per finding", () => {
    const r = runSquadDoctor(good({ coordinator: { id: "atlas" }, sandbox: { enabled: false } }));
    expect(r.findings[0]!.severity).toBe("error");
    const lines = formatDoctorFindings(r.findings);
    expect(lines[0]).toMatch(/^error coordinator-role coordinator\.role: /);
    expect(lines.some((l) => l.startsWith("warn sandbox-off sandbox.enabled: "))).toBe(true);
  });
});

describe("host context", () => {
  it("uses the Gateway roster, delegation and explicit hook consent without inferring model readiness", () => {
    const config = {
      agents: {
        defaults: { model: { primary: "local/model" } },
        entries: {
          editor: { workspace: "/srv/editor", subagents: { allowAgents: ["writer"] } },
          writer: { workspace: "/srv/writer" },
        },
      },
      plugins: { entries: { clawsquads: { hooks: { allowConversationAccess: false } } } },
    };
    expect(doctorFactsFromConfig(config)).toEqual({
      hostAgents: [
        { id: "editor", workspace: "/srv/editor", model: "local/model" },
        { id: "writer", workspace: "/srv/writer", model: "local/model" },
      ],
      hostDelegation: { editor: ["writer"], writer: undefined },
      hostPluginHooks: { allowConversationAccess: false },
    });
    expect(doctorFactsFromConfig({})).toEqual({});
    expect(doctorFactsFromConfig({ plugins: config.plugins })).toEqual({ hostPluginHooks: { allowConversationAccess: false } });
    expect(doctorFactsFromConfig({ agents: config.agents }).hostPluginHooks).toBeUndefined();
  });

  const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
  const fail = { code: 1, stdout: "", stderr: '{"ok":false,"error":{"message":"gateway down"}}' };

  it("listHostModels reads key and available from models list --json", async () => {
    const run: ClawCommandRunner = async () => ok('{"models":[{"key":"a/one","available":true},{"key":"a/two","available":false},{"key":"a/three","available":null}]}');
    const models = await listHostModels(run);
    expect(models).toEqual([
      { key: "a/one", available: true }, { key: "a/two", available: false }, { key: "a/three", available: null },
    ]);
    expect(codes(good({ coordinator: { id: "atlas", role: "coordinator", model: "a/three" } }), {
      models,
    })).toContain("model-unavailable");
  });

  it("requests the prepared catalog for unchanged selections and keeps explicit discovery authoritative", async () => {
    const reads: unknown[] = [];
    const options = {
      agentId: "lead", preparedOnly: true,
      callGateway: async (_method: string, params?: unknown) => {
        reads.push(params);
        return { models: [] } as never;
      },
    };
    const run = async (): Promise<never> => { throw new Error("unexpected CLI"); };
    await listHostModelsFull(run, options);
    await listHostModelsFull(run, { ...options, refresh: true });
    expect(reads).toEqual([
      { view: "default", includeDetails: true, agentId: "lead", preparedOnly: true },
      { view: "default", includeDetails: true, agentId: "lead", refresh: true },
    ]);
  });

  it("listHostModelsFull retries with --agent on multi-agent owner error and preserves input/contextWindow", async () => {
    const calls: string[][] = [];
    const run: ClawCommandRunner = async (args) => {
      calls.push([...args]);
      if (args[0] === "models" && !args.includes("--agent")) {
        return {
          code: 1,
          stdout: "",
          stderr: "Multiple agents are configured, but this Gateway request has no explicit owner. Set agentId to one of the configured agents.",
        };
      }
      if (args[0] === "agents") return ok('[{"id":"worker","workspace":"/w"},{"id":"lead","isDefault":true}]');
      if (args[0] === "models" && args.includes("--agent")) {
        return ok('{"count":2,"models":[{"key":"google/gemini-4-neon","available":true,"local":false,"input":"text+image+video","contextWindow":1048576,"tags":[]},{"key":"mlx/qwen","available":true,"local":true,"input":"-","tags":[]}]}');
      }
      return fail;
    };
    const rows = await listHostModelsFull(run);
    expect(rows).toEqual([
      {
        key: "google/gemini-4-neon",
        available: true,
        local: false,
        input: "text+image+video",
        contextWindow: 1048576,
        tags: [],
      },
      {
        key: "mlx/qwen",
        available: true,
        local: true,
        tags: [],
      },
    ]);
    expect(calls).toEqual([
      ["models", "list", "--json"],
      ["agents", "list", "--json"],
      ["models", "list", "--agent", "lead", "--json"],
    ]);
  });

  it("leaves a model authorization failure on the original command", async () => {
    const calls: string[][] = [];
    const run: ClawCommandRunner = async (args) => {
      calls.push(args);
      return { code: 1, stdout: "", stderr: "Authorization denied for multiple agents" };
    };
    await expect(listHostModelsFull(run)).rejects.toThrow("Authorization denied");
    expect(calls).toEqual([["models", "list", "--json"]]);
  });

  it("buildDoctorContext fills agents, models and delegation, and records each failure as a host error", async () => {
    const calls: string[][] = [];
    const run: ClawCommandRunner = async (args) => {
      calls.push([...args]);
      if (args[0] === "agents") return ok('[{"id":"tony","workspace":"/w"}]');
      return fail;
    };
    const ctx = await buildDoctorContext(run, { squadsDir: "/srv/squads" });
    expect(ctx.hostAgents).toEqual([{ id: "tony", workspace: "/w" }]);
    expect(ctx.models).toBeUndefined();
    // An unread host is not evidence of a missing allowlist: the field stays absent, and the
    // failure is named instead.
    expect(ctx.hostDelegation).toBeUndefined();
    expect(ctx.hostPluginHooks).toBeUndefined();
    expect(ctx.hostErrors).toEqual([
      "models list: gateway down",
      "config get agents.entries: gateway down",
      "config get plugins.entries.clawsquads.hooks: gateway down",
    ]);
    expect(ctx.squadsDir).toBe("/srv/squads");
    expect(calls).toEqual([
      ["agents", "list", "--json"],
      ["models", "list", "--json"],
      ["config", "get", "agents.entries", "--json"],
      ["config", "get", "plugins.entries.clawsquads.hooks", "--json"],
    ]);
  });

  it("buildDoctorContext names an empty model catalog as a skipped-rules reason", async () => {
    const run: ClawCommandRunner = async (args) => {
      if (args[0] === "agents") return ok("[]");
      if (args[0] === "models") return ok('{"count":0,"models":[]}');
      return ok("{}");
    };
    const ctx = await buildDoctorContext(run);
    expect(ctx.models).toEqual([]);
    expect(ctx.hostErrors).toEqual([
      "models list: the host's model catalog is empty; run `openclaw models list --refresh` to resolve provider models",
    ]);
  });

  it("readHostDelegation reads a host with no roster as an empty roster, not a failure", async () => {
    const unset: ClawCommandRunner = async () => ({
      code: 1,
      stdout: '{"ok":false,"error":{"message":"Config path is valid but unset: agents.entries."}}',
      stderr: "",
    });
    expect(await readHostDelegation(unset)).toEqual({});
    await expect(readHostDelegation(async () => fail)).rejects.toThrow("gateway down");
  });

  it("readHostDelegation maps every agent to its allowlist, and a setting-free agent to undefined", async () => {
    const run: ClawCommandRunner = async () =>
      ok('{"tony":{"subagents":{"allowAgents":["vale","rue"]}},"vale":{"model":{"primary":"x"}}}');
    expect(await readHostDelegation(run)).toEqual({ tony: ["vale", "rue"], vale: undefined });
  });
});
