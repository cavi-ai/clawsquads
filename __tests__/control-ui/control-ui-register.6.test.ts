import { mkdtempSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { PANEL_ACTION_PATH, PANEL_MANIFEST_PATH, PANEL_PATH, registerControlUiPanel } from "../../src/control-ui/register.js";
import { setMemberIdentity } from "../../src/runners/identity-set.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { buildLiveData, type LiveData } from "../../src/control-ui/data/live-data.js";
import type { Catalog } from "../../src/control-ui/data/catalog.js";
import { openLedger } from "../../src/ledger/store.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { ALPHA_PATH, one, two, doctorHostStub, harness, fakeRes, fakeReq, req } from "../helpers/panel-route-harness.js";

describe("?card=<id>: the member's answer", () => {
  const historyRun = (status: string, history: { code: number; stdout: string }, calls: string[][]): ClawCommandRunner => async (args) => {
    calls.push(args);
    if (args[0] === "workboard" && args[1] === "list") return { code: 0, stdout: JSON.stringify({ cards: [{ id: "c1", title: "t", status, sessionKey: "agent:m:c1", metadata: {}, events: [] }] }), stderr: "" };
    if (args[0] === "gateway" && args[2] === "chat.history") return { ...history, stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const historyCalls = (calls: string[][]) => calls.filter((c) => c[2] === "chat.history");
  const read = async (run: ClawCommandRunner) => {
    const { routes } = harness(one(), { run, getLive: (m) => buildLiveData(m, {}, { run }) });
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(PANEL_PATH + "?card=c1"), io);
    return { status: res.statusCode, body: JSON.parse(res.body) };
  };
  const messages = (list: unknown[]) => ({ code: 0, stdout: JSON.stringify({ messages: list }) });

  it("carries the text of the last assistant message and asks chat.history for the card's session", async () => {
    const calls: string[][] = [];
    const { body } = await read(historyRun("review", messages([
      { role: "user", content: "go" },
      { role: "assistant", content: [{ type: "text", text: "first" }] },
      { role: "assistant", content: [{ type: "text", text: "Done." }, { type: "toolCall", name: "x" }, { type: "text", text: "All good." }] },
      { role: "toolResult", content: "ok" },
    ]), calls));
    expect(body.card.answer).toBe("Done.\n\nAll good.");
    expect(historyCalls(calls)).toEqual([["gateway", "call", "chat.history", "--params", JSON.stringify({ sessionKey: "agent:m:c1", limit: 30 }), "--json"]]);
  });

  it("skips assistant messages that only call tools", async () => {
    const { body } = await read(historyRun("done", messages([
      { role: "assistant", content: [{ type: "text", text: "The answer." }] },
      { role: "assistant", content: [{ type: "toolCall", name: "x" }] },
    ]), []));
    expect(body.card.answer).toBe("The answer.");
  });

  it("accepts string content and cuts a long answer at 4000 characters", async () => {
    expect((await read(historyRun("blocked", messages([{ role: "assistant", content: "  plain words " }]), []))).body.card.answer).toBe("plain words");
    const long = (await read(historyRun("review", messages([{ role: "assistant", content: "x".repeat(4100) }]), []))).body.card.answer as string;
    expect(long).toBe("x".repeat(4000) + "…");
  });

  it("still returns the card, without an answer, when the history call fails or is unreadable", async () => {
    for (const history of [{ code: 1, stdout: "" }, { code: 0, stdout: "not json" }, messages([{ role: "user", content: "hi" }])]) {
      const { status, body } = await read(historyRun("review", history, []));
      expect(status).toBe(200);
      expect(body.card.id).toBe("c1");
      expect("answer" in body.card).toBe(false);
    }
  });

  it("makes no history call for a card that has not run", async () => {
    const calls: string[][] = [];
    const { body } = await read(historyRun("todo", messages([{ role: "assistant", content: "x" }]), calls));
    expect(historyCalls(calls)).toEqual([]);
    expect("answer" in body.card).toBe(false);
  });
});

describe("registerControlUiPanel: prewarm", () => {
  const liveFor = (id: string) => ({ at: 1, gateway: { ok: true, data: {}, ms: 1 }, cards: { ok: false, reason: id, ms: 1 }, usage: { ok: false, reason: "x", ms: 1 } }) as LiveData;
  const catalogStub = {} as Catalog;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const gatewayStart = (hooks: Array<{ name: string; fn: () => unknown }>) => hooks.filter((h) => h.name === "gateway_start");

  it("registration starts no build; the gateway_start hook returns before the builds resolve, live first then catalog", async () => {
    let releaseLive!: () => void;
    const liveGate = new Promise<void>((resolve) => { releaseLive = resolve; });
    const order: string[] = [];
    const { hooks } = harness(two(), {
      prewarm: true,
      getLive: async (m) => { order.push(`live:${m.id}`); await liveGate; return liveFor(m.id); },
      getCatalog: async (m) => { order.push(`catalog:${m?.id ?? ""}`); return catalogStub; },
    });
    await settle();
    expect(order).toEqual([]);
    const [hook] = gatewayStart(hooks);
    expect(hook).toBeDefined();
    expect(hook!.fn()).toBeUndefined();
    await settle();
    expect(order).toEqual(["live:squad-alpha"]);
    releaseLive();
    await settle();
    expect(order).toEqual(["live:squad-alpha", "catalog:squad-alpha"]);
  });

  it("prewarms the squad last picked in the switcher", async () => {
    const lastSquadPath = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "panel-last-squad-")), "panel-last-squad.json");
    await fs.writeFile(lastSquadPath, JSON.stringify({ squad: "squad-beta" }), "utf8");
    const liveCalls: string[] = [];
    const { hooks } = harness(two(), { prewarm: true, lastSquadPath, getLive: async (m) => { liveCalls.push(m.id); return liveFor(m.id); }, getCatalog: async () => catalogStub });
    gatewayStart(hooks)[0]!.fn();
    await settle();
    expect(liveCalls).toEqual(["squad-beta"]);
  });

  it("runs no builds when no squad is configured", async () => {
    const run = vi.fn(doctorHostStub);
    const getLive = vi.fn(async () => liveFor("x"));
    const getCatalog = vi.fn(async () => catalogStub);
    const { hooks } = harness(createStaticRegistry([]), { prewarm: true, run, getLive, getCatalog });
    gatewayStart(hooks)[0]!.fn();
    await settle();
    expect(run).not.toHaveBeenCalled();
    expect(getLive).not.toHaveBeenCalled();
    expect(getCatalog).not.toHaveBeenCalled();
  });

  it("registers no hook when prewarm is off", () => {
    const { hooks } = harness(two());
    expect(gatewayStart(hooks)).toHaveLength(0);
  });

  it("logs the squad and both build times when the prewarm finishes, and a skip line when no squad is configured", async () => {
    const mkApi = (info: (m: string) => void) => {
      const hooks: Array<{ name: string; fn: () => unknown }> = [];
      const api = {
        registerHttpRoute: () => {},
        on: (name: string, fn: () => unknown) => hooks.push({ name, fn }),
        session: { controls: { registerControlUiDescriptor: () => {} } },
        logger: { info, warn() {}, error() {}, debug() {} },
      } as unknown as OpenClawPluginApi;
      return { api, hooks };
    };
    const lastSquadPath = path.join(mkdtempSync(path.join(os.tmpdir(), "panel-last-squad-")), "panel-last-squad.json");
    const lines: string[] = [];
    const a = mkApi((m) => lines.push(m));
    registerControlUiPanel(a.api, { registry: two(), run: doctorHostStub, ledger: openLedger(":memory:"), lastSquadPath, getLive: async (m) => liveFor(m.id), getCatalog: async () => catalogStub });
    gatewayStart(a.hooks)[0]!.fn();
    await settle();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^clawsquads: panel prewarm squad-alpha: live \d+ms, catalog \d+ms$/);
    const none: string[] = [];
    const b = mkApi((m) => none.push(m));
    registerControlUiPanel(b.api, { registry: createStaticRegistry([]), run: doctorHostStub, ledger: openLedger(":memory:"), lastSquadPath, getLive: async (m) => liveFor(m.id), getCatalog: async () => catalogStub });
    gatewayStart(b.hooks)[0]!.fn();
    await settle();
    expect(none).toEqual(["clawsquads: panel prewarm skipped (no squad configured)"]);
  });

  it("a failing prewarm is swallowed and logged once", async () => {
    const hooks: Array<{ name: string; fn: () => unknown }> = [];
    const warn = vi.fn();
    const api = {
      registerHttpRoute: () => {},
      on: (name: string, fn: () => unknown) => hooks.push({ name, fn }),
      session: { controls: { registerControlUiDescriptor: () => {} } },
      logger: { info() {}, warn, error() {}, debug() {} },
    } as unknown as OpenClawPluginApi;
    const lastSquadPath = path.join(mkdtempSync(path.join(os.tmpdir(), "panel-last-squad-")), "panel-last-squad.json");
    registerControlUiPanel(api, {
      registry: two(), run: doctorHostStub, ledger: openLedger(":memory:"), lastSquadPath,
      getLive: async () => { throw new Error("gateway down"); },
      getCatalog: async () => { throw new Error("catalog down"); },
    });
    gatewayStart(hooks)[0]!.fn();
    await settle();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain("gateway down");
  });
});

describe("registerControlUiPanel: a save from a page that is out of date", () => {
  const roots: string[] = [];
  afterEach(async () => {
    while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
  });

  type Page = { nonce: string; manifest: SquadManifest; manifestDigest?: string };

  async function squadOnDisk(deps: Parameters<typeof harness>[1] = {}, workflows?: SquadManifest["workflows"]) {
    const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-stale-save-")));
    roots.push(home);
    const squadsDir = path.join(home, "squads");
    const file = path.join(squadsDir, "squad-alpha", "squad.json");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: path.join(home, "shared"),
      privateRoot: path.join(home, "private"),
      coordinator: { id: "member-one", role: "planner" },
      specialists: [{ id: "member-two", domain: "delivery" }],
      ephemerals: [{ id: "scout", purpose: "read-only survey" }],
      workflows,
    }, null, 2));
    const { routes } = harness(createSquadRegistry({ squadsDir }), deps);
    const read = routes.find((r) => r.path === PANEL_PATH)!;
    const save = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;
    const open = async (): Promise<Page> => {
      const response = fakeRes();
      await read.handler(fakeReq(`${PANEL_PATH}?snapshot=1&squad=squad-alpha`), response.io);
      return JSON.parse(response.res.body) as Page;
    };
    const post = async (page: Page, manifest: unknown, base: { digest?: string; repairWorkflowPaths?: string; pathRepairSource?: unknown } = { digest: page.manifestDigest }) => {
      const response = fakeRes();
      await save.handler(
        req("POST", PANEL_MANIFEST_PATH, JSON.stringify({
          nonce: page.nonce, squad: "squad-alpha", baseDigest: base.digest, manifest, repairWorkflowPaths: base.repairWorkflowPaths,
          pathRepairSource: base.pathRepairSource,
        })),
        response.io,
      );
      return {
        status: response.res.statusCode,
        body: JSON.parse(response.res.body) as { ok: boolean; code?: string; errors?: string[]; nonce: string; snapshot?: Page },
      };
    };
    const onDisk = async () => JSON.parse(await fs.readFile(file, "utf8")) as SquadManifest;
    return { open, post, onDisk, routes };
  }

  it("answers a save with the name the host gives a member, as the page it was made from showed it", async () => {
    const { open, post } = await squadOnDisk({ hostIdentity: (id) => (id === "member-two" ? { name: "Bea" } : undefined) });
    const nameOf = (page: Page) => (page as Page & { members: { id: string; displayName: string }[] }).members.find((member) => member.id === "member-two")?.displayName;
    const page = await open();
    expect(nameOf(page)).toBe("Bea");
    const saved = await post(page, { ...page.manifest, ephemerals: [{ id: "scout", purpose: "deep survey" }] });
    expect(saved.status).toBe(200);
    expect(nameOf(saved.body.snapshot!)).toBe("Bea");
  });

  it("repairs a submitted workflow only after the original folder and static files are accounted for", async () => {
    const { open, post, onDisk } = await squadOnDisk();
    const page = await open();
    const scratch = path.join(page.manifest.sharedDir, ".tmp", "report");
    const durable = path.join(page.manifest.sharedDir, "workflows", "report");
    const draft = {
      ...page.manifest,
      workflows: [{
        id: "report", name: "Draft title", dir: scratch,
        steps: [{ id: "write", title: "Prepare report", runner: "member-one", inputs: [".tmp/seed.csv"], outputs: ["tmp/report.md"] }],
      }],
    };
    await fs.mkdir(path.join(scratch, "briefs"), { recursive: true });
    await fs.writeFile(path.join(scratch, "briefs", "guide.md"), "Instructions");
    const original = await onDisk();
    const options = { digest: page.manifestDigest, repairWorkflowPaths: "report" };
    const hasFiles = await post(page, draft, options);
    expect(hasFiles).toMatchObject({ status: 422, body: { errors: [expect.stringContaining(scratch)] } });
    expect(await onDisk()).toEqual(original);
    expect(await fs.readFile(path.join(scratch, "briefs", "guide.md"), "utf8")).toBe("Instructions");

    await fs.mkdir(durable, { recursive: true });
    await fs.rename(path.join(scratch, "briefs"), path.join(durable, "briefs"));
    const missingInput = await post({ ...page, nonce: hasFiles.body.nonce }, draft, options);
    expect(missingInput).toMatchObject({ status: 422, body: { errors: [expect.stringContaining("inputs/seed.csv")] } });
    expect(await onDisk()).toEqual(original);

    await fs.mkdir(path.join(durable, "inputs"));
    await fs.writeFile(path.join(durable, "inputs", "seed.csv"), "seed");
    const saved = await post({ ...page, nonce: missingInput.body.nonce }, draft, options);
    expect(saved.status, saved.body.errors?.join("\n")).toBe(200);
    const [workflow] = (await onDisk()).workflows!;
    expect(workflow).toMatchObject({ name: "Draft title", steps: [{ inputs: ["inputs/seed.csv"], outputs: ["runs/report.md"] }] });
    expect(workflow!.dir).toBeUndefined();
    expect(await fs.readFile(path.join(durable, "briefs", "guide.md"), "utf8")).toBe("Instructions");
  });

  it.each(["saved workflow", "new draft"])("requires rewritten static inputs when approving a path repair for a %s", async (mode) => {
    const workflow = {
      id: "report",
      steps: [
        { id: "collect", title: "Collect figures", runner: "member-one", inputs: [".tmp/source.csv"], outputs: ["tmp/figures.csv"] },
        { id: "write", title: "Write report", runner: "member-two", needs: ["collect"], inputs: ["tmp/figures.csv"] },
      ],
    };
    const run: ClawCommandRunner = (args) => args[0] === "workboard" && args[1] === "list"
      ? Promise.resolve({ code: 0, stdout: '{"cards":[]}', stderr: "" })
      : doctorHostStub(args);
    const newDraft = mode === "new draft";
    const { open, post, onDisk } = await squadOnDisk({ run }, newDraft ? undefined : [workflow]);
    const page = await open();
    const repaired = {
      ...page.manifest,
      workflows: [{ ...workflow, steps: [
        { ...workflow.steps[0]!, inputs: ["inputs/source.csv"], outputs: ["runs/figures.csv"] },
        { ...workflow.steps[1]!, inputs: ["runs/figures.csv"] },
      ] }],
    };
    const options = { digest: page.manifestDigest, pathRepairSource: newDraft ? workflow : undefined };
    const refused = await post(page, repaired, options);
    expect(refused.status).toBe(422);
    expect(refused.body.errors).toEqual([expect.stringContaining("inputs/source.csv")]);
    expect((await onDisk()).workflows).toEqual(newDraft ? undefined : [workflow]);

    const inputs = path.join(page.manifest.sharedDir, "workflows", "report", "inputs");
    await fs.mkdir(inputs, { recursive: true });
    await fs.writeFile(path.join(inputs, "source.csv"), "source");
    const saved = await post({ ...page, nonce: refused.body.nonce }, repaired, options);
    expect(saved.status, saved.body.errors?.join("\n")).toBe(200);
    expect((await onDisk()).workflows).toEqual(repaired.workflows);
  });

  it("refuses the older page's save, answers with the squad as it is, and saves a change made from that", async () => {
    const { open, post, onDisk } = await squadOnDisk();
    const older = await open();
    const newer = await open();
    expect(typeof newer.manifestDigest).toBe("string");

    const first = await post(newer, { ...newer.manifest, ephemerals: [{ id: "scout", purpose: "deep survey" }] });
    expect(first.status).toBe(200);
    expect(first.body.snapshot!.manifestDigest).not.toBe(newer.manifestDigest);

    const probe = { id: "probe", purpose: "probe the edges" };
    const stale = await post(older, { ...older.manifest, ephemerals: [...older.manifest.ephemerals, probe] });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ ok: false, code: "conflict" });
    expect(stale.body.errors![0]).toContain("changed");
    expect(stale.body.snapshot!.manifest.ephemerals.map((e) => e.purpose)).toEqual(["deep survey"]);
    expect((await onDisk()).ephemerals.map((e) => e.purpose)).toEqual(["deep survey"]);

    const fresh = { ...stale.body.snapshot!, nonce: stale.body.nonce };
    const again = await post(fresh, { ...fresh.manifest, ephemerals: [...fresh.manifest.ephemerals, probe] });
    expect(again.status).toBe(200);
    expect((await onDisk()).ephemerals.map((e) => e.purpose)).toEqual(["deep survey", "probe the edges"]);
  });

  it("lists the changes, shows what one changed, undoes the last one, and refuses an undo from an older page", async () => {
    const { open, post, onDisk, routes } = await squadOnDisk();
    const read = routes.find((r) => r.path === PANEL_PATH)!;
    const act = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
    const get = async (query: string) => {
      const response = fakeRes();
      await read.handler(fakeReq(`${PANEL_PATH}?history=1&squad=squad-alpha${query}`), response.io);
      return JSON.parse(response.res.body) as { ok: boolean; current?: { rev: number; actor: string }; revisions?: { rev: number }[]; diff?: string[] };
    };
    const undo = async (page: Page, baseDigest: string | undefined) => {
      const response = fakeRes();
      await act.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce: page.nonce, squad: "squad-alpha", action: "manifest-undo", args: { baseDigest } })), response.io);
      return { status: response.res.statusCode, body: JSON.parse(response.res.body) as { ok: boolean; code?: string; nonce: string; snapshot?: Page } };
    };

    const older = await open();
    const page = await open();
    const saved = await post(page, { ...page.manifest, ephemerals: [{ id: "scout", purpose: "deep survey" }] });
    expect(saved.status).toBe(200);

    const list = await get("");
    expect(list.current).toMatchObject({ actor: "tab" });
    expect(list.revisions).toHaveLength(1);
    const diff = await get(`&rev=${list.current!.rev}`);
    expect(diff.diff!.some((line) => line.startsWith("+") && line.includes("deep survey"))).toBe(true);
    expect(diff.diff!.some((line) => line.startsWith("-") && line.includes("read-only survey"))).toBe(true);

    const refused = await undo(older, older.manifestDigest);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ ok: false, code: "conflict" });
    expect(refused.body.snapshot!.manifest.ephemerals.map((e) => e.purpose)).toEqual(["deep survey"]);
    expect((await onDisk()).ephemerals.map((e) => e.purpose)).toEqual(["deep survey"]);

    const fresh = { ...saved.body.snapshot!, nonce: refused.body.nonce };
    const undone = await undo(fresh, fresh.manifestDigest);
    expect(undone.status).toBe(200);
    expect(undone.body.snapshot!.manifest.ephemerals.map((e) => e.purpose)).toEqual(["read-only survey"]);
    expect((await onDisk()).ephemerals.map((e) => e.purpose)).toEqual(["read-only survey"]);
    expect((await get("")).revisions).toHaveLength(2);
  });

  it("raises the squad's version and restores a kept change, and refuses a raise from an older page", async () => {
    const { open, post, onDisk, routes } = await squadOnDisk();
    const read = routes.find((r) => r.path === PANEL_PATH)!;
    const act = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
    const kept = async () => {
      const response = fakeRes();
      await read.handler(fakeReq(`${PANEL_PATH}?history=1&squad=squad-alpha`), response.io);
      return (JSON.parse(response.res.body) as { revisions: { rev: number }[] }).revisions;
    };
    const change = async (page: Page, action: string, args: Record<string, unknown>) => {
      const response = fakeRes();
      await act.handler(
        req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce: page.nonce, squad: "squad-alpha", action, args: { ...args, baseDigest: page.manifestDigest } })),
        response.io,
      );
      return { status: response.res.statusCode, body: JSON.parse(response.res.body) as { ok: boolean; code?: string; to?: string; nonce: string; snapshot?: Page } };
    };

    const older = await open();
    const page = await open();
    const saved = await post(page, { ...page.manifest, ephemerals: [{ id: "scout", purpose: "deep survey" }] });
    expect(saved.status).toBe(200);

    const refused = await change(older, "manifest-bump", { part: "minor" });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ ok: false, code: "conflict" });
    expect(refused.body.snapshot!.manifest.version).toBe("0.1.0");
    expect((await onDisk()).version).toBe("0.1.0");

    const raised = await change({ ...saved.body.snapshot!, nonce: refused.body.nonce }, "manifest-bump", { part: "minor" });
    expect(raised.status).toBe(200);
    expect(raised.body).toMatchObject({ ok: true, to: "0.2.0" });
    expect(raised.body.snapshot!.manifest.version).toBe("0.2.0");
    expect((await onDisk()).version).toBe("0.2.0");

    const first = (await kept()).at(-1)!.rev;
    const restored = await change({ ...raised.body.snapshot!, nonce: raised.body.nonce }, "manifest-restore", { rev: first });
    expect(restored.status).toBe(200);
    expect(restored.body.snapshot!.manifest.ephemerals.map((e) => e.purpose)).toEqual(["read-only survey"]);
    expect((await onDisk()).ephemerals.map((e) => e.purpose)).toEqual(["read-only survey"]);
  });

  it("refuses a manifest save that does not name the manifest it was made from", async () => {
    const { open, post, onDisk } = await squadOnDisk();
    const page = await open();
    const blind = await post(page, { ...page.manifest, ephemerals: [] }, {});
    expect(blind.status).toBe(409);
    expect((await onDisk()).ephemerals).toHaveLength(1);
  });
});

describe("registerControlUiPanel: identity saves from two tabs", () => {
  it("keeps both identities when two tabs save different members of one squad", async () => {
    const registry = one();
    const { routes } = harness(registry, {
      identitySet: (input, deps) =>
        setMemberIdentity(input, {
          ...deps,
          writeManifest: async (_path, next) => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            registry.get(next.id)!.manifest = next;
          },
        }),
    });
    const read = routes.find((r) => r.path === PANEL_PATH)!;
    const action = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
    const open = async () => {
      const response = fakeRes();
      await read.handler(fakeReq(`${PANEL_PATH}?snapshot=1&squad=squad-alpha`), response.io);
      return JSON.parse(response.res.body).nonce as string;
    };
    const save = async (nonce: string, member: string, emoji: string) => {
      const response = fakeRes();
      await action.handler(
        req("POST", PANEL_ACTION_PATH, JSON.stringify({ squad: "squad-alpha", nonce, action: "set-identity", args: { member, emoji } })),
        response.io,
      );
      return response.res.statusCode;
    };
    const [first, second] = [await open(), await open()];
    expect(await Promise.all([save(first, "member-one", "🧭"), save(second, "member-two", "🛠")])).toEqual([200, 200]);
    const saved = registry.get("squad-alpha")!.manifest!;
    expect(saved.coordinator.identity?.emoji).toBe("🧭");
    expect(saved.specialists[0]?.identity?.emoji).toBe("🛠");
  });
});

describe("registerControlUiPanel: removing an allowed endpoint", () => {
  it("saves the manifest without the endpoint and answers with a snapshot that no longer lists it", async () => {
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/squads/alpha/shared",
      privateRoot: "/srv/squads/alpha/private",
      coordinator: { id: "member-one", role: "planner" },
      specialists: [
        {
          id: "member-two",
          domain: "delivery",
          openshellPolicy: { allowEndpoints: [{ host: "example.com", binaries: ["/usr/bin/curl"], port: 443, protocol: "rest", access: "read-only" }] },
        },
      ],
      sandbox: { enabled: true, backend: "openshell" },
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const registry = createStaticRegistry([{ id: "squad-alpha", path: ALPHA_PATH, manifest: parsed.manifest }]);
    const { routes } = harness(registry, {
      writeManifest: async (_path, next) => {
        registry.get(next.id)!.manifest = next;
      },
    });
    const read = routes.find((r) => r.path === PANEL_PATH)!;
    const action = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
    const opened = fakeRes();
    await read.handler(fakeReq(`${PANEL_PATH}?snapshot=1&squad=squad-alpha`), opened.io);
    const nonce = JSON.parse(opened.res.body).nonce as string;

    const response = fakeRes();
    await action.handler(
      req("POST", PANEL_ACTION_PATH, JSON.stringify({
        squad: "squad-alpha", nonce, action: "openshell-revoke", args: { member: "member-two", host: "example.com", port: 443 },
      })),
      response.io,
    );
    expect(response.res.statusCode).toBe(200);
    const body = JSON.parse(response.res.body);
    expect(body).toMatchObject({ ok: true, member: "member-two", host: "example.com", port: 443 });
    expect(body.snapshot.manifest.specialists[0].openshellPolicy).toBeUndefined();
    expect(registry.get("squad-alpha")!.manifest!.specialists[0]!.openshellPolicy).toBeUndefined();
    expect(registry.invalidations).toBeGreaterThan(0);
  });
});
