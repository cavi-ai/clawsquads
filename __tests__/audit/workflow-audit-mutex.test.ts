import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runWorkflowAudit } from "../../src/audit/workflow-auditor.js";
import type { WorkflowRunRecord } from "../../src/ledger/quality.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function tempLedger() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-audit-mutex-"));
  roots.push(dir);
  return openLedger(path.join(dir, "ledger.sqlite"));
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function sampleManifest(): SquadManifest {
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
        steps: [{ id: "script", title: "Draft script", runner: "writer" }],
      },
      {
        id: "release-notes",
        name: "Release notes",
        steps: [{ id: "script", title: "Draft notes", runner: "writer" }],
      },
    ],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

function makeRunRecord(workflow: string, run = 1): WorkflowRunRecord {
  return {
    squad: "studio",
    workflow,
    run,
    steps: [
      {
        cardId: `card-${workflow}-${run}`,
        squad: "studio",
        member: "writer",
        link: { workflow, run, step: "script" },
        outcome: "completed",
        accepted: true,
        sentBack: 0,
        firstPass: true,
        startedAt: 100,
        completedAt: 200,
        durationMs: 100,
        tokens: 100,
        inputTokens: 60,
        outputTokens: 40,
        byModel: [{ model: "anthropic/claude-sonnet-4-6", runs: 1, tokens: 100, inputTokens: 60, outputTokens: 40 }],
        cost: 0.001,
        toolCalls: 1,
        approvals: [],
        denials: 0,
      },
    ],
    pendingSteps: [],
    totals: {
      tasks: 1,
      completed: 1,
      failed: 0,
      firstPass: 1,
      sentBack: 0,
      tokens: 100,
      inputTokens: 60,
      outputTokens: 40,
      cost: 0.001,
      missingCost: 0,
      durationMs: 100,
      toolCalls: 1,
      denials: 0,
    },
    byMember: [{ member: "writer", tasks: 1, tokens: 100, inputTokens: 60, outputTokens: 40 }],
    byModel: [{ model: "anthropic/claude-sonnet-4-6", runs: 1, tokens: 100, inputTokens: 60, outputTokens: 40 }],
  };
}

const AUDIT_PAYLOAD = {
  overallScore: 90,
  summary: "Solid run.",
  rubric: {
    quality: { score: 90, rationale: "Clear." },
    completeness: { score: 90, rationale: "Complete." },
    efficiency: { score: 90, rationale: "Efficient." },
    adherence: { score: 90, rationale: "Adherent." },
    reliability: { score: 90, rationale: "Reliable." },
  },
  findings: [],
  suggestions: [],
};

const CATALOG = async () => [
  { key: "anthropic/claude-opus-4-6", name: "Opus", available: true, local: false, configured: true, isDefault: true, contextWindow: 200_000 },
  { key: "openai/gpt-5.4", name: "GPT-5.4", available: true, local: false, configured: true, isDefault: false, contextWindow: 200_000 },
];

function modelSuccess() {
  return {
    code: 0,
    stderr: "",
    stdout: JSON.stringify({ ok: true, provider: "openai", model: "gpt-5.4", outputs: [{ text: JSON.stringify(AUDIT_PAYLOAD) }] }),
  };
}

describe("runWorkflowAudit keyed mutex", () => {
  it("serializes two concurrent audits for the same squad:workflow", async () => {
    const ledger = await tempLedger();
    try {
      const manifest = sampleManifest();
      const workflow = manifest.workflows![0]!;
      let inFlight = 0;
      let maxConcurrency = 0;
      let calls = 0;
      const firstEntered = deferred();
      const releaseFirst = deferred();

      const run: ClawCommandRunner = async () => {
        calls += 1;
        inFlight += 1;
        maxConcurrency = Math.max(maxConcurrency, inFlight);
        try {
          if (calls === 1) {
            firstEntered.resolve();
            await releaseFirst.promise;
          }
          return modelSuccess();
        } finally {
          inFlight -= 1;
        }
      };

      const p1 = runWorkflowAudit({ ledger, loadCatalog: CATALOG, run }, { manifest, workflow, runRecord: makeRunRecord(workflow.id, 1) });
      const p2 = runWorkflowAudit({ ledger, loadCatalog: CATALOG, run }, { manifest, workflow, runRecord: makeRunRecord(workflow.id, 2) });

      await firstEntered.promise;
      await new Promise((r) => setTimeout(r, 15));
      expect(calls).toBe(1);
      expect(maxConcurrency).toBe(1);

      releaseFirst.resolve();
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);
      expect(calls).toBe(2);
      expect(maxConcurrency).toBe(1);
    } finally {
      ledger.close();
    }
  });

  it("runs concurrent audits for different workflow IDs in parallel", async () => {
    const ledger = await tempLedger();
    try {
      const manifest = sampleManifest();
      const [wfA, wfB] = manifest.workflows!;
      let inFlight = 0;
      let maxConcurrency = 0;
      const bothEntered = deferred();

      const run: ClawCommandRunner = async () => {
        inFlight += 1;
        maxConcurrency = Math.max(maxConcurrency, inFlight);
        if (inFlight === 2) bothEntered.resolve();
        try {
          await bothEntered.promise;
          return modelSuccess();
        } finally {
          inFlight -= 1;
        }
      };

      const [r1, r2] = await Promise.all([
        runWorkflowAudit({ ledger, loadCatalog: CATALOG, run }, { manifest, workflow: wfA!, runRecord: makeRunRecord(wfA!.id, 1) }),
        runWorkflowAudit({ ledger, loadCatalog: CATALOG, run }, { manifest, workflow: wfB!, runRecord: makeRunRecord(wfB!.id, 1) }),
      ]);

      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);
      expect(maxConcurrency).toBe(2);
    } finally {
      ledger.close();
    }
  });

  it("aborts a queued waiter before lock acquisition without invoking the model runner", async () => {
    const ledger = await tempLedger();
    try {
      const manifest = sampleManifest();
      const workflow = manifest.workflows![0]!;
      const firstEntered = deferred();
      const releaseFirst = deferred();

      const holderRun: ClawCommandRunner = async () => {
        firstEntered.resolve();
        await releaseFirst.promise;
        return modelSuccess();
      };
      const waiterRun = vi.fn<ClawCommandRunner>(async () => modelSuccess());

      const p1 = runWorkflowAudit({ ledger, loadCatalog: CATALOG, run: holderRun }, { manifest, workflow, runRecord: makeRunRecord(workflow.id, 1) });
      await firstEntered.promise;

      const controller = new AbortController();
      const p2 = runWorkflowAudit(
        { ledger, loadCatalog: CATALOG, run: waiterRun, signal: controller.signal },
        { manifest, workflow, runRecord: makeRunRecord(workflow.id, 2) },
      );

      await Promise.resolve();
      controller.abort();
      releaseFirst.resolve();

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.ok).toBe(true);
      expect(r2).toEqual({ ok: false, errors: ["Workflow audit aborted."] });
      expect(waiterRun).not.toHaveBeenCalled();
    } finally {
      ledger.close();
    }
  });
});
