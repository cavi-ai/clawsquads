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
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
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
      plugins: { slots: { memory: "knowledge" }, entries: { knowledge: { enabled: true, config: { stores: { "squad-garden": { label: "Garden library", agents: ["lead"] } } } } } },
    });
    const live = await buildLiveData(manifest(), {}, { run: host.run });
    expect(live.knowledge).toEqual({
      enabled: true,
      memorySlot: "knowledge",
      store: { key: "squad-garden", label: "Garden library", members: ["lead"] },
      missing: ["builder"],
    });
  });

  it("reports an unset library as disabled with no store", async () => {
    const live = await buildLiveData(manifest(), {}, { run: hostFixture().run });
    expect(live.knowledge).toEqual({ enabled: false, memorySlot: null, store: null, missing: ["lead", "builder"] });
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

  it("keeps the write in the request, discounts that request once and lets an aborted setup retry", async () => {
    const host = hostFixture({ plugins: { slots: { memory: "memory-core" } } }, { rootRequests: 1 });
    const registry = createStaticRegistry([{ id: "garden", manifest: manifest(), path: path.join(dir, "squad.json") }], dir);
    let attempts = 0;
    const { routes } = harness(registry, {
      run: host.run,
      mutateConfig: async params => {
        if (++attempts === 1) throw new DOMException("This operation was aborted", "AbortError");
        await host.mutateConfig(params);
      },
    });
    const page = fakeRes();
    await routes.find(r => r.path === PANEL_PATH)!.handler(req("GET", PANEL_PATH), page.io);
    const { nonce } = JSON.parse(page.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!);
    const submit = async (nonce: string) => {
      const response = fakeRes();
      const body = { nonce, squad: "garden", action: "library-setup", async: true, args: { mode: "team", switchMemory: true, confirm: true } };
      await routes.find(r => r.path === PANEL_ACTION_PATH)!.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify(body)), response.io);
      return { status: response.res.statusCode, ...JSON.parse(response.res.body) };
    };
    const failed = await submit(nonce);
    expect(failed).toMatchObject({ status: 500, ok: false, errors: [expect.stringContaining("cancelled")], nonce: expect.any(String) });
    expect(failed.nonce).not.toBe(nonce);
    expect(host.cards).toHaveLength(0);
    expect(await submit(failed.nonce)).toMatchObject({ status: 200, ok: true, guide: "written", cards: { created: 2 } });
    expect(host.calls.filter(args => args[2] === "status")).toHaveLength(2);
    expect(host.config).toMatchObject({ plugins: { slots: { memory: "knowledge" } } });
    expect(await fs.readFile(path.join(dir, "shared", "LIBRARY.md"), "utf8")).toContain("knowledge_lookup");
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
    const result = await runPanelAction(actionDeps(host), "library-setup", { mode: "team", confirm: true });
    expect(result).toMatchObject({ ok: true, guide: "written", cards: { created: 2, reused: 0 }, refusals: [] });
    expect(host.config).toMatchObject({ plugins: { slots: { memory: "knowledge" }, entries: { knowledge: { enabled: true, config: { stores: { "squad-garden": { agents: ["lead", "builder"] } } } } } } });
    expect(await fs.readFile(path.join(dir, "shared", "LIBRARY.md"), "utf8")).toContain("knowledge_grep");
    expect(host.cards.map((c) => c.title)).toEqual([LIBRARY_CARD_TITLE, LIBRARY_CARD_TITLE]);

    const again = await runPanelAction(actionDeps(host), "library-setup", { mode: "team", confirm: true });
    expect(again).toMatchObject({ ok: true, guide: "kept", cards: { created: 0, reused: 2 } });
  });

  it("ping: false creates no cards", async () => {
    const host = hostFixture();
    const result = await runPanelAction(actionDeps(host), "library-setup", { mode: "own", ping: false, confirm: true });
    expect(result).toMatchObject({ ok: true, cards: { created: 0, reused: 0 } });
    expect(host.cards).toEqual([]);
  });

  it("is refused while the gateway has work in flight and changes nothing", async () => {
    const host = hostFixture({}, { rootRequests: 0, runs: 2 });
    const result = await runPanelAction(actionDeps(host), "library-setup", { mode: "team", confirm: true });
    expect(result).toEqual({ ok: false, errors: [expect.stringContaining("gateway has work in flight (runs=2)")] });
    expect(host.config).toEqual({});
    expect(host.cards).toEqual([]);
  });

  it("rejects a mode that is not team or own", async () => {
    const result = await runPanelAction(actionDeps(hostFixture()), "library-setup", { mode: "both", confirm: true });
    expect(result).toEqual({ ok: false, errors: ["mode must be team or own"] });
  });
});
