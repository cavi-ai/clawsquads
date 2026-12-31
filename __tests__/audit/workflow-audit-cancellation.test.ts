import { expect, it, vi } from "vitest";
import { buildWorkflowRunRecordFromBoard, runWorkflowAudit } from "../../src/audit/workflow-auditor.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { workflowCardKey } from "../../src/workflow/workflow-card-link.js";
import { testLedger } from "../helpers/live-data-fixtures.js";

it("settles an aborted queued audit while the active audit still holds the lock", async () => {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "audit-cancel",
    sharedDir: "/tmp/audit-cancel/shared",
    privateRoot: "/tmp/audit-cancel/private",
    coordinator: { id: "lead" },
    specialists: [{ id: "writer", domain: "publishing" }],
    workflows: [{ id: "publish", steps: [{ id: "draft", title: "Draft", runner: "writer" }] }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const manifest = parsed.manifest;
  const workflow = manifest.workflows![0]!;
  const ledger = testLedger();
  ledger.recordRun({
    cardId: "draft-card", member: "writer", boardId: manifest.id, sessionKey: "agent:writer:draft",
    status: "completed", model: "openai/gpt-5", startedAt: 10, completedAt: 20, durationMs: 10,
    tokens: 20, inputTokens: 10, outputTokens: 10, cost: 0, missingCost: false, toolCalls: 0, sampledAt: 20,
  });
  const runRecord = buildWorkflowRunRecordFromBoard(manifest, workflow, ledger, [{
    id: "draft-card",
    status: "done",
    metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "draft") } },
  }]);
  if (!runRecord) throw new Error("Expected one completed run.");

  const params = { manifest, workflow, runRecord };
  const run = vi.fn();
  const release = Promise.withResolvers<never[]>();
  const entered = Promise.withResolvers<void>();
  const active = runWorkflowAudit({
    run, ledger, loadCatalog: () => { entered.resolve(); return release.promise; },
  }, params);
  await entered.promise;
  const controller = new AbortController();
  const loadCatalog = vi.fn(async () => []);
  const queuedResult = vi.fn();
  const queued = runWorkflowAudit({ run, ledger, loadCatalog, signal: controller.signal }, params).then(queuedResult);
  try {
    controller.abort();
    await vi.waitFor(() => expect(queuedResult).toHaveBeenCalledWith({ ok: false, errors: ["Workflow audit aborted."] }));
  } finally {
    release.resolve([]);
    await Promise.all([active, queued]);
  }
  await runWorkflowAudit({ run, ledger, loadCatalog }, params);
  expect(loadCatalog).toHaveBeenCalledTimes(1);
});
