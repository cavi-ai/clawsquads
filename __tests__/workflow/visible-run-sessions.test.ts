import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";

import { buildLiveData } from "../../src/control-ui/data/live-data.js";
import { registerSquadGatewayMethods } from "../../src/control-ui/gateway-methods.js";
import { workSection } from "../../src/control-ui/native/session-work.js";
import type { SquadPayload } from "../../src/control-ui/native/payloads.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { ensureVisibleRunSession, formatRunSessionTitle } from "../../src/runners/run-session.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { testLedger } from "../helpers/live-data-fixtures.js";
import { workflowCardKey, workflowCardLabels } from "../../src/workflow/workflow-run.js";
import { createInternalBoardPort } from "../../src/workboard/internal-board-store.js";
import { runDirectWorkflowStep } from "../../src/workflow/direct/direct-runner.js";

function sampleManifest() {
  const res = parseSquadManifest({
    schemaVersion: 1,
    id: "career-ops",
    name: "Career Ops",
    sharedDir: "/tmp/career-ops/shared",
    privateRoot: "/tmp/career-ops/private",
    coordinator: { id: "margaret", role: "coordinator" },
    specialists: [],
    ephemerals: [],
    workflows: [
      {
        id: "pipeline",
        name: "Pipeline",
        steps: [{ id: "run", title: "Run shift", runner: "margaret" }],
      },
    ],
  });
  if (!res.ok) throw new Error(res.errors.join("; "));
  return res.manifest;
}

describe("visible workflow and board run sessions", () => {
  it("formats concise unique titles for OpenClaw sidebar visibility", () => {
    expect(formatRunSessionTitle("Pipeline", "Run shift")).toBe("Pipeline: Run shift");
    expect(formatRunSessionTitle("Pipeline", "Pipeline: already prefixed")).toBe("Pipeline: already prefixed");
    expect(formatRunSessionTitle(undefined, "  " + "x".repeat(200) + "  ")).toHaveLength(160);
    expect(formatRunSessionTitle(undefined, "")).toBe("Workflow run");
  });

  it("pre-registers the direct workflow step session with displayName before launching agent", async () => {
    const manifest = sampleManifest();
    const workflow = manifest.workflows![0]!;
    const step = workflow.steps[0]!;
    const order: string[] = [];
    const callGateway = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      order.push(`rpc:${method}:${String(params?.displayName)}`);
      return { ok: true };
    });
    const run = vi.fn(async (args: string[]) => {
      order.push(`cli:${args[0]}`);
      return { code: 0, stdout: JSON.stringify({ payloads: [{ text: "done" }] }), stderr: "" };
    });
    const result = await runDirectWorkflowStep({ run, callGateway }, { manifest, workflow, step, runNumber: 2 });
    expect(result.ok).toBe(true);
    expect(callGateway).toHaveBeenCalledWith(
      "sessions.create",
      { key: "agent:margaret:clawsquads:career-ops:wf:pipeline:r2:run", agentId: "margaret", displayName: "Pipeline: Run shift" },
      { fallbackToCli: false, timeoutMs: 4000 },
    );
    expect(order).toEqual(["rpc:sessions.create:Pipeline: Run shift", "cli:agent"]);
  });

  it("continues launching the agent turn when sessions.create fails", async () => {
    const callGateway = vi.fn(async () => {
      throw new Error("gateway rejected");
    });
    await expect(
      ensureVisibleRunSession(callGateway, { sessionKey: "agent:margaret:x", agentId: "margaret", title: "Task" }),
    ).resolves.toBeUndefined();
  });

  it("pre-registers internal board card sessions with displayName before launching agent", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-vis-board-"));
    try {
      const manifest = sampleManifest();
      const order: string[] = [];
      const callGateway = vi.fn(async (method: string, params?: Record<string, unknown>) => {
        order.push(`rpc:${method}:${String(params?.displayName)}`);
        return { ok: true };
      });
      const run = vi.fn(async (args: string[]) => {
        order.push(`cli:${args[0]}`);
        return { code: 0, stdout: JSON.stringify({ payloads: [{ text: "finished" }] }), stderr: "" };
      });
      const port = createInternalBoardPort({ manifest, run, callGateway }, { stateDir: dir });
      await port.upsertBoard({ id: manifest.id, name: manifest.name });
      const created = await port.createCard({ boardId: manifest.id, title: "Record shift", agentId: "margaret", status: "todo" });
      expect(created.ok).toBe(true);
      const started = await port.startCard(created.ok ? created.value.cardId : "");
      expect(started.ok).toBe(true);
      await vi.waitFor(() => expect(order).toContain("cli:agent"));
      expect(order[0]).toBe("rpc:sessions.create:Record shift");
      expect(order[1]).toBe("cli:agent");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("exposes sessionKey, startedAt, workflow/step, and running update on squad.status without leaking notes", async () => {
    const manifest = sampleManifest();
    const cards = [
      {
        id: "c-run",
        title: "Record shift",
        status: "running",
        agentId: "margaret",
        priority: "high",
        startedAt: 1000,
        updatedAt: 2000,
        sessionKey: "agent:margaret:clawsquads:career-ops:card:c-run",
        labels: workflowCardLabels(manifest.workflows![0]!, "run", false),
        notes: "Private instructions",
        metadata: {
          automation: { idempotencyKey: workflowCardKey(manifest.id, "pipeline", 1, "run") },
          attempts: [{ startedAt: 1000 }],
          comments: [{ id: "m1", body: "Checking receipts", createdAt: 1900 }],
        },
      },
    ];
    const run = vi.fn(async (args: string[]) => ({
      code: 0,
      stderr: "",
      stdout: args[0] === "workboard" && args[1] === "list" ? JSON.stringify({ cards }) : "[]",
    }));
    const live = await buildLiveData(manifest, {}, { run });
    const methods = new Map<string, (opts: unknown) => Promise<void>>();
    registerSquadGatewayMethods({
      registerGatewayMethod: (name: string, fn: (opts: unknown) => Promise<void>) => methods.set(name, fn),
    } as never, {
      registry: createStaticRegistry([{ id: manifest.id, manifest, path: "/tmp/career-ops.json" }]),
      run,
      ledger: testLedger(),
      expireLive: () => {},
      getLive: async () => live,
    } as never);
    let reply: unknown;
    let err: unknown;
    await methods.get("clawsquads.squad.status")!({
      params: { squadId: manifest.id },
      respond: (ok: boolean, payload: unknown, error?: unknown) => {
        if (ok) reply = payload;
        else err = error;
      },
    });
    expect(err).toBeUndefined();
    const text = JSON.stringify(reply);
    expect(text).not.toContain("Private instructions");
    expect(reply).toMatchObject({
      squad: {
        live: {
          activeCards: [{
            id: "c-run",
            status: "running",
            sessionKey: "agent:margaret:clawsquads:career-ops:card:c-run",
            startedAt: 1000,
            priority: "high",
            attempts: 1,
            workflowId: "pipeline",
            stepId: "run",
            update: "Checking receipts",
            eventAt: 1900,
          }],
        },
      },
    });
  });

  it("renders inspectable card details with Open session and Open card actions in the native Squad panel", () => {
    const prevDoc = globalThis.document;
    const { document } = parseHTML("<!doctype html><html><body></body></html>");
    globalThis.document = document as unknown as Document;
    try {
      const open = vi.fn();
      const host = { connection: { canWrite: true, canGrant: true }, sessions: { open } } as unknown as ControlUiHost;
      const squad = {
        id: "career-ops",
        name: "Career Ops",
        panelUrl: "/plugins/clawsquads/panel?squad=career-ops",
        members: [{ id: "margaret", name: "Margaret", role: "coordinator", domain: null, known: true }],
        ephemerals: [],
        workflows: [],
        live: {
          cardsRunning: 1,
          cardsQueued: 0,
          cardsReview: 0,
          cardsBlocked: 0,
          cardsDone: 0,
          guardBlocked: 0,
          activeCards: [{
            id: "c-run",
            title: "Record shift",
            status: "running",
            agentId: "margaret",
            sessionKey: "agent:margaret:clawsquads:career-ops:card:c-run",
            startedAt: 1_751_968_800_000,
            updatedAt: 1_751_968_900_000,
            workflowId: "pipeline",
            stepId: "record",
            update: "Checking receipts",
          }],
        },
      } as SquadPayload;
      const section = workSection(host, squad)!;
      expect(section.querySelector("details.cs-native-board-card")).not.toBeNull();
      expect(section.querySelector(".cs-native-board-detail")?.textContent).toContain("pipeline · record");
      expect(section.querySelector(".cs-native-session-code")?.textContent).toBe("agent:margaret:clawsquads:career-ops:card:c-run");
      expect(section.querySelector('a[href="/plugins/clawsquads/panel?squad=career-ops#cabinet/card=c-run"]')?.textContent).toBe("Open card");
      const openSessionBtn = [...section.querySelectorAll("button")].find((b) => b.textContent === "Open session")!;
      openSessionBtn.click();
      expect(open).toHaveBeenCalledWith({ sessionKey: "agent:margaret:clawsquads:career-ops:card:c-run", agentId: "margaret" });
    } finally {
      globalThis.document = prevDoc;
    }
  });
});
