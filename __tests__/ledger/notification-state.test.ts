import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { openNotificationState } from "../../src/ledger/ports/notification-state.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { recordNoticeResult, sessionNotice } from "../../src/notifications.js";
import { createNotificationReconciler } from "../../src/workboard/notification-reconciler.js";
import { buildSquadNotice } from "../../src/workboard/notice-format.js";
import { workflowCardKey, workflowCardLabels, type WorkflowBoardCard } from "../../src/workflow/workflow-run.js";

const target = { agentId: "lead", sessionKey: "agent:lead:main", sessionId: "first", lifecycleRevision: "v1" };
const notice = { target, local: true, ...buildSquadNotice({
  kind: "proposal", tone: "info", status: "Pending", title: "Review the pending proposal.",
}) };
const day = 86_400_000;

describe("notification receipts", () => {
  it("reads and resolves a pending approval saved by 1.0.2", () => {
    const database = new DatabaseSync(":memory:");
    try {
      database.exec(`CREATE TABLE gate_prompts (
        binding TEXT PRIMARY KEY, approval TEXT, expires INTEGER NOT NULL, attempts INTEGER NOT NULL
      )`);
      const binding = JSON.stringify(["studio", "publish", "review"]);
      database.prepare("INSERT INTO gate_prompts VALUES (?, ?, ?, ?)").run(binding, "saved-id", 800, 1);

      const state = openNotificationState(database);
      expect(state.prompt(binding)).toEqual({ id: "saved-id", expires: 800, attempts: 1 });
      expect(state.activePrompts("studio", 100).byBinding.get(binding)).toEqual({ approvalId: "saved-id" });
      state.settled(binding);
      expect(state.activePrompts("studio", 100).byBinding.size).toBe(0);
      expect(state.prompt(binding)).toEqual({ id: null, expires: 800, attempts: 0 });
      state.reopen(binding, 800);
      expect(state.prompt(binding)).toBeUndefined();
      expect(state.reserve(binding, 1_800, 800)).toBe(true);
      state.accepted(binding, "new-id", 805);
      expect(state.activePrompts("studio", 810).byBinding.get(binding)).toEqual({ approvalId: "new-id", requestedAt: 805 });
      state.reopen(binding, 1_800);
      expect(state.prompt(binding)).toBeUndefined();
      expect(state.reserve(binding, 2_800, 1_800)).toBe(true);
      expect(state.prompt(binding)).toEqual({ id: null, expires: 2_800, attempts: 1 });
    } finally {
      database.close();
    }
  });

  it("waits for a requested approval to acquire its persisted ID", async () => {
    const file = new DatabaseSync(":memory:");
    try {
      const db = openNotificationState(file);
      const binding = JSON.stringify(["studio", "publish", "review"]);
      const accepted = Promise.withResolvers<void>();
      expect(db.reserve(binding, 1_000, 100)).toBe(true);
      const registration = db.registerPrompt(binding, async () => {
        await accepted.promise;
        db.accepted(binding, "native-id", 101);
      });
      const status = db.waitForPromptRegistrations([binding]).then(() => db.activePrompts("studio", 102).byBinding.get(binding));
      await db.waitForPromptRegistrations(["unrelated"]);
      accepted.resolve();
      await expect(status).resolves.toEqual({ approvalId: "native-id", requestedAt: 101 });
      await registration;
    } finally {
      file.close();
    }
  });

  it("uses only the pinned host conversation and keeps local-only updates in the transcript", () => {
    const generation = { ...target, storePath: "/session-store" };
    const routed = { ...notice, local: false };
    expect(sessionNotice("event", routed, generation)).toEqual({
      generation, idempotencyKey: expect.stringMatching(/^[0-9a-f]{64}$/),
      notice: { type: "squad-notice", viewVersion: 1, text: notice.text, data: notice.data, presentation: notice.presentation },
      deliver: {},
    });
    expect(sessionNotice("event", notice, generation)).not.toHaveProperty("deliver");
    expect(sessionNotice("event", { ...routed, target: { ...target, localOnly: true } }, generation)).not.toHaveProperty("deliver");
    expect(sessionNotice("event", routed, undefined)).toBeUndefined();
    for (const field of ["agentId", "sessionKey", "sessionId", "lifecycleRevision"]) {
      expect(sessionNotice("event", routed, { ...generation, [field]: "other" })).toBeUndefined();
    }
    const structured = {
      ...routed,
      ...buildSquadNotice({ kind: "card", tone: "success", status: "Completed", title: "Ship", body: "Done" }),
    };
    expect(sessionNotice("structured", structured, generation)).toMatchObject({
      notice: {
        type: "squad-notice",
        viewVersion: 1,
        text: structured.text,
        data: structured.data,
        presentation: structured.presentation,
      },
      deliver: {},
    });
  });

  it("pins the initiating session and resumes only unfinished deliveries after reopening the ledger", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-notices-"));
    const file = path.join(root, "ledger.sqlite");
    let ledger = openLedger(file);
    try {
      const db = ledger.notificationState()!;
      db.remember("card:one", "writing", target, 100);
      db.remember("card:one", "other", { ...target, sessionId: "second" }, 200);
      expect(db.watching("writing")).toBe(true);
      expect(db.watching("other")).toBe(false);
      expect(db.queue("one", notice, 100)).toBe(true);
      expect(db.queue("one", { ...notice, local: false }, 101)).toBe(false);
      expect(db.queue("two", notice, 100)).toBe(true);
      db.complete("two", "transcript");
      expect(db.reserve("gate", 1_000, 100)).toBe(true);
      db.accepted("gate", "native-id");
      ledger.close();
      ledger = openLedger(file);
      const reopened = ledger.notificationState()!;
      expect(reopened.target("card:one")).toEqual({ target, created: 100 });
      expect(reopened.target("card:missing")).toBeUndefined();
      expect(reopened.pending()).toEqual([{ id: "one", notice }]);
      expect(reopened.delivery("two")).toBe("transcript");
      expect(reopened.queue("two", notice, 110)).toBe(false);
      expect(reopened.prompt("gate")).toEqual({ id: "native-id", expires: 1_000, attempts: 1 });
      expect(reopened.reserve("gate", 2_000, 1_001)).toBe(false);
      reopened.settled("gate");
      expect(reopened.prompt("gate")?.id).toBeNull();
      expect(reopened.reserve("gate", 3_000, 2_001)).toBe(false);
      expect(reopened.reserve("new-revision", 3_000, 2_001)).toBe(true);
      expect(reopened.reserve("new-revision", 4_000, 2_999)).toBe(false);
      expect(reopened.reserve("new-revision", 4_000, 3_001)).toBe(true);
      expect(reopened.reserve("new-revision", 5_000, 4_001)).toBe(false);
    } finally {
      ledger.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("keeps the host's request time after expiry without inventing one for undelivered requests", () => {
    const database = new DatabaseSync(":memory:");
    try {
      const db = openNotificationState(database);
      expect(db.reserve("held", 800, 100)).toBe(true);
      expect(db.prompt("held")?.requestedAt).toBeUndefined();
      db.accepted("held", "approval-id", 230);
      expect(db.prompt("held")).toMatchObject({ id: "approval-id", requestedAt: 230 });
      db.settled("held");
      expect(openNotificationState(database).prompt("held")).toMatchObject({ id: null, requestedAt: 230 });
      expect(db.reserve("other", 900, 100)).toBe(true);
      expect(db.prompt("other")?.requestedAt).toBeUndefined();
    } finally {
      database.close();
    }
  });

  it("preserves a transcript copy while channel delivery is pending", () => {
    const database = new DatabaseSync(":memory:");
    try {
      const routed = { ...notice, local: false };
      const db = openNotificationState(database);
      expect(db.queue("event", routed, 100)).toBe(true);
      const failed = { status: "failed", stage: "delivery", error: "offline" } as const;
      expect(recordNoticeResult(db, "event", failed, "channel")).toBe("fallback");
      expect(recordNoticeResult(db, "event", { status: "posted", delivered: false }, "fallback")).toBe("retry");
      expect(db.pending(101)).toEqual([{ id: "event", notice: routed }]);
      expect(db.delivery("event")).toBe("transcript");
      expect(recordNoticeResult(db, "event", failed, "channel")).toBe("retry");
      expect(recordNoticeResult(db, "event", { status: "posted", delivered: true }, "channel")).toBe("complete");
      recordNoticeResult(db, "event", { status: "skipped", reason: "session-changed" }, "channel");
      expect(db.pending(102)).toHaveLength(0);
      expect(db.delivery("event")).toBe("channel");
      db.queue("no-channel", routed, 103);
      expect(recordNoticeResult(db, "no-channel", { status: "posted", delivered: false }, "channel")).toBe("complete");
      expect(db.delivery("no-channel")).toBe("transcript");
      db.queue("local-only", notice, 104);
      expect(recordNoticeResult(db, "local-only", { status: "posted", delivered: false }, "transcript")).toBe("complete");
      expect(db.delivery("local-only")).toBe("transcript");
      expect(db.pending(105)).toHaveLength(0);
    } finally {
      database.close();
    }
  });

  it("recovers interrupted transcript writes without sending old channel messages or reissuing receipts", () => {
    const database = new DatabaseSync(":memory:");
    try {
      const db = openNotificationState(database);
      db.remember("card:one", "writing", target, 100);
      db.rememberSquadRoute("writing", target, false, 100);
      db.queue("event", { ...notice, local: false }, 100);
      db.transcript("event");
      db.queue("interrupted", { ...notice, local: false }, 100);
      db.prune(day + 101);
      expect(db.pending(day + 101)).toEqual([{ id: "interrupted", notice }]);
      expect(db.delivery("event")).toBe("transcript");
      expect(db.hasNotice("event")).toBe(true);
      expect(db.watching("writing")).toBe(true);
      db.prune(30 * day + 101);
      expect(db.hasNotice("event")).toBe(false);
      expect(db.watching("writing")).toBe(false);
      expect(db.target("squad:writing", "writing")).toEqual({ target: { ...target, localOnly: false }, created: 100 });
      const rotated = { ...target, sessionId: "second", lifecycleRevision: "v2" };
      db.rememberSquadRoute("writing", rotated, true, 30 * day + 200);
      expect(db.target("squad:writing", "writing")).toEqual({ target: { ...rotated, localOnly: true }, created: 100 });
    } finally {
      database.close();
    }
  });

  it("rotates background reads across gated and watched boards without requiring an open panel", () => {
    const database = new DatabaseSync(":memory:");
    try {
      const db = openNotificationState(database);
      const manifests = ["idle", "local", "watched", "one", "two", "three", "four"].map((id) => {
        const runner = `${id}-lead`;
        const parsed = parseSquadManifest({
          schemaVersion: 1, id, sharedDir: "/shared", privateRoot: "/private", coordinator: { id: runner, role: "lead" },
          ...(id === "local" ? { modelRouting: "local-only" } : {}),
          specialists: [],
          workflows: id === "idle" || id === "watched" ? [] : [{
            id: "publish", steps: [{ id: "review", title: "Review", runner, approval: { prompt: "Release?" } }],
          }],
        });
        if (!parsed.ok) throw new Error(parsed.errors.join(", "));
        return parsed.manifest;
      });
      db.remember("card:one", "watched", target, 100);
      const service = createNotificationReconciler();
      const first = service.tick(manifests, db);
      expect(first).toEqual(["watched", "one", "two", "three"]);
      expect(service.tick(manifests, db)).toEqual(["four", "watched", "one", "two"]);
      expect(service.tick([], db)).toEqual([]);

      const manifest = manifests.find(({ id }) => id === "one")!;
      const workflow = manifest.workflows![0]!;
      const empty: WorkflowBoardCard[] = [];
      expect(service.tick([manifest], db)).toEqual(["one"]);
      expect(service.inspect(manifest, empty)).toEqual([]);
      service.complete(manifest, empty);
      expect(service.tick([manifest], db)).toEqual(["one"]);
      expect(service.inspect(manifest, empty)).toBeUndefined();
      const held = [{
        id: "card-1", updatedAt: 123, status: "blocked", labels: workflowCardLabels(workflow, "review", true),
        metadata: { automation: { idempotencyKey: workflowCardKey("one", "publish", 1, "review") } },
      }];
      expect(service.tick([manifest], db)).toEqual(["one"]);
      const pending = service.inspect(manifest, held);
      expect(pending).toMatchObject([{ cardId: "card-1", workflowId: "publish", stepId: "review", updatedAt: 123 }]);
      service.complete(manifest, held);
      expect(service.inspect(manifest, held)).toBeUndefined();
      expect(service.inspect(manifest, held, undefined, true)).toEqual(pending);
    } finally {
      database.close();
    }
  });
});
