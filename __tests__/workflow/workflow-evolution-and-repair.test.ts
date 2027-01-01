import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runWorkflowPropose, runWorkflowRefine } from "../../src/actions/workflow-actions.js";
import {
  runWorkflowLobsterDiscardCheckpoint,
  finishWorkflowPathRepair,
  runWorkflowRepairPaths,
} from "../../src/actions/workflow-repair-actions.js";
import type { PanelActionDeps } from "../../src/actions/types.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { openclawCliRunner } from "../../src/runners/claws-add-runner.js";
import { resumeSquadLobsterWorkflow } from "../../src/workflow/lobster/lobster-runner.js";
import { activeLobsterMarkerPath, openLobsterRunConflict, squadLobsterStateDir, workflowRevision } from "../../src/workflow/workflow-run.js";
import { repairHandoffError } from "../../src/workflow/verify-path-repair.js";

const tempDirs: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  while (tempDirs.length) await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeManifest(overrides: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "lead" },
    specialists: [{ id: "writer", domain: "docs" }],
    projects: [{ id: "web", name: "Web app", path: "/srv/projects/web" }],
    workflows: [
      {
        id: "release-docs",
        name: "Release docs",
        goal: "Draft and publish release notes",
        project: "web",
        engine: "lobster",
        dir: "/srv/squads/alpha/shared/workflows/release-docs",
        steps: [
          {
            id: "draft",
            title: "Draft notes",
            runner: "writer",
            outputs: ["runs/draft.md"],
            check: "Draft exists",
          },
          {
            id: "publish",
            title: "Publish notes",
            runner: "lead",
            needs: ["draft"],
            inputs: ["runs/draft.md"],
            approval: { prompt: "Approve publish?" },
          },
        ],
      },
    ],
    ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

function agentReply(payload: unknown): ClawCommandResult {
  return {
    code: 0,
    stdout: JSON.stringify({ result: { payloads: [{ text: JSON.stringify(payload) }] } }),
    stderr: "",
  };
}

function makeDeps(manifest: SquadManifest, run: PanelActionDeps["run"]): PanelActionDeps {
  return {
    run,
    getManifest: () => manifest,
    manifestPath: "/srv/squads/alpha/squad.json",
    identitySet: vi.fn(),
    upsertBoard: vi.fn(),
    createCard: vi.fn(),
    createLinkedCard: vi.fn(),
    mkdir: vi.fn(),
    writeNewFile: vi.fn(),
    getLiveCards: vi.fn(async () => []),
  } as unknown as PanelActionDeps;
}

describe("openLobsterRunConflict cross-workflow isolation", () => {
  it("ignores checkpoints for unrelated workflows and still refuses corrupt or same-workflow checkpoints", async () => {
    const stateDir = await makeTempDir("cs-lob-conflict-");
    const cpDir = path.join(stateDir, "checkpoints");
    await fs.mkdir(cpDir, { recursive: true });
    await fs.writeFile(path.join(cpDir, "other-a.json"), JSON.stringify({ squadId: "squad-alpha", workflowId: "other-wf", revision: "r1" }));
    await fs.writeFile(path.join(cpDir, "other-b.json"), JSON.stringify({ workflowId: "another-wf", revision: "r2" }));

    await expect(openLobsterRunConflict(stateDir, "squad-alpha", "release-docs")).resolves.toBeUndefined();

    await fs.writeFile(path.join(cpDir, "same.json"), JSON.stringify({
      squadId: "squad-alpha", workflowId: "release-docs", revision: "rev-1", resumeToken: "paused",
      gatewayUrl: "http://127.0.0.1:18789", pipelinePath: path.join(stateDir, "release-docs.lobster"), pendingSteps: ["publish"],
    }));
    await expect(openLobsterRunConflict(stateDir, "squad-alpha", "release-docs", "rev-1")).resolves.toBeUndefined();
    await expect(openLobsterRunConflict(stateDir, "squad-alpha", "release-docs", "rev-2")).resolves.toContain(
      "Workflow release-docs already has a Lobster run awaiting approval (same.json).",
    );

    await fs.writeFile(path.join(cpDir, "corrupt.json"), "{");
    await expect(openLobsterRunConflict(stateDir, "squad-alpha", "release-docs")).resolves.toContain(
      "Cannot verify Lobster checkpoint corrupt.json for squad squad-alpha. Check its contents and permissions, or discard the stale checkpoint before retrying.",
    );
  });

  it("keeps readLobsterActiveMarker strict about squadId and workflowId on active markers", async () => {
    const stateDir = await makeTempDir("cs-lob-marker-");
    const markerPath = activeLobsterMarkerPath(stateDir, "release-docs");
    await fs.mkdir(path.dirname(markerPath), { recursive: true });
    await fs.writeFile(markerPath, JSON.stringify({ workflowId: "release-docs", ownerPid: process.pid, ownerStartedAt: 0 }));

    await expect(openLobsterRunConflict(stateDir, "squad-alpha", "release-docs")).resolves.toContain(
      "Cannot verify the active Lobster run for release-docs.",
    );
  });
});

describe("runWorkflowLobsterDiscardCheckpoint", () => {
  it("guards confirm, path traversal, active markers, and discards stale/corrupt checkpoints", async () => {
    const root = await makeTempDir("cs-lob-discard-");
    vi.stubEnv("OPENCLAW_STATE_DIR", root);
    const manifest = makeManifest();
    const deps = makeDeps(manifest, vi.fn());
    const stateDir = squadLobsterStateDir(manifest.id);
    const cpDir = path.join(stateDir, "checkpoints");
    const activeDir = path.join(stateDir, "active");
    await fs.mkdir(cpDir, { recursive: true });
    await fs.mkdir(activeDir, { recursive: true });
    const badCp = path.join(cpDir, "damaged.json");
    await fs.writeFile(badCp, "{");

    await expect(runWorkflowLobsterDiscardCheckpoint(deps, manifest, { checkpointFile: "damaged.json" }))
      .resolves.toEqual({ ok: false, errors: ["workflow-lobster-discard-checkpoint needs confirm: true"] });

    for (const badName of ["../damaged.json", "sub/damaged.json", "..json", "damaged.txt", ""]) {
      await expect(runWorkflowLobsterDiscardCheckpoint(deps, manifest, { confirm: true, checkpointFile: badName }))
        .resolves.toMatchObject({ ok: false });
    }

    const activePath = activeLobsterMarkerPath(stateDir, "release-docs");
    await fs.writeFile(activePath, JSON.stringify({
      squadId: manifest.id, workflowId: "release-docs", ownerPid: process.pid, ownerStartedAt: performance.timeOrigin,
    }));
    await expect(runWorkflowLobsterDiscardCheckpoint(deps, manifest, { confirm: true, checkpointFile: "damaged.json" }))
      .resolves.toEqual({ ok: false, errors: ["Wait for the active Lobster process to finish before discarding checkpoints."] });

    await fs.writeFile(activePath, "{");
    await expect(runWorkflowLobsterDiscardCheckpoint(deps, manifest, { confirm: true, checkpointFile: "damaged.json" }))
      .resolves.toEqual({ ok: false, errors: ["Wait for the active Lobster process to finish before discarding checkpoints."] });

    await fs.writeFile(activePath, JSON.stringify({
      squadId: manifest.id, workflowId: "release-docs", ownerPid: process.pid, ownerStartedAt: 0,
    }));
    await expect(runWorkflowLobsterDiscardCheckpoint(deps, manifest, { confirm: true, checkpointFile: "damaged.json" }))
      .resolves.toEqual({ ok: true, discarded: "damaged.json" });
    await expect(fs.stat(badCp)).rejects.toMatchObject({ code: "ENOENT" });

    const pending = {
      squadId: manifest.id, workflowId: "release-docs", revision: "rev-1", resumeToken: "paused",
      pipelinePath: path.join(stateDir, "pipelines", "release-docs.lobster"), pendingSteps: ["draft"],
    };
    const pendingFile = path.join(cpDir, "pending.json");
    const intact = { ...pending, gatewayUrl: "http://127.0.0.1:18789" };
    await fs.writeFile(pendingFile, JSON.stringify(intact));
    await expect(runWorkflowLobsterDiscardCheckpoint(deps, manifest, { confirm: true, checkpointFile: "pending.json" }))
      .resolves.toMatchObject({ ok: false, errors: [expect.stringContaining("awaiting approval")] });
    expect(JSON.parse(await fs.readFile(pendingFile, "utf8"))).toEqual(intact);
    await fs.unlink(pendingFile);

    const checkpointFile = `${createHash("sha256").update(pending.resumeToken).digest("hex")}.json`;
    await fs.writeFile(path.join(cpDir, checkpointFile), JSON.stringify(pending));
    await expect(openLobsterRunConflict(stateDir, manifest.id, pending.workflowId, pending.revision))
      .resolves.toContain(`Cannot verify Lobster checkpoint ${checkpointFile}`);
    await expect(resumeSquadLobsterWorkflow({ manifest, token: pending.resumeToken, cancel: true }))
      .resolves.toMatchObject({ ok: false, errors: [expect.stringContaining(checkpointFile)] });
    await expect(runWorkflowLobsterDiscardCheckpoint(deps, manifest, { confirm: true, checkpointFile }))
      .resolves.toEqual({ ok: true, discarded: checkpointFile });
    await expect(openLobsterRunConflict(stateDir, manifest.id, pending.workflowId)).resolves.toBeUndefined();
  });
});

describe("runWorkflowPropose existing workflow evolution", () => {
  it("includes existing workflows in the prompt, supports targetWorkflowId updates, and handles Auto and __new__ modes", async () => {
    const manifest = makeManifest();
    const existing = manifest.workflows![0]!;
    const run = vi.fn(async () => agentReply({
      id: "ignored-id",
      goal: "Draft, QA, and publish release notes",
      steps: [
        { id: "draft", title: "Draft notes", runner: "writer", outputs: ["runs/draft.md"], check: "Draft exists" },
        { id: "qa", title: "QA notes", runner: "writer", needs: ["draft"], inputs: ["runs/draft.md"], outputs: ["runs/qa.md"] },
        { id: "publish", title: "Publish notes", runner: "lead", needs: ["qa"], inputs: ["runs/qa.md"] },
      ],
    }));
    const deps = makeDeps(manifest, run);

    await expect(runWorkflowPropose(deps, manifest, { goal: "Add QA", targetWorkflowId: "missing-wf" }))
      .resolves.toEqual({ ok: false, errors: ['workflow-propose: unknown target workflow "missing-wf"'] });
    expect(run).not.toHaveBeenCalled();

    const updated = await runWorkflowPropose(deps, manifest, { goal: "Add QA step", targetWorkflowId: "release-docs" });
    expect(updated).toMatchObject({
      ok: true,
      replacesExisting: true,
      sourceRevision: workflowRevision(existing),
      removedApprovals: ["publish"],
      proposal: {
        id: "release-docs",
        project: "web",
        engine: "lobster",
        dir: "/srv/squads/alpha/shared/workflows/release-docs",
      },
    });
    const promptSent = run.mock.calls[0]![0][run.mock.calls[0]![0].indexOf("--message") + 1]!;
    expect(promptSent).toContain("release-docs");
    expect(promptSent).toContain("Approve publish?");

    run.mockResolvedValueOnce(agentReply({
      id: "release-docs",
      steps: existing.steps,
    }));
    const autoMatched = await runWorkflowPropose(deps, manifest, { goal: "Tweak release docs" });
    expect(autoMatched).toMatchObject({
      ok: true,
      replacesExisting: true,
      sourceRevision: workflowRevision(existing),
    });
    const autoPrompt = run.mock.calls[1]![0][run.mock.calls[1]![0].indexOf("--message") + 1]!;
    expect(autoPrompt).toContain("PREFER UPDATING AN EXISTING WORKFLOW IN PLACE");

    run.mockResolvedValueOnce(agentReply({
      id: "brand-new",
      project: "untrusted-project",
      steps: [{ id: "init", title: "Init", runner: "lead" }],
    }));
    const forcedNew = await runWorkflowPropose(deps, manifest, { goal: "Create new workflow", targetWorkflowId: "__new__", project: "web" });
    expect(forcedNew).toMatchObject({
      ok: true,
      replacesExisting: false,
      proposal: { id: "brand-new", project: "web" },
    });
  });
});

describe("runWorkflowRepairPaths", () => {
  it("repairs a drawer draft with temporary paths and preserves its approval and runner", async () => {
    const manifest = makeManifest();
    const workflow = {
      id: "draft-repair", dir: "/tmp/draft-repair",
      steps: [{ id: "draft", title: "Draft", runner: "writer", outputs: [".tmp/release.md"], approval: { prompt: "Approve notes?" } }],
    };
    const run = vi.fn(async () => agentReply({
      id: "another-id", steps: [{ id: "draft", title: "Changed", runner: "lead", outputs: ["runs/release.md"] }],
    }));
    const reply = await runWorkflowRefine(makeDeps(manifest, run), manifest, {
      workflow, repairPaths: true, instruction: "Replace temporary paths.",
    });
    expect(reply).toMatchObject({ ok: true, proposal: {
      id: workflow.id,
      steps: [{ ...workflow.steps[0], outputs: ["runs/release.md"] }],
    } });
    if (reply.ok) expect(reply.proposal).not.toHaveProperty("dir");
  });

  it("rejects a path repair that merges outputs or disconnects their consumer", () => {
    const manifest = makeManifest();
    const deps = { run: openclawCliRunner(), getManifest: () => manifest };
    const paths = ["north/.tmp/draft.md", "south/.tmp/draft.md"];
    const workflow = manifest.workflows![0]!;
    workflow.steps[0]!.outputs = paths;
    workflow.steps[1]!.inputs = paths;
    const repair = (outputs: string[], inputs: string[]) => finishWorkflowPathRepair(deps, manifest, workflow, {
      ...workflow, steps: [{ ...workflow.steps[0]!, outputs }, { ...workflow.steps[1]!, inputs }],
    });
    const distinct = ["runs/north.md", "runs/south.md"];
    expect(repair(["runs/draft.md"], ["runs/draft.md"])).toMatchObject({ ok: false, errors: [expect.stringContaining("distinct")] });
    expect(repair(distinct, ["runs/north.md"])).toMatchObject({ ok: false, errors: [expect.stringContaining("handoffs")] });
    expect(repair(distinct, distinct)).toMatchObject({ ok: true });
  });

  it("requires a producer dependency even when the repaired paths match", () => {
    const manifest = makeManifest({ sandbox: { enabled: true, backend: "docker" } });
    const workflow = manifest.workflows![0]!;
    const [producer, consumer] = workflow.steps;
    producer!.outputs = consumer!.inputs = ["north/.tmp/report.md"];
    const repaired = ["runs/report.md"];
    const next = { ...workflow, steps: [
      { ...producer!, outputs: repaired }, { ...consumer!, needs: [], inputs: repaired },
    ] };
    expect(repairHandoffError(manifest, workflow, next)).toContain("handoffs");
  });

  it("rejects a newly shared output even when another output keeps the count unchanged", () => {
    const manifest = makeManifest();
    const deps = { run: openclawCliRunner(), getManifest: () => manifest };
    const workflow = manifest.workflows![0]!;
    const [first, second] = workflow.steps;
    first!.outputs = ["north/.tmp/report.md"];
    second!.outputs = ["runs/report.md"];
    const reply = { ...workflow, steps: [
      { ...first!, outputs: ["runs/report.md", "runs/log.md"] }, second!,
    ] };
    expect(finishWorkflowPathRepair(deps, manifest, workflow, reply)).toMatchObject({
      ok: false, errors: [expect.stringContaining("distinct")],
    });
  });

  it("detects tmp findings, scans durable files on disk, validates repaired workflow, and tracks remainingWorkflowIds", async () => {
    const root = await makeTempDir("cs-repair-");
    const sharedDir = path.join(root, "shared");
    const projectDir = path.join(root, "project");
    const wfDir = path.join(sharedDir, "workflows", "nightly-sync");
    await fs.mkdir(path.join(wfDir, "briefs"), { recursive: true });
    await fs.mkdir(path.join(wfDir, "node_modules", "pkg"), { recursive: true });
    await fs.mkdir(path.join(projectDir, ".git"), { recursive: true });
    await fs.writeFile(path.join(wfDir, "briefs", "protocol.md"), "# Protocol\n");
    await fs.writeFile(path.join(wfDir, "node_modules", "pkg", "ignored.js"), "");
    await fs.writeFile(path.join(projectDir, ".git", "HEAD"), "ref: refs/heads/main\n");
    await fs.writeFile(path.join(projectDir, "README.md"), "# Project\n");

    const cleanManifest = makeManifest({ sharedDir, projects: [{ id: "web", path: projectDir }] });
    await expect(runWorkflowRepairPaths(makeDeps(cleanManifest, vi.fn()), cleanManifest, {}))
      .resolves.toEqual({ ok: false, errors: ["No workflows with temporary paths were found."] });

    const dirtyManifest = makeManifest({
      sharedDir,
      projects: [{ id: "web", path: projectDir }],
      workflows: [
        {
          id: "nightly-sync",
          project: "web",
          engine: "lobster",
          dir: "/tmp/nightly-sync",
          steps: [
            {
              id: "prep",
              title: "Prepare",
              runner: "writer",
              inputs: ["/tmp/scratch/protocol.md", ".tmp/transient.txt"],
              outputs: ["/tmp/nightly/out.md"],
              notes: "Read /tmp/scratch/protocol.md before starting.",
              approval: { prompt: "Approve prep?" },
            },
            {
              id: "deliver",
              title: "Deliver",
              runner: "lead",
              needs: ["prep"],
              inputs: ["/tmp/nightly/out.md"],
            },
          ],
        },
        {
          id: "other-tmp",
          steps: [{ id: "run", title: "Run", runner: "lead", inputs: [".tmp/other.json"] }],
        },
      ],
    });
    const wf = dirtyManifest.workflows![0]!;
    const run = vi.fn(async () => agentReply({
      id: "wrong-id-ignored",
      steps: [
        {
          id: "prep",
          title: "Prepare",
          runner: "writer",
          inputs: ["briefs/protocol.md"],
          outputs: ["runs/out.md"],
          notes: "Read briefs/protocol.md before starting.",
          approval: { prompt: "Approve prep?" },
        },
        {
          id: "deliver",
          title: "Deliver",
          runner: "lead",
          needs: ["prep"],
          inputs: ["runs/out.md"],
        },
      ],
    }));

    const repaired = await runWorkflowRepairPaths(makeDeps(dirtyManifest, run), dirtyManifest, { workflowId: "*" });
    expect(repaired).toMatchObject({
      ok: true,
      workflowId: "nightly-sync",
      editing: true,
      sourceRevision: workflowRevision(wf),
      remainingWorkflowIds: ["other-tmp"],
      sessionKey: "agent:lead:clawsquads:squad-alpha:design",
      proposal: {
        id: "nightly-sync",
        project: "web",
        engine: "lobster",
      },
    });
    if (repaired.ok) {
      expect((repaired.proposal as { dir?: string }).dir).toBeUndefined();
    }
    const promptSent = run.mock.calls[0]![0][run.mock.calls[0]![0].indexOf("--message") + 1]!;
    expect(promptSent).toContain("briefs/protocol.md");
    expect(promptSent).toContain("README.md");
    expect(promptSent).not.toContain("ignored.js");
    expect(promptSent).not.toContain("HEAD");
    expect(promptSent).toContain("workflow-tmp-path");
    expect(promptSent).toContain("workflow-tmp-note-ref");
  });
});
