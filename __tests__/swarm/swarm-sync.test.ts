import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseBoardTranscript, extractMentions } from "../../src/swarm/swarm-board.js";
import { checkArtifactPath, isSafeRunId } from "../../src/swarm/swarm-paths.js";
import { defaultSwarmRunId, exportSquadSwarmBundle, ingestSwarmRun, listSwarmRuns, readSwarmState } from "../../src/swarm/swarm-sync.js";
import { swarmManifest, tempShared } from "./swarm-fixture.js";

type Msg = { seq?: number | string; agent: string; text: string; time?: string };

async function exported(runId = "r1", extra: Record<string, unknown> = {}) {
  const sharedDir = fs.realpathSync(tempShared());
  const manifest = swarmManifest(sharedDir, extra);
  const result = await exportSquadSwarmBundle(manifest, manifest.workflows![0]!, { runId, monitor: true });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return { sharedDir, manifest, runDir: result.runDir };
}

function board(runDir: string, messages: Msg[]): void {
  fs.writeFileSync(path.join(runDir, "events.jsonl"), `${messages.map((message, index) => JSON.stringify({ seq: index + 1, time: `2026-12-24T05:${String(index).padStart(2, "0")}:00Z`, ...message })).join("\n")}\n`);
}

async function state(runDir: string, options?: Parameters<typeof readSwarmState>[2]) {
  const read = await readSwarmState(path.dirname(path.dirname(runDir)), runDir, options);
  if (!read.ok) throw new Error(read.errors.join("; "));
  return read.state;
}

const byId = <T extends { id?: string; name?: string }>(list: T[], key: string) => list.find((entry) => (entry.id ?? entry.name) === key)!;

describe("export", () => {
  it("builds a safe default run id and writes the full bundle", async () => {
    expect(defaultSwarmRunId("release-video", new Date("2026-12-24T05:20:48Z"))).toBe("release-video-20261224t052048z");
    expect(isSafeRunId(defaultSwarmRunId("a".repeat(48)))).toBe(true);
    const { runDir } = await exported("bundle-1");
    for (const file of ["plan.json", "workers.json", "profiles.json", "brief.md", "events.jsonl"]) expect(fs.statSync(path.join(runDir, file)).isFile()).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(runDir, "events.jsonl"), "utf8"))).toMatchObject({ kind: "initialization", agent: "director" });
    expect(fs.readFileSync(path.join(runDir, "brief.md"), "utf8")).toContain("# Swarm brief: Release Video");
  });

  it.each(["../escape", "a/b", "a\\b", "a..b", "", "UPPER", ".hidden", "x\u0000y", "-lead", "a".repeat(65), "/abs/path"])(
    "rejects run id %j without writing anything",
    async (runId) => {
      const sharedDir = tempShared();
      const manifest = swarmManifest(sharedDir);
      const result = await exportSquadSwarmBundle(manifest, manifest.workflows![0]!, { runId });
      expect(result.ok).toBe(false);
      expect(fs.existsSync(path.join(sharedDir, "swarms"))).toBe(false);
      expect(fs.existsSync(path.join(sharedDir, "..", "escape"))).toBe(false);
    },
  );

  it("refuses a swarms directory that is a symlink", async () => {
    const sharedDir = tempShared();
    const elsewhere = tempShared();
    fs.symlinkSync(elsewhere, path.join(sharedDir, "swarms"));
    const manifest = swarmManifest(sharedDir);
    const result = await exportSquadSwarmBundle(manifest, manifest.workflows![0]!, { runId: "r1" });
    expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining("path alias")] });
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  it("does not read, sync or list a run through a linked swarms root", async () => {
    const { manifest, runDir } = await exported("kept");
    const outside = fs.realpathSync(tempShared());
    const other = swarmManifest(outside);
    fs.symlinkSync(path.dirname(runDir), path.join(outside, "swarms"));
    expect(await listSwarmRuns(outside)).toEqual([]);
    expect(await readSwarmState(outside, "kept")).toMatchObject({ ok: false });
    expect(await ingestSwarmRun(other, "kept", { persist: true })).toMatchObject({ ok: false });
    expect(fs.existsSync(path.join(manifest.sharedDir, "swarms", "kept", "state.json"))).toBe(false);
  });
});

describe("board parsing", () => {
  it("accepts JSON lines, message arrays and {messages}, sorts by seq, and counts bad lines", () => {
    const text = [
      JSON.stringify({ seq: "3", agent: "@Composer", text: "late, hello @Director and a@b.com", time: "t3" }),
      JSON.stringify([{ seq: 1, agent: "director", text: "[done] first" }, { seq: 2, agent: "visuals", text: "[blocked] stuck" }]),
      JSON.stringify({ messages: [{ agent: "monitor", message: "all quiet" }] }),
      "not json at all",
      JSON.stringify({ seq: 9, text: "no agent" }),
    ].join("\n");
    const parsed = parseBoardTranscript(text);
    expect(parsed.skipped).toBe(2);
    expect(parsed.messages.map((message) => message.agent)).toEqual(["director", "visuals", "composer", "monitor"]);
    expect(parsed.messages.map((message) => message.seq)).toEqual([1, 2, 3, 4]);
    expect(parsed.messages[0]).toMatchObject({ tag: "done" });
    expect(parsed.messages[1]).toMatchObject({ tag: "blocked" });
    expect(parsed.messages[2]).toMatchObject({ agent: "composer", mentions: ["director"], time: "t3" });
    expect(extractMentions("ping @Composer, @visuals-2 and mail me@host.io")).toEqual(["composer", "visuals-2"]);
  });

  it("reads a whole-file JSON array transcript too", () => {
    const parsed = parseBoardTranscript(JSON.stringify([{ seq: 2, agent: "b", text: "two" }, { seq: 1, agent: "a", text: "one" }]));
    expect(parsed.messages.map((message) => message.agent)).toEqual(["a", "b"]);
  });
});

describe("status derivation", () => {
  it("resolves a terminal tag by sole worker ownership but never guesses the verifier's target", async () => {
    const { runDir } = await exported("worker-target");
    board(runDir, [
      { agent: "director", text: "[done] brief" },
      { agent: "composer", text: "Track ready [done]" },
      { agent: "verifier", text: "Looks good [done]" },
      { agent: "visuals", text: "Render failed [blocked]" },
    ]);
    const result = await state(runDir);
    expect(byId(result.steps, "audio").awaitingVerification).toBe(true);
    expect(byId(result.steps, "scenes").status).toBe("blocked");
  });

  it("applies each worker or verifier tag only to its explicit target", async () => {
    const { manifest, runDir } = await exported("targeted", { workflows: [{
      id: "handoff", steps: [
        { id: "research", title: "Research", runner: "composer", check: "Verify sources" },
        { id: "build", title: "Build", runner: "composer", check: "Run tests" },
      ],
    }] });
    const first = { agent: "composer", text: "[done] research ready, see build.md" };
    board(runDir, [first]);
    const started = await state(runDir);
    expect(byId(started.steps, "research").awaitingVerification).toBe(true);
    expect(byId(started.steps, "build").awaitingVerification).toBe(false);
    const finished = [first, { agent: "composer", text: "[done] build ready" }];
    board(runDir, [...finished, { agent: "verifier", text: "[done] research passed, build still needs verification" }]);
    const verified = await ingestSwarmRun(manifest, runDir);
    expect(verified).toMatchObject({ ok: true, squad: { completedSteps: ["research"], blockedSteps: [] } });
    board(runDir, [...finished, { agent: "verifier", text: "[blocked] build needs research @composer" }]);
    const blocked = await state(runDir);
    expect(byId(blocked.steps, "research").awaitingVerification).toBe(true);
    expect(byId(blocked.steps, "build").status).toBe("blocked");
    for (const text of ["[done] build.md uploaded", "[done] @research", "[done] build [blocked] research"]) {
      board(runDir, [...finished, { agent: "verifier", text }]);
      expect((await state(runDir)).steps.every((step) => step.awaitingVerification)).toBe(true);
    }
  });

  it("withholds completion when a worker reports done before its prerequisite", async () => {
    const { manifest, runDir } = await exported("blocked-parent");
    board(runDir, [{ agent: "director", text: "[blocked] brief" }, { agent: "visuals", text: "[done] scenes" }]);
    expect(byId((await state(runDir)).steps, "scenes")).toMatchObject({ status: "waiting" });
    expect(await ingestSwarmRun(manifest, runDir)).toMatchObject({ ok: true, squad: { completedSteps: [], blockedSteps: ["brief"] } });
  });

  it("treats completed as a step ID when it names a declared step", async () => {
    const { manifest, runDir } = await exported("completed-step", { workflows: [{
      id: "handoff", steps: [
        { id: "completed", title: "Summarize completed work", runner: "composer" },
        { id: "research", title: "Research", runner: "composer" },
        { id: "build", title: "Build", runner: "composer" },
      ],
    }] });
    board(runDir, [{ agent: "composer", text: "[done] completed research and build." }]);
    expect(await ingestSwarmRun(manifest, runDir)).toMatchObject({ ok: true, squad: { completedSteps: ["completed"] } });
  });

  it("walks a board from waiting to done through blocked, re-work and verifier gates", async () => {
    const { runDir } = await exported();
    expect(await state(runDir)).toMatchObject({ status: "waiting", progress: { done: 0, total: 4 }, messageCount: 0 });

    board(runDir, [
      { agent: "director", text: "[done] brief is locked. @composer @visuals go" },
      { agent: "composer", text: "on it, mixing now" },
      { agent: "visuals", text: "[blocked] scenes renderer crashed @director" },
    ]);
    let s = await state(runDir);
    expect(byId(s.steps, "brief").status).toBe("done");
    expect(byId(s.steps, "audio").status).toBe("working");
    expect(byId(s.steps, "scenes").status).toBe("blocked");
    expect(byId(s.steps, "approve").status).toBe("waiting");
    expect(s.threads.map((thread) => [thread.id, thread.status])).toEqual([["wave-1", "done"], ["wave-2", "blocked"], ["wave-3", "waiting"]]);
    expect(s.status).toBe("blocked");
    expect(Object.fromEntries(s.workers.map((worker) => [worker.name, worker.status]))).toEqual({
      director: "working", composer: "working", visuals: "blocked", verifier: "waiting", monitor: "waiting",
    });

    board(runDir, [
      { agent: "director", text: "[done] brief is locked" },
      { agent: "composer", text: "[done] audio mixed, @verifier please check" },
      { agent: "visuals", text: "[blocked] scenes renderer crashed" },
      { agent: "visuals", text: "retrying with a fresh cache" },
      { agent: "visuals", text: "[done] scenes rendered @director" },
    ]);
    s = await state(runDir);
    // A gated step is not done until the verifier says so.
    expect(byId(s.steps, "audio")).toMatchObject({ status: "working", awaitingVerification: true });
    expect(byId(s.steps, "scenes").status).toBe("done");
    expect(byId(s.threads, "wave-2")).toMatchObject({ status: "working", done: 1, total: 2 });
    expect(byId(s.workers, "verifier").status).toBe("working");

    board(runDir, [
      { agent: "director", text: "[done] brief is locked" },
      { agent: "composer", text: "[done] audio mixed" },
      { agent: "visuals", text: "[done] scenes rendered" },
      { agent: "verifier", text: "[blocked] audio clips at 0:12 @composer" },
    ]);
    s = await state(runDir);
    expect(byId(s.steps, "audio").status).toBe("blocked");
    expect(byId(s.workers, "verifier").status).toBe("blocked");

    board(runDir, [
      { agent: "director", text: "[done] brief is locked" },
      { agent: "composer", text: "[done] audio mixed" },
      { agent: "visuals", text: "[done] scenes rendered" },
      { agent: "verifier", text: "[blocked] audio clips at 0:12 @composer" },
      { agent: "composer", text: "fixing the clipping" },
      { agent: "composer", text: "[done] audio remixed" },
      { agent: "verifier", text: "[done] audio is clean" },
      { agent: "director", text: "[done] approve, operator said yes" },
      { agent: "verifier", text: "[done] approve confirmed with the operator" },
    ]);
    s = await state(runDir);
    expect(s.steps.map((step) => step.status)).toEqual(["done", "done", "done", "working"]);
    expect(s).toMatchObject({ status: "working", progress: { done: 3, total: 4 } });
    expect(byId(s.steps, "approve")).toMatchObject({ awaitingApproval: true });
    expect(byId(s.workers, "verifier").status).toBe("done");
    expect(s.feed.at(-1)).toMatchObject({ seq: 9, agent: "verifier", tag: "done" });
  });

  it("scopes a tag to the named step when a worker owns several", async () => {
    const { runDir } = await exported("scoped");
    board(runDir, [{ agent: "director", text: "[done] brief" }, { agent: "director", text: "working on approve" }]);
    const s = await state(runDir);
    expect(byId(s.steps, "brief").status).toBe("done");
    expect(byId(s.steps, "approve")).toMatchObject({ status: "working", awaitingApproval: false });
  });

  it("flags messages from agents that are not on the roster", async () => {
    const { runDir } = await exported("strangers");
    board(runDir, [{ agent: "intruder", text: "hello" }]);
    expect((await state(runDir)).warnings).toContain('board message from unknown worker "intruder"');
  });
});

describe("Screenshot timeline", () => {
  it("extracts captioned screenshots in board order and jails every path", async () => {
    const { runDir, sharedDir } = await exported("shots");
    const outside = tempShared();
    fs.mkdirSync(path.join(runDir, "shots"));
    fs.writeFileSync(path.join(runDir, "shots", "ok.png"), "png");
    fs.writeFileSync(path.join(outside, "real.png"), "png");
    fs.symlinkSync(path.join(outside, "real.png"), path.join(runDir, "shots", "link.png"));
    board(runDir, [
      { agent: "visuals", text: "Rendered scene one.\nScreenshot: shots/ok.png | Scene one rendered\nScreenshot: shots/not-yet.webp | Pending frame" },
      { agent: "composer", text: "Screenshot: /squad/shots/mix.PNG | Mixer open" },
      {
        agent: "visuals",
        text: [
          "Screenshot: ../../etc/passwd.png | traversal",
          "Screenshot: /etc/hosts.png | outside",
          "Screenshot: shots/a\u0000b.png | null byte",
          "Screenshot: shots/.ssh/key.png | secret dir",
          "Screenshot: shots/notes.txt | wrong type",
          "Screenshot: file:///etc/x.png | scheme",
          "Screenshot: ~/Desktop/x.png | home",
          "Screenshot: shots/link.png | symlink out",
        ].join("\n"),
      },
    ]);

    const plain = await state(runDir);
    expect(plain.screenshots.map((shot) => [shot.seq, shot.agent, shot.caption, shot.path])).toEqual([
      [1, "visuals", "Scene one rendered", "shots/ok.png"],
      [1, "visuals", "Pending frame", "shots/not-yet.webp"],
    ]);
    expect(plain.rejected).toHaveLength(9);
    expect(plain.rejected.map((entry) => entry.reason).join("|")).toEqual(expect.stringContaining("'..'"));
    expect(plain.rejected.find((entry) => entry.line.includes("symlink"))?.reason).toContain("resolves outside");
    expect(plain.rejected.find((entry) => entry.line.includes("null"))?.reason).toContain("null byte");

    const read = await readSwarmState(sharedDir, runDir, { artifactDirs: [sharedDir], mounts: [{ from: "/squad", to: sharedDir }] });
    if (!read.ok) throw new Error("read failed");
    expect(read.state.screenshots.map((shot) => shot.caption)).toEqual(["Scene one rendered", "Pending frame", "Mixer open"]);
    expect(read.state.screenshots[2]!.path).toBe(path.join(sharedDir, "shots", "mix.PNG"));
    expect(read.state.rejected).toHaveLength(8);
  });

  it("rejects the same path forms directly", () => {
    const run = path.join(os.tmpdir(), "swarm-direct-run");
    expect(checkArtifactPath("shots/a.png", run, [run])).toEqual({ ok: true, path: path.join("shots", "a.png") });
    for (const bad of ["../a.png", "shots/../../a.png", "a\u0000.png", "https://host/a.png", "/etc/a.png", "shots/.env.png", "shots/id_rsa.png", "shots/a.svg", ""]) {
      expect(checkArtifactPath(bad, run, [run]).ok).toBe(false);
    }
  });
});

describe("run directory input", () => {
  it("rejects traversal, null bytes, missing directories and broken or symlinked files", async () => {
    const { runDir, sharedDir } = await exported("inputs");
    for (const bad of [`${runDir}/../inputs`, `${runDir}\u0000`, "", path.join(sharedDir, "swarms", "missing")]) {
      expect((await readSwarmState(sharedDir, bad)).ok).toBe(false);
    }
    expect(await readSwarmState(sharedDir, path.join(runDir, "plan.json"))).toMatchObject({ ok: false });

    fs.writeFileSync(path.join(runDir, "plan.json"), "{ nope");
    expect(await readSwarmState(sharedDir, runDir)).toMatchObject({ ok: false, errors: [expect.stringContaining("not valid JSON")] });
    fs.writeFileSync(path.join(runDir, "plan.json"), JSON.stringify({ schema: "other" }));
    expect(await readSwarmState(sharedDir, runDir)).toMatchObject({ ok: false, errors: [expect.stringContaining("not a valid swarm-plan-v1")] });
    fs.rmSync(path.join(runDir, "plan.json"));
    expect(await readSwarmState(sharedDir, runDir)).toMatchObject({ ok: false, errors: [expect.stringContaining("export a swarm bundle first")] });

    const again = await exported("inputs2");
    const secret = path.join(sharedDir, "secret.jsonl");
    fs.writeFileSync(secret, JSON.stringify({ agent: "director", text: "[done] brief" }));
    fs.rmSync(path.join(again.runDir, "events.jsonl"));
    fs.symlinkSync(secret, path.join(again.runDir, "events.jsonl"));
    expect(await readSwarmState(again.sharedDir, again.runDir)).toMatchObject({ ok: false });
  });
});

describe("Swarm -> Squad round trip", () => {
  it("exports, ingests a finished board, and maps it back onto the workflow", async () => {
    const { manifest, runDir, sharedDir } = await exported("trip");
    const before = await ingestSwarmRun(manifest, runDir);
    if (!before.ok) throw new Error(before.errors.join("; "));
    expect(before.squad).toMatchObject({ workflowId: "release-video", completedSteps: [], pendingApprovals: [] });
    expect(byId(before.state.steps, "approve")).toMatchObject({ awaitingApproval: false, status: "waiting" });

    fs.mkdirSync(path.join(sharedDir, "shots"));
    board(runDir, [
      { agent: "director", text: "[done] brief" },
      { agent: "composer", text: "[done] audio\nScreenshot: /squad/shots/mix.png | Mixer open" },
      { agent: "visuals", text: "[blocked] scenes out of GPU memory" },
      { agent: "verifier", text: "[done] audio fine" },
    ]);
    const mid = await ingestSwarmRun(manifest, runDir, { persist: true, now: () => new Date("2026-12-24T06:00:00Z") });
    if (!mid.ok) throw new Error(mid.errors.join("; "));
    expect(mid.squad).toMatchObject({ completedSteps: ["brief", "audio"], blockedSteps: ["scenes"], activeSteps: [], pendingApprovals: [] });
    expect(mid.state.screenshots).toEqual([expect.objectContaining({ caption: "Mixer open", path: path.join(sharedDir, "shots", "mix.png") })]);
    const saved = JSON.parse(fs.readFileSync(mid.statePath!, "utf8"));
    expect(saved).toMatchObject({ schema: "swarm-state-v1", syncedAt: "2026-12-24T06:00:00.000Z", status: "blocked", squad: { blockedSteps: ["scenes"] } });
    expect(saved.feed).toBeUndefined();
    expect(saved.plan).toBeUndefined();

    board(runDir, [
      { agent: "director", text: "[done] brief" },
      { agent: "composer", text: "[done] audio" },
      { agent: "visuals", text: "[done] scenes" },
      { agent: "verifier", text: "[done] audio fine" },
      { agent: "director", text: "[done] approve" },
      { agent: "verifier", text: "[done] approve confirmed" },
    ]);
    const after = await ingestSwarmRun(manifest, runDir);
    if (!after.ok) throw new Error(after.errors.join("; "));
    expect(after.squad).toMatchObject({ completedSteps: ["brief", "audio", "scenes"], blockedSteps: [], pendingApprovals: [{ stepId: "approve" }] });
    expect(after.state.status).toBe("working");
    expect(await listSwarmRuns(sharedDir)).toEqual([expect.objectContaining({ runId: "trip", workflowId: "release-video", goal: "Release Video", synced: true })]);
  });

  it("shows a gate only after its prerequisites pass verification", async () => {
    const { manifest, runDir } = await exported("verified-prerequisites");
    const prerequisites = [
      { agent: "director", text: "[done] brief" },
      { agent: "composer", text: "[done] audio" },
      { agent: "visuals", text: "[done] scenes" },
    ];
    board(runDir, prerequisites);
    expect(await ingestSwarmRun(manifest, runDir)).toMatchObject({ ok: true, squad: { pendingApprovals: [] } });
    board(runDir, [...prerequisites, { agent: "verifier", text: "[done] audio" }]);
    expect(await ingestSwarmRun(manifest, runDir)).toMatchObject({
      ok: true, squad: { pendingApprovals: [{ stepId: "approve", prompt: "Approve final video?" }] },
    });
  });

  it("refuses a run that belongs to another squad or to a workflow the squad no longer has", async () => {
    const { manifest, runDir } = await exported("owner");
    const other = swarmManifest(manifest.sharedDir, { id: "other-squad" });
    expect(await ingestSwarmRun(other, runDir)).toMatchObject({ ok: false, errors: [expect.stringContaining("belongs to squad")] });
    const trimmed = { ...manifest, workflows: [{ ...manifest.workflows![0]!, id: "renamed" }] };
    expect(await ingestSwarmRun(trimmed, runDir)).toMatchObject({ ok: false, errors: [expect.stringContaining("no workflow")] });
    const edited = { ...manifest, workflows: [{ ...manifest.workflows![0]!, steps: manifest.workflows![0]!.steps.slice(0, 3).map((step) => ({ ...step, needs: step.needs?.filter((need) => need !== "approve") })) }] };
    expect(await ingestSwarmRun(edited, runDir)).toMatchObject({ ok: false, errors: [expect.stringContaining("revision")] });
  });

  it("rejects stale work even with identical step IDs and preserves the previous sync", async () => {
    const { manifest, runDir } = await exported("revised");
    board(runDir, [{ agent: "director", text: "[done] brief" }]);
    const saved = await ingestSwarmRun(manifest, runDir, { persist: true });
    if (!saved.ok) throw new Error(saved.errors.join("; "));
    const previous = fs.readFileSync(saved.statePath!, "utf8");
    for (const change of [{ runner: "composer" }, { outputs: ["out/new-brief.md"] }, { check: "Reviewed" }]) {
      const edited = structuredClone(manifest);
      Object.assign(edited.workflows![0]!.steps[0]!, change);
      expect(await ingestSwarmRun(edited, runDir, { persist: true })).toMatchObject({
        ok: false, errors: [expect.stringContaining("revision")],
      });
    }
    const plan = (await state(runDir)).plan;
    delete plan.workflowRevision;
    fs.writeFileSync(path.join(runDir, "plan.json"), JSON.stringify(plan));
    expect(await ingestSwarmRun(manifest, runDir, { persist: true })).toMatchObject({ ok: false });
    expect(fs.readFileSync(saved.statePath!, "utf8")).toBe(previous);
  });

  it("holds dependent steps behind operator approval even if the local plan was edited", async () => {
    const sharedDir = fs.realpathSync(tempShared());
    const manifest = swarmManifest(sharedDir);
    const workflow = manifest.workflows![0]!;
    workflow.steps.push(
      { id: "deliver", title: "Deliver video", runner: "director", needs: ["approve"] },
      { id: "archive", title: "Archive package", runner: "director", needs: ["deliver"] },
    );
    const run = await exportSquadSwarmBundle(manifest, workflow, { runId: "approval-held" });
    if (!run.ok) throw new Error(run.errors.join("; "));
    board(run.runDir, [
      { agent: "director", text: "[done] approve" },
      { agent: "director", text: "[done] deliver" },
      { agent: "director", text: "[done] archive" },
    ]);
    const status = await state(run.runDir);
    expect(byId(status.steps, "deliver").status).toBe("waiting");
    expect(byId(status.steps, "archive").status).toBe("waiting");

    const plan = run.bundle.plan;
    for (const step of plan.steps) {
      delete step.approval;
      step.needs = [];
    }
    fs.writeFileSync(run.files.plan, JSON.stringify(plan));
    await expect(ingestSwarmRun(manifest, run.runId)).resolves.toMatchObject({
      ok: true, squad: { completedSteps: [], pendingApprovals: [] },
    });
  });

  it("lists only valid canonical runs in safe-named directories", async () => {
    const { sharedDir } = await exported("listed");
    fs.mkdirSync(path.join(sharedDir, "swarms", "Bad.Name"));
    fs.writeFileSync(path.join(sharedDir, "swarms", "stray.txt"), "x");
    expect((await listSwarmRuns(sharedDir)).map((run) => run.runId)).toEqual(["listed"]);
    expect(await listSwarmRuns(path.join(sharedDir, "nowhere"))).toEqual([]);
  });
});
