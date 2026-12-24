import { describe, expect, it } from "vitest";
import {
  buildDashboardDesignPrompt,
  defaultCoordinatorSessionKey,
  seedSquadDashboard,
  SQUAD_DASHBOARD_TAB_ID,
  SQUAD_OVERVIEW_PLUGIN_KIND,
  SQUAD_OVERVIEW_WIDGET_NAME,
  SQUAD_WORKFLOWS_PLUGIN_KIND,
  SQUAD_WORKFLOWS_WIDGET_NAME,
} from "../../src/squad/lifecycle/dashboard-seed.js";
import { resolveSkin } from "../../src/manifest/skins.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";

function sampleManifest(overrides: Partial<SquadManifest> = {}): SquadManifest {
  return {
    schemaVersion: 1,
    id: "studio",
    name: "Creative Studio",
    sharedDir: "/tmp/studio/shared",
    privateRoot: "/tmp/studio/private",
    sharedMount: "/squad",
    coordinator: { id: "director", role: "director" },
    specialists: [{ id: "writer", role: "writer", domain: "copy" }],
    ephemerals: [],
    workflows: [
      {
        id: "launch-reel",
        name: "Launch reel",
        steps: [{ id: "script", title: "Write script", runner: "writer" }],
      },
    ],
    sandbox: { enabled: true },
    ui: { skin: "campfire" },
    ...overrides,
  };
}

const ok = (payload: unknown): ClawCommandResult => ({
  code: 0,
  stdout: JSON.stringify(payload),
  stderr: "",
});

function parseParams(args: string[]): Record<string, unknown> {
  const idx = args.indexOf("--params");
  if (idx < 0 || !args[idx + 1]) throw new Error(`missing --params in ${args.join(" ")}`);
  return JSON.parse(args[idx + 1]!) as Record<string, unknown>;
}

describe("dashboard-seed", () => {
  it("computes the default coordinator session key", () => {
    expect(defaultCoordinatorSessionKey(sampleManifest())).toBe("agent:director:main");
  });

  it("creates the squad tab and places trusted plugin widgets on a fresh session board", async () => {
    const calls: string[][] = [];
    const res = await seedSquadDashboard({
      manifest: sampleManifest(),
      run: async (args) => {
        calls.push(args);
        if (args[2] === "board.get") return ok({ tabs: [], widgets: [] });
        return ok({ revision: 2 });
      },
    });

    expect(res).toEqual({
      ok: true,
      skipped: false,
      createdTab: true,
      placedWidgets: [SQUAD_OVERVIEW_WIDGET_NAME, SQUAD_WORKFLOWS_WIDGET_NAME],
      sessionKey: "agent:director:main",
      tabId: SQUAD_DASHBOARD_TAB_ID,
    });
    expect(calls.map((c) => c[2])).toEqual([
      "board.get",
      "board.update",
      "board.widget.put",
      "board.widget.put",
    ]);

    const createParams = parseParams(calls[1]!);
    expect(createParams).toEqual({
      sessionKey: "agent:director:main",
      agentId: "director",
      ops: [{ kind: "tab_create", tabId: "squad", title: "Creative Studio" }],
    });

    const overviewParams = parseParams(calls[2]!);
    expect(overviewParams.content).toEqual({
      kind: "plugin",
      pluginKind: SQUAD_OVERVIEW_PLUGIN_KIND,
      props: { squadId: "studio" },
    });
    expect(overviewParams.placement).toEqual({ tabId: "squad", size: "md" });

    const workflowsParams = parseParams(calls[3]!);
    expect(workflowsParams.content).toEqual({
      kind: "plugin",
      pluginKind: SQUAD_WORKFLOWS_PLUGIN_KIND,
      props: { squadId: "studio" },
    });
    expect(workflowsParams.placement).toEqual({
      tabId: "squad",
      size: "lg",
      after: SQUAD_OVERVIEW_WIDGET_NAME,
    });
  });

  it("repairs a partial seed without replacing the existing widget", async () => {
    const calls: string[][] = [];
    const res = await seedSquadDashboard({
      manifest: sampleManifest(),
      run: async (args) => {
        calls.push(args);
        if (args[2] !== "board.get") return ok({ revision: 2 });
        return ok({
          tabs: [{ tabId: "squad", title: "Creative Studio" }],
          widgets: [
            {
              name: "squad-overview",
              tabId: "squad",
              contentKind: "plugin",
              pluginKind: SQUAD_OVERVIEW_PLUGIN_KIND,
              props: { squadId: "studio" },
            },
          ],
        });
      },
    });

    expect(res).toEqual({
      ok: true,
      skipped: false,
      createdTab: false,
      placedWidgets: [SQUAD_WORKFLOWS_WIDGET_NAME],
      sessionKey: "agent:director:main",
      tabId: "squad",
    });
    expect(calls.map((args) => args[2])).toEqual(["board.get", "board.widget.put"]);
    expect(parseParams(calls[1]!).placement).toMatchObject({ after: SQUAD_OVERVIEW_WIDGET_NAME });
  });

  it("leaves a complete seed untouched", async () => {
    const calls: string[][] = [];
    const res = await seedSquadDashboard({
      manifest: sampleManifest(),
      run: async (args) => {
        calls.push(args);
        return ok({
          tabs: [{ tabId: "squad" }],
          widgets: [
            { name: SQUAD_OVERVIEW_WIDGET_NAME, pluginKind: SQUAD_OVERVIEW_PLUGIN_KIND },
            { name: SQUAD_WORKFLOWS_WIDGET_NAME, pluginKind: SQUAD_WORKFLOWS_PLUGIN_KIND },
          ].map((widget) => ({
            ...widget, tabId: "squad", contentKind: "plugin", props: { squadId: "studio" },
          })),
        });
      },
    });
    expect(res).toMatchObject({ ok: true, skipped: true, placedWidgets: [] });
    expect(calls.map((args) => args[2])).toEqual(["board.get"]);
  });

  it("refuses to overwrite a same-named widget targeting a different squad", async () => {
    const calls: string[][] = [];
    const res = await seedSquadDashboard({
      manifest: sampleManifest(),
      force: true,
      run: async (args) => {
        calls.push(args);
        return ok({
          tabs: [{ tabId: "squad" }],
          widgets: [{
            name: SQUAD_WORKFLOWS_WIDGET_NAME,
            tabId: "squad",
            contentKind: "plugin",
            pluginKind: SQUAD_WORKFLOWS_PLUGIN_KIND,
            props: { squadId: "different" },
          }],
        });
      },
    });
    expect(res).toMatchObject({ ok: false, errors: [expect.stringContaining(SQUAD_WORKFLOWS_WIDGET_NAME)] });
    expect(calls.map((args) => args[2])).toEqual(["board.get"]);
  });

  it("fails without writing when the dashboard snapshot cannot be read", async () => {
    const calls: string[][] = [];
    const res = await seedSquadDashboard({
      manifest: sampleManifest(),
      run: async (args) => {
        calls.push(args);
        return ok({ unexpected: true });
      },
    });
    expect(res).toMatchObject({ ok: false });
    expect(calls.map((args) => args[2])).toEqual(["board.get"]);
  });

  it("creates the coordinator's main session when the board has no session yet", async () => {
    const calls: string[][] = [];
    const res = await seedSquadDashboard({
      manifest: sampleManifest(),
      run: async (args) => {
        calls.push(args);
        if (args[2] === "board.get") return ok({ revision: 0, tabs: [], widgets: [] });
        if (calls.length === 2) {
          return {
            code: 1,
            stdout: JSON.stringify({ ok: false, error: { message: "board session not found: agent:director:main" } }),
            stderr: "",
          };
        }
        return ok({});
      },
    });
    expect(res).toMatchObject({ ok: true, createdTab: true });
    expect(calls.map((args) => args[2])).toEqual([
      "board.get", "board.update", "sessions.create", "board.update", "board.widget.put", "board.widget.put",
    ]);
    expect(parseParams(calls[2]!)).toEqual({ key: "agent:director:main", agentId: "director" });
  });

  it("re-places both widgets when force is true and uses custom sessionKey agent id", async () => {
    const calls: string[][] = [];
    const res = await seedSquadDashboard({
      manifest: sampleManifest(),
      sessionKey: "agent:writer:review",
      force: true,
      run: async (args) => {
        calls.push(args);
        if (args[2] === "board.get") {
          return ok({
            tabs: [{ tabId: "squad", title: "Creative Studio" }],
            widgets: [
              {
                name: "squad-overview",
                tabId: "squad",
              contentKind: "plugin",
              pluginKind: SQUAD_OVERVIEW_PLUGIN_KIND,
              props: { squadId: "studio" },
              },
            ],
          });
        }
        return ok({ revision: 5 });
      },
    });

    expect(res).toEqual({
      ok: true,
      skipped: false,
      createdTab: false,
      placedWidgets: [SQUAD_OVERVIEW_WIDGET_NAME, SQUAD_WORKFLOWS_WIDGET_NAME],
      sessionKey: "agent:writer:review",
      tabId: "squad",
    });
    expect(calls.map((c) => c[2])).toEqual(["board.get", "board.widget.put", "board.widget.put"]);
    expect(parseParams(calls[0]!)).toEqual({ sessionKey: "agent:writer:review", agentId: "writer" });
  });

  it("degrades gracefully with unavailable: true when gateway board.get fails", async () => {
    const res = await seedSquadDashboard({
      manifest: sampleManifest(),
      run: async () => ({ code: 1, stdout: "", stderr: "gateway unreachable" }),
    });

    expect(res).toMatchObject({
      ok: false,
      skipped: false,
      unavailable: true,
      sessionKey: "agent:director:main",
      tabId: "squad",
    });
    if (!res.ok) expect(res.errors[0]).toContain("gateway unreachable");
  });

  it("rejects an invalid tabId before invoking gateway", async () => {
    let called = false;
    const res = await seedSquadDashboard({
      manifest: sampleManifest(),
      tabId: "Bad Tab!",
      run: async () => {
        called = true;
        return ok({});
      },
    });
    expect(called).toBe(false);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.unavailable).toBe(false);
  });

  it("buildDashboardDesignPrompt references dashboard.seed alongside theme tokens and widgets", () => {
    const skin = resolveSkin([], "openclaw");
    const prompt = buildDashboardDesignPrompt(sampleManifest(), skin, "Add a render timeline");
    expect(prompt).toContain("Add a render timeline");
    expect(prompt).toContain("clawsquads.dashboard.seed");
    expect(prompt).toContain("clawsquads.squad.for-session");
    expect(prompt).toContain(skin.tokens.bg);
  });
});
