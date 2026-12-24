import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { PANEL_MANIFEST_PATH, PANEL_PATH } from "../../src/control-ui/register.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { type LiveData } from "../../src/control-ui/data/live-data.js";
import { type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { testLedger } from "../helpers/live-data-fixtures.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { manifest, ALPHA_PATH, one, beta, two, type RouteParams, harness, fakeRes, fakeReq, req } from "../helpers/panel-route-harness.js";

describe("registerControlUiPanel: a save is refused only for problems the edit introduces", () => {
  function withModels(models: Record<string, string>): SquadManifest {
    const m = JSON.parse(JSON.stringify(manifest())) as SquadManifest;
    m.specialists[0]!.model = models.specialist ?? "acme/one";
    if (models.extra) m.specialists.push({ id: "member-three", domain: "ops", model: models.extra } as SquadManifest["specialists"][number]);
    return m;
  }
  async function save(current: SquadManifest, proposed: SquadManifest) {
    const written: SquadManifest[] = [];
    const registry = createStaticRegistry([{ id: "squad-alpha", path: ALPHA_PATH, manifest: current }]);
    const { routes } = harness(registry, { archetypes: async () => [], writeManifest: async (_p, m) => void written.push(m) });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;
    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const nonce = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;
    const b = fakeRes();
    await post.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce, squad: "squad-alpha", manifest: proposed })), b.io);
    return { status: b.res.statusCode, body: JSON.parse(b.res.body), written };
  }

  it("accepts an edit that only changes the skin when a member already names an unknown model", async () => {
    const current = withModels({ specialist: "acme/gone" });
    const proposed = JSON.parse(JSON.stringify(current)) as SquadManifest;
    proposed.ui = { ...(proposed.ui ?? {}), skin: "arcade" };
    const out = await save(current, proposed);
    expect(out.status).toBe(200);
    expect(out.written).toHaveLength(1);
    expect(out.written[0]!.ui?.skin).toBe("arcade");
  });

  it("refuses an edit that gives a second member an unknown model and lists only the new problem", async () => {
    const current = withModels({ specialist: "acme/gone" });
    const proposed = JSON.parse(JSON.stringify(current)) as SquadManifest;
    proposed.specialists.push({ id: "member-three", domain: "ops", model: "acme/other" } as SquadManifest["specialists"][number]);
    const out = await save(current, proposed);
    expect(out.status).toBe(422);
    expect(out.written).toHaveLength(0);
    expect(out.body.errors).toHaveLength(1);
    expect(out.body.errors[0]).toContain("acme/other");
    expect(out.body.errors.join(" ")).not.toContain("acme/gone");
  });

  it("still saves when a member is removed from a manifest whose later member has an old error", async () => {
    const current = withModels({ extra: "acme/gone" });
    const proposed = JSON.parse(JSON.stringify(current)) as SquadManifest;
    proposed.specialists = proposed.specialists.filter((s) => s.id !== "member-two");
    const out = await save(current, proposed);
    expect(out.status).toBe(200);
    expect(out.written).toHaveLength(1);
  });
});

describe("registerControlUiPanel: several squads", () => {
  async function get(routes: RouteParams[], url: string, headers: Record<string, string> = {}) {
    const route = routes.find((r) => r.path === PANEL_PATH)!;
    const { res, io } = fakeRes();
    await route.handler({ url, headers, method: "GET" }, io);
    return res;
  }

  it("renders the first squad by id when none is named, and the named one with ?squad=", async () => {
    const { routes } = harness(two());
    const first = await get(routes, PANEL_PATH);
    expect(first.body).toContain('"id":"squad-alpha"');
    const named = await get(routes, `${PANEL_PATH}?squad=squad-beta`);
    expect(named.body).toContain('"id":"squad-beta"');
    expect(named.body).toContain('"squads":[{"id":"broken","problem":{"summary":"File can\'t be read","settings":[],"file":"/srv/squads/broken/squad.json","details":["not valid JSON"]}},{"id":"squad-alpha","name":"Alpha Squad"},{"id":"squad-beta","name":"Beta"}]');
  });

  it("an unknown squad renders the unconfigured page naming it, with the squad list", async () => {
    const { routes } = harness(two());
    const res = await get(routes, `${PANEL_PATH}?squad=nope`);
    expect(res.statusCode).toBe(200);
    // The reason is HTML-escaped like every other manifest- or agent-authored text panel-html.ts
    // renders, so the quotes around the id come back as entities, not literal `"` characters.
    expect(res.body).toContain("<h2>There is no squad named &quot;nope&quot; here</h2>");
    expect(res.body).toContain("squad-beta");
  });

  it("shows file diagnostics from a host that also has readable squads", async () => {
    const { routes } = harness(two());
    const res = await get(routes, `${PANEL_PATH}?squad-problems=1`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('"configured":false');
    expect(res.body).toContain("<summary>Technical details</summary>");
    expect(res.body).toContain('href="?squad=squad-alpha"');
  });

  it("a broken entry (present but unparsed) renders its own reason, not 'unknown squad'", async () => {
    const { routes } = harness(two());
    const res = await get(routes, `${PANEL_PATH}?squad=broken`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("<h2>1 squad can't be opened</h2>");
    expect(res.body).toContain('<span class="unopened-name">broken</span><span class="chip err">File can&#39;t be read</span>');
    expect(res.body).not.toContain("There is no squad named");
  });

  it("?snapshot=1 is token-gated cross-site and returns the named squad with fresh capabilities", async () => {
    const { routes } = harness(two());
    const page = await get(routes, PANEL_PATH);
    const token = /"readToken":"([^"]+)"/.exec(page.body)![1]!;
    const denied = await get(routes, `${PANEL_PATH}?snapshot=1&squad=squad-beta`, { origin: "null" });
    expect(denied.statusCode).toBe(401);
    const ok = await get(routes, `${PANEL_PATH}?snapshot=1&squad=squad-beta&token=${token}`, { origin: "null" });
    expect(ok.statusCode).toBe(200);
    const body = JSON.parse(ok.body);
    expect(body.squad.id).toBe("squad-beta");
    expect(typeof body.nonce).toBe("string");
    expect(typeof body.readToken).toBe("string");
    expect(ok.headers["access-control-allow-origin"]).toBe("null");
  });

  it("the squad picked through ?snapshot=1 is the one a later load with no ?squad= opens on", async () => {
    const lastSquadPath = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "panel-last-squad-")), "panel-last-squad.json");
    const { routes } = harness(two(), { lastSquadPath });
    const squadOf = (html: string) => JSON.parse(html.match(/id="snapshot">(.*?)<\/script>/s)![1]!).squad.id as string;
    const first = await get(routes, PANEL_PATH);
    expect(squadOf(first.body)).toBe("squad-alpha");
    const token = /"readToken":"([^"]+)"/.exec(first.body)![1]!;
    const picked = await get(routes, `${PANEL_PATH}?snapshot=1&squad=squad-beta&token=${token}`, { origin: "null" });
    expect(picked.statusCode).toBe(200);
    expect(squadOf((await get(routes, PANEL_PATH)).body)).toBe("squad-beta");
    // A request that names a squad is served as asked and does not move the pick.
    expect(squadOf((await get(routes, `${PANEL_PATH}?squad=squad-alpha`)).body)).toBe("squad-alpha");
    expect(squadOf((await get(routes, PANEL_PATH)).body)).toBe("squad-beta");
    // Survives the gateway restarting: a second registration over the same file.
    const again = harness(two(), { lastSquadPath });
    expect(squadOf((await get(again.routes, PANEL_PATH)).body)).toBe("squad-beta");
  });

  it("a remembered squad that no longer parses falls back to the first parsed squad", async () => {
    const lastSquadPath = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "panel-last-squad-")), "panel-last-squad.json");
    await fs.writeFile(lastSquadPath, JSON.stringify({ squad: "broken" }), "utf8");
    const { routes } = harness(two(), { lastSquadPath });
    const html = await get(routes, PANEL_PATH);
    expect(JSON.parse(html.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).squad.id).toBe("squad-alpha");
  });

  it("the page's read token also serves ?live=1 for another squad (one scope per install)", async () => {
    const { routes } = harness(two(), { getLive: async (m) => ({ at: 1, gateway: { ok: true, data: {}, ms: 1 }, cards: { ok: false, reason: m.id, ms: 1 }, usage: { ok: false, reason: "x", ms: 1 } }) as LiveData });
    const page = await get(routes, `${PANEL_PATH}?squad=squad-alpha`);
    const token = /"readToken":"([^"]+)"/.exec(page.body)![1]!;
    const live = await get(routes, `${PANEL_PATH}?live=1&squad=squad-beta&token=${token}`, { origin: "null" });
    expect(live.statusCode).toBe(200);
    expect(JSON.parse(live.body).cards.reason).toBe("squad-beta");
  });

  it("a POST names its squad; an unknown or missing squad is 409", async () => {
    const { routes } = harness(two(), { writeManifest: async () => {} });
    const page = await get(routes, `${PANEL_PATH}?squad=squad-beta`);
    const nonce = /"nonce":"([^"]+)"/.exec(page.body)![1]!;
    const route = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;
    const { res, io } = fakeRes();
    await route.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce, manifest: { ...beta(), name: "Beta 2" } })), io);
    expect(res.statusCode).toBe(409);
    const second = fakeRes();
    await route.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce, squad: "squad-beta", manifest: { ...beta(), name: "Beta 2" } })), second.io);
    expect(second.res.statusCode).toBe(200);
    expect(JSON.parse(second.res.body).snapshot.team.name).toBe("Beta 2");
  });

  it("an invalid nonce is 401 whether or not the named squad exists — the 409 never leaks which ids this install serves", async () => {
    const { routes } = harness(two(), { writeManifest: async () => {} });
    const route = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;
    const knownSquad = fakeRes();
    await route.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce: "not-a-real-nonce", squad: "squad-beta", manifest: beta() })), knownSquad.io);
    expect(knownSquad.res.statusCode).toBe(401);
    const unknownSquad = fakeRes();
    await route.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce: "not-a-real-nonce", squad: "nope", manifest: beta() })), unknownSquad.io);
    expect(unknownSquad.res.statusCode).toBe(401);
  });

  it("an unknown squad with a valid nonce is 409 without spending it; the same nonce still saves a real squad", async () => {
    const { routes } = harness(two(), { writeManifest: async () => {} });
    const page = await get(routes, `${PANEL_PATH}?squad=squad-beta`);
    const nonce = /"nonce":"([^"]+)"/.exec(page.body)![1]!;
    const route = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;
    const unknownSquad = fakeRes();
    await route.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce, squad: "nope", manifest: beta() })), unknownSquad.io);
    expect(unknownSquad.res.statusCode).toBe(409);
    const realSquad = fakeRes();
    await route.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce, squad: "squad-beta", manifest: { ...beta(), name: "Beta 3" } })), realSquad.io);
    expect(realSquad.res.statusCode).toBe(200);
    expect(JSON.parse(realSquad.res.body).snapshot.team.name).toBe("Beta 3");
  });
});

describe("registerControlUiPanel: ledger sampling wired into the default getLive", () => {
  function cardRunner() {
    const calls: string[][] = [];
    const run = async (args: string[]): Promise<ClawCommandResult> => {
      calls.push(args);
      if (args[0] === "agents" && args[1] === "list") {
        return { code: 0, stdout: JSON.stringify({ agents: [] }), stderr: "" };
      }
      if (args[0] === "workboard" && args[1] === "list") {
        return {
          code: 0,
          stdout: JSON.stringify({
            cards: [
              { id: "c1", title: "T", status: "review", priority: "normal", agentId: "member-one", sessionKey: "sess-1", updatedAt: 10, startedAt: 1, completedAt: 5, execution: { model: "m1" } },
            ],
          }),
          stderr: "",
        };
      }
      return { code: 1, stdout: "", stderr: JSON.stringify({ error: { message: `unhandled ${args.join(" ")}` } }) };
    };
    return { calls, run };
  }

  it("carries the `ledger` block on `?live=1` once a finished card samples cleanly, from agent_runs", async () => {
    const store = testLedger();
    store.recordAgentRun({ runId: "run-1", member: "member-one", sessionKey: "sess-1", startedAt: 1, endedAt: 5, durationMs: 4000, success: true, inputTokens: 300, outputTokens: 200, tokens: 500, calls: 1 });
    const r = cardRunner();
    const { routes } = harness(one(), { run: r.run, ledger: store, archetypes: async () => [] });
    const { res, io } = fakeRes();

    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?live=1`), io);

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.ledger).toMatchObject({ ok: true, data: { errors: [] } });
    await vi.waitFor(() => expect(store.getRun("c1")).toMatchObject({ status: "completed", tokens: 500 }));
    expect(r.calls.some((c) => c[2] === "sessions.usage")).toBe(false);
  });

  it("carries `ledger.summary` (last 30 days) and `ledger.stamps` (bounded per member) on `?live=1`", async () => {
    const store = testLedger();
    const r = cardRunner();
    const { routes } = harness(one(), { run: r.run, ledger: store, archetypes: async () => [] });
    const { res, io } = fakeRes();

    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?live=1`), io);

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    // `summarize`'s 30-day window is bound to the real clock (this route wires no `now` override),
    // so the fixture card's 1970-epoch completedAt always falls outside it — only the shape (every
    // member, an aggregate) is asserted here; __tests__/control-ui-live-data.test.ts covers the
    // window's actual filtering against an injected clock.
    expect(body.ledger.data.summary).toEqual({
      members: [],
      totals: { runs: 0, completed: 0, failed: 0, tokens: 0, cost: 0, missingCost: 0 },
      routing: { localRuns: 0, cloudRuns: 0, unknownRuns: 0, localSharePct: 0, localTokens: 0, cloudTokens: 0 },
    });
    expect(body.ledger.data.stamps).toEqual({ "member-one": [], "member-two": [] });
  });

  it("never spawns `sessions.usage` from the live path, even for a card with no recorded agent_runs", async () => {
    const store = testLedger();
    const r = cardRunner();
    const { routes } = harness(one(), { run: r.run, ledger: store, archetypes: async () => [] });
    const { res, io } = fakeRes();

    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?live=1`), io);

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.gateway.ok).toBe(true);
    expect(body.cards.ok).toBe(true);
    expect(body.usage.ok).toBe(true);
    expect(body.ledger).toMatchObject({ ok: true, data: { errors: [] } });
    await vi.waitFor(() => expect(store.getRun("c1")).toMatchObject({ tokens: 0, missingCost: true, cost: null }));
    expect(r.calls.some((c) => c[2] === "sessions.usage")).toBe(false);
  });
});
