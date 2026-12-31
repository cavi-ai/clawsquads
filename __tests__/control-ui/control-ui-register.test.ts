import { describe, expect, it } from "vitest";

import { PANEL_ACTION_PATH, PANEL_MANIFEST_PATH, PANEL_PATH } from "../../src/control-ui/register.js";
import { type LiveData } from "../../src/control-ui/data/live-data.js";
import { type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { rememberManifestRead } from "../../src/manifest/squad-manifest-file.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { manifest, ALPHA_PATH, one, beta, harness, fakeRes, fakeReq, req } from "../helpers/panel-route-harness.js";

describe("voice action capability", () => {
  it("keeps both assignments when two tabs save different members of one squad", async () => {
    const registry = one();
    const { routes } = harness(registry, {
      writeManifest: async (_path, next) => {
        registry.get(next.id)!.manifest = next;
      },
    });
    const read = routes.find((r) => r.path === PANEL_PATH)!;
    const action = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
    const open = async () => {
      const response = fakeRes();
      await read.handler(fakeReq(`${PANEL_PATH}?snapshot=1&squad=squad-alpha`), response.io);
      return JSON.parse(response.res.body).nonce;
    };
    const save = async (nonce: string, memberId: string, voiceId: string) => {
      const response = fakeRes();
      await action.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({
        squad: "squad-alpha", nonce, action: "voice-set", args: { memberId, voiceId },
      })), response.io);
      return response.res.statusCode;
    };
    const [first, second] = await Promise.all([open(), open()]);
    expect(await Promise.all([save(first, "member-one", "alloy"), save(second, "member-two", "coral")])).toEqual([200, 200]);
    const manifest = registry.get("squad-alpha")!.manifest!;
    expect(manifest.coordinator.voice?.voiceId).toBe("alloy");
    expect(manifest.specialists[0]?.voice?.voiceId).toBe("coral");
  });

  it("refuses nonce replay and another squad's member, and persists voice-set/voice-clear to manifest", async () => {
    const saved: Array<SquadManifest> = [];
    const registry = one();
    const { routes } = harness(registry, {
      writeManifest: async (_p, nextManifest) => {
        saved.push(nextManifest);
        const entry = registry.get(nextManifest.id);
        if (entry) entry.manifest = nextManifest;
      },
    });
    const read = routes.find((r) => r.path === PANEL_PATH)!;
    const action = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
    const initial = fakeRes();
    await read.handler(fakeReq(PANEL_PATH + "?snapshot=1&squad=squad-alpha"), initial.io);
    const nonce = JSON.parse(initial.res.body).nonce;

    const invalid = fakeRes();
    await action.handler(
      req("POST", PANEL_ACTION_PATH, JSON.stringify({ squad: "squad-alpha", nonce, action: "voice-set", args: { memberId: "b-one", voiceId: "alloy", provider: "openai" } })),
      invalid.io,
    );
    expect(invalid.res.statusCode).toBe(422);
    expect(saved).toHaveLength(0);

    const next = JSON.parse(invalid.res.body).nonce;
    const payload = JSON.stringify({
      squad: "squad-alpha",
      nonce: next,
      action: "voice-set",
      args: { memberId: "member-one", voiceId: "alloy", provider: "openai", label: "Alloy" },
    });
    const applied = fakeRes();
    await action.handler(req("POST", PANEL_ACTION_PATH, payload), applied.io);
    expect(applied.res.statusCode).toBe(200);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.coordinator.voice).toEqual({ voiceId: "alloy", provider: "openai", label: "Alloy" });
    const appliedBody = JSON.parse(applied.res.body);
    expect(appliedBody.snapshot.voices.ok).toBe(true);
    expect(appliedBody.snapshot.voices.members["member-one"]).toEqual({ voiceId: "alloy", provider: "openai", label: "Alloy" });

    const repeated = fakeRes();
    await action.handler(req("POST", PANEL_ACTION_PATH, payload), repeated.io);
    expect(repeated.res.statusCode).toBe(401);
    expect(saved).toHaveLength(1);

    const clearRes = fakeRes();
    await action.handler(
      req("POST", PANEL_ACTION_PATH, JSON.stringify({ squad: "squad-alpha", nonce: appliedBody.nonce, action: "voice-clear", args: { memberId: "member-one" } })),
      clearRes.io,
    );
    expect(clearRes.res.statusCode).toBe(200);
    expect(saved).toHaveLength(2);
    expect(saved[1]!.coordinator.voice).toBeUndefined();
  });
});

describe("registerControlUiPanel", () => {
  it("registers a 'tab' control-UI descriptor pointing at the panel path plus native widget descriptors", () => {
    const { descriptors } = harness(one());
    expect(descriptors).toHaveLength(4);
    expect(descriptors[0]).toMatchObject({
      id: "clawsquads",
      surface: "tab",
      label: "ClawSquads",
      path: PANEL_PATH,
    });
    expect(descriptors.slice(1)).toEqual([
      { id: "squad-overview", surface: "widget", label: "Squad overview", requiredScopes: ["operator.read"] },
      { id: "workflow-dag", surface: "widget", label: "Workflow DAG", requiredScopes: ["operator.read"] },
      { id: "squad-notice", surface: "inline", version: 1, label: "Squad update", requiredScopes: ["operator.read"] },
    ]);
  });

  it("registers a gateway-authed exact route at the panel path", () => {
    const { routes } = harness(one());
    expect(routes).toHaveLength(4);
    expect(routes.find((r) => r.path === "/plugins/clawsquads/clip")).toMatchObject({ auth: "gateway", match: "exact" });
    expect(routes.find((r) => r.path === PANEL_PATH)).toMatchObject({ path: PANEL_PATH, auth: "gateway", match: "exact" });
    expect(routes.find((r) => r.path === PANEL_ACTION_PATH)).toMatchObject({ path: PANEL_ACTION_PATH, auth: "plugin", match: "exact" });
  });

  it("serves 200 text/html with the squad rendered when a manifest is configured", async () => {
    const { routes } = harness(one(), { archetypes: async () => [] });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(PANEL_PATH), io);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/html/);
    expect(res.body).toContain("squad-alpha");
    expect(res.body).toMatch(/^<!doctype html>/i);
  });

  it("serves the 'no squad configured' page when no manifest is set", async () => {
    const { routes } = harness(createStaticRegistry([]));
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(PANEL_PATH), io);
    expect(res.statusCode).toBe(200);
    expect(res.body.toLowerCase()).toContain("no squad");
  });

  it("refuses a cross-site live request (Origin present) without a valid read token", async () => {
    const { routes } = harness(one(), { archetypes: async () => [] });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?live=1`, { origin: "null" }), io);
    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body)).toEqual({ ok: false, code: "token", errors: ["session expired, reload the tab"] });
    // The refusal carries the CORS headers so the frame reads the 401 instead of a network failure.
    expect(res.headers["access-control-allow-origin"]).toBe("null");
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
    expect(res.headers.vary).toBe("Origin");
  });

  it("a page's read token survives 40 later page loads for the same store (the write-nonce cap of 32 evicted it)", async () => {
    const { routes } = harness(one(), { getLive: async () => ({ at: 1, gateway: { ok: true, data: {}, ms: 0 }, cards: { ok: false, reason: "off", ms: 0 }, usage: { ok: true, data: {}, ms: 0 } }) as LiveData, archetypes: async () => [] });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const tokens: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      const html = fakeRes();
      await get.handler(req("GET", PANEL_PATH), html.io);
      tokens.push(JSON.parse(html.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).readToken as string);
    }
    const first = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?live=1&token=${encodeURIComponent(tokens[0]!)}`, { origin: "null" }), first.io);
    expect(first.res.statusCode).toBe(200);
    expect(first.res.headers["access-control-allow-origin"]).toBe("null");
  });

  it("a page's read token stays valid across a squad switch, and the switch's own token reads the new squad", async () => {
    const registry = createStaticRegistry([
      { id: "squad-alpha", path: ALPHA_PATH, manifest: manifest() },
      { id: "squad-beta", path: "/srv/squads/squad-beta/squad.json", manifest: beta() },
    ]);
    const { routes } = harness(registry, { getLive: async () => ({ at: 1, gateway: { ok: true, data: {}, ms: 0 }, cards: { ok: false, reason: "off", ms: 0 }, usage: { ok: true, data: {}, ms: 0 } }) as LiveData, archetypes: async () => [] });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const html = fakeRes();
    await get.handler(req("GET", PANEL_PATH), html.io);
    const pageToken = JSON.parse(html.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).readToken as string;
    const sw = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?snapshot=1&squad=squad-beta&token=${encodeURIComponent(pageToken)}`, { origin: "null" }), sw.io);
    expect(sw.res.statusCode).toBe(200);
    const switched = JSON.parse(sw.res.body) as { readToken: string };
    expect(switched.readToken).not.toBe(pageToken);
    for (const token of [pageToken, switched.readToken]) {
      const live = fakeRes();
      await get.handler(fakeReq(`${PANEL_PATH}?live=1&squad=squad-beta&token=${encodeURIComponent(token)}`, { origin: "null" }), live.io);
      expect(live.res.statusCode).toBe(200);
      expect(live.res.headers["access-control-allow-origin"]).toBe("null");
    }
  });

  it("answers handler failures in the panel without logging its read token", async () => {
    const { routes, logged } = harness(one(), { getLive: async () => { throw new Error("gateway down"); }, archetypes: async () => [] });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const html = fakeRes();
    await get.handler(req("GET", PANEL_PATH), html.io);
    const token = JSON.parse(html.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).readToken as string;
    const crossSite = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?live=1&token=${encodeURIComponent(token)}`, { origin: "null" }), crossSite.io);
    expect(crossSite.res.statusCode).toBe(500);
    expect(JSON.parse(crossSite.res.body)).toEqual({ ok: false, errors: ["The panel could not answer: an internal error stopped it. The gateway log has the detail."] });
    expect(crossSite.res.headers["access-control-allow-origin"]).toBe("null");
    expect(crossSite.res.headers["access-control-allow-credentials"]).toBe("true");
    expect(logged).toContain(`clawsquads panel GET ${PANEL_PATH} failed: gateway down`);
    expect(logged.some((message) => message.includes(token))).toBe(false);
    const local = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?live=1`), local.io);
    expect(local.res.statusCode).toBe(500);
    expect(local.res.body).toBe(crossSite.res.body);
    expect(local.res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("serves JSON live data cross-site once the request carries the page's read token", async () => {
    const live: LiveData = {
      at: 1,
      gateway: { ok: true, data: {}, ms: 0 },
      cards: { ok: false, reason: "off", ms: 0 },
      usage: { ok: true, data: {}, ms: 0 },
    };
    const { routes } = harness(one(), {
      getLive: async () => live,
      archetypes: async () => [],
    });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const html = fakeRes();
    await get.handler(req("GET", PANEL_PATH), html.io);
    const readToken = JSON.parse(html.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).readToken as string;

    const { res, io } = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?live=1&token=${encodeURIComponent(readToken)}`, { origin: "null" }), io);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["access-control-allow-origin"]).toBe("null");
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
    expect(JSON.parse(res.body)).toMatchObject(live);
  });

  it("carries resolved dashboards for the manifest's list, defaulting to overview", async () => {
    const live: LiveData = {
      at: 1,
      gateway: { ok: true, data: {}, ms: 0 },
      cards: { ok: false, reason: "off", ms: 0 },
      usage: { ok: true, data: {}, ms: 0 },
    };
    const { routes } = harness(one(), {
      getLive: async () => live,
      archetypes: async () => [],
    });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const html = fakeRes();
    await get.handler(req("GET", PANEL_PATH), html.io);
    const readToken = JSON.parse(html.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).readToken as string;

    const { res, io } = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?live=1&token=${encodeURIComponent(readToken)}`, { origin: "null" }), io);
    const body = JSON.parse(res.body);
    expect(Array.isArray(body.dashboards)).toBe(true);
    expect(body.dashboards.map((d: { id: string }) => d.id)).toEqual(["overview"]);
    expect(body.dashboards[0].tiles.length).toBeGreaterThan(0);
  });

  it("sends no CORS headers to a same-origin or tool request", async () => {
    const live: LiveData = {
      at: 1,
      gateway: { ok: true, data: {}, ms: 0 },
      cards: { ok: true, data: { boardId: "squad-alpha", byMember: {} }, ms: 0 },
      usage: { ok: true, data: {}, ms: 0 },
    };
    const { routes } = harness(one(), { getLive: async () => live, archetypes: async () => [] });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?live=1`), io);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("answers ?live=1 with configured:false JSON when no manifest is set", async () => {
    const { routes } = harness(createStaticRegistry([]), { getLive: async () => { throw new Error("must not run"); } });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?live=1`), io);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ configured: false, reason: "no squad", squads: [] });
  });

  it("refuses a cross-site ?live=1 request when no manifest is configured, even with a token", async () => {
    const { routes } = harness(createStaticRegistry([]), {
      getLive: async () => { throw new Error("must not run"); },
    });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?live=1&token=${"r".repeat(43)}`, { origin: "null" }), io);
    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body)).toEqual({ ok: false, code: "token", errors: ["session expired, reload the tab"] });
    expect(res.headers["access-control-allow-origin"]).toBe("null");
  });

  it("serves HTML for a plain GET, rendered from the squad snapshot", async () => {
    // panel-html.ts is a minimal placeholder until a later task renders the full v2 markup (an
    // `id="snapshot"` script tag among it); this only checks that a plain GET takes the HTML branch
    // and carries the manifest's data through buildPanelSnapshot.
    const { routes } = harness(one(), { archetypes: async () => [] });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(PANEL_PATH), io);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.body).toContain("squad-alpha");
  });

  it("embeds a nonce in the HTML snapshot and accepts a POST that spends it", async () => {
    const written: unknown[] = [];
    let invalidated = 0;
    const registry = one();
    const { routes } = harness(registry, {
      archetypes: async () => [],
      writeManifest: async (_p, m) => {
        written.push(m);
      },
    });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;
    expect(post.auth).toBe("plugin");

    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const aSnapshot = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!);
    const nonce = aSnapshot.nonce as string;
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(aSnapshot.readToken).toMatch(/^[A-Za-z0-9_-]{43,}$/);

    const proposed = {
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/squads/alpha/shared",
      privateRoot: "/srv/squads/alpha/private",
      coordinator: { id: "member-one", role: "planner" },
      specialists: [{ id: "member-two", domain: "delivery" }],
      ephemerals: [{ id: "scout", purpose: "wider survey" }],
    };

    const b = fakeRes();
    await post.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce, squad: "squad-alpha", manifest: proposed }), { origin: "null" }), b.io);
    expect(b.res.statusCode).toBe(200);
    expect(b.res.headers["access-control-allow-origin"]).toBe("null");
    expect(b.res.headers["access-control-allow-credentials"]).toBeUndefined();
    const body = JSON.parse(b.res.body);
    expect(body.ok).toBe(true);
    expect(body.nonce).not.toBe(nonce);
    expect(body.snapshot.ephemerals[0].purpose).toBe("wider survey");
    expect(body.snapshot.readToken).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(body.snapshot.readToken).not.toBe(aSnapshot.readToken);
    expect(written).toHaveLength(1);
    expect(registry.invalidations).toBe(1);

    // The spent nonce cannot be replayed.
    const c = fakeRes();
    await post.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce, squad: "squad-alpha", manifest: proposed })), c.io);
    expect(c.res.statusCode).toBe(401);
    expect(JSON.parse(c.res.body)).toEqual({ ok: false, code: "nonce", errors: ["session expired, reload the tab"] });
  });

  it("returns 422 with the refusal reasons and keeps the nonce unspent", async () => {
    const { routes } = harness(one(), {
      archetypes: async () => [],
      writeManifest: async () => {},
    });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;

    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const nonce = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;

    // Changing the squad id is refused regardless of provisioning state.
    const refused = {
      schemaVersion: 1,
      id: "squad-renamed",
      sharedDir: "/srv/squads/alpha/shared",
      privateRoot: "/srv/squads/alpha/private",
      coordinator: { id: "member-one", role: "planner" },
      specialists: [{ id: "member-two", domain: "delivery" }],
      ephemerals: [{ id: "scout", purpose: "read-only survey" }],
    };
    const b = fakeRes();
    await post.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce, squad: "squad-alpha", manifest: refused })), b.io);
    expect(b.res.statusCode).toBe(422);
    const refusal = JSON.parse(b.res.body);
    expect(refusal.ok).toBe(false);
    expect(refusal.errors).toContain("id cannot be changed from the tab");
    expect(typeof refusal.nonce).toBe("string");

    // The nonce the 422 response returned still works on a valid edit.
    const accepted = { ...refused, id: "squad-alpha" };
    const c = fakeRes();
    await post.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce: refusal.nonce, squad: "squad-alpha", manifest: accepted })), c.io);
    expect(c.res.statusCode).toBe(200);
    expect(JSON.parse(c.res.body).ok).toBe(true);
  });

  it("saves Guard presets on the current manifest without replacing its other settings and rejects stale baseDigest", async () => {
    const current = manifest();
    current.sandbox.openshellPolicy = { presets: ["github"], landlock: "hard_requirement" };
    rememberManifestRead(current, JSON.stringify(current));
    const registry = createStaticRegistry([{ id: current.id, path: ALPHA_PATH, manifest: current }]);
    const written: SquadManifest[] = [];
    const { routes } = harness(registry, { writeManifest: async (_path, next) => { written.push(next); } });
    const page = fakeRes();
    await routes.find((route) => route.path === PANEL_PATH)!.handler(req("GET", PANEL_PATH), page.io);
    const { nonce, manifestDigest } = JSON.parse(page.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!);
    const post = routes.find((route) => route.path === PANEL_MANIFEST_PATH)!;
    const stale = fakeRes();
    await post.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({
      nonce, squad: current.id, baseDigest: "stale-digest", openshellPresets: [],
    })), stale.io);
    expect(stale.res.statusCode).toBe(409);
    expect(written).toEqual([]);
    const freshNonce = JSON.parse(stale.res.body).nonce;
    const res = fakeRes();
    await post.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({
      nonce: freshNonce, squad: current.id, baseDigest: manifestDigest, openshellPresets: [],
    })), res.io);
    expect(res.res.statusCode).toBe(200);
    expect(written).toEqual([{
      ...current,
      sandbox: { ...current.sandbox, openshellPolicy: { presets: [], landlock: "hard_requirement" } },
    }]);
  });

  it("sanitizes uncaught errors inside saveSquadEdit, logs them, and mints a fresh nonce", async () => {
    const registry = one();
    const cause = "Could not read /srv/openclaw/config.json";
    let readFails = false;
    const { routes, logged } = harness(registry, {
      readHostConfig: () => {
        if (readFails) throw new Error(cause);
        return {};
      },
    });
    const page = fakeRes();
    await routes.find((route) => route.path === PANEL_PATH)!.handler(req("GET", PANEL_PATH), page.io);
    const { nonce, manifestDigest } = JSON.parse(page.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!);
    const post = routes.find((route) => route.path === PANEL_MANIFEST_PATH)!;
    const save = async (nonce: string) => {
      const { res, io } = fakeRes();
      await post.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({
        nonce, squad: "squad-alpha", baseDigest: manifestDigest, manifest: manifest(),
      })), io);
      return res;
    };
    readFails = true;
    const res = await save(nonce);
    expect(res.statusCode).toBe(500);
    const body = JSON.parse(res.body);
    expect(body).toEqual({
      ok: false, errors: ["The squad changes were not saved: an internal error stopped it. The gateway log has the detail."],
      nonce: expect.any(String),
    });
    expect(logged.join(" ")).toContain("The squad changes were not saved: " + cause);
    expect(body.nonce).not.toBe(nonce);
    expect((await save(nonce)).statusCode).toBe(401);
    expect((await save(body.nonce)).statusCode).toBe(500);
  });

  it("?avatar= 200s bytes with headers, gates on the token cross-site, and reports unknown/none", async () => {
    const { routes } = harness(one(), {
      archetypes: async () => [],
      resolveAvatar: async ({ memberId }) => {
        if (memberId === "member-one") return { kind: "bytes", mime: "image/png", body: Buffer.from("PNGDATA") };
        if (memberId === "member-two") return { kind: "none", reason: "no-avatar" };
        throw new Error("unknown member");
      },
    });
    const get = routes.find((r) => r.path === PANEL_PATH)!;

    // Same-origin/tool request (no Origin header): no token required, no CORS headers.
    const bytes = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?avatar=member-one`), bytes.io);
    expect(bytes.res.statusCode).toBe(200);
    expect(bytes.res.headers["content-type"]).toBe("image/png");
    expect(bytes.res.headers["content-length"]).toBe("7");
    expect(bytes.res.headers["cache-control"]).toBe("private, no-cache");
    expect(bytes.res.body.toString()).toBe("PNGDATA");
    expect(bytes.res.headers["access-control-allow-origin"]).toBeUndefined();

    // Cross-site (Origin: null) without a token: 401 with only the refusal, readable by the frame.
    const unauthed = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?avatar=member-one`, { origin: "null" }), unauthed.io);
    expect(unauthed.res.statusCode).toBe(401);
    expect(JSON.parse(unauthed.res.body)).toEqual({ ok: false, code: "token", errors: ["session expired, reload the tab"] });
    expect(unauthed.res.headers["access-control-allow-origin"]).toBe("null");

    // Cross-site with the page's own read token: 200 bytes, with the three CORS headers.
    const html = fakeRes();
    await get.handler(req("GET", PANEL_PATH), html.io);
    const readToken = JSON.parse(html.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).readToken as string;
    const crossSite = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?avatar=member-one&token=${encodeURIComponent(readToken)}`, { origin: "null" }), crossSite.io);
    expect(crossSite.res.statusCode).toBe(200);
    expect(crossSite.res.headers["access-control-allow-origin"]).toBe("null");
    expect(crossSite.res.headers["access-control-allow-credentials"]).toBe("true");

    // Resolved but no avatar configured: 404 with the resolver's reason.
    const none = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?avatar=member-two`), none.io);
    expect(none.res.statusCode).toBe(404);
    expect(JSON.parse(none.res.body)).toEqual({ ok: false, errors: ["no-avatar"] });

    // An id the resolver rejects: 400.
    const unknown = fakeRes();
    await get.handler(fakeReq(`${PANEL_PATH}?avatar=ghost`), unknown.io);
    expect(unknown.res.statusCode).toBe(400);
    expect(JSON.parse(unknown.res.body)).toEqual({ ok: false, errors: ["member"] });
  });

  it("?avatar= 400s when no manifest is configured", async () => {
    const { routes } = harness(createStaticRegistry([]), { resolveAvatar: async () => { throw new Error("must not run"); } });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?avatar=member-one`), io);
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ ok: false, errors: ["member"] });
  });

  it("?avatar= returns the url JSON shape for a kind:url resolution", async () => {
    const { routes } = harness(one(), {
      resolveAvatar: async () => ({ kind: "url", url: "https://cdn.example.com/x.png" }),
    });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(`${PANEL_PATH}?avatar=member-one`), io);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(JSON.parse(res.body)).toEqual({ url: "https://cdn.example.com/x.png" });
  });

  it("answers OPTIONS 204 with CORS headers only for Origin: null, 405 for GET, 413 over the size cap", async () => {
    const { routes } = harness(one(), { archetypes: async () => [] });
    const post = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;

    const a = fakeRes();
    await post.handler(req("OPTIONS", PANEL_MANIFEST_PATH, undefined, { origin: "null" }), a.io);
    expect(a.res.statusCode).toBe(204);
    expect(a.res.headers["access-control-allow-origin"]).toBe("null");
    expect(a.res.headers["vary"]).toBe("Origin");
    expect(a.res.headers["access-control-allow-methods"]).toBe("POST, OPTIONS");
    expect(a.res.headers["access-control-allow-headers"]).toBe("content-type");
    expect(a.res.headers["access-control-allow-credentials"]).toBeUndefined();

    const b = fakeRes();
    await post.handler(req("OPTIONS", PANEL_MANIFEST_PATH), b.io);
    expect(b.res.statusCode).toBe(204);
    expect(b.res.headers["access-control-allow-origin"]).toBeUndefined();

    const c = fakeRes();
    await post.handler(req("GET", PANEL_MANIFEST_PATH), c.io);
    expect(c.res.statusCode).toBe(405);

    const d = fakeRes();
    const oversized = "x".repeat(262_144 + 1);
    await post.handler(req("POST", PANEL_MANIFEST_PATH, oversized), d.io);
    expect(d.res.statusCode).toBe(413);
  });
});

describe("registerControlUiPanel: the doctor gates every manifest save", () => {
  it("a GET embeds doctor findings without warning on sandbox off", async () => {
    const disabled = JSON.parse(JSON.stringify(manifest())) as SquadManifest;
    disabled.sandbox.enabled = false;
    disabled.ephemerals = [];
    const registry = createStaticRegistry([{ id: "squad-alpha", path: ALPHA_PATH, manifest: disabled }]);
    const { routes } = harness(registry, { archetypes: async () => [] });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(PANEL_PATH), io);
    expect(res.body).toContain('"doctor":[');
    expect(res.body).toContain('"code":"no-profile"');
    expect(res.body).not.toContain('"code":"sandbox-off"');
  });

  it("a manifest POST that drops every specialist's domain is refused 422 naming specialist-domain first", async () => {
    const { routes } = harness(one(), { writeManifest: async () => {} });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;
    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const nonce = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;

    const noDomain = JSON.parse(JSON.stringify(manifest())) as SquadManifest;
    for (const specialist of noDomain.specialists) delete specialist.domain;

    const b = fakeRes();
    await post.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce, squad: "squad-alpha", manifest: noDomain })), b.io);
    expect(b.res.statusCode).toBe(422);
    const refusal = JSON.parse(b.res.body);
    expect(refusal.ok).toBe(false);
    expect(refusal.findings.map((f: { code: string }) => f.code)).toContain("specialist-domain");
    expect(refusal.errors[0]).toMatch(/^error specialist-domain/);
  });

  it("a manifest POST that disables the sandbox is accepted with no sandbox-off warning", async () => {
    const { routes } = harness(one(), { writeManifest: async () => {} });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;
    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const nonce = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;

    const disabled = JSON.parse(JSON.stringify(manifest())) as SquadManifest;
    disabled.sandbox.enabled = false;

    const b = fakeRes();
    await post.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce, squad: "squad-alpha", manifest: disabled })), b.io);
    expect(b.res.statusCode).toBe(200);
    const body = JSON.parse(b.res.body);
    expect(body.ok).toBe(true);
    expect(body.snapshot.doctor.map((f: { code: string }) => f.code)).not.toContain("sandbox-off");
  });
});
