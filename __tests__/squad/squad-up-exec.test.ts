// execUp's config writeback for a host (attached) member: its effective sandbox mode and backend come from
// its own entry first and the gateway's agents.defaults.sandbox second.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClawCommandResult, ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { openLedger } from "../../src/ledger/store.js";
import { applyMemberConfigPatch, type HostConfigDraft } from "../../src/squad/squad-config-patch.js";
import { applyBackingConfig } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import { baselinePolicyPath, creationPolicyError, writeBaselineOpenShellPolicy } from "../../src/host/openshell/openshell-policy.js";
import { OPEN_SHELL_IMAGE } from "../../src/host/host-sandbox.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { parseChatSquadProposal, proposalManifestObject } from "../../src/squad/proposals/squad-proposals.js";
import { mismatchedEntries, resolveProvisioning } from "../../src/squad/lifecycle/squad-provisioning.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { createSquadUpOps, execUp } from "../../src/squad/lifecycle/squad-up-exec.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { MEMBER_GRANTED_TOOLS } from "../../src/squad/squad-tools.js";

const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

async function up(
  hostConfig: { defaults?: unknown; own?: Record<string, unknown> },
  sandbox: Record<string, unknown> = { enabled: true },
  extra: { manifest?: Record<string, unknown>; prepare?: (root: string) => Promise<void> } = {},
) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-up-exec-")));
  roots.push(root);
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "host-one", role: "planner", source: "host" },
    specialists: [],
    sandbox,
    ...extra.manifest,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const workspace = path.join(root, "host-workspace");
  await fs.mkdir(workspace, { recursive: true });
  await extra.prepare?.(root);
  const manifestPath = path.join(root, "squad.json");
  await fs.writeFile(manifestPath, JSON.stringify(parsed.manifest));
  const draft = { agents: { defaults: { sandbox: hostConfig.defaults }, entries: { "host-one": { workspace, sandbox: hostConfig.own } } } };
  const result = await execUp(manifestPath, parsed.manifest, {
    registry: createSquadRegistry({ squadsDir: root, extraManifestPaths: () => [manifestPath] }),
    readHostConfig: () => draft,
    runClawCommand: async (args) => {
      const [a, b, c] = args;
      if (a === "agents" && b === "list") return ok(JSON.stringify([{ id: "host-one", workspace }]));
      if (a === "config" && b === "get" && c === "agents.entries") return ok(JSON.stringify(draft.agents.entries));
      return { code: 1, stdout: "", stderr: `unhandled ${args.join(" ")}` };
    },
    mutateConfig: (async (params: { mutate: (draft: never, ctx: never) => unknown }) => {
      await params.mutate(draft as never, {} as never);
      return { changed: true };
    }) as never,
    canWriteBindAllowlist: async () => false,
    ledger: openLedger(path.join(root, "ledger.sqlite")),
    logger: { info: () => {} },
  });
  return { draft: draft as HostConfigDraft, result, root };
}

describe("execUp writeback for an attached member", () => {
  it("attaches the project caller only to the requested squad and preserves the gateway's system agent", () => {
    const input = parseChatSquadProposal({
      goal: "Review the project release notes",
      squad: { id: "docs", name: "Docs", ephemerals: [{ id: "review", purpose: "Check claims against the release diff" }] },
    }, "editor");
    if (!input.ok) throw new Error(input.errors.join("; "));
    const parsed = parseSquadManifest(proposalManifestObject(input.squad, { sharedDir: "/docs/shared", privateRoot: "/docs/private" }));
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const host = { agents: {
      defaults: { systemAgent: { agentId: "ops" } },
      entries: {
        ops: { workspace: "/ops" },
        editor: { workspace: "/project", model: "acme/one", sandbox: { mode: "all" }, tools: { deny: ["exec"] } },
        "other-lead": { workspace: "/other" },
      },
    } };
    const draft = structuredClone(host);
    const plan = resolveProvisioning(parsed.manifest, buildSquadPlan(parsed.manifest), host);
    expect([...plan.attachedIds]).toEqual(["editor"]);
    expect(plan.backings).toEqual([]);
    expect(Object.keys(plan.patch.agents.entries)).toEqual(["editor"]);
    applyMemberConfigPatch(draft, plan.patch, { attachedIds: plan.attachedIds });
    expect(draft.agents).toMatchObject(host.agents);
    expect(draft.agents.entries.ops).toEqual(host.agents.entries.ops);
    expect(draft.agents.entries["other-lead"]).toEqual(host.agents.entries["other-lead"]);
  });

  it("treats an agent with no mode of its own as sandboxed when the gateway default is non-main", async () => {
    const { draft } = await up({ defaults: { mode: "non-main" } });
    const entry = draft.agents?.entries?.["host-one"];
    expect(entry?.tools?.sandbox?.tools?.alsoAllow).toEqual(expect.arrayContaining([...MEMBER_GRANTED_TOOLS]));
    expect(entry?.sandbox).toEqual({ docker: { binds: [expect.stringContaining(":/squad:rw")] } });
  });

  it("leaves an agent whose own mode is off unsandboxed even when the gateway default sandboxes", async () => {
    const { draft } = await up({ defaults: { mode: "non-main" }, own: { mode: "off" } });
    const entry = draft.agents?.entries?.["host-one"];
    expect(entry?.tools?.sandbox).toBeUndefined();
    expect(entry?.sandbox).toEqual({ mode: "off" });
  });

  it("refuses an inherited OpenShell backend without the native plugin", async () => {
    await expect(up({ defaults: { mode: "all", backend: "openshell" } })).rejects.toThrow(/OpenShell plugin/);
  });
});

describe("up waits on a slow host roster", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A host squad whose initial roster request is slow or never answers. */
  async function slowRosterSquad(answerAfterMs: number | undefined) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-up-roster-")));
    roots.push(root);
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "vale", role: "planner", source: "host" },
      specialists: [],
      sandbox: { enabled: false },
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const workspace = path.join(root, "host-workspace");
    await fs.mkdir(workspace);
    const manifestPath = path.join(root, "squad.json");
    await fs.writeFile(manifestPath, JSON.stringify(parsed.manifest));
    const draft = { agents: { entries: { vale: { workspace } } } };
    const rosterRequested = Promise.withResolvers<void>();
    let firstRoster = true;
    const runClawCommand: ClawCommandRunner = async (args) => {
      const [a, b, c] = args;
      if (a === "agents" && b === "list") {
        if (firstRoster) {
          firstRoster = false;
          rosterRequested.resolve();
          await new Promise((resolve) => (answerAfterMs === undefined ? undefined : setTimeout(resolve, answerAfterMs)));
        }
        return ok(JSON.stringify([{ id: "vale", workspace }]));
      }
      if (a === "config" && b === "get" && c === "agents.entries") return ok(JSON.stringify(draft.agents.entries));
      return { code: 1, stdout: "", stderr: `unhandled ${args.join(" ")}` };
    };
    const ctx = {
      registry: createSquadRegistry({ squadsDir: root, extraManifestPaths: () => [manifestPath] }),
      readHostConfig: () => draft,
      runClawCommand,
      mutateConfig: (async (params: { mutate: (draft: never, ctx: never) => unknown }) => {
        await params.mutate(draft as never, {} as never);
        return { changed: true };
      }) as never,
      canWriteBindAllowlist: async () => false,
      ledger: openLedger(path.join(root, "ledger.sqlite")),
      logger: { info: () => {} },
    };
    return { manifestPath, manifest: parsed.manifest, ctx, rosterRequested: rosterRequested.promise };
  }

  it("plans from a roster that arrives after 20 seconds", async () => {
    const { manifestPath, manifest, ctx, rosterRequested } = await slowRosterSquad(20_000);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const plan = createSquadUpOps(ctx).plan(manifestPath, manifest);
    await rosterRequested;
    await vi.advanceTimersByTimeAsync(20_000);
    // An attached member reads "installed" only when the roster was received.
    expect((await plan).members).toEqual([{ id: "vale", tier: "coordinator", source: "host", how: "attach", state: "installed" }]);
  });

  it("attaches a host member whose roster arrives after 20 seconds", async () => {
    const { manifestPath, manifest, ctx, rosterRequested } = await slowRosterSquad(20_000);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const up = execUp(manifestPath, manifest, ctx);
    await rosterRequested;
    await vi.advanceTimersByTimeAsync(20_000);
    const { result } = await up;
    expect(result.failed).toBeUndefined();
    expect(result.attached).toEqual(["vale"]);
  });

  it("reports a host that never answers as a 60 second roster timeout, not before", async () => {
    const { manifestPath, manifest, ctx, rosterRequested } = await slowRosterSquad(undefined);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let settled = false;
    const up = execUp(manifestPath, manifest, ctx).then((value) => {
      settled = true;
      return value;
    });
    await rosterRequested;
    await vi.advanceTimersByTimeAsync(59_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    const { result } = await up;
    expect(result.failed).toEqual({ id: "vale", error: expect.stringContaining("60000ms") });
    expect(result.attached).toEqual([]);
  });
});

describe("execUp host OpenShell policy", () => {
  it("refuses permissive network policies and incompatible creation-time Landlock settings", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-policy-")));
    roots.push(root);
    const baseline = await writeBaselineOpenShellPolicy(root);
    expect(await creationPolicyError(baseline, "best_effort")).toBeUndefined();
    expect(await creationPolicyError(baseline, "hard_requirement")).toBeTruthy();
    await fs.writeFile(baseline, (await fs.readFile(baseline, "utf8")).replace("network_policies: {}", "network_policies: {allow: {}}"));
    expect(await creationPolicyError(baseline, "best_effort")).toBeTruthy();
  });

  it("detects dropped settings even when the agent id is present", () => {
    const expected = { agents: { entries: { pilot: { sandbox: { backend: "openshell", mode: "all" } } } } };
    expect(mismatchedEntries(expected, expected, ["pilot"])).toEqual([]);
    expect(mismatchedEntries(expected, { agents: { entries: { pilot: {} } } }, ["pilot"])).toEqual(["pilot"]);
  });
});

describe("execUp writeback for a provisioned-only squad on an OpenShell-default gateway", () => {
  it("inherits default openshell backend for coordinator and ephemeral backing agent with no docker binds", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-up-prov-")));
    roots.push(root);
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-os",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "atlas", role: "planner" },
      specialists: [],
      ephemerals: [
        { id: "ableton", purpose: "drive Live", isolation: "backing", tools: { allow: ["ableton__get_tempo"] } },
      ],
      sandbox: { enabled: true },
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const { manifest } = parsed;
    const provision = resolveProvisioning(manifest, buildSquadPlan(manifest), { agents: { defaults: { sandbox: { backend: "openshell" } } } });
    expect(provision.baseline).toBe(baselinePolicyPath());
    expect(provision.image).toEqual(OPEN_SHELL_IMAGE);
    expect(provision.image).toMatch(/@sha256:[a-f0-9]{64}$/);
    const selected = resolveProvisioning(manifest, buildSquadPlan(manifest), {
      agents: { defaults: { sandbox: { backend: "openshell" } } },
      plugins: { entries: { openshell: { enabled: true, config: { from: "registry.example/custom:1" } } } },
    });
    expect(selected.image).toBe("registry.example/custom:1");
    expect(resolveProvisioning(manifest, buildSquadPlan(manifest), {}).image).toBeUndefined();
    const draft: HostConfigDraft = { agents: { entries: { atlas: {}, "squad-os-eph-ableton": { workspace: provision.backings[0]!.workspace } } } };
    applyMemberConfigPatch(draft, provision.patch);
    applyBackingConfig(draft, provision.backings, { sandbox: manifest.sandbox, hostDefaultBackend: provision.defaultBackend });
    const atlas = draft.agents?.entries?.atlas;
    expect(atlas?.sandbox).toEqual({ mode: "all", scope: "session", workspaceAccess: "rw" });
    expect(atlas?.sandbox?.docker).toBeUndefined();
    const backing = draft.agents?.entries?.["squad-os-eph-ableton"];
    expect(backing?.sandbox).toEqual({ mode: "all", scope: "session", workspaceAccess: "rw" });
    expect(backing?.sandbox?.docker).toBeUndefined();
    expect(backing?.tools?.sandbox?.tools).toEqual({ allow: ["ableton__get_tempo"] });
  });

  it("materializes declared skills into standing member and backing agent workspaces", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-up-skills-")));
    roots.push(root);
    const skillSrc = path.join(root, "src-skills");
    await fs.mkdir(path.join(skillSrc, "lead-qa"), { recursive: true });
    await fs.writeFile(
      path.join(skillSrc, "lead-qa", "SKILL.md"),
      "---\nname: lead-qa\ndescription: Verify final deliverable cohesion\n---\nCheck everything.\n",
      "utf8",
    );
    await fs.mkdir(path.join(skillSrc, "daw-pass"), { recursive: true });
    await fs.writeFile(
      path.join(skillSrc, "daw-pass", "SKILL.md"),
      "---\nname: daw-pass\ndescription: Run scoped audio tools safely\n---\nRead back state.\n",
      "utf8",
    );
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-sk",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "lead", role: "director", skills: ["src-skills/lead-qa"] },
      specialists: [],
      ephemerals: [
        { id: "daw", purpose: "audio slice", isolation: "backing", tools: { allow: ["daw__ping"] }, skills: ["src-skills/daw-pass"] },
      ],
      sandbox: { enabled: true },
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const manifestPath = path.join(root, "squad.json");
    await fs.writeFile(manifestPath, JSON.stringify(parsed.manifest));
    const leadWs = path.join(root, "private", "lead");
    const dawWs = path.join(root, "private", "squad-sk-eph-daw");
    const roster = new Map<string, string>();
    const draft: HostConfigDraft = { agents: { entries: {} } };
    const { result } = await execUp(manifestPath, parsed.manifest, {
      registry: createSquadRegistry({ squadsDir: root, extraManifestPaths: () => [manifestPath] }),
      readHostConfig: () => draft,
      runClawCommand: async (args) => {
        const [a, b, c] = args;
        if (a === "agents" && b === "list") return ok(JSON.stringify([...roster].map(([id, workspace]) => ({ id, workspace }))));
        if (a === "agents" && b === "add") {
          const id = c!;
          const ws = id === "lead" ? leadWs : dawWs;
          await fs.mkdir(ws, { recursive: true });
          roster.set(id, ws);
          draft.agents!.entries![id] = { workspace: ws };
          return ok(JSON.stringify({ agentId: id }));
        }
        if (a === "config" && b === "get" && c === "agents.entries") return ok(JSON.stringify(draft.agents?.entries));
        return { code: 1, stdout: "", stderr: `unhandled ${args.join(" ")}` };
      },
      mutateConfig: (async (params: { mutate: (draft: never, ctx: never) => unknown }) => {
        await params.mutate(draft as never, {} as never);
        return { changed: true };
      }) as never,
      canWriteBindAllowlist: async () => false,
      ledger: openLedger(path.join(root, "ledger.sqlite")),
      logger: { info: () => {} },
    });
    expect(result.failed).toBeUndefined();
    expect(await fs.readFile(path.join(leadWs, "skills", "lead-qa", "SKILL.md"), "utf8")).toContain("Verify final deliverable cohesion");
    expect(await fs.readFile(path.join(dawWs, "skills", "daw-pass", "SKILL.md"), "utf8")).toContain("Run scoped audio tools safely");
  });

  it("materializes PERSONA.md for standing members and backed ephemerals even without skills", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-up-persona-")));
    roots.push(root);
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-p",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "lead", role: "director", effort: "xhigh", persona: "# Director\nOwn final QA sign-off.\n" },
      specialists: [],
      ephemerals: [
        {
          id: "mixer",
          purpose: "mix stems",
          isolation: "backing",
          tools: { allow: ["daw__mix"] },
          persona: "# Mixer\nPreserve headroom at -1 dBTP.\n",
        },
      ],
      sandbox: { enabled: true },
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const manifestPath = path.join(root, "squad.json");
    await fs.writeFile(manifestPath, JSON.stringify(parsed.manifest));
    const leadWs = path.join(root, "private", "lead");
    const mixerWs = path.join(root, "private", "squad-p-eph-mixer");
    const roster = new Map<string, string>();
    const draft: HostConfigDraft = { agents: { entries: {} } };
    const { result } = await execUp(manifestPath, parsed.manifest, {
      registry: createSquadRegistry({ squadsDir: root, extraManifestPaths: () => [manifestPath] }),
      readHostConfig: () => draft,
      runClawCommand: async (args) => {
        const [a, b, c] = args;
        if (a === "agents" && b === "list") return ok(JSON.stringify([...roster].map(([id, workspace]) => ({ id, workspace }))));
        if (a === "agents" && b === "add") {
          const id = c!;
          const ws = id === "lead" ? leadWs : mixerWs;
          await fs.mkdir(ws, { recursive: true });
          roster.set(id, ws);
          draft.agents!.entries![id] = { workspace: ws };
          return ok(JSON.stringify({ agentId: id }));
        }
        if (a === "config" && b === "get" && c === "agents.entries") return ok(JSON.stringify(draft.agents?.entries));
        return { code: 1, stdout: "", stderr: `unhandled ${args.join(" ")}` };
      },
      mutateConfig: (async (params: { mutate: (draft: never, ctx: never) => unknown }) => {
        await params.mutate(draft as never, {} as never);
        return { changed: true };
      }) as never,
      canWriteBindAllowlist: async () => false,
      ledger: openLedger(path.join(root, "ledger.sqlite")),
      logger: { info: () => {} },
    });
    expect(result.failed).toBeUndefined();
    expect(result.skillsWritten).toContain("lead");
    expect(result.skillsWritten).toContain("squad-p-eph-mixer");
    expect(draft.agents?.entries?.lead?.thinkingDefault).toBe("xhigh");
    expect(await fs.readFile(path.join(leadWs, "PERSONA.md"), "utf8")).toContain("Own final QA sign-off.");
    expect(await fs.readFile(path.join(mixerWs, "PERSONA.md"), "utf8")).toContain("Preserve headroom at -1 dBTP.");
    await expect(fs.stat(path.join(leadWs, "skills", "clawsquads-member", "SKILL.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("writes zero files into member workspaces when no member skills or persona are declared", async () => {
    const { result, root } = await up({ defaults: { mode: "off" } }, { enabled: false });
    expect(result.result.failed).toBeUndefined();
    expect(result.result.skillsWritten).toEqual([]);
    expect(result.result.skillsSkipped).toEqual([]);
    const workspace = path.join(root, "host-workspace");
    expect(await fs.readdir(workspace)).toEqual([]);
  });
});

describe("execUp pipeline files in the member-writable shared folder", () => {
  const workflows = [{ id: "ship", steps: [{ id: "plan", title: "Plan it", runner: "host-one" }] }];
  const host = { defaults: { mode: "non-main" } };

  it("writes the pipeline file into a plain shared folder", async () => {
    const { result, root } = await up(host, { enabled: true }, { manifest: { workflows } });
    expect(result.result.pipelinesWritten).toEqual(["ship"]);
    expect(result.result.pipelinesSkipped).toEqual([]);
    expect(await fs.readFile(path.join(root, "shared", "pipelines", "ship.lobster"), "utf8")).toContain("plan");
  });

  it("does not follow a pipelines directory that was replaced with a symlink", async () => {
    let outside = "";
    const { result } = await up(host, { enabled: true }, {
      manifest: { workflows },
      prepare: async (root) => {
        outside = path.join(root, "outside");
        await fs.mkdir(outside, { recursive: true });
        await fs.mkdir(path.join(root, "shared"), { recursive: true });
        await fs.symlink(outside, path.join(root, "shared", "pipelines"));
      },
    });
    expect(await fs.readdir(outside)).toEqual([]);
    expect(result.result.pipelinesWritten).toEqual([]);
    expect(result.result.pipelinesSkipped.map((entry) => entry.id)).toEqual(["ship"]);
  });

  it("does not overwrite a host file through a symlinked pipeline file", async () => {
    let victim = "";
    const { result } = await up(host, { enabled: true }, {
      manifest: { workflows },
      prepare: async (root) => {
        victim = path.join(root, "victim.txt");
        await fs.writeFile(victim, "host file");
        await fs.mkdir(path.join(root, "shared", "pipelines"), { recursive: true });
        await fs.symlink(victim, path.join(root, "shared", "pipelines", "ship.lobster"));
      },
    });
    expect(await fs.readFile(victim, "utf8")).toBe("host file");
    expect(result.result.pipelinesSkipped.map((entry) => entry.id)).toEqual(["ship"]);
  });
});
