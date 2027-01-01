import { mkdtempSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { routerFor } from "../../src/squad/squad-registry.js";
import { registerSquadWorkflowTool } from "../../src/workflow/workflow-proposal-tool.js";
import {
  createWorkflowProposalStore,
  findOverlappingSavedWorkflow,
  perRunWorkflowStampIssue,
  validateWorkflowProposal,
} from "../../src/workflow/workflow-proposals.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

function makeSquad(extra: Record<string, unknown> = {}): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "studio",
    sharedDir: "/srv/studio/shared",
    privateRoot: "/srv/studio/private",
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [
      { id: "scout", role: "researcher" },
      { id: "writer", role: "writer" },
      { id: "critic", role: "reviewer" },
    ],
    ephemerals: [
      { id: "fact-check", role: "verifier", owner: "lead", purpose: "Verify claims" },
    ],
    projects: [{ id: "site", path: "/srv/site" }],
    ...extra,
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

describe("perRunWorkflowStampIssue", () => {
  it.each([
    { id: "pipeline-20261231-s6", name: "Pipeline 20261231-s6" },
    { id: "nightly-2026-12-31", name: "Nightly" },
    { id: "daily-batch-s3", name: "Daily batch" },
    { id: "shift-4-ops", name: "Shift 4" },
    { id: "pipeline-main", name: "Pipeline 20261231-s6: run (AI news)" },
    { id: "batch-main", name: "Batch: run (topic)" },
  ])("flags stamped workflow %j", (wf) => {
    const issue = perRunWorkflowStampIssue(wf);
    expect(issue).toBeDefined();
    expect(issue).toContain("squad_workflow_run");
  });

  it.each([
    { id: "daily-brief", name: "Daily Brief" },
    { id: "s3-sync", name: "S3 Sync" },
    { id: "top-2026-trends", name: "Top 2026 Trends" },
  ])("allows reusable workflow %j", (wf) => {
    expect(perRunWorkflowStampIssue(wf)).toBeUndefined();
  });

  it("blocks new stamped workflows in validateWorkflowProposal while permitting edits to existing saved IDs", () => {
    const stamped = {
      id: "pipeline-20261231-s6",
      name: "Pipeline 20261231-s6: run (AI)",
      steps: [{ id: "s1", title: "Run", runner: "lead" }],
    };
    const withoutSaved = makeSquad();
    const rejected = validateWorkflowProposal(withoutSaved, stamped);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.errors.join(" ")).toContain("squad_workflow_run");

    const withSaved = makeSquad({ workflows: [stamped] });
    expect(validateWorkflowProposal(withSaved, { ...stamped, name: "Pipeline 20261231-s6: run (updated)" }).ok).toBe(true);
  });
});

describe("findOverlappingSavedWorkflow", () => {
  it("returns undefined for in-place updates matching an existing workflow id", () => {
    const existing = {
      id: "daily-brief",
      name: "Daily Brief",
      steps: [
        { id: "gather", title: "Gather sources", runner: "scout" },
        { id: "draft", title: "Draft brief", runner: "writer", needs: ["gather"] },
      ],
    };
    const manifest = makeSquad({ workflows: [existing] });
    expect(findOverlappingSavedWorkflow(manifest, { ...existing, steps: [...existing.steps, { id: "check", title: "Verify", runner: "critic", needs: ["draft"] }] })).toBeUndefined();
  });

  it("catches duplicate proposals with matching normalized name stems", () => {
    const existing = {
      id: "daily-brief",
      name: "Daily Brief",
      steps: [{ id: "gather", title: "Gather sources", runner: "scout" }],
    };
    const manifest = makeSquad({ workflows: [existing] });
    const candidate = {
      id: "daily-brief-copy",
      name: "The Nonstop New Daily Brief Workflow v2",
      steps: [{ id: "run", title: "Run brief", runner: "lead" }],
    };
    expect(findOverlappingSavedWorkflow(manifest, candidate)?.id).toBe("daily-brief");
  });

  it("catches duplicate proposals sharing >= 60% specialist/ephemeral bindings or ordered bindings with 1-2 added steps", () => {
    const existing = {
      id: "research-publish",
      name: "Research & Publish",
      steps: [
        { id: "gather", title: "Gather", runner: "scout" },
        { id: "draft", title: "Draft", runner: "writer", needs: ["gather"] },
      ],
    };
    const manifest = makeSquad({ workflows: [existing] });
    const candidate = {
      id: "research-publish-extra",
      name: "Extended Editorial Run",
      steps: [
        { id: "gather", title: "Gather", runner: "scout" },
        { id: "draft", title: "Draft", runner: "writer", needs: ["gather"] },
        { id: "review", title: "Review", runner: "critic", needs: ["draft"] },
      ],
    };
    expect(findOverlappingSavedWorkflow(manifest, candidate)?.id).toBe("research-publish");
  });

  it("ignores distinct workflows and workflows scoped to a different project", () => {
    const existing = {
      id: "research-publish",
      name: "Research & Publish",
      steps: [
        { id: "gather", title: "Gather", runner: "scout" },
        { id: "draft", title: "Draft", runner: "writer", needs: ["gather"] },
        { id: "verify", title: "Verify", runner: "lead", ephemeral: "fact-check", needs: ["draft"] },
      ],
    };
    const manifest = makeSquad({ workflows: [existing] });
    const distinct = {
      id: "critic-audit",
      name: "Critic Audit",
      steps: [
        { id: "plan", title: "Plan audit", runner: "lead" },
        { id: "audit", title: "Run audit", runner: "critic", needs: ["plan"] },
      ],
    };
    const otherProject = {
      id: "site-research",
      name: "Research & Publish",
      project: "site",
      steps: existing.steps,
    };
    expect(findOverlappingSavedWorkflow(manifest, distinct)).toBeUndefined();
    expect(findOverlappingSavedWorkflow(manifest, otherProject)).toBeUndefined();
  });

  it("guards against false positives on tiny lead-only workflows unless names or step titles overlap", () => {
    const leadOnly = makeSquad({
      specialists: [],
      ephemerals: [],
      workflows: [
        {
          id: "morning-digest",
          name: "Morning Digest",
          steps: [
            { id: "collect", title: "Collect updates", runner: "lead" },
            { id: "send", title: "Send digest", runner: "lead", needs: ["collect"] },
          ],
        },
      ],
    });
    const unrelatedLead = {
      id: "evening-cleanup",
      name: "Evening Cleanup",
      steps: [
        { id: "scan", title: "Scan stale files", runner: "lead" },
        { id: "archive", title: "Archive reports", runner: "lead", needs: ["scan"] },
      ],
    };
    const similarLead = {
      id: "morning-digest-plus",
      name: "Daily Briefing",
      steps: [
        { id: "collect", title: "Collect updates", runner: "lead" },
        { id: "check", title: "Check links", runner: "lead", needs: ["collect"] },
        { id: "send", title: "Send digest", runner: "lead", needs: ["check"] },
      ],
    };
    expect(findOverlappingSavedWorkflow(leadOnly, unrelatedLead)).toBeUndefined();
    expect(findOverlappingSavedWorkflow(leadOnly, similarLead)?.id).toBe("morning-digest");
  });
});

describe("squad_workflow_propose anti-duplication guard", () => {
  function setupTool(manifest: SquadManifest) {
    let factory: ((ctx: { agentId?: string }) => { execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: unknown }> }) | undefined;
    const api = { registerTool: (f: typeof factory) => { factory = f; } } as unknown as OpenClawPluginApi;
    const registry = createStaticRegistry([{ id: manifest.id, path: "/srv/studio/squad.json", manifest }]);
    const dir = mkdtempSync(path.join(os.tmpdir(), "wf-antidup-"));
    roots.push(dir);
    const store = createWorkflowProposalStore(dir);
    const apply = vi.fn(async () => ({ ok: true as const }));
    registerSquadWorkflowTool(api, { router: routerFor(registry), store, apply });
    return {
      call: (agentId: string, params: unknown) => factory!({ agentId }).execute("t", params),
      apply,
      store,
    };
  }

  it("rejects overlapping duplicate proposals naming the existing workflow id unless allowSeparateWorkflow is true", async () => {
    const existing = {
      id: "editorial-loop",
      name: "Editorial Loop",
      steps: [
        { id: "gather", title: "Gather facts", runner: "scout" },
        { id: "draft", title: "Draft post", runner: "writer", needs: ["gather"] },
      ],
    };
    const manifest = makeSquad({ workflows: [existing] });
    const { call, apply } = setupTool(manifest);

    await expect(
      call("lead", {
        workflow: {
          id: "editorial-loop-with-review",
          name: "Editorial Review Flow",
          steps: [
            { id: "gather", title: "Gather facts", runner: "scout" },
            { id: "draft", title: "Draft post", runner: "writer", needs: ["gather"] },
            { id: "review", title: "Review post", runner: "critic", needs: ["draft"] },
          ],
        },
      }),
    ).rejects.toThrow(/already has workflow "editorial-loop" \(Editorial Loop\) with steps \[gather, draft\].*workflow\.id = "editorial-loop".*allowSeparateWorkflow: true/);
    expect(apply).not.toHaveBeenCalled();

    const inPlace = await call("lead", {
      workflow: {
        id: "editorial-loop",
        name: "Editorial Loop",
        steps: [
          { id: "gather", title: "Gather facts", runner: "scout" },
          { id: "draft", title: "Draft post", runner: "writer", needs: ["gather"] },
          { id: "review", title: "Review post", runner: "critic", needs: ["draft"] },
        ],
      },
    });
    expect(inPlace.details).toMatchObject({ ok: true, workflowId: "editorial-loop", applied: true });
    expect(apply).toHaveBeenCalledTimes(1);

    const allowed = await call("lead", {
      allowSeparateWorkflow: true,
      workflow: {
        id: "editorial-loop-standalone",
        name: "Editorial Standalone",
        steps: [
          { id: "gather", title: "Gather facts", runner: "scout" },
          { id: "draft", title: "Draft post", runner: "writer", needs: ["gather"] },
          { id: "review", title: "Review post", runner: "critic", needs: ["draft"] },
        ],
      },
    });
    expect(allowed.details).toMatchObject({ ok: true, workflowId: "editorial-loop-standalone", applied: true });
    expect(apply).toHaveBeenCalledTimes(2);
  });
});
