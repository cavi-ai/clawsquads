import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPanelAction } from "../../../src/control-ui/panel/panel-actions.js";
import { PANEL_ACTION_PATH, PANEL_PATH } from "../../../src/control-ui/register.js";
import { openLedger } from "../../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { createWorkflowProposalStore } from "../../../src/workflow/workflow-proposals.js";
import { fakeRes, harness, req } from "../../helpers/panel-route-harness.js";
import { createStaticRegistry } from "../../helpers/static-registry.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

function manifest(): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "studio",
    sharedDir: "/tmp/studio/shared",
    privateRoot: "/tmp/studio/private",
    coordinator: { id: "lead", role: "director" },
    specialists: [{ id: "writer", role: "writer", domain: "copy" }],
    workflows: [
      {
        id: "launch-clip",
        name: "Launch clip",
        engine: "workboard",
        goal: "Ship a launch clip",
        steps: [{ id: "script", title: "Draft script", runner: "writer" }],
      },
    ],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("audit panel actions", () => {
  async function setup() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-audit-act-"));
    roots.push(dir);
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));
    const workflowProposals = createWorkflowProposalStore(path.join(dir, "proposals"), undefined, ledger);
    const gradeId = "studio:launch-clip:r1:abc";
    ledger.recordWorkflowGrade!({
      id: gradeId,
      squad: "studio",
      workflow: "launch-clip",
      runNumber: 1,
      trigger: "on-demand",
      auditorModel: "openai/gpt-5.4",
      auditorProvider: "openai",
      impartiality: "cross-provider-elite",
      scoredAt: 1000,
      overallScore: 80,
      summary: "Good baseline, tighten hook and add QA step.",
      rubric: {
        quality: { score: 80, rationale: "ok" },
        completeness: { score: 85, rationale: "ok" },
        efficiency: { score: 78, rationale: "ok" },
        adherence: { score: 80, rationale: "ok" },
        reliability: { score: 77, rationale: "ok" },
      },
      metrics: {
        tasks: 1, completed: 1, failed: 0, firstPass: 1, sentBack: 0,
        tokens: 1000, inputTokens: 600, outputTokens: 400, cost: 0.01,
        durationMs: 100, toolCalls: 1, denials: 0, successRatePct: 100,
      },
      findings: [],
      suggestions: [
        { id: "s-skill", kind: "skill_patch", target: "writer", summary: "Tighten opening hook", rationale: "Avoid preamble", skillName: "script-hooks", status: "pending" },
        { id: "s-wf", kind: "workflow_patch", target: "launch-clip", summary: "Add QA review step", rationale: "Catch typos before publish", status: "pending" },
        { id: "s-drop", kind: "model_change", target: "writer", summary: "Try another model", rationale: "Optional", status: "pending" },
      ],
    });

    const prompts: string[] = [];
    let changed = false;
    const deps = {
      getManifest: () => manifest(),
      manifestPath: path.join(dir, "squad.json"),
      identitySet: async () => ({ ok: true as const, host: "skipped" as const }),
      upsertBoard: async () => ({ ok: true as const }),
      createCard: async () => ({ ok: true as const, cardId: "c1" }),
      createLinkedCard: async () => ({ ok: true as const, cardId: "c2" }),
      mkdir: async () => undefined,
      writeNewFile: async () => {},
      getLiveCards: async () => [],
      ledger,
      workflowProposals,
      now: () => 10_000,
      run: async (args: string[], input?: string) => {
        if (args[0] === "skills") {
          return { code: 0, stderr: "", stdout: JSON.stringify({
            changes: changed ? [{ skillName: "script-hooks", action: "patched", createdAtMs: 10_001 }] : [],
          }) };
        }
        const msg = args[0] === "infer" ? input ?? "" : args[args.indexOf("--message") + 1] ?? "";
        prompts.push(msg);
        if (msg.includes("skill_workshop")) {
          return {
            code: 0,
            stderr: "",
            stdout: JSON.stringify({
              result: { payloads: [{ text: JSON.stringify({ skill: "script-hooks", action: "patched", summary: "Added concise hook rule" }) }] },
            }),
          };
        }
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
              ok: true, provider: "openai", model: "gpt-5.4",
              outputs: [{
                text: JSON.stringify({
                  id: "launch-clip-v2",
                  name: "Launch clip v2",
                  goal: "Ship a launch clip with QA",
                  steps: [
                    { id: "script", title: "Draft script", runner: "writer" },
                    { id: "qa", title: "QA review", runner: "lead", needs: ["script"] },
                  ],
                }),
              }],
          }),
        };
      },
    };

    return { deps, prompts, gradeId, workflowProposals, ledger, markChanged: () => { changed = true; } };
  }

  it.each(["submission", "edit", "removal"])("preserves a concurrent workflow %s while the audit model responds", async change => {
    const { deps, gradeId, workflowProposals, ledger } = await setup();
    const current = manifest();
    const flight = { ...deps, getManifest: () => current, run: async (args: string[], input?: string) => {
      const workflow = current.workflows![0]!;
      const newer = { ...workflow, goal: "A different objective" };
      if (change === "submission") await workflowProposals.put(current.id, newer, "writer");
      else current.workflows = change === "edit" ? [newer] : [];
      return deps.run(args, input);
    } };
    try {
      const result = await runPanelAction(flight, "grade-suggestion", { gradeId, suggestionId: "s-wf", decision: "apply" });
      expect(result).toMatchObject({ ok: false, errors: [expect.stringMatching(/changed|no longer exists/i)] });
      const pending = await workflowProposals.list(current.id);
      if (change === "submission") expect(pending).toMatchObject([{ workflow: { goal: "A different objective" }, submittedBy: "writer" }]);
      else expect(pending).toEqual([]);
      expect(ledger.getWorkflowGrade(gradeId)?.suggestions.find(s => s.id === "s-wf")?.status).toBe("pending");
    } finally {
      ledger.close();
    }
  });

  it.each(["studio", "other"])("exposes the workflow for a resumable suggestion only to its owning squad (%s)", async squad => {
    const { deps, gradeId, ledger } = await setup();
    const registry = createStaticRegistry([{ id: squad, path: deps.manifestPath, manifest: { ...manifest(), id: squad } }]);
    const { routes } = harness(registry, { ledger });
    const get = routes.find(route => route.path === PANEL_PATH)!;
    const post = routes.find(route => route.path === PANEL_ACTION_PATH)!;
    const page = fakeRes();
    try {
      await get.handler(req("GET", PANEL_PATH), page.io);
      const { nonce, readToken } = JSON.parse(page.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!);
      const args = { gradeId, suggestionId: "s-drop", decision: "dismiss" };
      const start = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({
        nonce, squad, action: "grade-suggestion", args, async: true,
      })), start.io);
      expect(start.res.statusCode).toBe(202);
      const { jobId } = JSON.parse(start.res.body);
      await vi.waitFor(async () => {
        const poll = fakeRes();
        await get.handler(req("GET", `${PANEL_PATH}?job=${jobId}&squad=${squad}&token=${encodeURIComponent(readToken)}`), poll.io);
        expect(poll.res.statusCode).toBe(200);
        const job = JSON.parse(poll.res.body);
        expect(job.state).toBe(squad === "studio" ? "done" : "failed");
        expect(job.args).toEqual(squad === "studio" ? { ...args, workflowId: "launch-clip" } : args);
      });
    } finally {
      ledger.close();
    }
  });

  it("keeps the operator's decisions and workflow settings when the auditor proposes different ones", async () => {
    const { deps, gradeId, ledger } = await setup();
    const current = manifest();
    const workflow = current.workflows![0]!;
    workflow.steps[0]!.approval = { prompt: "Use the brief?" };
    const result = await runPanelAction({
      ...deps,
      getManifest: () => current,
      run: async () => ({
        code: 0, stderr: "", stdout: JSON.stringify({
          ok: true, provider: "openai", model: "gpt-5.4",
          outputs: [{ text: JSON.stringify({
            id: "other", name: "Changed", steps: [
              { ...workflow.steps[0], approval: { prompt: "Rewrite?" } },
              { id: "verify", title: "Check duration", runner: "lead", needs: ["script"], approval: { prompt: "Continue?" } },
            ],
          }) }],
        }),
      }),
    }, "grade-suggestion", { gradeId, suggestionId: "s-wf", decision: "apply" });
    expect(result).toMatchObject({ ok: true, proposal: { id: workflow.id, name: workflow.name, engine: workflow.engine } });
    expect((result.proposal as typeof workflow).steps.map(step => step.approval)).toEqual([{ prompt: "Use the brief?" }, undefined]);
    ledger.close();
  });

  it("rejects an audit draft that disconnects a step from a required approval", async () => {
    const { deps, gradeId, workflowProposals, ledger } = await setup();
    const current = manifest();
    const workflow = current.workflows![0]!;
    workflow.steps[0]!.approval = { prompt: "Use the brief?" };
    workflow.steps.push({ id: "verify", title: "Check duration", runner: "lead", needs: ["script"] });
    try {
      const result = await runPanelAction({
        ...deps,
        getManifest: () => current,
        run: async () => ({
          code: 0, stderr: "", stdout: JSON.stringify({
            ok: true, provider: "openai", model: "gpt-5.4",
            outputs: [{ text: JSON.stringify({ ...workflow, steps: [
              { id: "script", title: "Draft script", runner: "writer" },
              { id: "verify", title: "Check duration", runner: "lead" },
            ] }) }],
          }),
        }),
      }, "grade-suggestion", { gradeId, suggestionId: "s-wf", decision: "apply" });
      expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining("approval")] });
      expect(await workflowProposals.list(current.id)).toEqual([]);
      expect(ledger.getWorkflowGrade(gradeId)?.suggestions.find(step => step.id === "s-wf")?.status).toBe("pending");
    } finally {
      ledger.close();
    }
  });

  it("rates a grade and bridges skill_patch/workflow_patch suggestions with operator comment context", async () => {
    const { deps, prompts, gradeId, workflowProposals, ledger, markChanged } = await setup();
    const rated = await runPanelAction(deps, "workflow-rate", { gradeId, score: 65, comment: "Needs punchier tone" });
    expect(rated.ok).toBe(true);
    expect((rated.grade as { userScore: number }).userScore).toBe(65);

    const dismissed = await runPanelAction(deps, "grade-suggestion", { gradeId, suggestionId: "s-drop", decision: "dismiss" });
    expect(dismissed.ok).toBe(true);
    expect(ledger.getWorkflowGrade!(gradeId)?.suggestions.find((s) => s.id === "s-drop")?.status).toBe("dismissed");

    const skillAction = { gradeId, suggestionId: "s-skill", decision: "apply" };
    expect(await runPanelAction(deps, "grade-suggestion", skillAction)).toMatchObject({ ok: false });
    expect(ledger.getWorkflowGrade!(gradeId)?.suggestions[0]?.status).toBe("pending");
    markChanged();
    const skillRes = await runPanelAction(deps, "grade-suggestion", skillAction);
    expect(skillRes.ok).toBe(true);
    expect(prompts[0]).toContain("Needs punchier tone");
    expect(prompts[0]).toContain("Tighten opening hook");

    const wfRes = await runPanelAction(deps, "grade-suggestion", { gradeId, suggestionId: "s-wf", decision: "apply" });
    expect(wfRes.ok).toBe(true);
    expect(prompts[2]).toContain("Needs punchier tone");
    expect(prompts[2]).toContain("Add QA review step");
    expect(await workflowProposals.list("studio")).toMatchObject([{ workflow: { id: "launch-clip", engine: "workboard" } }]);
    expect(ledger.getWorkflowGrade!(gradeId)?.suggestions.every((s) => s.status !== "pending")).toBe(true);
    ledger.close();
  });
});
