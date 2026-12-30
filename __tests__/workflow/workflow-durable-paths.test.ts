import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { findTemporaryNoteRefs, isTemporaryPath } from "../../src/workflow/durable-paths.js";
import { registerSquadWorkflowTool } from "../../src/workflow/workflow-proposal-tool.js";
import { createWorkflowProposalStore, validateWorkflowProposal } from "../../src/workflow/workflow-proposals.js";
import { mustParse } from "../helpers/multi-team-squads.js";

function squadWithWorkflow(workflows: unknown[], sharedDir = "/srv/durable/shared") {
  return mustParse({
    schemaVersion: 1,
    id: "durable-squad",
    sharedDir,
    privateRoot: "/srv/durable/private",
    coordinator: { id: "lead", role: "lead" },
    workflows,
  });
}

describe("durable workflow paths", () => {
  it("detects temporary path segments without false positives on durable paths or URLs", () => {
    for (const bad of [
      ".tmp/pipeline/runner.md",
      "./.tmp/a.md",
      "tmp/out.md",
      "/tmp/brief.md",
      "/var/tmp/x.json",
      "/private/tmp/y.md",
      "sub/.tmp/z.md",
    ]) {
      expect(isTemporaryPath(bad), bad).toBe(true);
    }
    for (const good of [
      "workflows/pipeline/runner.md",
      "output/pipeline/<shift>/",
      "docs/attempt.md",
      "templates/template.md",
      "https://example.com/tmp/file",
    ]) {
      expect(isTemporaryPath(good), good).toBe(false);
    }
    expect(findTemporaryNoteRefs("Follow .tmp/pipeline/runner.md and /tmp/brief.md.")).toEqual([
      ".tmp/pipeline/runner.md",
      "/tmp/brief.md",
    ]);
    expect(findTemporaryNoteRefs("Remove scratch files from /tmp after verifying.")).toEqual([]);
  });

  it("permits artifacts in the configured shared directory while rejecting scratch paths", () => {
    const sharedDir = "/tmp/durable-squad/shared";
    const workflow = {
      id: "nightly",
      steps: [{
        id: "run", title: "Run pipeline", runner: "lead",
        inputs: [`${sharedDir}/briefs/runner.md`],
        outputs: [`${sharedDir}/runs/report.md`],
        notes: `Read ${sharedDir}/briefs/runner.md and workflows/.tmp/brief.md before running.`,
        check: "Compare /srv/team/.tmp/check.md.",
      }],
    };
    const manifest = squadWithWorkflow([workflow], sharedDir);
    const findings = runSquadDoctor(manifest).findings;
    expect(findings.filter((f) => f.code === "workflow-tmp-path")).toEqual([]);
    expect(findings.find((f) => f.code === "workflow-tmp-note-ref")?.message).toContain("workflows/.tmp/brief.md, /srv/team/.tmp/check.md");
    expect(validateWorkflowProposal(manifest, workflow).ok).toBe(true);

    for (const output of [`${sharedDir}/runs/.tmp/report.md`, `${sharedDir}/../report.md`, `${sharedDir}-other/report.md`]) {
      const invalid = { ...workflow, steps: [{ ...workflow.steps[0], outputs: [output] }] };
      expect(validateWorkflowProposal(manifest, invalid)).toMatchObject({
        ok: false,
        errors: [expect.stringContaining(output)],
      });
    }
  });

  it("rejects temporary paths in validateWorkflowProposal and squad_workflow_propose", async () => {
    const manifest = squadWithWorkflow([]);
    const badWf = {
      id: "nightly",
      steps: [{
        id: "run",
        title: "Run pipeline",
        runner: "lead",
        inputs: [".tmp/pipeline/runner.md"],
        outputs: [".tmp/pipeline/submitted.md"],
      }],
    };
    const checked = validateWorkflowProposal(manifest, badWf);
    expect(checked.ok).toBe(false);
    if (!checked.ok) {
      expect(checked.errors.some((e) => e.includes("inputs") && e.includes(".tmp/pipeline/runner.md"))).toBe(true);
      expect(checked.errors.some((e) => e.includes("outputs") && e.includes(".tmp/pipeline/submitted.md"))).toBe(true);
    }

    const goodWf = {
      id: "nightly",
      steps: [{
        id: "run",
        title: "Run pipeline",
        runner: "lead",
        inputs: ["workflows/pipeline/runner.md"],
        outputs: ["output/pipeline/submitted.md"],
      }],
    };
    expect(validateWorkflowProposal(manifest, goodWf).ok).toBe(true);

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-durable-"));
    try {
      let factory: ((ctx: { agentId?: string }) => { execute: (id: string, params: unknown) => Promise<unknown> }) | undefined;
      const api = {
        logger: { info() {}, warn() {}, error() {} },
        registerTool(fn: typeof factory) { factory = fn; },
      } as unknown as OpenClawPluginApi;
      const router = createSquadRegistry({ squadsDir: tempRoot });
      registerSquadWorkflowTool(api, {
        router: { ...router, squadFor: () => manifest, squadIds: () => [manifest.id] },
        store: createWorkflowProposalStore(tempRoot),
        apply: async () => { throw new Error("must not apply invalid workflow"); },
      });
      await expect(
        factory!({ agentId: "lead" }).execute("t1", { workflow: badWf }),
      ).rejects.toThrow(/temporary path/i);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("reports workflow-tmp-path (error) and workflow-tmp-note-ref (warn) in doctor", () => {
    const manifest = squadWithWorkflow([
      {
        id: "nightly",
        steps: [
          {
            id: "run",
            title: "Run pipeline",
            runner: "lead",
            inputs: [".tmp/pipeline/runner.md"],
            notes: "Read .tmp/pipeline/runner.md before running.",
          },
          {
            id: "cleanup",
            title: "Verify and clean up",
            runner: "lead",
            notes: "Remove scratch files from /tmp after verifying.",
          },
        ],
      },
    ]);
    const findings = runSquadDoctor(manifest).findings;
    const pathFinding = findings.find((f) => f.code === "workflow-tmp-path");
    expect(pathFinding).toMatchObject({ severity: "error", path: "workflows.0.steps.0.inputs" });
    const noteFindings = findings.filter((f) => f.code === "workflow-tmp-note-ref");
    expect(noteFindings).toHaveLength(1);
    expect(noteFindings[0]).toMatchObject({ severity: "warn", path: "workflows.0.steps.0.notes" });
  });

  it("documents durable-paths rule in all workflow and team authoring skills", () => {
    for (const file of [
      "skills/design-a-workflow/SKILL.md",
      "skills/clawsquads-member/SKILL.md",
      "skills/build-a-team/SKILL.md",
    ]) {
      const text = fs.readFileSync(path.resolve(file), "utf8");
      expect(text, file).toMatch(/organized(?:, durable)? workflow folders|durable workflow folders|durable (?:workflow )?paths/i);
      expect(text, file).toContain(".tmp");
    }
  });
});
