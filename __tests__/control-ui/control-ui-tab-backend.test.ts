import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { runPanelAction, type PanelActionDeps } from "../../src/control-ui/panel/panel-actions.js";
import { classifyHostError, errorSummary } from "../../src/control-ui/data/error-summary.js";
import { buildLiveData } from "../../src/control-ui/data/live-data.js";
import { buildPanelSnapshot } from "../../src/control-ui/panel/panel-data.js";
import { PANEL_ACTION_PATH, PANEL_PATH } from "../../src/control-ui/register.js";
import { LIBRARY_CARD_TITLE } from "../../src/library/library-run.js";
import { createBoardAdapterRegistry } from "../../src/workboard/board-adapter.js";
import { createInternalBoardPort, internalBoardAdapter } from "../../src/workboard/adapters/index.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { deferred } from "../helpers/catalog-fixtures.js";
import { hostFixture } from "../helpers/host-fixture.js";
import { fakeRes, harness, req } from "../helpers/panel-route-harness.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "tab-backend-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

function manifest() {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "garden",
    name: "Garden Crew",
    sharedDir: path.join(dir, "shared"),
    privateRoot: path.join(dir, "private"),
    coordinator: { id: "lead", identity: { name: "Fern" } },
    specialists: [{ id: "builder" }],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return parsed.manifest;
}

describe("errorSummary", () => {
  it.each([
    ["gateway closed (1006 abnormal closure): ws://127.0.0.1:18789", "unreachable"],
    ["connect ECONNREFUSED 127.0.0.1:18789", "unreachable"],
    ["401 unauthorized", "unreachable"],
    ["plugin workboard is disabled", "disabled"],
    ["timed out after 10000ms", "timeout"],
    ["vault not found: /Users/x/vault", "unset"],
    ["ledger unavailable", "unset"],
    ["workboard list returned no JSON", "other"],
  ])("classifies %s as %s", (message, cause) => {
    expect(classifyHostError(message)).toBe(cause);
  });

  it("names what the user loses and leaks no path, port or command", () => {
    const sentence = errorSummary("workboard", "connect ECONNREFUSED 127.0.0.1:18789 at /usr/local/bin/openclaw workboard list");
    expect(sentence).toBe("The Workboard can't be reached right now, so cards are hidden.");
    expect(errorSummary("usage", "ledger unavailable")).toBe("Usage data isn't available from the host yet, so token numbers are missing.");
  });
});

describe("live read", () => {
  it("carries errorSummary beside every raw failure and keeps the raw reason", async () => {
    const run = async (): Promise<ClawCommandResult> => ({ code: 1, stdout: "", stderr: "gateway closed (1006): ws://127.0.0.1:18789" });
    const live = await buildLiveData(manifest(), {}, { run });
    if (live.cards.ok || live.gateway.ok || live.usage.ok) throw new Error("expected failures");
    expect(live.cards.reason).toContain("1006");
    expect(live.cards.errorSummary).toBe("The Workboard can't be reached right now, so cards are hidden.");
    expect(live.gateway.errorSummary).toBe("The member list can't be reached right now, so member status is unknown.");
    expect(live.usage.errorSummary).toBe("Usage data isn't available from the host yet, so token numbers are missing.");
  });

  it("reports the library status the CLI reports", async () => {
    const host = hostFixture({
      plugins: { slots: { memory: "knowledge" }, entries: { knowledge: { enabled: true, config: { stores: { "squad-garden": { label: "Garden library", agents: ["lead", "guest"] } } } } } },
    });
    const live = await buildLiveData(manifest(), {}, { run: host.run });
    expect(live.knowledge).toEqual({
      enabled: true,
      memorySlot: "knowledge",
      store: { key: "squad-garden", label: "Garden library", members: ["lead"] },
      missing: ["builder"],
      isolated: false,
    });
  });

  it("reports an unset library as disabled with no store", async () => {
    const live = await buildLiveData(manifest(), {}, { run: hostFixture().run });
    expect(live.knowledge).toEqual({ enabled: false, memorySlot: null, store: null, missing: ["lead", "builder"], isolated: false });
  });

  it("distinguishes individual Knowledge libraries from members assigned to a different store", async () => {
    const config = { stores: { "other-squad": { agents: ["guest"] } } };
    const host = { plugins: { slots: { memory: "knowledge" }, entries: { knowledge: { enabled: true, config } } } };
    const individual = await buildLiveData(manifest(), {}, { run: hostFixture(host).run });
    config.stores["other-squad"].agents.push("builder");
    const elsewhere = await buildLiveData(manifest(), {}, { run: hostFixture(host).run });

    expect(individual.knowledge).toMatchObject({ enabled: true, store: null, isolated: true });
    expect(elsewhere.knowledge).toMatchObject({ enabled: true, store: null, isolated: false });
  });

  it("reports { error, errorSummary } when the host config cannot be read", async () => {
    const live = await buildLiveData(manifest(), {}, { run: async () => ({ code: 1, stdout: "", stderr: "connect ECONNREFUSED 127.0.0.1:18789" }) });
    expect(live.knowledge).toEqual({
      error: expect.stringContaining("ECONNREFUSED"),
      errorSummary: "The library can't be reached right now, so its status is unknown.",
    });
  });
});

describe("snapshot", () => {
  it("gives every standing member a displayName: the identity name, else the id", async () => {
    const m = manifest();
    const snap = await buildPanelSnapshot({ manifest: m, manifestPath: path.join(dir, "squad.json"), archetypes: async () => [], squads: [], squadsDir: dir, presets: [] });
    if (!snap.configured) throw new Error("not configured");
    expect(snap.members.map((member) => [member.id, member.displayName])).toEqual([["lead", "Fern"], ["builder", "builder"]]);
  });
});

describe("library-setup action", () => {
  function actionDeps(host: ReturnType<typeof hostFixture>, overrides: Partial<PanelActionDeps> = {}): PanelActionDeps {
    const m = manifest();
    return {
      run: host.run,
      getManifest: () => m,
      manifestPath: path.join(dir, "squad.json"),
      mutateConfig: host.mutateConfig,
      ...overrides,
    } as PanelActionDeps;
  }

  function setupRoute(host: ReturnType<typeof hostFixture>, overrides: Parameters<typeof harness>[1] = {}) {
    const registry = createStaticRegistry([{ id: "garden", manifest: manifest(), path: path.join(dir, "squad.json") }], dir);
    const { routes } = harness(registry, { run: host.run, mutateConfig: host.mutateConfig, ...overrides });
    const reviews = new Map<string, unknown>();
    const openTab = async (): Promise<string> => {
      const page = fakeRes();
      await routes.find(r => r.path === PANEL_PATH)!.handler(req("GET", PANEL_PATH), page.io);
      const nonce = JSON.parse(page.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce;
      const preview = await submit(nonce, false);
      return preview.nonce;
    };
    const submit = async (nonce: string, confirm = true) => {
      const response = fakeRes();
      const review = confirm ? reviews.get(nonce) : undefined;
      const body = { nonce, squad: "garden", action: "library-setup", async: true, args: { mode: "team", switchMemory: true, confirm, review } };
      await routes.find(r => r.path === PANEL_ACTION_PATH)!.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify(body)), response.io);
      const reply = { status: response.res.statusCode, ...JSON.parse(response.res.body) };
      reviews.set(reply.nonce, reply.plan?.review ?? review);
      return reply;
    };
    return { openTab, submit };
  }

  it("does not replace a provider installed after the operator reviewed a different one", async () => {
    const host = hostFixture({ plugins: { slots: { memory: "first" } } }, { rootRequests: 1 });
    const { openTab, submit } = setupRoute(host);
    const nonce = await openTab();
    host.config.plugins = { slots: { memory: "second" } };
    const refused = await submit(nonce);
    expect(refused).toMatchObject({ status: 422, reviewRequired: true, errors: [expect.stringContaining("changed")] });
    expect(host.config).toEqual({ plugins: { slots: { memory: "second" } } });
    expect(host.cards).toHaveLength(0);
    await expect(fs.stat(path.join(dir, "shared", "LIBRARY.md"))).rejects.toMatchObject({ code: "ENOENT" });
    const fresh = await submit(refused.nonce, false);
    expect(fresh.plan.changes).toContainEqual(expect.objectContaining({ before: "second", after: "knowledge" }));
    expect(await submit(fresh.nonce)).toMatchObject({ status: 200, guide: "written" });
  });

  it("requires a new preview when a squad member changes in isolated mode", async () => {
    const host = hostFixture();
    const deps = actionDeps(host);
    const args = { mode: "own" };
    const preview = await runPanelAction(deps, "library-setup", args);
    if (!preview.ok) throw new Error(preview.errors.join());
    deps.getManifest()!.specialists[0]!.id = "replacement";
    const result = await runPanelAction(deps, "library-setup", { ...args, confirm: true, review: (preview.plan as { review: unknown }).review });
    expect(result).toMatchObject({ ok: false, reviewRequired: true });
    expect(host.config).toEqual({});
    expect(host.cards).toHaveLength(0);
  });

  it("delivers the reviewed guide through the same registered board as the panel", async () => {
    const host = hostFixture();
    const board = createInternalBoardPort({ stateDir: dir, run: host.run });
    const deps = actionDeps(host, {
      boardAdapters: createBoardAdapterRegistry([{ ...internalBoardAdapter, id: "custom", createPort: () => board }]),
    });
    deps.getManifest()!.board = { adapter: "custom" };
    const preview = await runPanelAction(deps, "library-setup", { mode: "team" });
    if (!preview.ok) throw new Error(preview.errors.join());
    const setup = await runPanelAction(deps, "library-setup", {
      mode: "team", confirm: true, review: (preview.plan as { review: unknown }).review,
    });
    expect(setup).toMatchObject({ ok: true, cards: { created: 2 } });
    expect(host.cards).toEqual([]);
    const cards = await board.listCards("garden");
    expect(cards.ok && cards.value.map(card => card.agentId)).toEqual(["lead", "builder"]);
  });

  it("refuses a confirmation that does not identify the reviewed plan", async () => {
    const host = hostFixture();
    const result = await runPanelAction(actionDeps(host), "library-setup", { mode: "team", confirm: true });
    expect(result).toMatchObject({ ok: false, reviewRequired: true });
    expect(host.config).toEqual({});
  });

  async function confirmSetup(host: ReturnType<typeof hostFixture>, mode: "team" | "own", ping = true) {
    const deps = actionDeps(host);
    const preview = await runPanelAction(deps, "library-setup", { mode, ping });
    if (!preview.ok) throw new Error(preview.errors.join());
    return runPanelAction(deps, "library-setup", { mode, ping, confirm: true, review: (preview.plan as { review: unknown }).review });
  }

  it("keeps the write in the request, discounts that request once and lets an aborted setup retry", async () => {
    const host = hostFixture({ plugins: { slots: { memory: "memory-core" } } }, { rootRequests: 1 });
    let attempts = 0;
    const { openTab, submit } = setupRoute(host, {
      mutateConfig: async params => {
        if (++attempts === 1) throw new DOMException("This operation was aborted", "AbortError");
        await host.mutateConfig(params);
      },
    });
    const nonce = await openTab();
    const failed = await submit(nonce);
    expect(failed).toMatchObject({ status: 500, ok: false, errors: [expect.stringContaining("cancelled")], nonce: expect.any(String) });
    expect(failed.nonce).not.toBe(nonce);
    expect(host.cards).toHaveLength(0);
    expect(await submit(failed.nonce)).toMatchObject({ status: 200, ok: true, guide: "written", cards: { created: 2 } });
    expect(host.calls.filter(args => args[2] === "status")).toHaveLength(2);
    expect(host.config).toMatchObject({ plugins: { slots: { memory: "knowledge" } } });
    expect(await fs.readFile(path.join(dir, "shared", "LIBRARY.md"), "utf8")).toContain("knowledge_lookup");
  });

  it("counts another tab's active preview when guarding a host-wide memory switch", async () => {
    const host = hostFixture({ plugins: { slots: { memory: "memory-core" } } }, { rootRequests: 2 });
    const entered = deferred<void>();
    const release = deferred<void>();
    let hold = false;
    const { openTab, submit } = setupRoute(host, {
      run: async args => {
        if (hold && args[2] === "plugins.slots.memory") {
          hold = false;
          entered.resolve();
          await release.promise;
        }
        return host.run(args);
      },
    });
    const first = await openTab();
    const second = await openTab();
    hold = true;
    const preview = submit(first, false);
    await entered.promise;
    try {
      expect(await submit(second)).toMatchObject({ status: 422, errors: [expect.stringContaining("rootRequests=1")] });
      expect(host.config).toEqual({ plugins: { slots: { memory: "memory-core" } } });
      expect(host.cards).toHaveLength(0);
    } finally {
      release.resolve();
      await preview;
    }
  });

  it("queues another confirmation while the first tab is creating guide cards", async () => {
    const host = hostFixture({}, { rootRequests: 1 });
    const creating = deferred<void>();
    const release = deferred<void>();
    const { openTab, submit } = setupRoute(host, {
      run: async args => {
        if (args[2] === "workboard.cards.create") {
          creating.resolve();
          await release.promise;
        }
        return host.run(args);
      },
    });
    const first = await openTab();
    const second = await openTab();
    const pending = submit(first);
    await creating.promise;
    const queued = submit(second);
    await new Promise<void>(resolve => setImmediate(resolve));
    const checks = host.calls.filter(args => args[2] === "status");
    release.resolve();
    const results = await Promise.all([pending, queued]);
    expect(checks).toHaveLength(1);
    expect(results[0]).toMatchObject({ status: 200, cards: { created: 2, reused: 0 } });
    expect(results[1]).toMatchObject({ status: 200, cards: { created: 0, reused: 2 } });
    expect(host.cards.map(c => c.agentId)).toEqual(["lead", "builder"]);
  });

  it("refuses a blocked shared directory before enabling Knowledge", async () => {
    const host = hostFixture({}, { rootRequests: 1 });
    const { openTab, submit } = setupRoute(host);
    const shared = path.join(dir, "shared");
    await fs.writeFile(shared, "blocks the shared directory");
    const failed = await submit(await openTab());
    expect(failed).toMatchObject({ status: 422, ok: false, errors: [expect.stringContaining("LIBRARY.md")] });
    expect(host.config).toEqual({});
    expect(host.cards).toHaveLength(0);
    expect(await fs.readFile(shared, "utf8")).toBe("blocks the shared directory");
  });

  it("can retry a failed guide write after Knowledge has been enabled", async () => {
    const host = hostFixture({}, { rootRequests: 1 });
    const shared = path.join(dir, "shared");
    const { openTab, submit } = setupRoute(host, {
      mutateConfig: async params => {
        await host.mutateConfig(params);
        await fs.writeFile(shared, "blocks the shared directory");
      },
    });
    const failed = await submit(await openTab());
    expect(failed).toMatchObject({ status: 500, ok: false, errors: [expect.any(String)], nonce: expect.any(String) });
    expect(host.config).toMatchObject({ plugins: { slots: { memory: "knowledge" } } });
    expect(host.cards).toHaveLength(0);
    await fs.rename(shared, path.join(dir, "blocker"));
    expect(await submit(failed.nonce)).toMatchObject({ status: 200, changes: [], guide: "written", cards: { created: 2 } });
  });

  it("names a failed member card and reuses the successful card on retry", async () => {
    const host = hostFixture({}, { rootRequests: 1 });
    let offline = true;
    const { openTab, submit } = setupRoute(host, {
      run: async args => {
        if (offline && args[2] === "workboard.cards.create" && JSON.parse(args[4]!).agentId === "builder") {
          return { code: 1, stdout: "", stderr: "board offline" };
        }
        return host.run(args);
      },
    });
    const failed = await submit(await openTab());
    expect(failed).toMatchObject({ status: 422, ok: false, errors: [expect.stringMatching(/builder.*board offline/)] });
    offline = false;
    expect(await submit(failed.nonce)).toMatchObject({ status: 200, guide: "kept", cards: { created: 1, reused: 1 } });
    expect(host.cards.map(c => c.agentId)).toEqual(["lead", "builder"]);
  });

  it("without confirm returns the plan and writes nothing", async () => {
    const host = hostFixture();
    const result = await runPanelAction(actionDeps(host), "library-setup", { mode: "team", confirm: false });
    expect(result).toMatchObject({ ok: true, plan: { refusals: [], changes: expect.arrayContaining([{ path: "plugins.entries.knowledge.enabled", before: undefined, after: true }]) } });
    expect(host.config).toEqual({});
    expect(host.cards).toEqual([]);
    await expect(fs.stat(path.join(dir, "shared", "LIBRARY.md"))).rejects.toThrow();
  });

  it("plan lists a refusal as a plain string", async () => {
    const host = hostFixture({ plugins: { slots: { memory: "other-memory" } } });
    const result = await runPanelAction(actionDeps(host), "library-setup", { mode: "team", confirm: false });
    expect(result).toMatchObject({ ok: true, plan: { refusals: [expect.stringContaining("other-memory")] } });
    expect(host.config).toEqual({ plugins: { slots: { memory: "other-memory" } } });
  });

  it("with confirm changes the config, writes the guide and creates a card per member", async () => {
    const host = hostFixture();
    const result = await confirmSetup(host, "team");
    expect(result).toMatchObject({ ok: true, guide: "written", cards: { created: 2, reused: 0 }, refusals: [] });
    expect(host.config).toMatchObject({ plugins: { slots: { memory: "knowledge" }, entries: { knowledge: { enabled: true, config: { stores: { "squad-garden": { agents: ["lead", "builder"] } } } } } } });
    expect(await fs.readFile(path.join(dir, "shared", "LIBRARY.md"), "utf8")).toContain("knowledge_grep");
    expect(host.cards.map((c) => c.title)).toEqual([LIBRARY_CARD_TITLE, LIBRARY_CARD_TITLE]);

    const again = await confirmSetup(host, "team");
    expect(again).toMatchObject({ ok: true, guide: "kept", cards: { created: 0, reused: 2 } });
  });

  it("ping: false creates no cards", async () => {
    const host = hostFixture();
    const result = await confirmSetup(host, "own", false);
    expect(result).toMatchObject({ ok: true, cards: { created: 0, reused: 0 } });
    expect(host.cards).toEqual([]);
  });

  it("is refused while the gateway has work in flight and changes nothing", async () => {
    const host = hostFixture({}, { rootRequests: 0, runs: 2 });
    const result = await confirmSetup(host, "team");
    expect(result).toEqual({ ok: false, errors: [expect.stringContaining("gateway has work in flight (runs=2)")] });
    expect(host.config).toEqual({});
    expect(host.cards).toEqual([]);
  });

  it("rejects a mode that is not team or own", async () => {
    const result = await runPanelAction(actionDeps(hostFixture()), "library-setup", { mode: "both", confirm: true });
    expect(result).toEqual({ ok: false, errors: ["mode must be team or own"] });
  });
});
