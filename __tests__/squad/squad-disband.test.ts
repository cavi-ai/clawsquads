// Disbanding a squad keeps every member as an agent: workspaces stay, the squad's marks leave them.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runPanelAction } from "../../src/control-ui/panel/panel-actions.js";
import { openLedger } from "../../src/ledger/store.js";
import { listFirstClassMembers, parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { writeMemberNotes } from "../../src/profiles/member/member-note.js";
import { MEMBER_SKILL_PATH, renderMemberSkill, writeMemberSkill } from "../../src/profiles/member/member-skill.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { applyMemberConfigPatch, type HostConfigDraft } from "../../src/squad/squad-config-patch.js";
import { disbandSquad } from "../../src/squad/lifecycle/squad-disband.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { resolveSquadPolicy } from "../../src/squad/lifecycle/squad-provisioning.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { execUp } from "../../src/squad/lifecycle/squad-up-exec.js";
import { renderSquadPipeline } from "../../src/workflow/lobster/lobster-pipeline.js";
import { cliHarness } from "../helpers/cli-harness.js";

const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });
const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

const AGENTS = "# AGENTS.md\n\nMy own rules.\n";
const IDENTITY = "# IDENTITY.md\n\n- **Name:** Vale\n";
const exists = (target: string) => fs.stat(target).then(() => true, () => false);

/** A squad on disk: one created member whose workspace is inside the squad folder, one attached host agent outside it. */
async function squadOnDisk() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-disband-")));
  roots.push(root);
  const squadsDir = path.join(root, "squads");
  const squadDir = path.join(squadsDir, "alpha");
  const leadWs = path.join(squadDir, "private", "alpha-lead");
  const valeWs = path.join(root, "host", "vale");
  const shared = path.join(squadDir, "shared");
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "alpha",
    name: "Alpha",
    sharedDir: shared,
    privateRoot: path.join(squadDir, "private"),
    coordinator: { id: "alpha-lead", role: "planner" },
    specialists: [{ id: "vale", source: "host", role: "media lead" }],
    workflows: [{ id: "ship", steps: [{ id: "review", title: "Review", runner: "alpha-lead" }] }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const manifest: SquadManifest = parsed.manifest;
  const manifestPath = path.join(squadDir, "squad.json");
  for (const dir of [leadWs, valeWs, path.join(shared, "pipelines"), path.join(squadDir, ".history")]) await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  await fs.writeFile(path.join(squadDir, ".history", "squad.000001.json"), "{}");
  const charter = buildSquadPlan(manifest).actions.find((action) => action.kind === "file" && action.target === path.join(shared, "SQUAD.md"));
  if (!charter || !("contents" in charter)) throw new Error("Missing squad charter");
  await fs.writeFile(charter.target, charter.contents);
  await fs.writeFile(path.join(shared, "pipelines", "ship.lobster"), renderSquadPipeline(manifest, manifest.workflows![0]!));
  for (const member of listFirstClassMembers(manifest)) {
    const ws = member.id === "vale" ? valeWs : leadWs;
    await fs.writeFile(path.join(ws, "AGENTS.md"), AGENTS);
    await fs.writeFile(path.join(ws, "IDENTITY.md"), IDENTITY);
    await fs.writeFile(path.join(ws, "MEMORY.md"), "what I learned\n");
    await writeMemberNotes(ws, manifest, member);
    await writeMemberSkill(ws, renderMemberSkill(manifest, member));
  }
  const roster = [{ id: "alpha-lead", workspace: leadWs }, { id: "vale", workspace: valeWs }];
  const run = async (args: string[]) => {
    if (args[0] === "automations" && args[1] === "list") return ok('{"jobs":[]}');
    return args[0] === "agents" && args[1] === "list" ? ok(JSON.stringify(roster)) : { code: 1, stdout: "", stderr: "unhandled" };
  };
  return { root, squadsDir, squadDir, leadWs, valeWs, shared, manifest, manifestPath, run };
}

describe("disbandSquad", () => {
  it("keeps every agent's workspace, takes the squad section and skill out, and removes the squad's own files", async () => {
    const s = await squadOnDisk();
    await fs.writeFile(path.join(s.shared, "deliverable.md"), "the work\n");
    expect(await fs.readFile(path.join(s.leadWs, "AGENTS.md"), "utf8")).toContain("the coordinator of the `alpha` squad");
    const draft: HostConfigDraft = { agents: { entries: { "alpha-lead": { subagents: { allowAgents: ["vale"] } } } } };
    const writes: unknown[] = [];
    const result = await disbandSquad(
      {
        run: s.run,
        mutateConfig: async (params) => {
          writes.push(params.writeOptions);
          params.mutate(draft as Record<string, unknown>);
        },
      },
      s.manifest,
      s.squadDir,
    );

    expect(result.agents).toEqual(["alpha-lead", "vale"]);
    expect(result.config).toBe("removed");
    expect(writes).toEqual([{ allowConfigSizeDrop: true }]);
    expect(draft.agents?.entries?.["alpha-lead"]?.subagents).toBeUndefined();
    for (const ws of [s.leadWs, s.valeWs]) {
      expect(await fs.readFile(path.join(ws, "AGENTS.md"), "utf8")).toBe(AGENTS);
      expect(await fs.readFile(path.join(ws, "IDENTITY.md"), "utf8")).toBe(IDENTITY);
      expect(await fs.readFile(path.join(ws, "MEMORY.md"), "utf8")).toBe("what I learned\n");
      expect(await exists(path.join(ws, MEMBER_SKILL_PATH))).toBe(false);
    }
    expect(result.cleaned).toEqual(expect.arrayContaining(["alpha-lead: AGENTS.md", "alpha-lead: IDENTITY.md", `vale: ${MEMBER_SKILL_PATH}`]));
    expect(await exists(s.manifestPath)).toBe(false);
    expect(await exists(path.join(s.squadDir, ".history"))).toBe(false);
    expect(await exists(path.join(s.shared, "SQUAD.md"))).toBe(false);
    expect(await exists(path.join(s.shared, "pipelines"))).toBe(false);
    expect(await fs.readFile(path.join(s.shared, "deliverable.md"), "utf8")).toBe("the work\n");
    expect(result.kept).toEqual([s.leadWs, s.shared]);
  });

  it("removes the whole squad folder when no agent lives in it and the shared folder holds nothing of the squad's work", async () => {
    const s = await squadOnDisk();
    await fs.rm(s.leadWs, { recursive: true });
    const result = await disbandSquad({ run: s.run }, s.manifest, s.squadDir);
    expect(result.kept).toEqual([]);
    expect(result.config).toBe("left");
    expect(result.skipped).toEqual([{ id: "alpha-lead", reason: "its workspace is not on disk" }]);
    expect(await exists(s.squadDir)).toBe(false);
    expect(await fs.readFile(path.join(s.valeWs, "AGENTS.md"), "utf8")).toBe(AGENTS);
  });

  it("keeps a created member's workspace when the host roster cannot be read", async () => {
    const s = await squadOnDisk();
    const result = await disbandSquad({
      run: (args) => args[0] === "automations" ? s.run(args) : Promise.resolve({ code: 1, stdout: "", stderr: "gateway down" }),
    }, s.manifest, s.squadDir);
    expect(result.kept).toEqual([s.leadWs]);
    expect(await fs.readFile(path.join(s.leadWs, "AGENTS.md"), "utf8")).toBe(AGENTS);
    expect(result.skipped).toEqual([{ id: "vale", reason: "the host roster reports no workspace" }]);
  });

  it("keeps unrelated files inside the squad home and shared pipeline folder", async () => {
    const s = await squadOnDisk();
    const privateNote = path.join(s.squadDir, "private", "retained-note.md");
    const customPipeline = path.join(s.shared, "pipelines", "custom.lobster");
    await fs.writeFile(privateNote, "retained note");
    await fs.writeFile(customPipeline, "custom workflow");
    await disbandSquad({ run: s.run }, s.manifest, s.squadDir);
    expect(await exists(s.manifestPath)).toBe(false);
    expect(await fs.readFile(privateNote, "utf8")).toBe("retained note");
    expect(await fs.readFile(customPipeline, "utf8")).toBe("custom workflow");
  });

  it("clears this squad's schedules before deleting the manifest and leaves unrelated automations", async () => {
    const s = await squadOnDisk();
    const jobs = [
      { id: "current", declarationKey: "clawsquads:workflow:alpha:ship" },
      { id: "old", declarationKey: "clawsquads:workflow:alpha:renamed", enabled: false },
      { id: "other", declarationKey: "clawsquads:workflow:alpha-two:ship" },
    ];
    let refuse = true;
    const run = async (args: string[]) => {
      if (args[0] === "automations" && args[1] === "list") return ok(JSON.stringify({ jobs }));
      if (args[0] === "automations" && args[1] === "rm") {
        if (refuse) return { code: 1, stdout: "", stderr: "automation unavailable" };
        jobs.splice(jobs.findIndex((job) => job.id === args[2]), 1);
        return ok("{}");
      }
      return s.run(args);
    };
    await expect(disbandSquad({ run }, s.manifest, s.squadDir)).rejects.toThrow(/automation unavailable/);
    expect(await exists(s.manifestPath)).toBe(true);
    refuse = false;
    await disbandSquad({ run }, s.manifest, s.squadDir);
    expect(await exists(s.manifestPath)).toBe(false);
    expect(jobs.map(({ id }) => id)).toEqual(["other"]);
  });

  it("normalizes sharedDir with a trailing slash during provisioning and disband", async () => {
    const s = await squadOnDisk();
    const slashManifest: SquadManifest = { ...s.manifest, sharedDir: `${s.shared}/`, sandbox: { enabled: true, backend: "docker" } };
    const hostConfig: HostConfigDraft = { agents: { entries: {} } };
    const policy = resolveSquadPolicy(slashManifest, hostConfig);
    expect(policy.patch.agents.entries["alpha-lead"]?.memory?.search.extraPaths).toEqual([s.shared]);
    applyMemberConfigPatch(hostConfig, policy.patch, { writeBindAllowlist: true, attachedIds: policy.attachedIds });
    expect(hostConfig.agents?.entries?.["alpha-lead"]?.sandbox?.docker?.binds).toEqual([`${s.shared}:${slashManifest.sharedMount}:rw`]);
    expect(hostConfig.agents?.entries?.["alpha-lead"]?.memory?.search?.extraPaths).toEqual([s.shared]);

    await disbandSquad({
      run: s.run,
      mutateConfig: async (params) => {
        params.mutate(hostConfig as Record<string, unknown>);
      },
    }, slashManifest, s.squadDir);
    expect(hostConfig.agents?.entries?.["alpha-lead"]?.sandbox?.docker).toBeUndefined();
    expect(hostConfig.agents?.entries?.["alpha-lead"]?.memory).toBeUndefined();
  });
});

describe("remove-squad action", () => {
  it("disbands the squad and leaves a created member's workspace on disk", async () => {
    const s = await squadOnDisk();
    const registry = createSquadRegistry({ squadsDir: s.squadsDir });
    const deps = {
      run: s.run,
      getManifest: () => s.manifest,
      manifestPath: s.manifestPath,
      registry,
      liveSwapRefusal: async () => undefined,
      identitySet: async () => ({ ok: true as const, manifest: s.manifest, host: "written" }),
      upsertBoard: async () => ({ ok: true as const, board: { id: "alpha" } }),
      createCard: async () => ({ ok: true as const, cardId: "c1" }),
      createLinkedCard: async () => ({ ok: true as const, cardId: "c1" }),
      mkdir: async () => undefined,
      writeNewFile: async () => {},
      getLiveCards: async () => [],
    };
    const result = await runPanelAction(deps, "remove-squad", { confirm: true });
    expect(result).toMatchObject({ ok: true, removed: "alpha", agents: ["alpha-lead", "vale"], kept: [s.leadWs] });
    expect(registry.get("alpha")).toBeUndefined();
    expect(await fs.readFile(path.join(s.leadWs, "MEMORY.md"), "utf8")).toBe("what I learned\n");
    expect(await fs.readFile(path.join(s.leadWs, "AGENTS.md"), "utf8")).toBe(AGENTS);
  });

  it("refuses while the gateway has work in flight and changes nothing", async () => {
    const s = await squadOnDisk();
    const registry = createSquadRegistry({ squadsDir: s.squadsDir });
    const before = await fs.readFile(path.join(s.leadWs, "AGENTS.md"), "utf8");
    const result = await runPanelAction(
      {
        run: s.run, getManifest: () => s.manifest, manifestPath: s.manifestPath, registry,
        mutateConfig: async () => { throw new Error("must not write"); },
        liveSwapRefusal: async () => "the gateway is busy",
        identitySet: async () => ({ ok: true as const, manifest: s.manifest, host: "written" }),
        upsertBoard: async () => ({ ok: true as const, board: { id: "alpha" } }),
        createCard: async () => ({ ok: true as const, cardId: "c1" }),
        createLinkedCard: async () => ({ ok: true as const, cardId: "c1" }),
        mkdir: async () => undefined, writeNewFile: async () => {}, getLiveCards: async () => [],
      },
      "remove-squad",
      { confirm: true },
    );
    expect(result).toEqual({ ok: false, errors: ["the gateway is busy"] });
    expect(await exists(s.manifestPath)).toBe(true);
    expect(await fs.readFile(path.join(s.leadWs, "AGENTS.md"), "utf8")).toBe(before);
  });
});

describe("clawsquads disband", () => {
  it("needs --yes, then keeps the agents and removes the squad", async () => {
    const s = await squadOnDisk();
    const out: unknown[] = [];
    const cli = cliHarness(
      {
        writeJson: (value) => out.push(value),
        registry: createSquadRegistry({ squadsDir: s.squadsDir }),
        runClawCommand: s.run,
        mutateConfig: (async (params: { mutate: (draft: never, ctx: never) => unknown }) => {
          await params.mutate({ agents: { entries: {} } } as never, {} as never);
          return { changed: true };
        }) as never,
      },
      { squadsDir: s.squadsDir },
    );
    await expect(cli.run("clawsquads disband", { squad: "alpha", json: true })).rejects.toThrow(/keeps its agents \(alpha-lead, vale\).*--yes/);
    expect(await exists(s.manifestPath)).toBe(true);
    await cli.run("clawsquads disband", { squad: "alpha", yes: true, json: true });
    expect(out).toEqual([expect.objectContaining({ ok: true, removed: "alpha", agents: ["alpha-lead", "vale"], config: "removed", kept: [s.leadWs] })]);
    expect(await exists(s.manifestPath)).toBe(false);
    expect(await fs.readFile(path.join(s.valeWs, "AGENTS.md"), "utf8")).toBe(AGENTS);
    await expect(cli.run("clawsquads disband", { squad: "alpha", yes: true })).rejects.toThrow(/no squad "alpha"/);
  });
});

describe("up then disband", () => {
  it("up writes the squad section into the files the host seeded, and disband restores them byte for byte", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-up-note-")));
    roots.push(root);
    const squadDir = path.join(root, "squads", "crew");
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "crew",
      name: "Crew",
      sharedDir: path.join(squadDir, "shared"),
      privateRoot: path.join(squadDir, "private"),
      coordinator: { id: "lead", role: "director" },
      specialists: [],
      sandbox: { enabled: false },
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    await fs.mkdir(squadDir, { recursive: true });
    const manifestPath = path.join(squadDir, "squad.json");
    await fs.writeFile(manifestPath, JSON.stringify(parsed.manifest));
    const leadWs = path.join(squadDir, "private", "lead");
    const roster = new Map<string, string>();
    const draft: HostConfigDraft = { agents: { entries: {} } };
    const run = async (args: string[]) => {
      const [a, b, c] = args;
      if (a === "automations" && b === "list") return ok('{"jobs":[]}');
      if (a === "agents" && b === "list") return ok(JSON.stringify([...roster].map(([id, workspace]) => ({ id, workspace }))));
      if (a === "agents" && b === "add") {
        await fs.mkdir(leadWs, { recursive: true });
        await fs.writeFile(path.join(leadWs, "AGENTS.md"), AGENTS);
        await fs.writeFile(path.join(leadWs, "IDENTITY.md"), IDENTITY);
        roster.set(c!, leadWs);
        draft.agents!.entries![c!] = { workspace: leadWs };
        return ok(JSON.stringify({ agentId: c }));
      }
      if (a === "config" && b === "get" && c === "agents.entries") return ok(JSON.stringify(draft.agents?.entries));
      return { code: 1, stdout: "", stderr: `unhandled ${args.join(" ")}` };
    };
    const mutateConfig = (async (params: { mutate: (draft: never, ctx: never) => unknown }) => {
      await params.mutate(draft as never, {} as never);
      return { changed: true };
    }) as never;
    const { result } = await execUp(manifestPath, parsed.manifest, {
      registry: createSquadRegistry({ squadsDir: path.join(root, "squads") }),
      readHostConfig: () => draft,
      runClawCommand: run,
      mutateConfig,
      canWriteBindAllowlist: async () => false,
      ledger: openLedger(path.join(root, "ledger.sqlite")),
      logger: { info: () => {} },
    });
    expect(result.failed).toBeUndefined();
    expect(result.skillsWritten).toContain("lead");
    const agents = await fs.readFile(path.join(leadWs, "AGENTS.md"), "utf8");
    expect(agents.startsWith(AGENTS)).toBe(true);
    expect(agents).toContain("You are `lead`, the coordinator of the `crew` squad, working as director.");
    expect(await fs.readFile(path.join(leadWs, "IDENTITY.md"), "utf8")).toContain("- **Squad:** Crew (`crew`), coordinator, director");

    const disbanded = await disbandSquad({ run, mutateConfig }, parsed.manifest, await fs.realpath(squadDir));
    expect(disbanded.agents).toEqual(["lead"]);
    expect(await fs.readFile(path.join(leadWs, "AGENTS.md"), "utf8")).toBe(AGENTS);
    expect(await fs.readFile(path.join(leadWs, "IDENTITY.md"), "utf8")).toBe(IDENTITY);
    expect(await exists(manifestPath)).toBe(false);
    expect(draft.agents?.entries?.lead?.workspace).toBe(leadWs);
  });
});
