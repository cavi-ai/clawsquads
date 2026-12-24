import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { openLedger } from "../../src/ledger/store.js";
import type { LedgerWorkflowGrade } from "../../src/ledger/ports/workflow-grades.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { SquadMemoryStore } from "../../src/memory/sqlite-memory-store.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { PANEL_ACTION_PATH, PANEL_MANIFEST_PATH, PANEL_PATH, registerControlUiPanel } from "../../src/control-ui/register.js";
import { createKeyedMutex, createSingleFlight } from "../../src/util/concurrency.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeGrade(id: string): LedgerWorkflowGrade {
  return {
    id,
    squad: "alpha",
    workflow: "ship",
    runNumber: 1,
    trigger: "on-demand",
    auditorModel: "provider-b/elite-1",
    auditorProvider: "provider-b",
    impartiality: "cross-provider-elite",
    scoredAt: 1000,
    overallScore: 84,
    rubric: {
      quality: { score: 85, rationale: "clean output" },
      completeness: { score: 85, rationale: "all steps done" },
      efficiency: { score: 80, rationale: "good token use" },
      adherence: { score: 85, rationale: "followed plan" },
      reliability: { score: 85, rationale: "no retries" },
    },
    metrics: {
      tasks: 3,
      completed: 3,
      failed: 0,
      firstPass: 3,
      sentBack: 0,
      tokens: 1200,
      inputTokens: 900,
      outputTokens: 300,
      cost: 0.02,
      durationMs: 4000,
      toolCalls: 4,
      denials: 0,
      successRatePct: 100,
    },
    findings: [],
    suggestions: [
      {
        id: "s1",
        kind: "skill_patch",
        target: "writer",
        summary: "Tighten checklist",
        rationale: "Avoid extra turn",
        status: "pending",
      },
    ],
    summary: "Strong run",
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("SQLite locking, transactional integrity, and multi-squad concurrency", () => {
  it("supports dual SQLite connections without BUSY errors or lost grade updates and computes usageByMember in SQL", async () => {
    const dir = await makeTempDir("clawsquads-ledger-conc-");
    const dbPath = path.join(dir, "ledger.sqlite");
    const a = openLedger(dbPath);
    const b = openLedger(dbPath);

    try {
      a.recordWorkflowGrade!(makeGrade("g1"));
      const denials = Array.from({ length: 12 }, (_, i) => ({
        member: i % 2 === 0 ? "m1" : "m2",
        sandbox: "sb1",
        at: 1000 + i,
        binary: "curl",
        host: `example-${i}.test`,
        port: 443,
        reason: "policy-block",
      }));

      expect(a.recordGuardDenials(denials.slice(0, 6))).toBe(6);
      expect(b.recordGuardDenials(denials.slice(6))).toBe(6);
      expect(a.listGuardDenials(["m1", "m2"], 0, 50)).toHaveLength(12);

      // Interleaved rating + suggestion status update on the same grade row preserve both fields.
      a.rateWorkflowGrade!("g1", { score: 92, comment: "Crisp pacing", at: 2000 });
      b.setGradeSuggestionStatus!("g1", "s1", "applied");
      const finalGrade = a.getWorkflowGrade!("g1");
      expect(finalGrade?.userScore).toBe(92);
      expect(finalGrade?.userComment).toBe("Crisp pacing");
      expect(finalGrade?.suggestions[0]?.status).toBe("applied");

      // SQL usageByMember matches exact per-member rollup and picks the latest non-null model.
      a.recordAgentRun({
        runId: "r1",
        member: "m1",
        model: "model-old",
        startedAt: 100,
        endedAt: 200,
        success: true,
        inputTokens: 100,
        outputTokens: 50,
        tokens: 150,
        calls: 1,
      });
      b.recordAgentRun({
        runId: "r2",
        member: "m1",
        model: "model-new",
        startedAt: 300,
        endedAt: 400,
        success: true,
        inputTokens: 200,
        outputTokens: 100,
        tokens: 300,
        calls: 2,
      });
      b.recordAgentRun({
        runId: "r3",
        member: "m2",
        model: "model-m2",
        startedAt: 500,
        endedAt: 600,
        success: true,
        inputTokens: 40,
        outputTokens: 10,
        tokens: 50,
        calls: 1,
      });
      const usage = a.usageByMember(150);
      expect(usage.m1).toEqual({
        tokens: 450,
        inputTokens: 300,
        outputTokens: 150,
        runs: 2,
        lastActivityAt: 400,
        model: "model-new",
      });
      expect(usage.m2).toEqual({
        tokens: 50,
        inputTokens: 40,
        outputTokens: 10,
        runs: 1,
        lastActivityAt: 600,
        model: "model-m2",
      });
    } finally {
      a.close();
      b.close();
    }
  });

  it("keeps separate squad memory stores isolated and keeps facts/FTS5 consistent under parallel writes", async () => {
    const base = await makeTempDir("clawsquads-mem-conc-");
    const squadA = new SquadMemoryStore({ baseDir: path.join(base, "squad-a") });
    const squadB = new SquadMemoryStore({ baseDir: path.join(base, "squad-b") });

    try {
      await Promise.all([
        ...Array.from({ length: 8 }, (_, i) =>
          squadA.remember({ text: `Alpha fact number ${i} about storyboard`, scope: { member: "writer" } }),
        ),
        ...Array.from({ length: 8 }, (_, i) =>
          squadB.remember({ text: `Beta fact number ${i} about shaders`, scope: { member: "artist" } }),
        ),
      ]);

      const alphaHits = await squadA.recall({ query: "storyboard", scope: { member: "writer" } });
      const betaInAlpha = await squadA.recall({ query: "shaders", scope: { member: "writer" } });
      const betaHits = await squadB.recall({ query: "shaders", scope: { member: "artist" } });

      expect(alphaHits).toHaveLength(8);
      expect(betaInAlpha).toHaveLength(0);
      expect(betaHits).toHaveLength(8);
    } finally {
      squadA.close();
      squadB.close();
    }
  });

  it("serializes same-squad writes while allowing separate squads to execute concurrently", async () => {
    const mutex = createKeyedMutex();
    const events: string[] = [];

    let releaseA1!: () => void;
    const gateA1 = new Promise<void>((resolve) => { releaseA1 = resolve; });

    const a1 = mutex.runExclusive("squad-a", async () => {
      events.push("a1:start");
      await gateA1;
      events.push("a1:end");
      return "a1";
    });
    const a2 = mutex.runExclusive("squad-a", async () => {
      events.push("a2:start");
      events.push("a2:end");
      return "a2";
    });
    const b1 = mutex.runExclusive("squad-b", async () => {
      events.push("b1:start");
      events.push("b1:end");
      return "b1";
    });

    await b1;
    // Squad B finished completely while Squad A1 was still holding its lock, and A2 has not started.
    expect(events).toEqual(["a1:start", "b1:start", "b1:end"]);
    releaseA1();
    await Promise.all([a1, a2]);
    expect(events).toEqual(["a1:start", "b1:start", "b1:end", "a1:end", "a2:start", "a2:end"]);
  });

  it("coalesces identical concurrent single-flight workflow starts and keeps separate keys independent", async () => {
    const flight = createSingleFlight();
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });

    const run = () => flight.run("squad-a:workflow-start:release", async () => {
      calls += 1;
      await gate;
      return { ok: true, call: calls };
    });

    const p1 = run();
    const p2 = run();
    const pOther = flight.run("squad-b:workflow-start:release", async () => ({ ok: true, other: true }));

    const otherResult = await pOther;
    expect(otherResult.coalesced).toBe(false);
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(calls).toBe(1);
    expect(r1.coalesced).toBe(false);
    expect(r2.coalesced).toBe(true);
    expect(r1.value).toEqual(r2.value);
  });

  it("serializes same-squad HTTP manifest edits, isolates separate squads, and coalesces same-workflow starts", async () => {
    const dir = await makeTempDir("clawsquads-http-conc-");
    const squadsDir = path.join(dir, "squads");
    const alphaDir = path.join(squadsDir, "alpha");
    const betaDir = path.join(squadsDir, "beta");
    await fs.mkdir(alphaDir, { recursive: true });
    await fs.mkdir(betaDir, { recursive: true });

    const makeManifest = (id: string, name: string, coord: string): SquadManifest => {
      const parsed = parseSquadManifest({
        schemaVersion: 1,
        id,
        name,
        sharedDir: path.join(dir, id, "shared"),
        privateRoot: path.join(dir, id, "private"),
        coordinator: { id: coord, role: "planner" },
        specialists: [{ id: `${coord}-spec`, role: "builder" }],
        workflows: [
          {
            id: "ship",
            name: "Ship",
            steps: [{ id: "step-1", title: "Build", runner: coord }],
          },
        ],
      });
      if (!parsed.ok) throw new Error(parsed.errors.join("; "));
      return parsed.manifest;
    };

    const alphaPath = path.join(alphaDir, "squad.json");
    const betaPath = path.join(betaDir, "squad.json");
    await fs.writeFile(alphaPath, JSON.stringify(makeManifest("alpha", "Alpha", "a-lead"), null, 2));
    await fs.writeFile(betaPath, JSON.stringify(makeManifest("beta", "Beta", "b-lead"), null, 2));

    const registry = createSquadRegistry({ squadsDir });
    const routes = new Map<string, Function>();
    const api = {
      registerHttpRoute: (route: { path: string; handler: Function }) => routes.set(route.path, route.handler),
      on: () => {},
      session: { controls: { registerControlUiDescriptor: () => {} } },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    } as unknown as OpenClawPluginApi;

    const events: string[] = [];
    let releaseAlphaWrite!: () => void;
    const alphaGate = new Promise<void>((resolve) => { releaseAlphaWrite = resolve; });
    let alphaWriteCount = 0;

    let cardCalls = 0;
    let releaseCard!: () => void;
    const cardGate = new Promise<void>((resolve) => { releaseCard = resolve; });
    let releaseGrade!: () => void;
    const gradeGate = new Promise<void>((resolve) => { releaseGrade = resolve; });
    let grading = false;

    registerControlUiPanel(api, {
      registry,
      ledger: openLedger(":memory:"),
      lastSquadPath: path.join(dir, "last-squad.json"),
      workflowProposalsDir: path.join(dir, "wf-proposals"),
      prewarm: false,
      run: async (args) => {
        if (args[0] === "agents") return { code: 0, stdout: "[]", stderr: "" };
        if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [{ key: "acme/one", available: true }] }), stderr: "" };
        if (args[0] === "config") return { code: 0, stdout: "{}", stderr: "" };
        if (args[0] === "workboard" && args[1] === "list") {
          if (grading) await gradeGate;
          return { code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" };
        }
        return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      },
      writeManifest: async (targetPath, next) => {
        events.push(`write-start:${next.id}:${next.name}`);
        if (next.id === "alpha" && alphaWriteCount === 0) {
          alphaWriteCount += 1;
          await alphaGate;
        }
        await fs.writeFile(targetPath, JSON.stringify(next, null, 2));
        events.push(`write-end:${next.id}:${next.name}`);
      },
      createLinkedCard: async () => {
        cardCalls += 1;
        await cardGate;
        return { ok: true as const, cardId: `card-${cardCalls}` };
      },
    });

    const getHandler = routes.get(PANEL_PATH)!;
    const manifestHandler = routes.get(PANEL_MANIFEST_PATH)!;
    const actionHandler = routes.get(PANEL_ACTION_PATH)!;

    const invoke = async (handler: Function, method: string, url: string, body?: unknown) => {
      const payload = body === undefined ? "" : JSON.stringify(body);
      const req = {
        method,
        url,
        headers: { "content-type": "application/json" },
        async *[Symbol.asyncIterator]() {
          if (payload) yield Buffer.from(payload, "utf8");
        },
      };
      const res = { statusCode: 0, body: "" };
      await handler(req, {
        writeHead(status: number) { res.statusCode = status; return this; },
        end(chunk?: string) { res.body = chunk ?? ""; return this; },
      });
      return { status: res.statusCode, body: res.body };
    };

    const readPage = async (squad: string) => {
      const r = await invoke(getHandler, "GET", `${PANEL_PATH}?snapshot=1&squad=${squad}`);
      expect(r.status).toBe(200);
      return JSON.parse(r.body) as { nonce: string; manifestDigest?: string };
    };
    const mintNonce = async (squad: string) => (await readPage(squad)).nonce;

    const [pA1, pA2, pB, nW1, nW2] = await Promise.all([
      readPage("alpha"),
      readPage("alpha"),
      readPage("beta"),
      mintNonce("alpha"),
      mintNonce("alpha"),
    ]);

    const a1 = invoke(manifestHandler, "POST", PANEL_MANIFEST_PATH, {
      nonce: pA1.nonce,
      squad: "alpha",
      baseDigest: pA1.manifestDigest,
      manifest: { ...makeManifest("alpha", "Alpha One", "a-lead") },
    });
    const a2 = invoke(manifestHandler, "POST", PANEL_MANIFEST_PATH, {
      nonce: pA2.nonce,
      squad: "alpha",
      baseDigest: pA2.manifestDigest,
      manifest: { ...makeManifest("alpha", "Alpha Two", "a-lead") },
    });
    const b1 = invoke(manifestHandler, "POST", PANEL_MANIFEST_PATH, {
      nonce: pB.nonce,
      squad: "beta",
      baseDigest: pB.manifestDigest,
      manifest: { ...makeManifest("beta", "Beta One", "b-lead") },
    });

    const bRes = await b1;
    expect(bRes.status).toBe(200);
    expect(events).toContain("write-end:beta:Beta One");
    expect(events).not.toContain("write-start:alpha:Alpha Two");

    // Queue behind the held edit so no engine can finish before the next request arrives.
    const queue = async (action: string, args: Record<string, unknown>) => {
      const reply = await invoke(actionHandler, "POST", PANEL_ACTION_PATH, {
        nonce: await mintNonce("alpha"), squad: "alpha", action, args: { workflowId: "ship", ...args }, async: true,
      });
      expect(reply.status).toBe(202);
      return JSON.parse(reply.body).jobId as string;
    };
    const first = await queue("workflow-start", { engine: "langgraph", dryRun: true, inputs: { branch: "one" } });
    const repeat = await queue("workflow-start", { inputs: { branch: "one" }, dryRun: true, engine: "langgraph" });
    const second = await queue("workflow-start", { engine: "langgraph", dryRun: true, inputs: { branch: "two" } });
    const approveA = await queue("workflow-approve", { engine: "lobster", token: "first", approve: true });
    const approveB = await queue("workflow-approve", { engine: "lobster", token: "second", approve: true });
    releaseAlphaWrite();
    expect(first).toBe(repeat);
    expect(new Set([first, second, approveA, approveB]).size).toBe(4);
    const [a1Res, a2Res] = await Promise.all([a1, a2]);
    expect(a1Res.status).toBe(200);
    // The second save was made from a read older than the first one's write: it runs after that write and is refused with the squad as it is.
    expect(a2Res.status).toBe(409);
    const refused = JSON.parse(a2Res.body) as { nonce: string; snapshot: { manifestDigest?: string; manifest: { name: string } } };
    expect(refused).toMatchObject({ ok: false, code: "conflict", errors: [expect.any(String)] });
    expect(refused.snapshot.manifest.name).toBe("Alpha One");
    expect(events).not.toContain("write-start:alpha:Alpha Two");
    const a3Res = await invoke(manifestHandler, "POST", PANEL_MANIFEST_PATH, {
      nonce: refused.nonce,
      squad: "alpha",
      baseDigest: refused.snapshot.manifestDigest,
      manifest: { ...makeManifest("alpha", "Alpha Two", "a-lead") },
    });
    expect(a3Res.status).toBe(200);
    expect(events.indexOf("write-end:alpha:Alpha One")).toBeLessThan(events.indexOf("write-start:alpha:Alpha Two"));

    const wf1 = invoke(actionHandler, "POST", PANEL_ACTION_PATH, {
      nonce: nW1,
      squad: "alpha",
      action: "workflow-start",
      args: { workflowId: "ship" },
    });
    const wf2 = invoke(actionHandler, "POST", PANEL_ACTION_PATH, {
      nonce: nW2,
      squad: "alpha",
      action: "workflow-start",
      args: { workflowId: "ship" },
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    releaseCard();
    const [wf1Res, wf2Res] = await Promise.all([wf1, wf2]);
    expect(wf1Res.status).toBe(200);
    expect(wf2Res.status).toBe(200);
    expect(cardCalls).toBe(1);

    grading = true;
    try {
      const grade = async (runNumber: number) => invoke(actionHandler, "POST", PANEL_ACTION_PATH, {
        nonce: await mintNonce("alpha"),
        squad: "alpha",
        action: "workflow-grade",
        args: { workflowId: "ship", runNumber },
        async: true,
      });
      const [one, two] = await Promise.all([grade(1), grade(2)]);
      expect([one.status, two.status]).toEqual([202, 202]);
      expect(JSON.parse(one.body).jobId).not.toBe(JSON.parse(two.body).jobId);
    } finally {
      releaseGrade();
    }
  });
});
