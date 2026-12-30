import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PANEL_ACTION_PATH, PANEL_PATH } from "../../src/control-ui/register.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { buildLiveData } from "../../src/control-ui/data/live-data.js";
import type { LibrarySnapshot } from "../../src/control-ui/library/library-data.js";
import type { Catalog } from "../../src/control-ui/data/catalog.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { laneLine } from "../../src/squad/squad-workflow.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { one, two, type RouteParams, harness, fakeRes, fakeReq, req } from "../helpers/panel-route-harness.js";

describe("registerControlUiPanel: SYNC (board-sync/memory-sync) reaches the panel snapshot", () => {
  const roots: string[] = [];
  afterEach(async () => {
    while (roots.length) {
      const root = roots.pop();
      if (root) await fs.rm(root, { recursive: true, force: true });
    }
  });

  /** A `run` stub answering exactly the two calls `buildSyncContext`'s `fetchBoardFacts` makes,
   * plus the doctor's own "agents"/"models" host calls (so `withHost` paths stay unaffected too) —
   * everything else fails loudly instead of silently succeeding, the same discipline as this file's
   * own `doctorHostStub`. `name` is optional: the real `workboard.boards.list` carries an entry
   * with no `name` key at all for a board Workboard created implicitly (a card just named it) whose
   * best-effort naming upsert has not landed — forcing every fixture board to carry a name (the
   * shape this type used to require) made that live state unreachable in a test (F3). */
  function syncRunStub(
    boards: { id: string; name?: string }[],
    cards: { agentId?: string; metadata?: { archivedAt?: number } }[],
  ): ClawCommandRunner {
    return async (args) => {
      if (args[0] === "agents") return { code: 0, stdout: JSON.stringify([]), stderr: "" };
      if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [] }), stderr: "" };
      if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
      if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: '{"allowConversationAccess":true}', stderr: "" };
      if (args[0] === "workboard" && args[1] === "list") return { code: 0, stdout: JSON.stringify({ cards }), stderr: "" };
      if (args[0] === "gateway" && args[1] === "call" && args[2] === "workboard.boards.list") {
        return { code: 0, stdout: JSON.stringify({ boards }), stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    };
  }

  /** The sync facts are two host CLI calls (seconds each on a real gateway), so they arrive through
   * `?doctor=1` after the page has rendered, never on the page load itself. */
  async function snapshotDoctor(routes: RouteParams[]): Promise<{ code: string; message: string }[]> {
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const { res, io } = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?doctor=1`), io);
    return JSON.parse(res.body).doctor;
  }

  it("the page load never waits on the Workboard CLI; ?doctor=1 carries the sync facts", async () => {
    const calls: string[][] = [];
    const stub = syncRunStub([{ id: "squad-alpha", name: "Squad Alpha" }], []);
    const { routes } = harness(one(), { run: async (args) => (calls.push(args), stub(args)), archetypes: async () => [] });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const page = fakeRes();
    await get.handler(req("GET", PANEL_PATH), page.io);
    expect(page.res.statusCode).toBe(200);
    expect(calls.filter((c) => c[0] === "workboard" || (c[0] === "gateway" && c[2] === "workboard.boards.list"))).toEqual([]);
    const snap = JSON.parse(page.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!);
    expect(snap.syncPending).toBe(true);

    const switched = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?snapshot=1&squad=squad-alpha`), switched.io);
    expect(calls.filter((c) => c[0] === "workboard" || (c[0] === "gateway" && c[2] === "workboard.boards.list"))).toEqual([]);
    expect(JSON.parse(switched.res.body).syncPending).toBe(true);

    await snapshotDoctor(routes);
    expect(calls.some((c) => c[0] === "workboard" && c[1] === "list")).toBe(true);
  });

  it("?doctor=1 refuses a cross-site request without the page's read token", async () => {
    const { routes } = harness(one(), { run: syncRunStub([], []), archetypes: async () => [] });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?doctor=1`, { origin: "null" }), io);
    expect(res.statusCode).toBe(401);
  });

  it("F5: a brand-new squad — no board created, no memory tree on disk — gets neither finding: both read as nothing to sync yet", async () => {
    const { routes } = harness(one(), { run: syncRunStub([], []), archetypes: async () => [] });
    const doctor = await snapshotDoctor(routes);
    expect(doctor.map((f) => f.code)).not.toContain("board-sync");
    expect(doctor.map((f) => f.code)).not.toContain("memory-sync");
  });

  it("F3: a board that exists (Workboard created it from a card) but has no name yet is not read as 'no board' — board-sync stays silent when nothing else is wrong", async () => {
    const { routes } = harness(one(), {
      run: syncRunStub([{ id: "squad-alpha" }], [{ agentId: "member-two" }]),
      archetypes: async () => [],
    });
    const doctor = await snapshotDoctor(routes);
    expect(doctor.map((f) => f.code)).not.toContain("board-sync");
  });

  it("F3: an unnamed board's orphan card assignee is still reported by board-sync", async () => {
    const { routes } = harness(one(), {
      run: syncRunStub([{ id: "squad-alpha" }], [{ agentId: "ghost-agent" }]),
      archetypes: async () => [],
    });
    const doctor = await snapshotDoctor(routes);
    const finding = doctor.find((f) => f.code === "board-sync");
    expect(finding?.message).toBe('a card is assigned to "ghost-agent", who is no longer a member of this squad');
  });

  it("an orphan memory scope on real disk DOES produce memory-sync, naming the departed member", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-register-sync-")));
    roots.push(root);
    const result = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      name: "Alpha Squad",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "member-one", role: "planner" },
      specialists: [{ id: "member-two", domain: "delivery" }],
    });
    if (!result.ok) throw new Error(result.errors.join("; "));
    const m = result.manifest;
    await fs.mkdir(path.join(m.privateRoot, ".memory", "members"), { recursive: true });
    await fs.writeFile(path.join(m.privateRoot, ".memory", "members", "ghost.md"), "# stale fact\n");
    const registry = createStaticRegistry([{ id: "squad-alpha", path: path.join(m.privateRoot, "squad.json"), manifest: m }]);
    const { routes } = harness(registry, { run: syncRunStub([{ id: "squad-alpha", name: "Alpha Squad" }], []), archetypes: async () => [] });
    const doctor = await snapshotDoctor(routes);
    const finding = doctor.find((f) => f.code === "memory-sync");
    expect(finding?.message).toBe('the memory tree holds a scope for "ghost", who is no longer a member of this squad');
    // The board itself is correctly named and has no orphan card, so board-sync stays silent.
    expect(doctor.map((f) => f.code)).not.toContain("board-sync");
  });

  it("an orphan board card DOES produce board-sync, naming the departed assignee", async () => {
    const { routes } = harness(one(), {
      run: syncRunStub([{ id: "squad-alpha", name: "Alpha Squad" }], [{ agentId: "ghost-agent" }]),
      archetypes: async () => [],
    });
    const doctor = await snapshotDoctor(routes);
    const finding = doctor.find((f) => f.code === "board-sync");
    expect(finding?.message).toBe('a card is assigned to "ghost-agent", who is no longer a member of this squad');
  });

  it("F9c: an archived card's departed assignee is NOT reported by board-sync — a long-closed card must not warn forever", async () => {
    const { routes } = harness(one(), {
      run: syncRunStub(
        [{ id: "squad-alpha", name: "Alpha Squad" }],
        [{ agentId: "ghost-agent", metadata: { archivedAt: 1784397597094 } }],
      ),
      archetypes: async () => [],
    });
    const doctor = await snapshotDoctor(routes);
    expect(doctor.map((f) => f.code)).not.toContain("board-sync");
  });

  it("the reconcile action's own response snapshot reflects the SYNC facts it just fixed", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-register-sync-reconcile-")));
    roots.push(root);
    const result = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      name: "Alpha Squad",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "member-one", role: "planner" },
      specialists: [{ id: "member-two", domain: "delivery" }],
    });
    if (!result.ok) throw new Error(result.errors.join("; "));
    const m = result.manifest;
    const registry = createStaticRegistry([{ id: "squad-alpha", path: path.join(m.privateRoot, "squad.json"), manifest: m }]);
    const upsertBoard = vi.fn(async () => ({ ok: true as const, board: { id: "squad-alpha", name: "Alpha Squad" } }));
    const { routes } = harness(registry, { run: syncRunStub([{ id: "squad-alpha", name: "Alpha Squad" }], []), archetypes: async () => [], upsertBoard });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const nonce = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;
    const b = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "reconcile", args: {} })), b.io);
    expect(b.res.statusCode).toBe(200);
    const body = JSON.parse(b.res.body);
    // The board is already named right and reconcile just created the memory folders (empty, no
    // orphan), so the response's own snapshot carries neither finding.
    expect(body.snapshot.doctor.map((f: { code: string }) => f.code)).not.toContain("board-sync");
    expect(body.snapshot.doctor.map((f: { code: string }) => f.code)).not.toContain("memory-sync");
  });
});

describe("?library=1&file=", () => {
  it("reads a shared file through readSharedFile, and refuses a path that leaves the shared dir", async () => {
    const { routes } = harness(one(), { getLibrary: async () => { throw new Error("must not run"); } });
    const escape = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?library=1&file=${encodeURIComponent("../squad.json")}`), escape.io);
    expect(escape.res.statusCode).toBe(400);
    expect(JSON.parse(escape.res.body)).toEqual({ ok: false, name: "../squad.json", errors: ["only a file directly inside the shared dir can be opened"] });
    const missing = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?library=1&file=notes.md`), missing.io);
    expect(JSON.parse(missing.res.body)).toEqual({ ok: false, name: "notes.md", errors: ["notes.md does not exist in the shared dir"] });
  });
});

describe("?library=1", () => {
  function librarySnapshot(squadId: string): LibrarySnapshot {
    return {
      at: 1,
      squad: squadId,
      memory: { dir: "/srv/mem", scopes: [] },
      shared: { dir: "/srv/shared", files: [] },
      wiki: {
        ok: true,
        data: { vaultPath: "/vault", scope: "global", mode: "isolated", pages: [], total: 0, shown: 0, skipped: 0, agents: {} },
        ms: 1,
      },
      space: { bodies: [], edges: [] },
    };
  }

  it("refuses a cross-site request (Origin present) without a valid read token", async () => {
    const { routes } = harness(one(), { getLibrary: async () => { throw new Error("must not run"); } });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?library=1`, { origin: "null" }), io);
    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body)).toEqual({ ok: false, code: "token", errors: ["session expired, reload the tab"] });
    expect(res.headers["access-control-allow-origin"]).toBe("null");
  });

  it("serves the LIBRARY snapshot cross-site once the request carries the page's read token", async () => {
    const { routes } = harness(one(), {
      archetypes: async () => [],
      getLibrary: async (m) => librarySnapshot(m.id),
    });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const html = fakeRes();
    await get.handler(req("GET", PANEL_PATH), html.io);
    const readToken = JSON.parse(html.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).readToken as string;

    const { res, io } = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?library=1&token=${encodeURIComponent(readToken)}`, { origin: "null" }), io);
    expect(res.statusCode).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe("null");
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
    const body = JSON.parse(res.body);
    expect(body.squad).toBe("squad-alpha");
    expect(body.memory.scopes).toEqual([]);
    expect(body.shared).toBeDefined();
    expect(body.wiki.ok).toBe(true);
    expect(Array.isArray(body.space.bodies)).toBe(true);
  });

  it("answers without an Origin header and no token (ungated like ?live=1)", async () => {
    const { routes } = harness(one(), { getLibrary: async (m) => librarySnapshot(m.id) });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?library=1`), io);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).squad).toBe("squad-alpha");
  });

  it("answers configured:false JSON when the squad is unknown", async () => {
    const { routes } = harness(two(), { getLibrary: async () => { throw new Error("must not run"); } });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?library=1&squad=nope`), io);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.configured).toBe(false);
    expect(body.reason).toBe('unknown squad "nope"');
  });

  it("&page= returns the injected readPage stub's ok result as 200, and its refusal as 400", async () => {
    const page = { id: "good", path: "sources/good.md", title: "Good", kind: "source" as const, agentIds: [], sourceIds: [], links: [] };
    const { routes } = harness(one(), {
      readPage: async (_m, pagePath) =>
        pagePath === "sources/good.md" ? { ok: true as const, body: "hello", page } : { ok: false as const, errors: ["page is not in this squad's slice"] },
    });

    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?library=1&page=sources/good.md`), io);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true, body: "hello", page });

    const bad = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?library=1&page=sources/nope.md`), bad.io);
    expect(bad.res.statusCode).toBe(400);
    expect(JSON.parse(bad.res.body)).toEqual({ ok: false, errors: ["page is not in this squad's slice"] });
  });

  it("with no hostConfig and no getLibrary override, the real default composition never throws", async () => {
    const { routes } = harness(one());
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?library=1`), io);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.wiki.ok).toBe(false);
    expect(body.wiki.reason).toContain("memory-wiki");
  });
});

describe("?catalog=1", () => {
  function catalogFixture(): Catalog {
    return {
      at: 1,
      squadsDir: "/srv/squads",
      home: "/srv/squads/squad-alpha",
      presets: [],
      roles: [],
      domains: [],
      squads: [],
      models: { ok: true, data: [], ms: 0 },
      agents: { ok: true, data: [], ms: 0 },
      skills: { ok: true, data: { agent: "member-one", list: [] }, ms: 0 },
      sandbox: { ok: true, data: {}, ms: 0 },
    };
  }

  it("refuses a cross-site request (Origin present) without a valid read token", async () => {
    const { routes } = harness(one(), { getCatalog: async () => { throw new Error("must not run"); } });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?catalog=1`, { origin: "null" }), io);
    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body)).toEqual({ ok: false, code: "token", errors: ["session expired, reload the tab"] });
    expect(res.headers["access-control-allow-origin"]).toBe("null");
  });

  it("serves the catalog cross-site once the request carries the page's read token, with CORS + credentials", async () => {
    const { routes } = harness(one(), { archetypes: async () => [], getCatalog: async () => catalogFixture() });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const html = fakeRes();
    await get.handler(req("GET", PANEL_PATH), html.io);
    const readToken = JSON.parse(html.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).readToken as string;

    const { res, io } = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?catalog=1&token=${encodeURIComponent(readToken)}`, { origin: "null" }), io);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["access-control-allow-origin"]).toBe("null");
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
    expect(JSON.parse(res.body)).toMatchObject({ squadsDir: "/srv/squads", models: { ok: true } });
  });

  it("answers without an Origin header and no token (ungated like ?live=1)", async () => {
    const { routes } = harness(one(), { getCatalog: async () => catalogFixture() });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?catalog=1`), io);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).squadsDir).toBe("/srv/squads");
  });

  it("with no manifest configured, the default composition still answers 200 with models/agents present", async () => {
    const catalogRun: ClawCommandRunner = async (args) => {
      if (args[0] === "agents") return { code: 0, stdout: JSON.stringify([]), stderr: "" };
      if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [] }), stderr: "" };
      if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
      if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: '{"allowConversationAccess":true}', stderr: "" };
      if (args[0] === "config") {
        return { code: 1, stdout: JSON.stringify({ ok: false, error: { message: `Config path is valid but unset: ${args[2]}.` } }), stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    };
    const { routes } = harness(createStaticRegistry([]), { run: catalogRun, archetypes: async () => [] });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?catalog=1`), io);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.models).toMatchObject({ ok: true, data: [] });
    expect(body.agents).toMatchObject({ ok: true, data: [] });
  });
});

describe("?scan=ephemerals", () => {
  const hostSkills = (calls: string[][]): ClawCommandRunner => async (args) => {
    calls.push(args);
    if (args[0] === "skills" && args[1] === "list" && args[3] === "new-lead") {
      return {
        code: 0,
        stdout: JSON.stringify({ workspaceDir: "/srv/agents/new-lead", skills: [{ name: "scribe", eligible: true, source: "openclaw-workspace" }] }),
        stderr: "",
      };
    }
    return { code: 1, stdout: "", stderr: JSON.stringify({ error: { message: `unknown agent id "${args[3]}"` } }) };
  };

  it("refuses a cross-site request without the page's read token", async () => {
    const { routes } = harness(one(), { run: hostSkills([]) });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?scan=ephemerals`, { origin: "null" }), io);
    expect(res.statusCode).toBe(401);
    expect(res.headers["access-control-allow-origin"]).toBe("null");
  });

  it("answers the whole squad scan with candidates and unscanned", async () => {
    const { routes } = harness(one(), { run: hostSkills([]) });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?scan=ephemerals`), io);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ candidates: [], unscanned: [] });
  });

  it("&async=1 answers a jobId at once; the finished job carries the candidates and unscanned", async () => {
    const { routes } = harness(one(), { run: hostSkills([]) });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?scan=ephemerals&async=1`), io);
    expect(res.statusCode).toBe(202);
    const started = JSON.parse(res.body);
    expect(typeof started.jobId).toBe("string");
    let job: { state: string; result?: unknown; of?: number } = { state: "running" };
    for (let i = 0; i < 200 && job.state === "running"; i++) {
      const poll = fakeRes();
      await routes[0]!.handler(fakeReq(`${PANEL_PATH}?job=${started.jobId}`), poll.io);
      job = JSON.parse(poll.res.body);
      if (job.state === "running") await new Promise((r) => setTimeout(r, 5));
    }
    expect(job.state).toBe("done");
    expect(job.result).toMatchObject({ candidates: [], unscanned: [] });
    expect(job.of).toBeGreaterThan(0);
  });

  it("scans one host agent named by &agent= through the host's skills list", async () => {
    const calls: string[][] = [];
    const { routes } = harness(one(), { run: hostSkills(calls) });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?scan=ephemerals&agent=new-lead`), io);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.unscanned).toEqual([]);
    expect(body.candidates.map((c: { name: string; source: unknown }) => [c.name, c.source])).toEqual([["scribe", { memberId: "new-lead" }]]);
    expect(calls).toContainEqual(["skills", "list", "--agent", "new-lead", "--json"]);
  });

  it("reports &agent= naming an existing member as unscanned instead of scanning it", async () => {
    const calls: string[][] = [];
    const { routes } = harness(one(), { run: hostSkills(calls) });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?scan=ephemerals&agent=member-two`), io);
    expect(JSON.parse(res.body)).toEqual({ candidates: [], unscanned: [{ memberId: "member-two", reason: "member-two is already a member of squad-alpha" }] });
    expect(calls.some((c) => c[0] === "skills")).toBe(false);
  });
});

describe("?card=<id>", () => {
  const NOTES = laneLine("scout") + "\nUse the style guide.\nInputs: docs/spec.md, docs/voice.md\nOutputs: docs/brief.md\nVerify: The brief fits one page.";
  const record = (id: string, over: Record<string, unknown> = {}) => ({
    id, title: "Write the brief", status: "review", priority: "high", agentId: "member-two", notes: NOTES,
    sessionKey: "agent:member-two:workboard:" + id, createdAt: 10, updatedAt: 30, startedAt: 12, completedAt: 29, labels: ["workflow:launch", ""],
    events: [{ id: "e1", kind: "status", at: 12, fromStatus: "ready", toStatus: "running" }, { id: "e2", kind: "status", at: 29, fromStatus: "running", toStatus: "review" }],
    metadata: { attempts: [{ id: "a1" }, { id: "a2" }], claim: { token: "secret" } },
    ...over,
  });
  /** A panel over a host whose board list returns board.cards as they stand at each read. */
  const boardPanel = (board: { cards: unknown[] }, calls: string[][], historyFailures = 0) => {
    const run: ClawCommandRunner = async (args) => {
      calls.push(args);
      if (args[0] === "workboard" && args[1] === "list") return { code: 0, stdout: JSON.stringify({ cards: board.cards }), stderr: "" };
      if (args[0] === "gateway" && args[2] === "chat.history") {
        if (historyFailures > 0) {
          historyFailures -= 1;
          return { code: 1, stdout: "", stderr: "History unavailable" };
        }
        return { code: 0, stdout: JSON.stringify({ messages: [{ role: "assistant", content: "Brief written." }] }), stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    };
    return harness(one(), { run, hostConfig: { gateway: { controlUi: { basePath: "/console" } } }, getLive: (m) => buildLiveData(m, {}, { run }) });
  };
  const open = async (routes: RouteParams[], id: string, headers: Record<string, string> = {}) => {
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(PANEL_PATH + "?card=" + id, headers), io);
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  };
  const historyCalls = (calls: string[][]) => calls.filter((c) => c[2] === "chat.history");

  it("refuses a cross-site request without the page's read token, before any board read", async () => {
    const calls: string[][] = [];
    const { routes } = boardPanel({ cards: [record("c1")] }, calls);
    expect((await open(routes, "c1", { origin: "null" })).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("refuses a card that is not on this squad's board, and one the board has archived", async () => {
    const calls: string[][] = [];
    const { routes } = boardPanel({ cards: [record("c1"), record("old", { metadata: { archivedAt: 5 } })] }, calls);
    expect(await open(routes, "someone-elses")).toEqual({ status: 404, body: { ok: false, errors: ["card someone-elses is not on board squad-alpha"] } });
    expect(await open(routes, "old")).toEqual({ status: 404, body: { ok: false, errors: ["card old is not on board squad-alpha"] } });
    expect(historyCalls(calls)).toEqual([]);
  });

  it("opens an older workflow card outside the latest 200 rows only for its own board", async () => {
    const calls: string[][] = [];
    const cards = [record("held", { boardId: "squad-alpha", status: "running" }),
      record("foreign", { boardId: "different" }),
      ...Array.from({ length: 201 }, (_, n) => record(`task-${n}`, { updatedAt: n + 100 }))];
    const { routes } = boardPanel({ cards }, calls);
    expect(await open(routes, "held")).toMatchObject({ status: 200, body: { ok: true, card: { id: "held" } } });
    expect((await open(routes, "foreign")).status).toBe(404);
    expect(historyCalls(calls)).toEqual([]);
    expect(calls.some((args) => args[0] === "workboard" && args[1] === "show")).toBe(false);
  });

  it("answers a card's detail from the board read itself: no workboard show, the notes read into a brief, without the claim", async () => {
    const calls: string[][] = [];
    const card = record("c1");
    const workspacePath = "/repos/app";
    const { routes } = boardPanel({ cards: [{
      ...card,
      metadata: { ...card.metadata, automation: { workspace: { kind: "dir", path: workspacePath } } },
    }] }, calls);
    expect(await open(routes, "c1")).toEqual({
      status: 200,
      body: {
        ok: true,
        card: {
          id: "c1", title: "Write the brief", status: "review", priority: "high", agentId: "member-two", notes: NOTES,
          brief: { text: "Use the style guide.", profile: "scout", inputs: ["docs/spec.md", "docs/voice.md"], outputs: ["docs/brief.md"], check: "The brief fits one page." },
          labels: ["workflow:launch"],
          workspacePath,
          sessionKey: "agent:member-two:workboard:c1", createdAt: 10, updatedAt: 30, startedAt: 12, completedAt: 29, attempts: 2,
          sessionPath: "/console/chat/member-two/workboard/c1",
          events: [{ kind: "status", at: 29, fromStatus: "running", toStatus: "review" }, { kind: "status", at: 12, fromStatus: "ready", toStatus: "running" }],
          answer: "Brief written.",
        },
      },
    });
    expect(calls.filter((c) => c[0] === "workboard").map((c) => c[1])).toEqual(["list"]);
    expect(historyCalls(calls)).toEqual([["gateway", "call", "chat.history", "--params", JSON.stringify({ sessionKey: "agent:member-two:workboard:c1", limit: 30 }), "--json"]]);
  });

  it("gives a card with no notes, or blank ones, no brief", async () => {
    const { routes } = boardPanel({ cards: [record("bare", { notes: undefined, labels: [] }), record("blank", { notes: "  \n " })] }, []);
    for (const id of ["bare", "blank"]) {
      const { body } = await open(routes, id);
      expect(body.ok).toBe(true);
      expect("brief" in body.card).toBe(false);
      expect("labels" in body.card).toBe(id === "blank");
    }
  });

  it("keeps the current review summary available even if the transcript is offline", async () => {
    const { routes } = boardPanel({ cards: [record("draft", { metadata: { automation: { summary: "Draft ready" } } })] }, [], 1);
    expect((await open(routes, "draft")).body.card).toMatchObject({ summary: "Draft ready", answerUnavailable: true });
  });

  it("omits an unverified review summary when the execution restarted without an attempt list", async () => {
    const card = record("retry", { execution: { startedAt: 25 }, metadata: { automation: { summary: "Previous draft" } } });
    const { routes } = boardPanel({ cards: [card] }, [], 1);
    const { body } = await open(routes, "retry");
    expect(body.card).toMatchObject({ startedAt: 25, answerUnavailable: true });
    expect(body.card.summary).toBeUndefined();
  });

  it("does not carry the old summary or assistant answer into a retry in the same session", async () => {
    const card = record("retry", { status: "done", execution: { startedAt: 25 }, metadata: {
      automation: { summary: "Earlier draft" },
      notifications: [{ kind: "completed", id: "first", createdAt: 20, message: "Earlier draft" }],
    } });
    const run: ClawCommandRunner = async (args) => {
      const result = args[0] === "workboard" ? { cards: [card] } :
        { messages: [{ role: "assistant", timestamp: 20, content: "Previous answer" }] };
      return { code: 0, stdout: JSON.stringify(result), stderr: "" };
    };
    const { routes } = harness(one(), { run, getLive: (m) => buildLiveData(m, {}, { run }) });
    const { body } = await open(routes, "retry");
    expect(body.card.startedAt).toBe(25);
    expect(body.card.summary).toBeUndefined();
    expect(body.card.answer).toBeUndefined();
  });

  it("reads the member's answer once per change of the card, however often the card is opened", async () => {
    const calls: string[][] = [];
    const board = { cards: [record("c1")] };
    const { routes } = boardPanel(board, calls);
    for (let i = 0; i < 3; i += 1) expect((await open(routes, "c1")).body.card.answer).toBe("Brief written.");
    expect(historyCalls(calls)).toHaveLength(1);
    board.cards = [record("c1", { status: "done", updatedAt: 40 })];
    expect((await open(routes, "c1")).body.card.status).toBe("done");
    expect(historyCalls(calls)).toHaveLength(2);
  });

  it("shares simultaneous history reads and retries a failed read without a card change", async () => {
    const calls: string[][] = [];
    const { routes } = boardPanel({ cards: [record("c1")] }, calls, 1);
    const results = await Promise.all([open(routes, "c1"), open(routes, "c1")]);
    expect(results.map(({ body }) => body.card.answerUnavailable)).toEqual([true, true]);
    expect(historyCalls(calls)).toHaveLength(1);
    expect((await open(routes, "c1")).body.card.answer).toBe("Brief written.");
    expect(historyCalls(calls)).toHaveLength(2);
  });
});
