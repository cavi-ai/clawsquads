import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { GatewayRpcCaller } from "../../src/runners/gateway-rpc.js";
import { parseSquadManifest, type SquadManifest, type SquadWorkflow } from "../../src/manifest/squad-manifest.js";
import { usesOpenShellHandoff } from "../../src/host/host-sandbox.js";
import { memberMatrix } from "../../src/control-ui/data/views/member-matrix.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { buildBoardUpsert } from "../../src/workboard/board-spec.js";
import { handoffFor, readAttachment, verifyAttachment } from "../../src/workboard/handoff.js";
import { listBoardCards } from "../../src/host/host-port.js";
import { artifactName, openShellHandoffIssues, usesInternalHandoff } from "../../src/workflow/artifacts.js";
import { buildWorkflowStepCardSpec, workflowCardKey } from "../../src/workflow/workflow-run.js";

const parsed = parseSquadManifest({
  schemaVersion: 1, id: "crew", sharedDir: "/srv/shared", privateRoot: "/srv/private",
  sandbox: { enabled: true, backend: "openshell" },
  board: { adapter: "openclaw" },
  coordinator: { id: "lead" }, specialists: [{ id: "builder", domain: "build" }],
  workflows: [{ id: "ship", steps: [
    { id: "plan", title: "Write a brief", runner: "lead", outputs: ["/squad/feature/spec.md", "/squad/demo.mp4"] },
    { id: "build", title: "Deliver", runner: "builder", needs: ["plan"], inputs: ["/squad/feature/spec.md", "/squad/demo.mp4"], outputs: ["/squad/build.txt"] },
  ] }],
});
if (!parsed.ok) throw new Error(parsed.errors.join("; "));
const manifest = parsed.manifest;
const workflow = manifest.workflows![0]!;
const worker = { agentId: "builder", sessionKey: "agent:builder:subagent:workboard-crew-child" };
const file = { id: "attachment", cardId: "parent", fileName: "feature/spec.md", byteSize: 12, createdAt: 20 };
function cards(squad: SquadManifest = manifest, flow: SquadWorkflow = workflow, handoff?: boolean) {
  return flow.steps.map((step, index) => {
    const parents = index ? ["parent"] : [];
    const result = buildWorkflowStepCardSpec({ manifest: squad, workflow: flow, step, run: 1, parents, handoff });
    if (!result.ok) throw new Error(result.errors.join("; "));
    const { boardId, idempotencyKey, agentId, labels, notes } = result.spec;
    return {
      id: index ? "child" : "parent", status: index ? "running" : "done", agentId, labels, notes,
      sessionKey: index ? worker.sessionKey : "producer",
      metadata: {
        automation: { boardId, idempotencyKey },
        links: parents.map(targetCardId => ({ type: "parent", targetCardId })),
        attachments: index ? [] : [{ ...file, id: "old" }, file],
        artifacts: index ? [] : [{ path: "demo.mp4", url: "https://media.example/demo.mp4", createdAt: 21 }],
      },
    };
  });
}

describe("Workboard handoff", () => {
  // Opt-in only on a disposable Gateway. No dispatcher or model is invoked.
  it.runIf(process.env.CLAWSQUADS_WORKBOARD_RIG === "1" && process.env.OPENCLAW_HOME && process.env.OPENCLAW_CONFIG_PATH && process.env.OPENCLAW_GATEWAY_PORT)(
    "reads a real Workboard parent's bytes through the OpenClaw SDK", async ({ onTestFinished }) => {
      // The default test environment creates a fresh device. Use only the disposable rig's
      // state and its own configuration so the SDK sees the same Gateway as the rig CLI.
      const state = path.resolve(process.env.OPENCLAW_HOME!, "state");
      expect(process.env.OPENCLAW_CONFIG_PATH).toBe(path.join(state, "openclaw.json"));
      const previous = process.env.OPENCLAW_STATE_DIR!;
      onTestFinished(() => { process.env.OPENCLAW_STATE_DIR = previous; });
      process.env.OPENCLAW_STATE_DIR = state;
      const { callGatewayFromCli } = await import("openclaw/plugin-sdk/gateway-runtime");
      const call: GatewayRpcCaller = async <T>(method: string, params?: Record<string, unknown>) =>
        await callGatewayFromCli(method, { json: true, timeout: "5000", port: process.env.OPENCLAW_GATEWAY_PORT }, params, { progress: false }) as T;
      const squad = { ...manifest, id: "proof-" + randomUUID() };
      const steps = workflow.steps.map((step, i) => i ? { ...step, inputs: ["feature/spec.md"] } : { ...step, outputs: ["/squad/feature/spec.md"] });
      const flow = { ...workflow, steps };
      squad.workflows = [flow];
      async function create(index: number, parents: string[]) {
        const built = buildWorkflowStepCardSpec({ manifest: squad, workflow: flow, step: steps[index]!, run: 1, parents });
        if (!built.ok) throw new Error(built.errors.join("; "));
        const { card } = await call<{ card: { id: string } }>("workboard.cards.create", {
          ...built.spec, status: index ? "todo" : "done", ...(index && { sessionKey: worker.sessionKey }),
        });
        return card.id;
      }
      const producer = await create(0, []);
      const content = "Review this revision " + randomUUID();
      await call("workboard.cards.attachments.add", { id: producer, fileName: file.fileName, contentBase64: Buffer.from(content).toString("base64") });
      const consumer = await create(1, [producer]);
      // Workboard holds every linked child until it has resolved its parents.
      const queued = await listBoardCards(call, squad.id);
      expect(() => handoffFor(squad, queued, consumer, worker)).toThrow(/active workflow card/);
      await call("workboard.cards.move", { id: consumer, status: "running" });
      const transfer = handoffFor(squad, await listBoardCards(call, squad.id), consumer, worker);
      const source = transfer?.inputs.get(file.fileName);
      if (!source || "url" in source) throw new Error("No parent attachment");
      expect((await readAttachment(call, source)).text).toBe(content);
      await call("workboard.cards.move", { id: consumer, status: "done" });
    }, 30_000);
  it("preflights the handoff before a dependency or upload permission can strand a card", () => {
    const draft = structuredClone(manifest);
    const findings = () => runSquadDoctor(draft).findings.filter(f => f.code === "openshell-handoff");
    expect(findings()).toHaveLength(0);
    draft.workflows![0]!.steps[1]!.needs = [];
    expect(findings()[0]?.message).toContain("direct producer");
    draft.coordinator.tools = { deny: ["workboard_attachment_add"] };
    expect(findings().some(f => f.message.includes("workboard_attachment_add"))).toBe(true);
    draft.workflows![0]!.steps[0]!.outputs = ["../private/report.md"];
    expect(findings()).toContainEqual(expect.objectContaining({
      path: "workflows.0.steps.0", message: expect.stringContaining("../private/report.md"),
    }));
  });
  it("uses only the latest named attachment and returns media references without fetching them", () => {
    const board = cards();
    const transfer = handoffFor(manifest, board, "child", worker)!;
    expect(transfer.inputs.get(file.fileName)).toEqual(file);
    expect(transfer.inputs.get("demo.mp4")).toMatchObject({ url: "https://media.example/demo.mp4" });
    expect(transfer.outputs).toEqual([{ name: "build.txt", file: undefined }]);
    expect(board[1]!.notes).toContain("Required attachments: build.txt");
    expect(board[1]!.notes).not.toContain("/squad/");
    expect(buildBoardUpsert(manifest, manifest.id)).not.toHaveProperty("defaultWorkspace");
    expect(() => handoffFor(manifest, board, "child", { ...worker, sessionKey: "other" })).toThrow(/own/);
    expect(() => handoffFor(manifest, board, "child", { ...worker, agentId: "other" })).toThrow(/own/);
  });
  it("invalidates read receipts on manual restarts and reissued media links", () => {
    const [parent, consumer] = cards();
    const child = { ...consumer!, runId: "run-1", startedAt: 30 };
    const before = handoffFor(manifest, [parent!, child], "child", worker)!;
    const restarted = { ...child, events: [{ kind: "moved", fromStatus: "todo", toStatus: "running", at: 40 }] };
    const after = handoffFor(manifest, [parent!, restarted], "child", worker)!;
    expect(after.attempt).not.toEqual(before.attempt);
    parent!.metadata.artifacts.push({ ...parent!.metadata.artifacts[0]!, createdAt: 50 });
    const updated = handoffFor(manifest, [parent!, restarted], "child", worker)!;
    expect(updated.inputs.get("demo.mp4")?.id).not.toEqual(after.inputs.get("demo.mp4")?.id);
    expect(updated.inputs.get(file.fileName)).toEqual(after.inputs.get(file.fileName));
  });
  it("requires fresh results after retry and keeps the worker's uploads through review", () => {
    const [producer, workerCard] = cards();
    const old = { ...file, cardId: "child", fileName: "build.txt", createdAt: 50 };
    const child = { ...workerCard!, startedAt: 30, execution: { startedAt: 100 },
      metadata: { ...workerCard!.metadata, attachments: [old] } };
    const output = (card: typeof workerCard, review = false) =>
      handoffFor(manifest, [producer!, card!], "child", worker, review)?.outputs[0]?.file;
    expect(output(child)).toBeUndefined();
    const review = { ...workerCard!, status: "review", startedAt: 30,
      metadata: { ...child.metadata, attempts: [{ startedAt: 30 }, { startedAt: 100 }] } };
    expect(output(review, true)).toBeUndefined();
    const fresh = { ...old, id: "fresh", createdAt: 100 };
    child.metadata.attachments.push(fresh);
    expect(output(child)).toEqual(fresh);
    expect(output(review, true)).toEqual(fresh);
    const sentBack = { ...child, events: [{ kind: "moved", fromStatus: "todo", toStatus: "running", at: 200 }] };
    expect(output(sentBack)).toBeUndefined();
    expect(() => handoffFor(manifest, [{ ...producer!, execution: { startedAt: 25 } }, child], "child", worker))
      .toThrow(/parent attachment/);
    producer!.metadata.attachments.push({ ...file, createdAt: 26 });
    expect(() => handoffFor(manifest, [{ ...producer!, execution: { startedAt: 25 } }, child], "child", worker))
      .toThrow(/demo.mp4/);
  });
  it("uses the same relative artifact names and handoff for attached and managed runners", () => {
    const squad = structuredClone(manifest);
    squad.sandbox.backend = "docker";
    squad.specialists[0]!.source = "host";
    const flow = squad.workflows![0]!;
    flow.steps[0]!.outputs = ["feature/spec.md", "demo.mp4"];
    flow.steps[1]!.inputs = ["feature/spec.md", "demo.mp4"];
    const host = { agents: { entries: { builder: { sandbox: { mode: "all", backend: "openshell" } } } } };
    expect(usesOpenShellHandoff(squad, {}, flow)).toBe(false);
    const enabled = usesOpenShellHandoff(squad, host, flow);
    expect(enabled).toBe(true);
    const board = cards(squad, flow, enabled);
    expect(board[0]!.notes).toContain("Required attachments: feature/spec.md");
    expect(handoffFor(squad, board, "child", worker, false, host)?.inputs.get(file.fileName)).toEqual(file);
  });
  it("refuses absent, replaced, stale and unrelated inputs", () => {
    for (const change of [
      (b: ReturnType<typeof cards>) => b[0]!.metadata.attachments.splice(0),
      (b: ReturnType<typeof cards>) => b[1]!.metadata.links.splice(0),
      (b: ReturnType<typeof cards>) => { b[0]!.metadata.automation.boardId = "outside"; },
      (b: ReturnType<typeof cards>) => { b[0]!.metadata.automation.idempotencyKey = workflowCardKey("crew", "ship", 2, "plan"); },
      (b: ReturnType<typeof cards>) => { b[0]!.status = "review"; },
      (b: ReturnType<typeof cards>) => { b[1]!.status = "done"; },
      (b: ReturnType<typeof cards>) => { b[0]!.labels = []; },
      (b: ReturnType<typeof cards>) => { b[0]!.metadata.artifacts[0]!.url = "file:///private"; },
      (b: ReturnType<typeof cards>) => { b[0]!.metadata.artifacts[0]!.url = "not-a-url"; },
    ]) {
      const board = cards();
      change(board);
      const isMalformed = board[0]!.metadata.artifacts[0]?.url === "not-a-url";
      expect(() => handoffFor(manifest, board, "child", worker)).toThrow(isMalformed ? /Pass workboard_complete an artifact/ : undefined);
    }
  });

  it("treats workflowEngine direct as internal only when no workflow overrides to another engine", () => {
    const mixed = structuredClone(manifest);
    mixed.sandbox = { enabled: false, backend: "docker" };
    mixed.workflowEngine = "direct";
    mixed.workflows = [
      { id: "wf-direct", steps: [{ id: "s1", title: "S1", runner: "lead" }] },
      { id: "wf-board", engine: "workboard", steps: [{ id: "s1", title: "S1", runner: "lead" }] },
    ];
    expect(usesInternalHandoff(mixed, {})).toBe(false);
    expect(usesInternalHandoff(mixed, {}, mixed.workflows[0])).toBe(true);
    expect(usesInternalHandoff(mixed, {}, mixed.workflows[1])).toBe(false);
  });
  it("checks the returned identity, text, encoding and byte count", () => {
    const result = { attachment: file, contentBase64: "SGVsbG8gc3F1YWQK" };
    expect(verifyAttachment(file, result)).toMatchObject({ text: "Hello squad\n", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(() => verifyAttachment({ ...file, cardId: "other" }, result)).toThrow(/metadata/);
    expect(() => verifyAttachment({ ...file, createdAt: 99 }, result)).toThrow(/metadata/);
    for (const body of ["", "bad encoding", "AAAAAAAAAAAAAAAA", "////////////////"]) {
      expect(() => verifyAttachment(file, { ...result, contentBase64: body })).toThrow();
    }
    for (const path of ["/squad/../secrets", "/squad/.env", "/other/spec.md", "/squad/a//b", "/squad/a\\b"]) {
      expect(artifactName(manifest, path)).toBeUndefined();
    }
  });
  it("distinguishes a configured model from observed use and partial sandbox coverage", () => {
    const matrix = memberMatrix(manifest, { agents: { defaults: { sandbox: { mode: "non-main" } } } }, {
      at: 1,
      gateway: { ok: true, ms: 0, data: { lead: { known: true, workspaceMatches: true, model: "local/alpha" }, builder: { known: false, workspaceMatches: false } } },
      usage: { ok: true, ms: 0, data: { lead: { source: "ledger", tokens30d: 42, cost30d: null, missingCostEntries: 1, model: "local/beta" } } },
      runs: { ok: true, ms: 0, data: { lead: { sandboxed: true, backend: "openshell", openshell: { enabled: true, state: "unreachable", binds: 0 } } } },
      knowledge: { error: "unavailable", errorSummary: "unavailable" },
      cards: { ok: false, reason: "unavailable", errorSummary: "unavailable", ms: 0 },
    });
    expect(matrix.rows[0]?.slice(1, 6)).toEqual(["OpenShell · non-main only · unreachable", "None", "Workboard", "local/alpha", "local/beta"]);
    expect(matrix.rows[1]?.[1]).toBe("Missing agent");
  });

  it("accepts authorized shared members as direct artifact producers in openShellHandoffIssues", () => {
    const home = { ...manifest, id: "shared-home", coordinator: { id: "partner", sharedWith: ["crew"] }, specialists: [] };
    const consumer = structuredClone(manifest);
    consumer.sharedMembers = [{ id: "partner", homeSquad: "shared-home" }];
    consumer.workflows![0]!.steps[0]!.runner = "partner";
    const registry = { byMember: (id: string) => id === "partner" ? { manifest: home } : undefined };
    expect(openShellHandoffIssues(consumer, consumer.workflows![0]!, {}, registry)).toEqual([]);
    const revoked = { ...home, coordinator: { id: "partner", sharedWith: ["other"] } };
    const revokedRegistry = { byMember: (id: string) => id === "partner" ? { manifest: revoked } : undefined };
    expect(openShellHandoffIssues(consumer, consumer.workflows![0]!, {}, revokedRegistry)[0]?.message).toContain("direct producer");
  });
});
