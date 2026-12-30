import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applySquadPlan } from "../../src/squad/lifecycle/squad-apply.js";
import { createSquadFromManifest } from "../../src/squad/lifecycle/create-squad.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { probeWorkflowDirs, runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { buildSquadBrief, formatSquadBriefDetail } from "../../src/squad/health/squad-brief.js";
import { squadContextFor } from "../../src/squad/squad-context-hook.js";
import { buildSquadRoster, formatSquadRoster } from "../../src/squad/squad-roster.js";
import { formatStepCardNotes, parseStepCardNotes } from "../../src/squad/squad-workflow.js";
import { buildProposedManifest, formForSquad } from "../../src/tab-rules/edit-model.js";
import { formatDirectStepPrompt } from "../../src/workflow/direct/direct-runner.js";
import {
  ensureSquadWorkflowDirs,
  ensureWorkflowDirs,
  resolveWorkflowDir,
  resolveWorkflowsRoot,
  workflowDirForContext,
  workflowFolderLayout,
} from "../../src/workflow/workflow-dirs.js";
import { validateWorkflowProposal } from "../../src/workflow/workflow-proposals.js";
import { buildWorkflowStepCardSpec } from "../../src/workflow/workflow-run.js";
import { mustParse } from "../helpers/multi-team-squads.js";

function makeManifest(root: string, overrides: Record<string, unknown> = {}) {
  return mustParse({
    schemaVersion: 1,
    id: "ops",
    name: "Ops",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "lead", role: "lead" },
    workflows: [
      {
        id: "nightly",
        name: "Nightly pipeline",
        steps: [{ id: "run", title: "Run pipeline", runner: "lead" }],
      },
    ],
    ...overrides,
  });
}

describe("organized workflow directories and custom folder linking", () => {
  it("resolves default <sharedDir>/workflows/<id>/{briefs,inputs,runs} and scaffolds idempotently", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-wfdirs-"));
    try {
      const manifest = makeManifest(root);
      const wf = manifest.workflows![0]!;
      const expectedRoot = path.join(root, "shared", "workflows");
      const expectedDir = path.join(expectedRoot, "nightly");

      expect(resolveWorkflowsRoot(manifest)).toBe(expectedRoot);
      expect(resolveWorkflowDir(manifest, wf)).toBe(expectedDir);
      expect(workflowFolderLayout(manifest, wf)).toEqual({
        dir: expectedDir,
        briefs: path.join(expectedDir, "briefs"),
        inputs: path.join(expectedDir, "inputs"),
        runs: path.join(expectedDir, "runs"),
        custom: false,
        scope: "default",
      });

      await ensureSquadWorkflowDirs(manifest);
      for (const sub of ["briefs", "inputs", "runs"]) {
        const stat = await fs.stat(path.join(expectedDir, sub));
        expect(stat.isDirectory()).toBe(true);
      }

      const briefFile = path.join(expectedDir, "briefs", "runner.md");
      await fs.writeFile(briefFile, "keep me\n", "utf8");
      const second = await ensureWorkflowDirs(manifest, wf);
      expect(second.created).toEqual([]);
      expect(await fs.readFile(briefFile, "utf8")).toBe("keep me\n");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("supports custom squad workflowsDir and per-workflow dir overrides", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-wfdirs-custom-"));
    try {
      const customRoot = path.join(root, "custom-workflows");
      const customWfDir = path.join(root, "linked-release");
      const manifest = makeManifest(root, {
        workflowsDir: customRoot,
        workflows: [
          { id: "nightly", steps: [{ id: "run", title: "Run", runner: "lead" }] },
          { id: "release", dir: customWfDir, steps: [{ id: "ship", title: "Ship", runner: "lead" }] },
        ],
      });

      expect(workflowFolderLayout(manifest, manifest.workflows![0]!)).toMatchObject({
        dir: path.join(customRoot, "nightly"),
        custom: true,
        scope: "squad",
      });
      expect(workflowFolderLayout(manifest, manifest.workflows![1]!)).toMatchObject({
        dir: customWfDir,
        custom: true,
        scope: "workflow",
      });

      const plan = buildSquadPlan(manifest);
      const applied = await applySquadPlan(plan);
      expect(applied.directories.some((d) => d.target === customRoot)).toBe(true);
      expect(applied.directories.some((d) => d.target === path.join(customWfDir, "runs"))).toBe(true);
      expect((await fs.stat(path.join(customRoot, "nightly", "briefs"))).isDirectory()).toBe(true);
      expect((await fs.stat(path.join(customWfDir, "inputs"))).isDirectory()).toBe(true);
      const charter = await fs.readFile(path.join(root, "shared", "SQUAD.md"), "utf8");
      expect(charter).toContain("## Workflows");
      expect(charter).toContain(customRoot);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("maps default workflow folders into sharedMount for Docker-sandboxed agents while preserving external custom links", () => {
    const manifest = makeManifest("/srv/ops", {
      sandbox: { enabled: true, backend: "docker" },
      workflows: [
        { id: "nightly", steps: [{ id: "run", title: "Run", runner: "lead" }] },
        { id: "external", dir: "/srv/external/release", steps: [{ id: "ship", title: "Ship", runner: "lead" }] },
      ],
    });
    expect(workflowDirForContext(manifest, manifest.workflows![0]!, { sandboxed: true, hasSharedBind: true })).toBe(
      "/squad/workflows/nightly",
    );
    expect(workflowDirForContext(manifest, manifest.workflows![1]!, { sandboxed: true, hasSharedBind: true })).toBe(
      "/srv/external/release",
    );
    expect(workflowDirForContext(manifest, manifest.workflows![0]!, { sandboxed: false, hasSharedBind: false })).toBe(
      "/srv/ops/shared/workflows/nightly",
    );
  });

  it("rejects temporary custom folders, flags privateRoot overlap, and warns on missing linked folders", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-wfdirs-doc-"));
    try {
      const missingDir = path.join(root, "missing-workflows");
      const valid = makeManifest(root);
      expect(validateWorkflowProposal(valid, {
        id: "scratch",
        dir: "/tmp/scratch-wf",
        steps: [{ id: "s1", title: "Run", runner: "lead" }],
      }).ok).toBe(false);

      const badManifest = makeManifest("/srv/ops", {
        workflowsDir: "/tmp/ops-workflows",
        workflows: [
          {
            id: "priv",
            dir: "/srv/ops/private/workflows",
            steps: [{ id: "s1", title: "Run", runner: "lead" }],
          },
        ],
      });
      const findings = runSquadDoctor(badManifest).findings;
      expect(findings.find((f) => f.code === "workflow-tmp-path" && f.path === "workflowsDir")?.severity).toBe("error");
      expect(findings.find((f) => f.code === "workflow-dir-private" && f.path === "workflows.0.dir")?.severity).toBe("error");

      const missingManifest = makeManifest(root, { workflowsDir: missingDir });
      const workflowDirs = await probeWorkflowDirs(missingManifest);
      const missingFindings = runSquadDoctor(missingManifest, { workflowDirs }).findings;
      expect(missingFindings.find((f) => f.code === "workflow-dir-missing" && f.path === "workflowsDir")?.severity).toBe("warn");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("surfaces canonical workflow folders across context, roster, brief, cards, and direct prompts", () => {
    const manifest = makeManifest("/srv/ops");
    const wf = manifest.workflows![0]!;
    const expectedRoot = "/srv/ops/shared/workflows";
    const expectedDir = `${expectedRoot}/nightly`;

    const ctx = squadContextFor({ squadForMember: () => manifest, readHostConfig: () => ({}) }, "lead", false);
    expect(ctx).toContain(`Workflows folder: "${expectedRoot}"`);

    const roster = buildSquadRoster(manifest, "lead");
    expect(roster.workflowsDir).toBe(expectedRoot);
    expect(formatSquadRoster(roster)).toContain(`Workflows folder: ${expectedRoot}`);

    const brief = buildSquadBrief(manifest, "lead")!;
    expect(brief.workflows[0]?.dir).toBe(expectedDir);
    expect(formatSquadBriefDetail(brief)).toContain(`[folder: ${expectedDir}]`);

    const card = buildWorkflowStepCardSpec({ manifest, workflow: wf, step: wf.steps[0]!, run: 1, parents: [] });
    expect(card.ok).toBe(true);
    if (card.ok) {
      expect(card.spec.notes).toContain(`Workflow folder: ${expectedDir} (briefs/, inputs/, runs/)`);
      expect(parseStepCardNotes(card.spec.notes ?? "").workflowDir).toBe(expectedDir);
    }
    expect(formatStepCardNotes(wf.steps[0]!)).toBeUndefined();

    const prompt = formatDirectStepPrompt({ manifest, workflow: wf, step: wf.steps[0]!, priorOutputs: {} });
    expect(prompt).toContain(`Workflow folder: ${expectedDir} (briefs/, inputs/, runs/)`);

    const dockerManifest = makeManifest("/srv/ops", {
      sandbox: { enabled: true, backend: "docker" },
      specialists: [{ id: "local", source: "host" }],
    });
    const hostConfig = { agents: { list: [
      { id: "lead", sandbox: { mode: "non-main", backend: "docker", docker: { binds: ["/srv/ops/shared:/squad:rw"] } } },
      { id: "local", sandbox: { mode: "off" } },
    ] } };
    const dockerCard = buildWorkflowStepCardSpec({ manifest: dockerManifest, hostConfig, workflow: wf, step: wf.steps[0]!, run: 1, parents: [] });
    expect(dockerCard.ok && dockerCard.spec.notes).toContain("Workflow folder: /squad/workflows/nightly (briefs/, inputs/, runs/)");
    expect(formatDirectStepPrompt({ manifest: dockerManifest, hostConfig, workflow: wf, step: wf.steps[0]!, priorOutputs: {} })).toContain(
      "Workflow folder: /squad/workflows/nightly (briefs/, inputs/, runs/)",
    );
    const attachedStep = { ...wf.steps[0]!, runner: "local" };
    const attachedCard = buildWorkflowStepCardSpec({ manifest: dockerManifest, hostConfig, workflow: wf, step: attachedStep, run: 1, parents: [] });
    expect(attachedCard.ok && attachedCard.spec.notes).toContain(`Workflow folder: ${expectedDir} (briefs/, inputs/, runs/)`);
    expect(formatDirectStepPrompt({ manifest: dockerManifest, hostConfig, workflow: wf, step: attachedStep, priorOutputs: {} })).toContain(
      `Workflow folder: ${expectedDir} (briefs/, inputs/, runs/)`,
    );
    expect(formatDirectStepPrompt({
      manifest: makeManifest("/srv/ops", { sandbox: { enabled: true, backend: "openshell" } }),
      workflow: wf,
      step: wf.steps[0]!,
      priorOutputs: {},
      handoffInstruction: "Use squad_handoff.",
    })).not.toContain("Workflow folder:");
  });

  it("rejects relative and privateRoot-overlapping workflow.dir in validateWorkflowProposal", () => {
    const manifest = makeManifest("/srv/ops");
    const rel = validateWorkflowProposal(manifest, {
      id: "rel-wf",
      dir: "relative/wf",
      steps: [{ id: "s1", title: "Run", runner: "lead" }],
    });
    expect(rel.ok).toBe(false);
    if (!rel.ok) expect(rel.errors.some((e) => /absolute path/i.test(e))).toBe(true);

    const priv = validateWorkflowProposal(manifest, {
      id: "priv-wf",
      dir: "/srv/ops/private/workflows",
      steps: [{ id: "s1", title: "Run", runner: "lead" }],
    });
    expect(priv.ok).toBe(false);
    if (!priv.ok) expect(priv.errors.some((e) => /overlaps privateRoot/i.test(e))).toBe(true);
  });

  it("scaffolds workflow directories during createSquadFromManifest when workflows are present", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-create-wfdirs-"));
    try {
      const squadsDir = path.join(root, "squads");
      const registry = createSquadRegistry({ squadsDir });
      const created = await createSquadFromManifest(
        {
          registry,
          squadsDir,
          run: async () => ({ code: 0, stdout: "[]", stderr: "" }),
        },
        makeManifest(root),
      );
      expect(created.ok, created.ok ? "" : created.errors.join("; ")).toBe(true);
      if (created.ok) {
        const wfRoot = resolveWorkflowsRoot(created.manifest);
        expect((await fs.stat(wfRoot)).isDirectory()).toBe(true);
        for (const wf of created.manifest.workflows ?? []) {
          const layout = workflowFolderLayout(created.manifest, wf);
          for (const dir of [layout.dir, layout.briefs, layout.inputs, layout.runs]) {
            expect((await fs.stat(dir)).isDirectory()).toBe(true);
          }
        }
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("refuses a symlinked workflow folder during squad creation without writing to its destination", async () => {
    // Custom workflow directories must use durable paths to reach scaffolding.
    const root = await fs.mkdtemp(path.join(os.homedir(), ".clawsquads-linked-wfdir-"));
    try {
      const squadsDir = path.join(root, "squads");
      const registry = createSquadRegistry({ squadsDir });
      const manifest = makeManifest(root);
      const destination = path.join(root, "destination");
      const linked = path.join(root, "linked");
      await fs.mkdir(destination);
      await fs.symlink(destination, linked, "dir");
      manifest.workflows![0]!.dir = linked;

      const result = await createSquadFromManifest({
        registry,
        run: async () => ({ code: 0, stdout: "[]", stderr: "" }),
      }, manifest);

      expect(result).toMatchObject({ ok: false, errors: [`Workflow path is not a directory: ${linked}`] });
      expect(await fs.readdir(destination)).toEqual([]);
      await expect(fs.stat(path.join(squadsDir, manifest.id, "squad.json"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("round-trips workflowsDir through formForSquad and buildProposedManifest and rejects relative paths", () => {
    const manifest = makeManifest("/srv/ops");
    const snapshot = { manifest };

    const form = formForSquad(snapshot);
    expect(form.fields.workflowsDir).toBe("");

    const linked = buildProposedManifest(snapshot, { ...form, fields: { ...form.fields, workflowsDir: "/srv/custom-wf" } }, "save");
    expect("manifest" in linked && (linked.manifest as { workflowsDir?: string }).workflowsDir).toBe("/srv/custom-wf");

    const relative = buildProposedManifest(snapshot, { ...form, fields: { ...form.fields, workflowsDir: "relative/wf" } }, "save");
    expect("errors" in relative && relative.errors[0]).toMatch(/absolute path/i);

    const linkedSnap = { manifest: makeManifest("/srv/ops", { workflowsDir: "/srv/custom-wf" }) };
    const linkedForm = formForSquad(linkedSnap);
    expect(linkedForm.fields.workflowsDir).toBe("/srv/custom-wf");
    const cleared = buildProposedManifest(linkedSnap, { ...linkedForm, fields: { ...linkedForm.fields, workflowsDir: "" } }, "save");
    expect("manifest" in cleared && "workflowsDir" in (cleared.manifest as Record<string, unknown>)).toBe(false);
  });
});
