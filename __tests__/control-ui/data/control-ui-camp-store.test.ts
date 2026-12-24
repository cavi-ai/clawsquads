import { mkdtempSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../../api.js";
import { createCampStore, trophiesWon } from "../../../src/control-ui/data/stores/camp-store.js";
import type { Catalog } from "../../../src/control-ui/data/catalog.js";
import type { LiveData } from "../../../src/control-ui/data/live-data.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_ACTION_PATH, PANEL_PATH, registerControlUiPanel } from "../../../src/control-ui/register.js";
import { openLedger } from "../../../src/ledger/store.js";
import { parseSquadManifest } from "../../../src/manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../../src/runners/claws-add-runner.js";
import { extractFunction } from "../../helpers/runtime-source.js";
import { createStaticRegistry } from "../../helpers/static-registry.js";

const campFile = () => path.join(mkdtempSync(path.join(os.tmpdir(), "panel-camp-")), "panel-camp.json");

const cards = [
  { id: "ship", title: "Ship the page", status: "done", agentId: "member-one", createdAt: 10, updatedAt: 500 },
  { id: "announce", title: "Write the post", status: "todo", parents: ["ship"], createdAt: 20, updatedAt: 20 },
  { id: "copy", title: "Fix the copy", status: "done", createdAt: 30, updatedAt: 400 },
  { id: "launch", title: "Launch", status: "running", createdAt: 40, updatedAt: 450 },
  { id: "tweet", title: "Tweet it", status: "todo", parents: ["launch"], createdAt: 50, updatedAt: 50 },
];

describe("trophiesWon", () => {
  it("counts a done card that other cards depend on, and nothing else", () => {
    expect(trophiesWon(cards)).toEqual([{ id: "ship", title: "Ship the page", at: 500, agentId: "member-one" }]);
  });
});

describe("camp store", () => {
  it("keeps a trophy after its card leaves the board, across a restart, without doubling it", async () => {
    const file = campFile();
    const first = createCampStore(file);
    expect((await first.read("alpha")).trophies).toEqual([]);
    await first.award("alpha", [{ id: "b", title: "Second", at: 200 }, { id: "a", title: "First", at: 100 }]);
    expect((await first.award("alpha", [{ id: "a", title: "First", at: 100 }, { id: "c", title: "Third", at: 300 }])).map((t) => t.id)).toEqual(["a", "b", "c"]);
    const restarted = createCampStore(file);
    expect((await restarted.award("alpha", [])).map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect((await restarted.read("beta")).trophies).toEqual([]);
  });

  it("saves when a squad was last seen at most once a minute", async () => {
    const file = campFile();
    const store = createCampStore(file);
    await store.seen("alpha", 1_000_000);
    await store.seen("alpha", 1_030_000);
    expect((await createCampStore(file).read("alpha")).seenAt).toBe(1_000_000);
    await store.seen("alpha", 1_060_000);
    expect((await createCampStore(file).read("alpha")).seenAt).toBe(1_060_000);
  });

  it("shows the shelf with the trophies just won and saves nothing", async () => {
    const file = campFile();
    const store = createCampStore(file);
    await store.award("alpha", [{ id: "a", title: "First", at: 100 }]);
    const saved = await fs.readFile(file, "utf8");
    expect((await store.shelf("alpha", [{ id: "c", title: "Third", at: 300 }, { id: "a", title: "First", at: 100 }])).map((t) => t.id)).toEqual(["a", "c"]);
    expect(await fs.readFile(file, "utf8")).toBe(saved);
    expect((await store.read("alpha")).trophies.map((t) => t.id)).toEqual(["a"]);
  });

  it("reads a file that is not a camp as an empty camp", async () => {
    const file = campFile();
    await fs.writeFile(file, "not json", "utf8");
    expect(await createCampStore(file).read("alpha")).toEqual({ trophies: [] });
  });

  it("never saves over a file it cannot read, says so once, and loads it once it is repaired", async () => {
    const file = campFile();
    await fs.writeFile(file, "not json", "utf8");
    const reasons: string[] = [];
    const store = createCampStore(file, (reason) => reasons.push(reason));
    expect((await store.award("alpha", [{ id: "a", title: "First", at: 100 }])).map((t) => t.id)).toEqual(["a"]);
    await store.seen("alpha", 1_000_000);
    expect(await fs.readFile(file, "utf8")).toBe("not json");
    expect(reasons).toEqual([`${file} is not valid JSON`]);
    await fs.writeFile(file, JSON.stringify({ squads: { alpha: { trophies: [{ id: "b", title: "Kept", at: 50 }] } } }), "utf8");
    expect((await store.award("alpha", [{ id: "a", title: "First", at: 100 }])).map((t) => t.id)).toEqual(["b", "a"]);
  });

  it("leaves a JSON file with an invalid camp record untouched", async () => {
    const file = campFile();
    const malformed = JSON.stringify({ squads: [{ trophies: [] }] });
    await fs.writeFile(file, malformed, "utf8");
    await createCampStore(file).seen("alpha", 1_000_000);
    expect(await fs.readFile(file, "utf8")).toBe(malformed);
  });
});

describe("the panel routes and the camp", () => {
  const manifest = () => {
    const result = parseSquadManifest({
      schemaVersion: 1, id: "squad-alpha", name: "Alpha Squad", sharedDir: "/srv/squads/alpha/shared", privateRoot: "/srv/squads/alpha/private",
      coordinator: { id: "member-one", role: "planner" }, specialists: [{ id: "member-two", domain: "delivery" }],
    });
    if (!result.ok) throw new Error(result.errors.join("; "));
    return result.manifest;
  };
  const hostStub: ClawCommandRunner = async (args) => {
    if (args[0] === "agents") return { code: 0, stdout: "[]", stderr: "" };
    if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [{ key: "acme/one", available: true }] }), stderr: "" };
    if (args[0] === "config" && args[1] === "get") return { code: 0, stdout: "{}", stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const reply = () => {
    const res = { status: 0, body: "" };
    return { res, io: { writeHead(status: number) { res.status = status; return this; }, end(chunk?: string) { res.body = chunk ?? ""; return this; } } };
  };

  it("a live poll writes nothing; the open tab's camp-seen ping shelves the beaten boss and, in view, records the visit", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "panel-camp-route-"));
    const campPath = path.join(dir, "panel-camp.json");
    const board = { boardId: "squad-alpha", byMember: {}, finished: [], list: cards.map((c) => ({ priority: "normal", stranded: false, ...c })) };
    const live = { at: 1, gateway: { ok: true, data: {}, ms: 1 }, cards: { ok: true, data: board, ms: 1 }, usage: { ok: false, reason: "x", ms: 1 }, knowledge: { ok: false, reason: "x", ms: 1 } } as unknown as LiveData;
    const routes: Array<{ path: string; handler: Function }> = [];
    const api = {
      registerHttpRoute: (route: { path: string; handler: Function }) => routes.push(route),
      on: () => undefined,
      session: { controls: { registerControlUiDescriptor: () => undefined } },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    } as unknown as OpenClawPluginApi;
    registerControlUiPanel(api, {
      registry: createStaticRegistry([{ id: "squad-alpha", path: "/srv/squads/squad-alpha/squad.json", manifest: manifest() }]),
      run: hostStub, ledger: openLedger(":memory:"), lastSquadPath: path.join(dir, "panel-last-squad.json"), campPath,
      workflowProposalsDir: path.join(dir, "workflow-proposals"), prewarm: false, getLive: async () => live, getCatalog: async () => ({}) as Catalog,
    });
    const panel = routes.find((r) => r.path === PANEL_PATH)!;
    const action = routes.find((r) => r.path === PANEL_ACTION_PATH)!;

    const polled = reply();
    await panel.handler({ url: PANEL_PATH + "?live=1&seen=1&squad=squad-alpha", method: "GET", headers: {} }, polled.io);
    expect(JSON.parse(polled.res.body).trophies).toEqual([{ id: "ship", title: "Ship the page", at: 500, agentId: "member-one" }]);
    await expect(fs.readFile(campPath, "utf8")).rejects.toThrow();

    const opened = reply();
    await panel.handler({ url: PANEL_PATH + "?snapshot=1&squad=squad-alpha", method: "GET", headers: {} }, opened.io);
    const nonce = JSON.parse(opened.res.body).nonce as string;
    const ping = async (args: Record<string, unknown>, withNonce = nonce) => {
      const out = reply();
      const body = JSON.stringify({ nonce: withNonce, squad: "squad-alpha", action: "camp-seen", args });
      await action.handler(
        { url: PANEL_ACTION_PATH, method: "POST", headers: {}, [Symbol.asyncIterator]: async function* () { yield Buffer.from(body); } },
        out.io,
      );
      return out.res;
    };

    expect((await ping({ inView: true }, "not-a-nonce")).status).toBe(401);
    await expect(fs.readFile(campPath, "utf8")).rejects.toThrow();

    expect((await ping({ inView: false })).status).toBe(200);
    const hidden = await createCampStore(campPath).read("squad-alpha");
    expect(hidden.seenAt).toBeUndefined();
    expect(hidden.trophies.map((t) => t.id)).toEqual(["ship"]);

    const before = Date.now();
    expect(JSON.parse((await ping({ inView: true })).body)).toEqual({ ok: true });
    const stored = await createCampStore(campPath).read("squad-alpha");
    expect(stored.seenAt).toBeGreaterThanOrEqual(before);
    expect(stored.trophies.map((t) => t.id)).toEqual(["ship"]);

    const page = reply();
    await panel.handler({ url: PANEL_PATH + "?squad=squad-alpha", method: "GET", headers: {} }, page.io);
    expect(page.res.status).toBe(200);
    expect(page.res.body).toContain('"seenAt":' + stored.seenAt);
  });
});

describe("the open tab's camp-seen ping", () => {
  it("posts at most once a minute and at once when the tab comes into view; the live poll carries no seen flag", () => {
    const sent: Array<{ path: string; body: Record<string, unknown> }> = [];
    const fetchStub = (target: string, init: { body: string }) => {
      sent.push({ path: target, body: JSON.parse(init.body) as Record<string, unknown> });
      return Promise.resolve({ ok: true });
    };
    const clock = { now: 1_000_000 };
    const doc = { hidden: true };
    const markCampSeen = new Function(
      "SNAPSHOT", "state", "fetch", "document", "Date",
      extractFunction(PANEL_APP_SOURCE, "markCampSeen") + "\nreturn markCampSeen;",
    )({ configured: true, nonce: "n1", squad: { id: "squad-alpha" } }, {}, fetchStub, doc, { now: () => clock.now }) as () => void;
    const ping = (inView: boolean) => ({
      path: "/plugins/clawsquads/panel/action",
      body: { nonce: "n1", squad: "squad-alpha", action: "camp-seen", args: { inView } },
    });

    markCampSeen();
    markCampSeen();
    expect(sent).toEqual([ping(false)]);
    doc.hidden = false;
    markCampSeen();
    markCampSeen();
    expect(sent).toEqual([ping(false), ping(true)]);
    clock.now += 61_000;
    markCampSeen();
    expect(sent).toEqual([ping(false), ping(true), ping(true)]);
    expect(PANEL_APP_SOURCE).not.toContain("seen=1");
  });
});
