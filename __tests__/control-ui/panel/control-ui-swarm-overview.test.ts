import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  parseSwarmShotParam,
  readSwarmOverview,
  readSwarmScreenshot,
  sanitizeSwarmText,
} from "../../../src/control-ui/data/views/swarm-data.js";
import { checkArtifactPath, isSafeRunId } from "../../../src/swarm/swarm-paths.js";
import { runPanelAction, type PanelActionDeps } from "../../../src/control-ui/panel/panel-actions.js";
import { renderPanelHtml } from "../../../src/control-ui/panel/panel-html.js";
import { createPanelGetHandler } from "../../../src/control-ui/register/get-handler.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { cliHarness } from "../../helpers/cli-harness.js";
import { loadTab } from "../../helpers/tab-script.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix = "clawsquads-swarm-test-"): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

// Valid 1x1 PNG header bytes.
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

function fixtureManifest(sharedDir: string): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    name: "Squad Alpha",
    sharedDir,
    privateRoot: path.join(sharedDir, "private"),
    coordinator: { id: "lead", role: "Lead", model: "anthropic/claude-opus-4" },
    specialists: [{ id: "ui-dev", role: "Frontend", domain: "ui", model: "anthropic/claude-sonnet-4" }],
    ephemerals: [{ id: "reviewer", purpose: "Verify layout", model: "openai/gpt-5" }],
    workflows: [
      {
        id: "release-prep",
        name: "Release prep",
        goal: "Ship native swarm overview cleanly",
        steps: [
          { id: "design", title: "Draft layout spec", runner: "ui-dev" },
          { id: "verify", title: "Audit responsive view", runner: "reviewer", needs: ["design"] },
        ],
      },
    ],
  });
  if (!parsed.ok) throw new Error(`fixture manifest invalid: ${parsed.errors.join("; ")}`);
  return parsed.manifest;
}

function actionHarness(sharedDir: string, manifest: SquadManifest): PanelActionDeps {
  return {
    run: vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" })),
    getManifest: () => manifest,
    manifestPath: path.join(sharedDir, "squad.json"),
    identitySet: vi.fn(async () => ({ ok: true, manifest, host: "skipped" })),
    createCard: vi.fn(async () => ({ ok: true as const, cardId: "c1" })),
    createLinkedCard: vi.fn(async () => ({ ok: true as const, cardId: "c2" })),
    upsertBoard: vi.fn(async () => ({ ok: true as const, board: { id: manifest.id, name: manifest.id } })),
    mkdir: async (d) => fs.mkdir(d, { recursive: true }),
    writeNewFile: async (p, content) => fs.writeFile(p, content, { encoding: "utf8", flag: "wx" }),
    getLiveCards: async () => [],
    now: () => Date.parse("2026-12-24T05:30:00.000Z"),
  };
}

describe("swarm path safety and screenshot parsing", () => {
  it("rejects traversal segments, backslashes, hidden files, and non-image extensions", () => {
    expect(isSafeRunId("run-2026-12-24")).toBe(true);
    expect(isSafeRunId("../escape")).toBe(false);
    expect(isSafeRunId("a/b")).toBe(false);
    expect(isSafeRunId(".hidden")).toBe(false);
    expect(isSafeRunId("a..b")).toBe(false);

    const isValidSwarmShotFile = (file: string) => checkArtifactPath(file, "/shared/run", ["/shared/run"]).ok;
    expect(isValidSwarmShotFile("overview-1280.png")).toBe(true);
    expect(isValidSwarmShotFile("shot.JPG")).toBe(true);
    expect(isValidSwarmShotFile("shot.webp")).toBe(true);
    expect(isValidSwarmShotFile("shot.svg")).toBe(false);
    expect(isValidSwarmShotFile("secret.json")).toBe(false);
    expect(isValidSwarmShotFile("../shot.png")).toBe(false);

    for (const guess of ["run-1/overview.png", "../run-1/overview.png", "run-1/sub/overview.png", "run-1\\overview.png", "run-1/notes.txt"]) {
      expect(parseSwarmShotParam(guess, "/shared")).toBeNull();
    }
  });

  it("extracts Screenshot lines and strips raw host paths from prose", async () => {
    const sharedDir = await makeTempDir();
    const manifest = fixtureManifest(sharedDir);
    const runId = "caption";
    expect((await runPanelAction(actionHarness(sharedDir, manifest), "swarm-export", { runId })).ok).toBe(true);
    const raw = [
      "[done] Finished responsive pass @verifier",
      "Screenshot: /tmp/secret/host/desktop-openclaw.png | Desktop OpenClaw layout",
      "Screenshot: mobile-campfire.webp | Mobile campfire",
      "Checked output in /Users/example/private/report.html.",
    ].join("\n");
    await fs.appendFile(path.join(sharedDir, "swarms", runId, "events.jsonl"), JSON.stringify({ seq: 2, agent: "ui-dev", text: raw }) + "\n");
    const { active } = await readSwarmOverview(manifest, runId);
    expect(active!.screenshots).toMatchObject([{ file: "mobile-campfire.webp", caption: "Mobile campfire" }]);
    const text = active!.events.at(-1)!.text;
    expect(text).not.toContain("/tmp/secret");
    expect(text).not.toContain("/Users/example");
    expect(text).toContain("report.html");
    expect(sanitizeSwarmText("Saved C:\\Users\\demo\\out.png ok")).toBe("Saved out.png ok");
  });

  it("blocks symlinks escaping the run directory when reading screenshots", async () => {
    const sharedDir = await makeTempDir();
    const outsideDir = await makeTempDir("clawsquads-outside-");
    const secretShot = path.join(outsideDir, "outside.png");
    await fs.writeFile(secretShot, TINY_PNG);

    const runDir = path.join(sharedDir, "swarms", "run-safe");
    const manifest = fixtureManifest(sharedDir);
    expect((await runPanelAction(actionHarness(sharedDir, manifest), "swarm-export", { runId: "run-safe" })).ok).toBe(true);
    await fs.writeFile(path.join(runDir, "ok.png"), TINY_PNG);
    await fs.symlink(secretShot, path.join(runDir, "escape.png"));
    await fs.symlink(outsideDir, path.join(sharedDir, "swarms", "run-escape"));

    await fs.appendFile(path.join(runDir, "events.jsonl"), JSON.stringify({
      seq: 2, agent: "ui-dev", text: "Screenshot: ok.png\nScreenshot: escape.png\nScreenshot: missing.png",
    }) + "\n");
    const overview = await readSwarmOverview(manifest);
    expect(overview.active!.screenshots.map(shot => shot.file)).toEqual(["ok.png", "missing.png"]);
    const ref = overview.active!.screenshots[0]!.url.slice("?swarmShot=".length);
    expect(overview.active!.screenshots[1]!.available).toBe(false);
    const ok = await readSwarmScreenshot(sharedDir, ref);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.mime).toBe("image/png");
      expect(ok.body.equals(TINY_PNG)).toBe(true);
    }

    await fs.unlink(path.join(runDir, "ok.png"));
    await fs.symlink(secretShot, path.join(runDir, "ok.png"));
    const escapedFile = await readSwarmScreenshot(sharedDir, ref);
    expect(escapedFile.ok).toBe(false);

    const escapedRun = await readSwarmScreenshot(sharedDir, "run-escape/outside.png");
    expect(escapedRun.ok).toBe(false);

    const traversal = await readSwarmScreenshot(sharedDir, "run-safe/../../outside.png");
    expect(traversal).toEqual({ ok: false, status: 400, errors: ["invalid screenshot path"] });
  });

  it("refuses a linked swarms root for reads, screenshots, and exports", async () => {
    const sharedDir = await makeTempDir();
    const outside = await makeTempDir();
    await fs.mkdir(path.join(outside, "run"));
    await fs.writeFile(path.join(outside, "run", "outside.png"), TINY_PNG);
    await fs.symlink(outside, path.join(sharedDir, "swarms"));
    const manifest = fixtureManifest(sharedDir);

    await expect(readSwarmOverview(manifest)).resolves.toEqual({ ok: true, runs: [], active: null });
    await expect(readSwarmScreenshot(sharedDir, "run/outside.png")).resolves.toMatchObject({ ok: false });
    await expect(runPanelAction(actionHarness(sharedDir, manifest), "swarm-export", { runId: "new" })).resolves.toMatchObject({ ok: false });
    await expect(fs.readdir(outside)).resolves.toEqual(["run"]);
  });
});

describe("readSwarmOverview status derivation", () => {
  it("derives thread progress, worker states, mentions, tags, and safe screenshot URLs", async () => {
    const sharedDir = await makeTempDir();
    const runDir = path.join(sharedDir, "swarms", "wave-17");

    const manifest = fixtureManifest(sharedDir);
    const workflow = manifest.workflows![0]!;
    workflow.goal = "Ship Swarm Overview";
    workflow.steps = [
      { id: "t1", title: "Render threads", runner: "ui-dev" },
      { id: "t2", title: "Timeline modal", runner: "ui-dev" },
      { id: "t3", title: "Responsive audit", runner: "qa-bot", needs: ["t1", "t2"] },
    ];
    manifest.ephemerals.push({ id: "qa-bot", purpose: "Verification", domain: "qa", model: "openai/gpt-5", tools: { allow: ["read"] } });
    expect((await runPanelAction(actionHarness(sharedDir, manifest), "swarm-export", { runId: "wave-17" })).ok).toBe(true);
    await fs.mkdir(path.join(runDir, "screenshots"), { recursive: true });
    await fs.writeFile(path.join(runDir, "screenshots", "desktop.png"), TINY_PNG);
    const events = [
      { seq: 1, agent: "ui-dev", text: "Started t1 layout grid", time: "2026-12-24T05:20:00.000Z" },
      { seq: 2, agent: "ui-dev", text: "[done] Completed t1 and t2 @qa-bot\nScreenshot: /private/host/desktop.png | Invalid\nScreenshot: screenshots/desktop.png | Desktop preview", time: "2026-12-24T05:22:00.000Z" },
      { seq: 3, agent: "qa-bot", text: "[blocked] t3 waiting for narrow breakpoint check @ui-dev", time: "2026-12-24T05:24:00.000Z" },
    ];
    await fs.writeFile(path.join(runDir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");

    const overview = await readSwarmOverview(manifest);
    expect(overview.runs).toHaveLength(1);
    const active = overview.active!;
    expect(active.goal).toBe("Ship Swarm Overview");

    const uiWorker = active.workers.find((w) => w.name === "ui-dev");
    const qaWorker = active.workers.find((w) => w.name === "qa-bot");
    expect(uiWorker).toMatchObject({ model: "claude-sonnet-4", workspace: "share", status: "done", lastSeq: 2 });
    expect(qaWorker).toMatchObject({ model: "gpt-5", workspace: "inherit", status: "blocked", lastSeq: 3 });

    const uiThread = active.threads.find((t) => t.id === "wave-1")!;
    const qaThread = active.threads.find((t) => t.id === "wave-2")!;
    expect(uiThread).toMatchObject({ status: "done", doneTasks: 2, totalTasks: 2, progress: 100 });
    expect(qaThread).toMatchObject({ status: "blocked", blockedTasks: 1, totalTasks: 1, progress: 0 });

    expect(active.screenshots).toEqual([
      {
        id: "shot-2-1",
        file: "desktop.png",
        caption: "Desktop preview",
        url: expect.stringMatching(/^\?swarmShot=wave-17\//),
        seq: 2,
        agent: "ui-dev",
        time: "2026-12-24T05:22:00.000Z",
        available: true,
      },
    ]);
    expect(active.events[1]?.mentions).toEqual(["qa-bot"]);
    expect(active.events[1]?.statusTag).toBe("done");
    expect(active.events[1]?.text).not.toContain("/private/host");
    expect(active.events[1]?.text).not.toMatch(/^\[done\]/i);
  });
});

describe("swarm-export and swarm-sync panel actions", () => {
  it("lists plan summaries without requiring readable transcripts of unselected runs", async () => {
    const sharedDir = await makeTempDir();
    const manifest = fixtureManifest(sharedDir);
    const deps = actionHarness(sharedDir, manifest);
    for (const runId of ["first", "second"]) {
      expect((await runPanelAction(deps, "swarm-export", { runId })).ok).toBe(true);
    }
    const bad = path.join(sharedDir, "swarms", "first", "events.jsonl");
    await fs.truncate(bad, 6 * 1024 * 1024);
    const overview = await readSwarmOverview(manifest, "second");
    expect(overview.runs.map(run => run.runId)).toEqual(["second", "first"]);
    expect(overview.active?.runId).toBe("second");
    expect(await readSwarmOverview(manifest, "first")).toMatchObject({ active: null, issue: expect.stringContaining("Could not read") });
  });

  it("keeps validated captures outside the feed and distinguishes nested, mounted and repeated names", async () => {
    const sharedDir = await makeTempDir();
    const manifest = fixtureManifest(sharedDir);
    const deps = actionHarness(sharedDir, manifest);
    const runId = "gallery";
    expect((await runPanelAction(deps, "swarm-export", { runId })).ok).toBe(true);
    const run = path.join(sharedDir, "swarms", runId);
    const sharedImage = Buffer.concat([TINY_PNG, Buffer.from("shared")]);
    await fs.mkdir(path.join(run, "shots", "early"), { recursive: true });
    await fs.mkdir(path.join(sharedDir, "captures"));
    await fs.writeFile(path.join(run, "shots", "early", "view.png"), TINY_PNG);
    await fs.writeFile(path.join(sharedDir, "captures", "view.png"), sharedImage);
    await fs.writeFile(path.join(run, "view.png"), "wrong file");
    const events = [
      { seq: 2, agent: "ui-dev", text: "Screenshot: shots/early/view.png | First" },
      ...Array.from({ length: 201 }, (_, i) => ({ seq: i + 3, agent: "ui-dev", text: "Update" })),
      { seq: 205, agent: "ui-dev", text: "Screenshot: ../../view.png | Rejected" },
      { seq: 205, agent: "ui-dev", text: `Screenshot: ${manifest.sharedMount}/captures/view.png | Second` },
    ];
    await fs.appendFile(path.join(run, "events.jsonl"), events.map(event => JSON.stringify(event)).join("\n") + "\n");
    const result = await runPanelAction(deps, "swarm-sync", { runId });
    expect(result).toMatchObject({ ok: true, swarm: { active: { summary: { eventCount: 205, shotCount: 2 } } } });
    const active = (await readSwarmOverview(manifest, runId)).active!;
    expect(active.events).toHaveLength(200);
    expect(active.events.at(-2)?.shots).toEqual([]);
    expect(active.events.at(-1)?.shots[0]?.id).toBe(active.screenshots[1]?.id);
    expect(active.screenshots.map(shot => shot.caption)).toEqual(["First", "Second"]);
    expect(JSON.stringify(active)).not.toContain(sharedDir);
    const [early, late] = active.screenshots.map(shot => shot.url.slice("?swarmShot=".length));
    expect(early).not.toBe(late);
    await expect(readSwarmScreenshot(sharedDir, early!)).resolves.toMatchObject({ ok: true, body: TINY_PNG });
    await expect(readSwarmScreenshot(sharedDir, late!)).resolves.toMatchObject({ ok: true, body: sharedImage });
    await expect(readSwarmScreenshot(sharedDir, late!.replace("gallery/", "elsewhere/"))).resolves.toMatchObject({ ok: false });
    await expect(readSwarmScreenshot(sharedDir, "gallery/view.png")).resolves.toMatchObject({ ok: false });
    manifest.workflows![0]!.steps[0]!.title = "Changed";
    await expect(readSwarmOverview(manifest)).resolves.toMatchObject({
      active: { canSync: false, syncIssue: expect.stringContaining("saved revision") },
    });
    await expect(runPanelAction(deps, "swarm-sync", { runId })).resolves.toMatchObject({ ok: false });
  });

  it("shares a canonical Swarm run with the CLI", async () => {
    const squadsDir = await makeTempDir();
    const sharedDir = path.join(squadsDir, "squad-alpha", "shared");
    await fs.mkdir(sharedDir, { recursive: true });
    const manifest = fixtureManifest(sharedDir);
    const deps = actionHarness(sharedDir, manifest);
    await fs.writeFile(path.join(squadsDir, "squad-alpha", "squad.json"), JSON.stringify(manifest));
    const output: unknown[] = [];
    const cli = cliHarness({ writeJson: (value) => output.push(value) }, { squadsDir });

    const exported = await runPanelAction(deps, "swarm-export", { workflowId: "release-prep", runId: "release-01" });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.runId).toBe("release-01");
    expect(exported.files).toEqual(["plan.json", "workers.json", "profiles.json", "brief.md", "events.jsonl"]);
    expect(exported.swarm).toMatchObject({
      active: {
        canSync: true,
        summary: { workersWorking: 0, eventCount: 1 },
        events: [{ kind: "initialization" }],
      },
    });
    expect(exported.swarm).not.toHaveProperty("active.syncedAt", expect.any(String));

    const runDir = path.join(sharedDir, "swarms", "release-01");
    const plan = JSON.parse(await fs.readFile(path.join(runDir, "plan.json"), "utf8"));
    expect(plan).toMatchObject({ schema: "swarm-plan-v1", goal: { line: "Ship native swarm overview cleanly" } });
    expect(plan.steps).toHaveLength(2);
    const brief = await fs.readFile(path.join(runDir, "brief.md"), "utf8");
    expect(brief).toContain("# Swarm brief: Release prep");
    const workerFile = path.join(runDir, "workers.json");
    const before = await fs.readFile(workerFile, "utf8");
    const eventsFile = path.join(runDir, "events.jsonl");
    await fs.writeFile(path.join(runDir, "layout.png"), TINY_PNG);
    await fs.appendFile(eventsFile, JSON.stringify({ seq: 2, agent: "ui-dev", text: "[done] design\nScreenshot: layout.png | Layout preview" }) + "\n");
    const events = await fs.readFile(eventsFile, "utf8");
    await expect(runPanelAction(deps, "swarm-export", { runId: "release-01" })).resolves.toMatchObject({ ok: false });
    await expect(fs.readFile(eventsFile, "utf8")).resolves.toBe(events);

    const laterDeps = actionHarness(sharedDir, manifest);
    laterDeps.now = () => Date.parse("2026-12-24T06:00:00.000Z");
    const synced = await runPanelAction(laterDeps, "swarm-sync", { runId: "release-01" });
    expect(synced.ok).toBe(true);
    if (!synced.ok) return;
    expect(synced.syncedAt).toBe("2026-12-24T06:00:00.000Z");
    expect(synced.swarm).toMatchObject({
      active: {
        syncedAt: "2026-12-24T06:00:00.000Z",
        summary: { threadsDone: 1 },
        screenshots: [{ url: expect.stringMatching(/^\?swarmShot=release-01\//), caption: "Layout preview", available: true }],
      },
    });
    const overview = await readSwarmOverview(manifest);
    const ref = overview.active!.screenshots[0]!.url.slice("?swarmShot=".length);
    await expect(readSwarmScreenshot(sharedDir, ref)).resolves.toMatchObject({ ok: true, body: TINY_PNG });
    await cli.run("clawsquads swarm status", { squad: manifest.id, json: true });
    expect(output.pop()).toMatchObject({ ok: true, runs: [{ runId: "release-01", synced: true }] });
    await cli.run("clawsquads swarm export", { squad: manifest.id, runId: "cli-run", json: true });
    expect(output.pop()).toMatchObject({ ok: true, runId: "cli-run" });
    await expect(readSwarmOverview(manifest, "cli-run")).resolves.toMatchObject({
      active: { runId: "cli-run", schema: "swarm-plan-v1", goal: "Ship native swarm overview cleanly" },
    });
    await expect(fs.readFile(workerFile, "utf8")).resolves.toBe(before);
    await expect(runPanelAction(laterDeps, "swarm-sync", { runId: "unknown" })).resolves.toMatchObject({ ok: false });

    const bad = await runPanelAction(deps, "swarm-export", { runId: "../escape" });
    expect(bad.ok).toBe(false);
  });

  it("keeps standalone exports and refuses to sync empty runs", async () => {
    const sharedDir = await makeTempDir();
    const manifest = { ...fixtureManifest(sharedDir), workflows: [] };
    const deps = actionHarness(sharedDir, manifest);
    await expect(runPanelAction(deps, "swarm-sync", {})).resolves.toMatchObject({ ok: false });
    await expect(runPanelAction(deps, "swarm-export", { runId: "standalone" })).resolves.toMatchObject({
      ok: true, swarm: { active: { runId: "standalone", threads: [{ status: "waiting" }] } },
    });
    await expect(runPanelAction(deps, "swarm-sync", { runId: "standalone" })).resolves.toMatchObject({ ok: true });
  });
});

describe("GET ?swarm=1 and ?swarmShot= routes", () => {
  it("guards reads and serves cache-control: private for JSON and image bytes", async () => {
    const sharedDir = await makeTempDir();
    const runDir = path.join(sharedDir, "swarms", "run-http");
    const manifest = fixtureManifest(sharedDir);
    manifest.workflows![0]!.goal = "HTTP test";
    expect((await runPanelAction(actionHarness(sharedDir, manifest), "swarm-export", { runId: "run-http" })).ok).toBe(true);
    await fs.writeFile(path.join(runDir, "view.png"), TINY_PNG);
    await fs.appendFile(path.join(runDir, "events.jsonl"), JSON.stringify({ seq: 2, agent: "ui-dev", text: "Screenshot: view.png" }) + "\n");
    const readAllowed = vi.fn(() => true);
    const ctx = {
      select: () => ({ entry: { id: manifest.id, path: path.join(sharedDir, "squad.json"), manifest }, unknown: false }),
      reasonFor: () => undefined,
      readAllowed,
      items: () => [],
      deps: {},
    } as never;

    const handler = createPanelGetHandler(ctx);
    const invoke = async (urlPath: string) => {
      let status = 0;
      let headers: Record<string, string> = {};
      const chunks: Buffer[] = [];
      const req = { url: urlPath, headers: {} } as IncomingMessage;
      const res = {
        writeHead(code: number, hdrs: Record<string, string>) {
          status = code;
          headers = hdrs;
          return res;
        },
        end(body?: Buffer | string) {
          if (body) chunks.push(Buffer.isBuffer(body) ? body : Buffer.from(body));
        },
      } as unknown as ServerResponse;
      await handler(req, res);
      return { status, headers, body: Buffer.concat(chunks) };
    };

    const jsonRes = await invoke("/plugins/clawsquads/panel?swarm=1&squad=squad-alpha");
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers["cache-control"]).toContain("private");
    expect(JSON.parse(jsonRes.body.toString("utf8")).active.goal).toBe("HTTP test");

    const shot = JSON.parse(jsonRes.body.toString("utf8")).active.screenshots[0];
    const shotRes = await invoke("/plugins/clawsquads/panel" + shot.url + "&squad=squad-alpha");
    expect(shotRes.status).toBe(200);
    expect(shotRes.headers["content-type"]).toBe("image/png");
    expect(shotRes.headers["cache-control"]).toBe("private, max-age=60");
    expect(shotRes.body.equals(TINY_PNG)).toBe(true);

    const badRes = await invoke("/plugins/clawsquads/panel?swarmShot=run-http/../../etc/passwd&squad=squad-alpha");
    expect(badRes.status).toBe(400);
    expect(readAllowed).toHaveBeenCalledTimes(3);
  });
});

describe("Swarm Overview UI runtime", () => {
  it("mounts Swarm Overview and opens/closes the screenshot modal on click and Escape", () => {
    const snap = {
      configured: true,
      nonce: "n1",
      readToken: "tok-1",
      manifestDigest: "d1",
      squad: { id: "squad-alpha" },
      team: { name: "Squad Alpha" },
      squads: [{ id: "squad-alpha", name: "Squad Alpha" }],
      manifest: { id: "squad-alpha", coordinator: { id: "lead" }, specialists: [], ephemerals: [], workflows: [] },
      members: [{ id: "lead", displayName: "Lead" }],
      ephemerals: [],
      doctor: [],
      scopes: [],
    };
    const tab = loadTab({ SNAPSHOT: snap });
    const parsed = parseHTML(renderPanelHtml(snap as never, { version: "test", commit: "test", builtAt: "test" } as never));
    tab.document.body.innerHTML = parsed.document.body.innerHTML;
    const origCreate = tab.document.createElement.bind(tab.document);
    tab.document.createElement = (tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "dialog") {
        el.open = false;
        el.showModal = () => { el.open = true; };
        el.close = () => { el.open = false; };
      }
      return el;
    };
    tab.state.view = "#workflows";
    tab.state.workflowsSubtab = "swarm";
    tab.state.swarm = {
      squad: "squad-alpha",
      digest: "d1",
      loading: false,
      busy: "",
      error: "",
      modalShotId: "",
      data: {
        ok: true,
        runs: [{ runId: "r1", goal: "Ship", synced: false }],
        active: {
          runId: "r1",
          goal: "Ship",
          canSync: true,
          summary: { workersWorking: 0, threadsDone: 0, eventCount: 1, shotCount: 1 },
          workers: [],
          threads: [],
          events: [],
          screenshots: [
            { id: "shot-1", file: "desktop.png", caption: "Desktop view", url: "?swarmShot=r1/desktop.png", seq: 1, agent: "lead", time: "2026-12-24T05:22:00.000Z", available: true },
          ],
        },
      },
    };

    tab.mountSwarmOverview();
    const root = tab.document.getElementById("swarm-overview-root");
    expect(root).not.toBeNull();
    expect(root.textContent).toContain("Export as Swarm");
    expect(root.textContent).toContain("Sync Swarm");

    const trigger = root.querySelector('[data-swarm-shot-open="shot-1"]');
    expect(trigger).not.toBeNull();
    trigger.click();

    const modal = tab.document.getElementById("swarm-shot-modal");
    expect(modal).not.toBeNull();
    expect(modal.getAttribute("aria-modal")).toBe("true");
    expect(modal.open).toBe(true);
    expect(modal.textContent).toContain("Desktop view");

    const escEvent = new tab.Event("keydown", { bubbles: true, cancelable: true });
    escEvent.key = "Escape";
    tab.document.dispatchEvent(escEvent);
    expect(modal.open).toBe(false);
    expect(tab.state.swarm.modalShotId).toBe("");
  });
});
