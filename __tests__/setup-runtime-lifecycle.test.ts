import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runPanelAction } from "../src/control-ui/panel/panel-actions.js";
import { openLedger } from "../src/ledger/store.js";
import { createManifestAtomic, writeManifestAtomic } from "../src/manifest/manifest-write.js";
import { bumpManifestVersion, listManifestHistory, ManifestConflictError } from "../src/manifest/squad-history.js";
import { parseSquadManifest } from "../src/manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../src/runners/claws-add-runner.js";
import { applySquadPlan } from "../src/squad/lifecycle/squad-apply.js";
import { buildSquadPlan } from "../src/squad/lifecycle/squad-plan.js";
import { resolveSquadPolicy } from "../src/squad/lifecycle/squad-provisioning.js";
import { execUp } from "../src/squad/lifecycle/squad-up-exec.js";
import { createSquadRegistry } from "../src/squad/squad-registry.js";
import { applySkillPath, resolveOperatorSkillsDir, setupSystemAgent } from "../src/squad/system-agent.js";
import { createSquadCard } from "../src/workboard/workboard-runner.js";
import { runWorkflowStart } from "../src/workflow/workboard-workflow.js";
import { harness } from "./helpers/panel-actions-harness.js";

let root: string;
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-lifecycle-")));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function installManifest(backend: "docker" | "openshell") {
  const registry = createSquadRegistry({ squadsDir: root });
  const manifestPath = path.join(root, "delivery", "squad.json");
  const parsed = parseSquadManifest({
    schemaVersion: 1, version: "1.0.0", id: "delivery", name: "Delivery",
    sharedDir: path.join(root, "shared"), privateRoot: path.join(root, "private"),
    sandbox: { enabled: true, backend },
    coordinator: { id: "planner" }, specialists: [{ id: "builder", domain: "build" }],
    workflows: [{ id: "release", steps: [
      { id: "plan", title: "Write brief", runner: "planner", outputs: ["/squad/brief.md"] },
      { id: "build", title: "Build release", runner: "builder", needs: ["plan"], inputs: ["/squad/brief.md"] },
    ] }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  expect(registry.list()).toEqual([]);
  await fs.mkdir(path.dirname(manifestPath));
  await createManifestAtomic(manifestPath, parsed.manifest);
  registry.invalidate();
  const manifest = registry.byMember("builder")?.manifest;
  if (!manifest) throw new Error("Installed squad was not found by member");
  return { registry, manifestPath, manifest };
}

// Only the host transport is simulated. Persist exactly what the plugin sends, including
// workflow keys and parent IDs, and refuse starts that violate the stored dependencies.
type Card = {
  id: string; agentId: string; status: string; notes: string; parents?: string[];
  labels: string[]; metadata: { automation: { idempotencyKey: string; workspaceAccess?: { unrestricted: boolean } } };
};

async function boardFixture() {
  const file = path.join(root, "cards.json");
  const read = async (): Promise<Card[]> => JSON.parse(await fs.readFile(file, "utf8"));
  const save = (cards: Card[]) => fs.writeFile(file, JSON.stringify(cards));
  await save([]);
  const starts: string[] = [];
  const ready = (card: Card, cards: Card[]) => card.status === "todo" &&
    (card.parents ?? []).every((id) => cards.find((parent) => parent.id === id)?.status === "done");
  const run: ClawCommandRunner = async (args) => {
    const cards = await read();
    const reply = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
    if (args.join(" ") === "workboard list --board delivery --json" || args.join(" ") === "workboard list --board delivery --include-archived --json") return reply(cards);
    if (args.join(" ") === "workboard dispatch --board delivery --json") {
      const started = cards.filter((card) => ready(card, cards));
      for (const card of started) card.status = "running";
      await save(cards);
      return reply({ started: started.map((card) => card.id) });
    }
    if (args[0] !== "gateway" || args[1] !== "call") throw new Error("Unexpected host command");
    const params = JSON.parse(args[4]!);
    if (args[2] === "workboard.cards.create" && params.boardId === "delivery") {
      const { idempotencyKey, ...fields } = params;
      const card = { ...fields, id: String(cards.length + 1), status: fields.status ?? "todo",
        metadata: { automation: { idempotencyKey } } };
      await save([...cards, card]);
      return reply({ card });
    }
    if (args[2] === "workboard.cards.start") {
      const card = cards.find((item) => item.id === params.id);
      starts.push(params.id);
      if (!card || !ready(card, cards)) {
        return { code: 1, stdout: "", stderr: "Card is not ready" };
      }
      card.status = "running";
      await save(cards);
      return reply({ card });
    }
    throw new Error("Unexpected gateway method: " + args[2]);
  };
  return { run, read, save, starts };
}

describe("Setup and runtime lifecycle", () => {
  it.each(["linked directory", "missing", "broken link", "linked file", "linked skills directory"] as const)(
    "handles a host workspace with a %s",
    async (kind) => {
      const workspace = path.join(root, "host-workspace");
      const target = path.join(root, "target");
      const outside = path.join(root, "outside");
      if (kind === "linked directory" || kind === "linked skills directory") await fs.mkdir(target);
      if (kind === "linked file") await fs.writeFile(target, "Not a directory");
      if (kind !== "missing") await fs.symlink(target, workspace);
      if (kind === "linked skills directory") {
        await fs.mkdir(outside);
        await fs.symlink(outside, path.join(target, "skills"));
      }
      const skillSrc = path.join(root, "src-skills", "lead-check");
      await fs.mkdir(skillSrc, { recursive: true });
      await fs.writeFile(
        path.join(skillSrc, "SKILL.md"),
        "---\nname: lead-check\ndescription: Verify release gates\n---\nCheck outputs.\n",
        "utf8",
      );
      const parsed = parseSquadManifest({
        schemaVersion: 1, id: "attached", sharedDir: path.join(root, "shared"),
        privateRoot: path.join(root, "private"), sandbox: { enabled: false },
        coordinator: { id: "lead", role: "planner", source: "host", skills: ["src-skills/lead-check"] }, specialists: [],
      });
      if (!parsed.ok) throw new Error(parsed.errors.join("; "));
      const manifestPath = path.join(root, "squad.json");
      await createManifestAtomic(manifestPath, parsed.manifest);
      const draft = { agents: { entries: { lead: { workspace } } } };
      const ledger = openLedger(path.join(root, "ledger.sqlite"));
      try {
        const { result } = await execUp(manifestPath, parsed.manifest, {
          registry: createSquadRegistry({ squadsDir: root, extraManifestPaths: () => [manifestPath] }),
          readHostConfig: () => draft,
          runClawCommand: async ([command, action, key]) => {
            let output: unknown;
            if (command === "agents" && action === "list") output = [{ id: "lead", workspace }];
            else if (command === "config" && action === "get" && key === "agents.entries") output = draft.agents.entries;
            else throw new Error("Unexpected host call");
            return { code: 0, stdout: JSON.stringify(output), stderr: "" };
          },
          mutateConfig: (async (params: { mutate: (value: unknown, context: unknown) => unknown }) => {
            await params.mutate(draft, {});
            return { changed: true };
          }) as never,
          canWriteBindAllowlist: async () => false, ledger, logger: { info: () => {} },
        });
        if (kind === "linked directory") {
          expect(result.skillsWritten).toEqual(["lead"]);
          expect(result.skillsSkipped).toEqual([]);
          expect(await fs.readFile(path.join(target, "skills", "lead-check", "SKILL.md"), "utf8")).toMatch(/name: lead-check/);
          await expect(fs.stat(path.join(target, "skills", "clawsquads-member", "SKILL.md"))).rejects.toMatchObject({ code: "ENOENT" });
        } else {
          const id = kind === "linked skills directory" ? "lead:src-skills/lead-check" : "lead";
          const reason = kind === "linked skills directory" ? /could not materialize/i : /host workspace/i;
          expect(result.skillsSkipped).toContainEqual({ id, reason: expect.stringMatching(reason) });
          expect(result.skillsWritten).not.toContain("lead");
          if (kind === "linked skills directory") expect(await fs.readdir(outside)).toEqual([]);
          if (kind === "linked file") expect(await fs.readFile(target, "utf8")).toBe("Not a directory");
          if (kind === "missing" || kind === "broken link") {
            await expect(fs.stat(workspace)).rejects.toMatchObject({ code: "ENOENT" });
            await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
          }
        }
        if (kind !== "missing") expect(await fs.readlink(workspace)).toBe(target);
      } finally {
        ledger.close();
      }
    },
  );

  it("installs and upgrades the packaged skill once, respecting a denied tool", async () => {
    const workspace = path.join(root, "operator");
    const config = path.join(root, "host.json");
    const defaults = { systemAgent: { agentId: "operator" } };
    const setup = () => setupSystemAgent({
      run: async (args) => {
        expect(args).toEqual(["agents", "list", "--json"]);
        return { code: 0, stdout: JSON.stringify([{ id: "operator", workspace }]), stderr: "" };
      },
      readHostConfig: () => JSON.parse(readFileSync(config, "utf8")),
      mutateConfig: async () => { throw new Error("Unexpected configuration write"); },
    });
    const skill = applySkillPath(workspace);
    await fs.writeFile(config, JSON.stringify({ agents: { defaults, entries: {
      operator: { tools: { deny: ["squad_apply"] } },
    } } }));
    expect(await setup()).toMatchObject({ ok: false, errors: [expect.stringMatching(/deny/i)] });
    await expect(fs.stat(skill)).rejects.toMatchObject({ code: "ENOENT" });

    await fs.writeFile(config, JSON.stringify({ agents: { defaults } }));
    const packaged = await fs.readFile(path.join(resolveOperatorSkillsDir(), "apply-squad", "SKILL.md"), "utf8");
    for (const phase of ["install", "upgrade"]) {
      if (phase === "upgrade") await fs.writeFile(skill, "Previous release");
      expect(await setup()).toMatchObject({ ok: true, granted: false, skill: { state: "written" } });
      expect(await fs.readFile(skill, "utf8")).toBe(packaged);
      const before = await fs.stat(skill);
      expect(await setup()).toMatchObject({ ok: true, skill: { state: "kept" } });
      expect(await fs.stat(skill)).toMatchObject({ ino: before.ino, mtimeMs: before.mtimeMs });
    }
  });

  it("preserves an edited charter on reinstallation and dispatches only the ready child", async () => {
    const { manifest, manifestPath } = await installManifest("docker");
    const plan = buildSquadPlan(manifest);
    const charter = path.join(manifest.sharedDir, "SQUAD.md");
    expect((await applySquadPlan(plan)).files).toContainEqual({ target: charter, state: "created" });
    await fs.appendFile(charter, "\nLocal review notes\n");
    const edited = await fs.readFile(charter, "utf8");
    expect((await applySquadPlan(plan)).files).toContainEqual({ target: charter, state: "existing" });
    expect(await fs.readFile(charter, "utf8")).toBe(edited);

    const board = await boardFixture();
    const { deps } = harness({ run: board.run, createLinkedCard: createSquadCard, manifestPath }, manifest);
    expect(await runPanelAction(deps, "workflow-start", { workflowId: "release" })).toMatchObject({ started: ["plan"] });
    const dispatch = () => runPanelAction(deps, "dispatch", { confirm: true });
    expect(await dispatch()).toMatchObject({ ok: true, started: 0 });
    const cards = await board.read();
    cards[0]!.status = "done";
    await board.save(cards);
    expect(await dispatch()).toMatchObject({ ok: true, started: 1 });
    expect((await board.read()).map((card) => card.status)).toEqual(["done", "running"]);
    expect(await dispatch()).toMatchObject({ ok: true, started: 0 });
  });

  it("leaves a restricted OpenShell child queued without sending a start request", async () => {
    const { manifest, manifestPath } = await installManifest("openshell");
    manifest.board = { adapter: "openclaw" };
    const board = await boardFixture();
    const { patch } = resolveSquadPolicy(manifest, {});
    const { deps } = harness({
      run: board.run, createLinkedCard: createSquadCard, manifestPath, readHostConfig: () => patch,
    }, manifest);
    const start = () => runWorkflowStart(deps, manifest, { workflowId: "release" });
    expect(await start()).toMatchObject({ started: ["plan"] });
    const cards = await board.read();
    cards[0]!.status = "done";
    cards[1]!.metadata.automation.workspaceAccess = { unrestricted: false };
    await board.save(cards);
    expect(await start()).toMatchObject({
      started: [], startFailures: [{ stepId: "build", error: expect.stringMatching(/local workspace confinement/i) }],
    });
    expect(board.starts).toEqual([cards[0]!.id]);
    expect(await board.read()).toEqual(cards);
  });

  it("serializes competing upgrades, rejects stale edits and refreshes cached readers", async () => {
    const { registry, manifestPath, manifest } = await installManifest("docker");
    const base = (await listManifestHistory(manifestPath)).current!;
    // Read both before and after each writer takes its turn. A burst of reads at
    // startup alone could finish before the first writer has acquired the lock.
    const snapshot = async (minimumPatch: number) => {
      const value = JSON.parse(await fs.readFile(manifestPath, "utf8"));
      expect(value).toMatchObject({ id: "delivery", version: expect.stringMatching(/^1\.0\.[0-4]$/) });
      expect(Number(value.version.split(".")[2])).toBeGreaterThanOrEqual(minimumPatch);
      expect(registry.byMember("builder")?.manifest?.id).toBe("delivery");
    };
    const writes = Array.from({ length: 4 }, async () => {
      const result = await bumpManifestVersion(manifestPath, "patch");
      await snapshot(Number(result.to.split(".")[2]));
      return result;
    });
    const reads = Array.from({ length: 4 }, () => snapshot(0));
    const [results] = await Promise.all([Promise.all(writes), Promise.all(reads)]);
    expect(results.map((v) => v.to).sort()).toEqual(["1.0.1", "1.0.2", "1.0.3", "1.0.4"]);
    await expect(writeManifestAtomic(manifestPath, manifest, { baseDigest: base.digest }))
      .rejects.toBeInstanceOf(ManifestConflictError);
    registry.invalidate();
    const current = registry.get("delivery")!.manifest!;
    expect(current.version).toBe("1.0.4");
    await writeManifestAtomic(manifestPath, current);
    expect((await listManifestHistory(manifestPath)).current?.rev).toBe(base.rev + 4);

    // Simulate an editor on a filesystem with coarse timestamps and a same-size replacement.
    const fixed = new Date("2025-01-01T00:00:00Z");
    await fs.utimes(manifestPath, fixed, fixed);
    expect(registry.byMember("planner")?.manifest?.name).toBe("Delivery");
    await writeManifestAtomic(manifestPath, { ...current, name: "Shipping" });
    await fs.utimes(manifestPath, fixed, fixed);
    registry.invalidate();
    expect(registry.byMember("planner")?.manifest?.name).toBe("Shipping");
  }, 8_000);

  it.each(["docker", "openshell"] as const)("dispatches linked %s steps once and resumes after completion", async (backend) => {
    const { manifestPath, manifest } = await installManifest(backend);
    // This fixture exercises OpenClaw Workboard's handoff and start commands.
    manifest.board = { adapter: "openclaw" };
    const { patch } = resolveSquadPolicy(manifest, {});
    const sandbox = patch.agents.entries.builder?.sandbox;
    expect(sandbox).toMatchObject({ mode: "all", scope: "session", backend });
    if (backend === "docker") {
      expect(sandbox?.docker?.binds).toEqual([`${manifest.sharedDir}:/squad:rw`]);
    } else {
      expect(sandbox?.docker).toBeUndefined();
    }
    const board = await boardFixture();
    const { deps } = harness({ run: board.run, createLinkedCard: createSquadCard, manifestPath }, manifest);
    const start = () => runWorkflowStart(deps, manifest, { workflowId: "release" });
    expect(await start()).toMatchObject({ ok: true, run: 1, started: ["plan"], startFailures: [] });
    const cards = await board.read();
    expect(cards).toMatchObject([
      { agentId: "planner", status: "running" },
      { agentId: "builder", status: "todo", parents: [cards[0]!.id] },
    ]);
    if (backend === "openshell") {
      expect(cards[0]!.notes).toContain("Required attachments: brief.md");
      expect(cards[1]!.notes).toContain("Inputs: brief.md");
      expect(cards[1]!.notes).not.toContain("/squad/");
    } else {
      expect(cards[0]!.notes).toContain("Outputs: /squad/brief.md");
      expect(cards[1]!.notes).toContain("Inputs: /squad/brief.md");
      expect(cards[0]!.notes).not.toContain("Required attachments:");
    }
    expect(await start()).toMatchObject({ created: [], started: [], startFailures: [] });
    cards[0]!.status = "done";
    await board.save(cards);
    expect(await start()).toMatchObject({ created: [], started: ["build"], startFailures: [] });
    expect((await board.read()).map((card) => card.status)).toEqual(["done", "running"]);
  }, 5_000);
});
