import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { ControlUiPanelDeps } from "../../src/control-ui/register.js";
import { PANEL_ACTION_PATH, PANEL_MANIFEST_PATH, PANEL_PATH } from "../../src/control-ui/register.js";
import { createJobStore } from "../../src/control-ui/data/stores/job-store.js";
import { type SetMemberIdentityResult } from "../../src/runners/identity-set.js";
import type { ClawCommandResult, ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { type LiveData } from "../../src/control-ui/data/live-data.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { manifest, one, two, type RouteParams, doctorHostStub, harness, fakeRes, fakeReq, req } from "../helpers/panel-route-harness.js";

describe("registerControlUiPanel: panel/action route", () => {
  const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });

  function actionHarness(overrides: Record<string, unknown> = {}, registry = one()) {
    const identitySet = vi.fn(async (): Promise<SetMemberIdentityResult> => ({
      ok: true,
      manifest: manifest(),
      host: "skipped: not provisioned",
    }));
    const createCard = vi.fn(async () => ({ ok: true as const, cardId: "card-1" }));
    const upsertBoard = vi.fn(async () => ({ ok: true as const, board: { id: "squad-alpha", name: "squad-alpha" } }));
    const { routes, logged } = harness(registry, {
      archetypes: async () => [],
      identitySet,
      createCard,
      upsertBoard,
      ...overrides,
    });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
    return { get, post, identitySet, createCard, upsertBoard, registry, logged };
  }

  async function mintedNonce(get: RouteParams) {
    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    return JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;
  }

  it("registers a plugin-authed exact route", () => {
    const { post } = actionHarness();
    expect(post.auth).toBe("plugin");
    expect(post.match).toBe("exact");
  });

  it("refuses preview writes, jobs and directory reads even with a valid nonce", async () => {
    const { routes } = harness(one(), { runtimeProfile: "preview" });
    const nonce = await mintedNonce(routes.find((r) => r.path === PANEL_PATH)!);
    const post = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
    for (const body of [
      { action: "squad-up", args: { confirm: true } },
      { action: "squad-up", args: { confirm: "false" } },
      { action: "squad-up", args: { confirm: false }, async: true },
      { action: "library-init", args: { confirm: true } },
      { action: "assign", args: { member: "member-two", task: "review" } },
      { action: "browse-dir", args: { path: "/outside" } },
    ]) {
      const response = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", ...body })), response.io);
      expect(JSON.parse(response.res.body)).toEqual(body.action === "browse-dir"
        ? { ok: false, errors: ["Host folders are unavailable in preview."] }
        : { ok: false, errors: ["Preview: nothing is changed."] });
    }
  });

  it("previews MCP profiles with the same squad nonce and no replacement snapshot", async () => {
    const { get, post } = actionHarness();
    const nonce = await mintedNonce(get);
    const payload = JSON.stringify({
      nonce,
      squad: "squad-alpha",
      action: "mcp-profile-preview",
      args: { rawTools: ["audio__list_track", "video__cut_clip"] },
    });
    const first = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, payload), first.io);
    expect(first.res.statusCode).toBe(200);
    const result = JSON.parse(first.res.body);
    expect(result.plan.summary.totalTools).toBe(2);
    expect(result).not.toHaveProperty("snapshot");
    expect(result).not.toHaveProperty("nonce");
    const second = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, payload), second.io);
    expect(second.res.statusCode).toBe(200);
  });

  it("lists configured MCP servers and probes toolFilter.include without consuming the nonce", async () => {
    const hostConfig = {
      mcp: {
        servers: {
          gmail: {
            command: "python3",
            args: ["gmail.py"],
            env: { TOKEN: "never-expose" },
            toolFilter: { include: ["list_labels", "search_messages"] },
            codex: { agents: ["lead"] },
          },
        },
      },
    };
    const { get, post } = actionHarness({ readHostConfig: () => hostConfig });
    const nonce = await mintedNonce(get);

    const listRes = fakeRes();
    await post.handler(
      req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "mcp-servers-list", args: {} })),
      listRes.io,
    );
    expect(listRes.res.statusCode).toBe(200);
    const listBody = JSON.parse(listRes.res.body);
    expect(listBody.ok).toBe(true);
    expect(listBody.servers).toHaveLength(1);
    expect(listBody.servers[0]).toMatchObject({ name: "gmail", filterCount: 2, canProbe: true });
    expect(listRes.res.body).not.toContain("never-expose");

    const probeRes = fakeRes();
    await post.handler(
      req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "mcp-server-probe", args: { servers: ["gmail"] } })),
      probeRes.io,
    );
    expect(probeRes.res.statusCode).toBe(200);
    const probeBody = JSON.parse(probeRes.res.body);
    expect(probeBody.ok).toBe(true);
    expect(probeBody.plan.summary.totalTools).toBe(2);

    const badRes = fakeRes();
    await post.handler(
      req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "mcp-server-probe", args: { servers: ["missing"] } })),
      badRes.io,
    );
    expect(badRes.res.statusCode).toBe(422);
  });

  it("grants proposer tools when no squad exists, spending the page's nonce", async () => {
    const draft: Record<string, unknown> = { agents: { entries: { main: { tools: { profile: "coding" } } } } };
    const { routes } = harness(createStaticRegistry([]), {
      run: async (args) => ({
        code: 0,
        stdout: JSON.stringify(args[0] === "gateway" ? { shutdownBudget: { activeWork: {} } } : [{ id: "main" }]),
        stderr: "",
      }),
      nonces: { mint: () => "next", peek: () => true, consume: (_scope: string, nonce: string) => nonce === "good" },
      mutateConfig: (async ({ mutate }: { mutate: (d: Record<string, unknown>) => void }) => mutate(draft)) as unknown as ControlUiPanelDeps["mutateConfig"],
      readHostConfig: () => draft,
    });
    const post = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
    const res = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce: "good", action: "proposer-grant", args: { agentId: "main" } })), res.io);
    expect(JSON.parse(res.res.body)).toMatchObject({ ok: true, changed: true, access: { ready: true }, nonce: "next" });
  });

  it("401s a bad nonce with no nonce in the body", async () => {
    const { post } = actionHarness();
    const res = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce: "nope", squad: "squad-alpha", action: "upsert-board", args: {} })), res.io);
    expect(res.res.statusCode).toBe(401);
    expect(JSON.parse(res.res.body)).toEqual({ ok: false, code: "nonce", errors: ["session expired, reload the tab"] });
  });

  it("401s a bad nonce the same way for an unknown squad as a known one — no 409 side channel", async () => {
    const { post } = actionHarness();
    const unknown = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce: "nope", squad: "not-a-real-squad", action: "upsert-board", args: {} })), unknown.io);
    expect(unknown.res.statusCode).toBe(401);
    expect(JSON.parse(unknown.res.body)).toEqual({ ok: false, code: "nonce", errors: ["session expired, reload the tab"] });
  });

  it("runs assign, spends the nonce, and mints a next one alongside a snapshot", async () => {
    const { get, post, createCard, upsertBoard } = actionHarness();
    const nonce = await mintedNonce(get);
    const res = fakeRes();
    await post.handler(
      req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "assign", args: { member: "member-two", task: "triage inbox" } }), {
        origin: "null",
      }),
      res.io,
    );
    expect(res.res.statusCode).toBe(200);
    expect(res.res.headers["access-control-allow-origin"]).toBe("null");
    const body = JSON.parse(res.res.body);
    expect(body).toMatchObject({ ok: true, cardId: "card-1", board: { upserted: true } });
    expect(typeof body.nonce).toBe("string");
    expect(body.nonce).not.toBe(nonce);
    expect(body.snapshot.configured).toBe(true);
    expect(createCard).toHaveBeenCalled();
    expect(upsertBoard).toHaveBeenCalled();

    // The spent nonce cannot be replayed.
    const replay = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "assign", args: {} })), replay.io);
    expect(replay.res.statusCode).toBe(401);
  });

  async function pollJob(get: RouteParams, jobId: string, want: string) {
    for (let i = 0; i < 200; i++) {
      const res = fakeRes();
      await get.handler(fakeReq(`${PANEL_PATH}?job=${encodeURIComponent(jobId)}`), res.io);
      const job = JSON.parse(res.res.body);
      if (job.state === want) return job;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`job never reached ${want}`);
  }

  it("a refused workflow-propose job fails with the dedicated session it ran in", async () => {
    const run = vi.fn(async () => ok(JSON.stringify({ status: "ok", result: { payloads: [{ text: "not json at all" }] } })));
    const { get, post } = actionHarness({ run }, two());
    const nonce = await mintedNonce(get);
    const res = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "workflow-propose", args: { goal: "ship it" }, async: true })), res.io);
    expect(res.res.statusCode).toBe(202);
    const started = JSON.parse(res.res.body);
    expect(started).toMatchObject({ ok: true, existing: false });
    expect(typeof started.jobId).toBe("string");
    expect(typeof started.nonce).toBe("string");
    const job = await pollJob(get, started.jobId, "failed");
    expect(job.result).toMatchObject({ ok: false, sessionKey: "agent:member-one:clawsquads:squad-alpha:design" });
    expect(job.errors[0]).toBeTruthy();
    for (const squad of ["squad-beta", "broken", "unknown"]) {
      const other = fakeRes();
      await get.handler(fakeReq(`${PANEL_PATH}?job=${started.jobId}&squad=${squad}`), other.io);
      expect(other.res.statusCode).toBe(404);
      expect(other.res.body).not.toContain("ship it");
    }
    const resumed = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?job=${started.jobId}&squad=squad-alpha`), resumed.io);
    expect(JSON.parse(resumed.res.body)).toMatchObject({ args: { goal: "ship it" } });
  });

  it.each(["workshop-teach", "squad-proposal-approve"])("renews the nonce after %s reaches job capacity and accepts a retry", async action => {
    const jobs = createJobStore({ max: 1 });
    const { get, post, registry } = actionHarness({ jobs });
    let finish!: () => void;
    const active = new Promise<void>(resolve => { finish = resolve; });
    const busy = jobs.start(registry.squadsDir, "active", "scan", {}, async () => {
      await active;
      return { ok: true, result: "done" };
    });
    const submit = async (nonce: string) => {
      const response = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({
        nonce, squad: "squad-alpha", action, async: true, args: {},
      })), response.io);
      return JSON.parse(response.res.body);
    };
    const nonce = await mintedNonce(get);
    const blocked = await submit(nonce);
    expect(blocked).toMatchObject({ ok: false, errors: [expect.stringContaining("all job slots are busy")], nonce: expect.any(String) });
    expect(blocked.nonce).not.toBe(nonce);
    finish();
    await pollJob(get, busy.job.id, "done");
    expect(await submit(blocked.nonce)).toMatchObject({ ok: true, jobId: expect.any(String) });
  });

  it("a long action answers its jobId at once, a double submit returns the running job, and the finished job carries the snapshot", async () => {
    let release: (v: unknown) => void = () => {};
    const gate = new Promise((r) => { release = r; });
    const reply = JSON.stringify({ status: "ok", result: { payloads: [{ text: JSON.stringify({ id: "wf", goal: "ship it", steps: [{ id: "a", title: "A", runner: "member-one" }] }) }] } });
    const run = vi.fn(async (args: string[]) => {
      if (args[0] === "agent" || args[0] === "gateway") await gate;
      return ok(reply);
    });
    const { get, post, registry } = actionHarness({ run });
    const nonce = await mintedNonce(get);
    const first = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "workflow-propose", args: { goal: "ship it" }, async: true })), first.io);
    const started = JSON.parse(first.res.body);
    expect(first.res.statusCode).toBe(202);
    const running = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?job=${started.jobId}`), running.io);
    expect(JSON.parse(running.res.body)).toMatchObject({ ok: true, state: "running", id: started.jobId });
    const second = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce: started.nonce, squad: "squad-alpha", action: "workflow-propose", args: { goal: "ship it" }, async: true })), second.io);
    expect(JSON.parse(second.res.body)).toMatchObject({ ok: true, jobId: started.jobId, existing: true });
    // A different tab can save the squad while the coordinator is still working.
    registry.get("squad-alpha")!.manifest = { ...manifest(), name: "Updated squad" };
    release(undefined);
    const job = await pollJob(get, started.jobId, "done");
    expect(job.result).toMatchObject({ ok: true, snapshot: { configured: true, manifest: { name: "Updated squad" } } });
    expect(typeof job.result.nonce).toBe("string");
  });

  it("workshop-teach with async:true answers a jobId and fails the job on bad arguments", async () => {
    const { get, post } = actionHarness();
    const nonce = await mintedNonce(get);
    const res = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "workshop-teach", args: {}, async: true })), res.io);
    expect(res.res.statusCode).toBe(202);
    const started = JSON.parse(res.res.body);
    expect(started).toMatchObject({ ok: true, existing: false });
    const job = await pollJob(get, started.jobId, "failed");
    expect(job.errors[0]).toContain("workshop-teach needs cardId");
  });

  it("without async:true a long action still answers in the same request", async () => {
    const run = vi.fn(async () => ok(JSON.stringify({ status: "ok", result: { payloads: [{ text: "not json at all" }] } })));
    const { get, post } = actionHarness({ run });
    const nonce = await mintedNonce(get);
    const res = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "workflow-propose", args: { goal: "ship it" } })), res.io);
    expect(res.res.statusCode).toBe(422);
    expect(JSON.parse(res.res.body)).toMatchObject({ ok: false, sessionKey: "agent:member-one:clawsquads:squad-alpha:design" });
  });

  it("?job= refuses a cross-site read without the page's token and 404s an unknown id", async () => {
    const { get } = actionHarness();
    const cross = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?job=abc`, { origin: "null" }), cross.io);
    expect(cross.res.statusCode).toBe(401);
    const unknown = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?job=abc`), unknown.io);
    expect(unknown.res.statusCode).toBe(404);
    expect(JSON.parse(unknown.res.body)).toMatchObject({ ok: false, state: "failed" });
  });

  describe("live data after an action", () => {
    function countingRun() {
      let lists = 0;
      const run: ClawCommandRunner = async (args) => {
        if (args[0] === "workboard" && args[1] === "list") {
          lists += 1;
          return { code: 0, stdout: JSON.stringify({ cards: [{ id: `build-${lists}`, title: "t", status: "todo" }] }), stderr: "" };
        }
        return doctorHostStub(args);
      };
      return { run, builds: () => lists };
    }
    async function liveCardId(get: RouteParams) {
      const res = fakeRes();
      await get.handler(fakeReq(`${PANEL_PATH}?live=1`), res.io);
      return JSON.parse(res.res.body).cards.data.list[0].id as string;
    }

    it("a successful assign makes the next ?live=1 read a build that started after it", async () => {
      const { run, builds } = countingRun();
      const { get, post } = actionHarness({ run });
      expect(await liveCardId(get)).toBe("build-1");
      expect(await liveCardId(get)).toBe("build-1");
      const nonce = await mintedNonce(get);
      const res = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "assign", args: { member: "member-two", task: "x" } })), res.io);
      expect(JSON.parse(res.res.body).ok).toBe(true);
      const buildsAfterAction = builds();
      expect(await liveCardId(get)).toBe(`build-${buildsAfterAction + 1}`);
      expect(builds()).toBe(buildsAfterAction + 1);
    });

    it("a read-only browse-dir does not expire the live data", async () => {
      const { run, builds } = countingRun();
      const listDir = vi.fn(async () => ({ path: "/srv", parent: "/", home: "/h", entries: [] }));
      const { get, post } = actionHarness({ run, listDir });
      expect(await liveCardId(get)).toBe("build-1");
      const nonce = await mintedNonce(get);
      const res = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, action: "browse-dir", args: { path: "/srv" } })), res.io);
      expect(res.res.statusCode).toBe(200);
      expect(await liveCardId(get)).toBe("build-1");
      expect(builds()).toBe(1);
    });

    it("a caller-supplied getLive without expire still serves actions", async () => {
      const live: LiveData = { at: 1, gateway: { ok: true, data: {}, ms: 0 }, cards: { ok: false, reason: "x", errorSummary: "x", ms: 0 }, usage: { ok: false, reason: "x", errorSummary: "x", ms: 0 }, knowledge: { error: "x", errorSummary: "x" } };
      const { get, post } = actionHarness({ getLive: async () => live });
      const nonce = await mintedNonce(get);
      const res = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "assign", args: { member: "member-two", task: "x" } })), res.io);
      expect(res.res.statusCode).toBe(200);
    });
  });

  it("browse-dir lists a folder with a live nonce, spends nothing and returns no snapshot", async () => {
    const listDir = vi.fn(async () => ({ path: "/srv", parent: "/", home: "/home/u", entries: [{ name: "a", path: "/srv/a" }] }));
    const { get, post } = actionHarness({ listDir });
    const nonce = await mintedNonce(get);
    for (let i = 0; i < 2; i++) {
      const res = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, action: "browse-dir", args: { path: "/srv" } })), res.io);
      expect(res.res.statusCode).toBe(200);
      expect(JSON.parse(res.res.body)).toEqual({ ok: true, path: "/srv", parent: "/", home: "/home/u", entries: [{ name: "a", path: "/srv/a" }] });
    }
    expect(listDir).toHaveBeenCalledWith("/srv");
    // The nonce was only peeked: it still authorizes a write.
    const write = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "upsert-board", args: {} })), write.io);
    expect(write.res.statusCode).toBe(200);
  });

  it("browse-dir 401s a bad nonce and answers a missing folder 200 with ok:false, missing:true", async () => {
    const listDir = vi.fn(async () => {
      throw Object.assign(new Error("ENOENT: no such file or directory, scandir '/nope'"), { code: "ENOENT" });
    });
    const { get, post } = actionHarness({ listDir });
    const bad = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce: "nope", action: "browse-dir", args: { path: "/srv" } })), bad.io);
    expect(bad.res.statusCode).toBe(401);
    expect(listDir).not.toHaveBeenCalled();
    const nonce = await mintedNonce(get);
    const res = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, action: "browse-dir", args: { path: "/nope" } })), res.io);
    expect(res.res.statusCode).toBe(200);
    expect(JSON.parse(res.res.body)).toMatchObject({ ok: false, missing: true });
  });

  describe("library / squads folder inference", () => {
    const cfgRun = (log: string[][]) => async (args: string[]) => {
      log.push(args);
      if (args[0] === "config" && args[1] === "get") {
        return { code: 1, stdout: "", stderr: JSON.stringify({ ok: false, error: { message: `Config path is valid but unset: ${args[2]}.` } }) };
      }
      if (args[0] === "gateway" && args[1] === "call" && args[2] === "status") {
        return { code: 0, stdout: JSON.stringify({ shutdownBudget: { activeWork: { rootRequests: 0 } } }), stderr: "" };
      }
      return { code: 0, stdout: "{}", stderr: "" };
    };

    it("inference-status 401s a bad nonce, peeks a good one and returns the status", async () => {
      const log: string[][] = [];
      const { get, post } = actionHarness({ run: cfgRun(log) });
      const bad = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce: "nope", action: "inference-status", args: {} })), bad.io);
      expect(bad.res.statusCode).toBe(401);
      expect(log).toEqual([]);
      const nonce = await mintedNonce(get);
      for (let i = 0; i < 2; i++) {
        const res = fakeRes();
        await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, action: "inference-status", args: {} })), res.io);
        expect(res.res.statusCode).toBe(200);
        expect(JSON.parse(res.res.body)).toMatchObject({ ok: true, status: { library: { source: "default location" }, squadsDir: { source: "default location" } } });
      }
    });

    it("a write 401s a spent nonce, 422s without confirm with a fresh nonce, and writes nothing", async () => {
      const log: string[][] = [];
      const { get, post } = actionHarness({ run: cfgRun(log) });
      const nonce = await mintedNonce(get);
      const refused = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, action: "squads-dir-set", args: { path: "/srv/s" } })), refused.io);
      expect(refused.res.statusCode).toBe(422);
      const body = JSON.parse(refused.res.body);
      expect(body).toEqual({ ok: false, errors: ["squads-dir-set needs confirm:true"], nonce: expect.any(String) });
      expect(log.some((a) => a[1] === "set")).toBe(false);
      const replay = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, action: "squads-dir-set", args: { path: "/srv/s", confirm: true } })), replay.io);
      expect(replay.res.statusCode).toBe(401);
    });

    it("a confirmed squads-dir-set creates the folder, sets the key and mints a fresh nonce", async () => {
      const log: string[][] = [];
      const mkdir = vi.fn(async () => undefined);
      const { get, post } = actionHarness({ run: cfgRun(log), mkdir });
      const nonce = await mintedNonce(get);
      const res = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, action: "squads-dir-set", args: { path: "/srv/s", confirm: true } })), res.io);
      expect(res.res.statusCode).toBe(200);
      expect(JSON.parse(res.res.body)).toMatchObject({ ok: true, key: "plugins.entries.clawsquads.config.squadsDir", value: "/srv/s", nonce: expect.any(String) });
      expect(mkdir).toHaveBeenCalledWith("/srv/s");
      expect(log).toContainEqual(["config", "set", "plugins.entries.clawsquads.config.squadsDir", '"/srv/s"', "--strict-json"]);
    });

    it("a squads-dir-set with other work in flight is refused in the action result (the request carrying it is not counted), writes nothing and still mints a nonce", async () => {
      const log: string[][] = [];
      const busy = async (args: string[]) =>
        args[0] === "gateway"
          ? { code: 0, stdout: JSON.stringify({ shutdownBudget: { activeWork: { rootRequests: 2 } } }), stderr: "" }
          : cfgRun(log)(args);
      const mkdir = vi.fn(async () => undefined);
      const { get, post } = actionHarness({ run: busy, mkdir });
      const nonce = await mintedNonce(get);
      const res = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, action: "squads-dir-set", args: { path: "/srv/s", confirm: true } })), res.io);
      expect(res.res.statusCode).toBe(422);
      expect(JSON.parse(res.res.body)).toEqual({ ok: false, errors: ["gateway has work in flight (rootRequests=1); nothing written — try again when it is idle"], nonce: expect.any(String) });
      expect(mkdir).not.toHaveBeenCalled();
      expect(log.some((a) => a[1] === "set")).toBe(false);
    });

    it("a squads-dir-set whose only active root request is its own goes ahead", async () => {
      const log: string[][] = [];
      const own = async (args: string[]) =>
        args[0] === "gateway"
          ? { code: 0, stdout: JSON.stringify({ shutdownBudget: { activeWork: { rootRequests: 1 } } }), stderr: "" }
          : cfgRun(log)(args);
      const { get, post } = actionHarness({ run: own, mkdir: vi.fn(async () => undefined) });
      const nonce = await mintedNonce(get);
      const res = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, action: "squads-dir-set", args: { path: "/srv/s", confirm: true } })), res.io);
      expect(res.res.statusCode).toBe(200);
      expect(log.some((a) => a[1] === "set")).toBe(true);
    });

    it("the LIBRARY view follows a link: the vault comes from the config the action wrote", async () => {
      const wiki = { enabled: true, config: { vault: { path: "/srv/linked" } } };
      const run = async (args: string[]) =>
        args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.memory-wiki"
          ? { code: 0, stdout: JSON.stringify(wiki), stderr: "" }
          : cfgRun([])(args);
      const { get, post } = actionHarness({ run });
      const nonce = await mintedNonce(get);
      const status = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, action: "inference-status", args: {} })), status.io);
      const library = fakeRes();
      await get.handler(req("GET", `${PANEL_PATH}?library=1`), library.io);
      expect(JSON.parse(library.res.body).wiki).toMatchObject({ ok: false, reason: expect.stringContaining("/srv/linked") });
    });
  });

  it("422s an unknown action and keeps the nonce usable on retry", async () => {
    const { get, post } = actionHarness();
    const nonce = await mintedNonce(get);
    const a = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "nope", args: {} })), a.io);
    expect(a.res.statusCode).toBe(422);
    const refusal = JSON.parse(a.res.body);
    expect(refusal).toEqual({ ok: false, errors: ["unknown action"], nonce: expect.any(String) });

    const b = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce: refusal.nonce, squad: "squad-alpha", action: "upsert-board", args: {} })), b.io);
    expect(b.res.statusCode).toBe(200);
  });

  it("refuses dispatch without confirm:true", async () => {
    const { get, post } = actionHarness();
    const nonce = await mintedNonce(get);
    const res = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "dispatch", args: {} })), res.io);
    expect(res.res.statusCode).toBe(422);
    expect(JSON.parse(res.res.body).errors).toEqual(["dispatch needs confirm:true"]);
  });

  it("runs a confirmed dispatch through the injected runner", async () => {
    // A full implementation, not a one-shot mockResolvedValueOnce: every snapshot this test builds
    // (the GET that mints the nonce, and the action route's own post-dispatch rebuild) now also
    // fetches the SYNC facts (board-sync/memory-sync), each an extra `run` call beyond "workboard
    // dispatch" itself — a one-shot mock would starve one of those calls and 500 the route.
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>(async (args) => {
      if (args[0] === "workboard" && args[1] === "dispatch") {
        return ok(JSON.stringify({ started: ["c1"], startFailures: [] }));
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    });
    const { get, post } = actionHarness({ run });
    const nonce = await mintedNonce(get);
    const res = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "dispatch", args: { confirm: true } })), res.io);
    expect(res.res.statusCode).toBe(200);
    const body = JSON.parse(res.res.body);
    expect(body).toMatchObject({ ok: true, started: 1, failures: 0 });
    expect(run).toHaveBeenCalledWith(["workboard", "dispatch", "--board", "squad-alpha", "--json"]);
  });

  it("runs set-identity, invalidates the manifest cache, and rebuilds the snapshot", async () => {
    const { get, post, identitySet, registry } = actionHarness();
    const nonce = await mintedNonce(get);
    const res = fakeRes();
    await post.handler(
      req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "set-identity", args: { member: "member-one", emoji: "🧭" } })),
      res.io,
    );
    expect(res.res.statusCode).toBe(200);
    const body = JSON.parse(res.res.body);
    expect(body).toMatchObject({ ok: true, manifest: "written", host: "skipped: not provisioned" });
    expect(identitySet).toHaveBeenCalled();
    expect(registry.invalidations).toBe(1);
    expect(body.snapshot.configured).toBe(true);
  });

  it("saves set-identity and reports member docs it could not update", async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "panel-identity-docs-"));
    // A file where the member skill folder goes makes the docs write fail.
    await fs.writeFile(path.join(workspace, "skills"), "", "utf8");
    const { get, post, logged } = actionHarness({ hostConfig: { agents: { entries: { "member-one": { workspace } } } } });
    const nonce = await mintedNonce(get);
    const res = fakeRes();
    await post.handler(
      req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "set-identity", args: { member: "member-one", emoji: "🧭" } })),
      res.io,
    );
    expect(res.res.statusCode).toBe(200);
    const body = JSON.parse(res.res.body);
    expect(body.ok).toBe(true);
    expect(body.warnings).toEqual([expect.stringContaining("Member docs not updated: member-one: ")]);
    expect(logged.some((line) => line.includes("member docs not updated: member-one: "))).toBe(true);
  });

  it("answers a runner failure 500 with one plain sentence, and logs the message", async () => {
    const raw = "ENOENT: no such file or directory, open '/Users/x/secret.json'";
    const { get, post, logged } = actionHarness({ createCard: vi.fn(async () => { throw new Error(raw); }) });
    const nonce = await mintedNonce(get);
    const res = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "assign", args: { member: "member-two", task: "x" } })), res.io);
    expect(res.res.statusCode).toBe(500);
    expect(JSON.parse(res.res.body)).toEqual({ ok: false, errors: ["The action did not finish: a file or folder it needs is missing. The gateway log has the detail."], nonce: expect.any(String) });
    expect(res.res.body).not.toContain("/Users");
    expect(logged).toContain(`clawsquads: The action did not finish: ${raw}`);
  });

  it("answers OPTIONS 204 with CORS headers only for Origin: null, 405 for GET, 413 over the size cap", async () => {
    const { post } = actionHarness();

    const a = fakeRes();
    await post.handler(req("OPTIONS", PANEL_ACTION_PATH, undefined, { origin: "null" }), a.io);
    expect(a.res.statusCode).toBe(204);
    expect(a.res.headers["access-control-allow-origin"]).toBe("null");
    expect(a.res.headers["access-control-allow-credentials"]).toBeUndefined();

    const b = fakeRes();
    await post.handler(req("OPTIONS", PANEL_ACTION_PATH), b.io);
    expect(b.res.statusCode).toBe(204);
    expect(b.res.headers["access-control-allow-origin"]).toBeUndefined();

    const c = fakeRes();
    await post.handler(req("GET", PANEL_ACTION_PATH), c.io);
    expect(c.res.statusCode).toBe(405);

    const d = fakeRes();
    const oversized = "x".repeat(262_144 + 1);
    await post.handler(req("POST", PANEL_ACTION_PATH, oversized), d.io);
    expect(d.res.statusCode).toBe(413);
  });

  it("answers 400 on both write routes to a body that is not a JSON object, and the page's nonce still works", async () => {
    const { routes } = harness(one(), { archetypes: async () => [] });
    const nonce = await mintedNonce(routes.find((r) => r.path === PANEL_PATH)!);
    const refused = [
      ["{ not json", "body is not JSON"],
      ["null", "body is not a JSON object"],
      [JSON.stringify([nonce]), "body is not a JSON object"],
    ] as const;
    for (const routePath of [PANEL_ACTION_PATH, PANEL_MANIFEST_PATH]) {
      const route = routes.find((r) => r.path === routePath)!;
      for (const [body, reason] of refused) {
        const res = fakeRes();
        await route.handler(req("POST", routePath, body), res.io);
        expect(res.res.statusCode).toBe(400);
        expect(JSON.parse(res.res.body)).toEqual({ ok: false, errors: [reason] });
      }
    }

    const accepted = fakeRes();
    const post = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "mcp-profile-preview", args: { rawTools: ["audio__list_track"] } })), accepted.io);
    expect(accepted.res.statusCode).toBe(200);
  });
});
