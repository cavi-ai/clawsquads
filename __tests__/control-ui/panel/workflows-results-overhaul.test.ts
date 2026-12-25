import { describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";

import { createActionPostHandler } from "../../../src/control-ui/register/action-handler.js";
import { createNonceStore } from "../../../src/control-ui/data/stores/nonce-store.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { SEMANTIC_TOKEN_DEFAULTS } from "../../../src/manifest/skins.js";
import type { PanelRouteContext } from "../../../src/control-ui/register/types.js";
import { extractFunction, extractFunctions } from "../../helpers/runtime-source.js";

const esc = (v: unknown) =>
  String(v == null ? "" : v).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

function hexLuminance(hex: string): number {
  const n = hex.replace("#", "");
  const r = parseInt(n.slice(0, 2), 16) / 255;
  const g = parseInt(n.slice(2, 4), 16) / 255;
  const b = parseInt(n.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a: string, b: string): number {
  const l1 = hexLuminance(a);
  const l2 = hexLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function fakeReq(method: string, body: unknown): IncomingMessage {
  const stream = Readable.from([Buffer.from(JSON.stringify(body), "utf8")]) as IncomingMessage;
  stream.method = method;
  stream.headers = { "content-type": "text/plain" };
  return stream;
}

function fakeRes() {
  let status = 0;
  let body = "";
  const res = {
    writeHead(s: number) {
      status = s;
      return res;
    },
    end(chunk?: string | Buffer) {
      body = chunk ? String(chunk) : "";
    },
  } as unknown as ServerResponse;
  return { res, getStatus: () => status, getJson: () => JSON.parse(body) as Record<string, unknown> };
}

describe("semantic color tokens", () => {
  it("declares decoupled --accent and --metric-* / --link tokens with >= 4.5:1 contrast", () => {
    for (const token of ["--accent:", "--metric-good:", "--metric-warn:", "--metric-bad:", "--metric-neutral:", "--link:"]) {
      expect(PANEL_STYLE).toContain(token);
    }
    expect(PANEL_STYLE).toContain(".roi-strip .roi-val.roi-good { color: var(--metric-good); }");
    expect(PANEL_STYLE).toContain(".roi-strip .roi-val.roi-neutral { color: var(--metric-neutral); }");
    expect(PANEL_STYLE).toContain(".wf-inspect summary, .wf-patterns summary, .wf-steps summary");
    expect(PANEL_STYLE).toMatch(/\.wf-gate-card \.btn:disabled[^}]*background: var\(--tile\)/);
    expect(PANEL_STYLE).toMatch(/#view-results \.tbar i\.gold \{ background: var\(--viz-s1, var\(--accent\)\); \}/);

    // Verify WCAG AA contrast on OpenClaw Native dark (#191c24) and light (#ffffff) card surfaces.
    expect(contrastRatio(SEMANTIC_TOKEN_DEFAULTS.dark.metricGood, "#191c24")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(SEMANTIC_TOKEN_DEFAULTS.dark.metricWarn, "#191c24")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(SEMANTIC_TOKEN_DEFAULTS.dark.metricBad, "#191c24")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(SEMANTIC_TOKEN_DEFAULTS.light.metricGood, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(SEMANTIC_TOKEN_DEFAULTS.light.metricWarn, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(SEMANTIC_TOKEN_DEFAULTS.light.metricBad, "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it("maps semantic tokens in applySkin for dark, light, and campfire themes without breaking --gold", () => {
    const runApply = (skin: unknown, hostTheme?: unknown) => {
      const props: Record<string, string> = {};
      const classes = new Map<string, boolean>();
      const fakeDoc = {
        documentElement: {
          style: {
            setProperty: (k: string, v: string) => { props[k] = v; },
            removeProperty: (k: string) => { delete props[k]; },
          },
          classList: {
            toggle: (name: string, force?: boolean) => { classes.set(name, force ?? !classes.get(name)); },
          },
        },
      };
      const fn = new Function(
        "document",
        "state",
        extractFunction(PANEL_APP_SOURCE, "resolveSkinShape") + "\n" + extractFunction(PANEL_APP_SOURCE, "applySkin") + "\nreturn applySkin;",
      )(fakeDoc, { hostTheme }) as (s: unknown) => void;
      fn(skin);
      return { props, classes };
    };

    const dark = runApply(
      { id: "openclaw", tokens: { bg: "#0e1015", gold: "#ff5c5c" } },
      { mode: "dark", tokens: { accent: "#ff5c5c", surface: "#0e1015" } },
    );
    expect(dark.props["--gold"]).toBe("#ff5c5c");
    expect(dark.props["--accent"]).toBe("#ff5c5c");
    expect(dark.props["--metric-good"]).toBe("#22c55e");
    expect(dark.props["--metric-warn"]).toBe("#f59e0b");
    expect(dark.props["--metric-bad"]).toBe("#f87171");
    expect(dark.props["--metric-neutral"]).toBe("var(--ink)");

    const light = runApply(
      { id: "openclaw", tokens: { bg: "#ffffff", gold: "#bd4531" } },
      { mode: "light", tokens: { accent: "#bd4531", surface: "#faf9f7" } },
    );
    expect(light.classes.get("host-light")).toBe(true);
    expect(light.props["--metric-good"]).toBe("#15803d");
    expect(light.props["--metric-warn"]).toBe("#b45309");
    expect(light.props["--metric-bad"]).toBe("#b91c1c");

    const camp = runApply({ id: "campfire", tokens: { bg: "#120e24", gold: "#ffc857" } });
    expect(camp.classes.get("openclaw-native")).toBe(false);
    expect(camp.props["--metric-good"]).toBeUndefined();
    expect(camp.props["--accent"]).toBeUndefined();
  });
});

describe("read-only workflow-engine-compare and nonce recovery", () => {
  const manifest = {
    id: "media-crew",
    sharedRoot: "/shared",
    privateRoot: "/private",
    sandbox: { enabled: false },
    coordinator: { id: "pac", source: "managed" as const },
    specialists: [{ id: "machine", source: "managed" as const }],
    ephemerals: [],
    workflows: [
      {
        id: "short-form",
        name: "Short-form production",
        steps: [
          { id: "brief", title: "Brief locked", runner: "pac" },
          { id: "cut", title: "Assemble cut", runner: "machine", needs: ["brief"] },
        ],
      },
    ],
  };

  function makeHandler() {
    const nonces = createNonceStore();
    const snapshotFor = vi.fn(async () => ({ configured: true }));
    const ctx = {
      deps: { runtimeProfile: "gateway", hostConfig: {} },
      registry: { get: (id: string) => (id === "media-crew" ? { id, path: "/m.json", manifest } : undefined) },
      scope: () => "scope-1",
      nonces,
      snapshotFor,
    } as unknown as PanelRouteContext;
    return { handler: createActionPostHandler(ctx), nonces, snapshotFor };
  }

  it("handles workflow-engine-compare via nonces.peek() without consuming the write nonce or rebuilding the snapshot", async () => {
    const { handler, nonces, snapshotFor } = makeHandler();
    const nonce = nonces.mint("scope-1");
    expect(nonces.size("scope-1")).toBe(1);

    const ok = fakeRes();
    await handler(
      fakeReq("POST", { nonce, squad: "media-crew", action: "workflow-engine-compare", args: { workflowId: "short-form" } }),
      ok.res,
    );
    expect(ok.getStatus()).toBe(200);
    const json = ok.getJson();
    expect(json.ok).toBe(true);
    expect(Array.isArray(json.engines)).toBe(true);
    expect(nonces.peek("scope-1", nonce)).toBe(true);
    expect(nonces.size("scope-1")).toBe(1);
    expect(snapshotFor).not.toHaveBeenCalled();

    // Missing workflowId returns 422 and still preserves the nonce.
    const bad = fakeRes();
    await handler(fakeReq("POST", { nonce, squad: "media-crew", action: "workflow-engine-compare", args: {} }), bad.res);
    expect(bad.getStatus()).toBe(422);
    expect(nonces.peek("scope-1", nonce)).toBe(true);

    // Invalid nonce returns 401 code: "nonce".
    const denied = fakeRes();
    await handler(
      fakeReq("POST", { nonce: "bad", squad: "media-crew", action: "workflow-engine-compare", args: { workflowId: "short-form" } }),
      denied.res,
    );
    expect(denied.getStatus()).toBe(401);
    expect(denied.getJson()).toEqual({ ok: false, code: "nonce", errors: ["session expired, reload the tab"] });
  });

  it("post() transparently refreshes nonce once on 401 code: 'nonce' and retries once", async () => {
    const SNAPSHOT: Record<string, unknown> = { configured: true, squad: { id: "media-crew" }, nonce: "old-nonce", readToken: "rt-1" };
    const state: Record<string, unknown> = { sessionExpired: false, errors: null, errorsAt: "" };
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: string, init?: { body?: string }) => {
      calls.push(url);
      if (url.includes("?snapshot=1")) {
        return { ok: true, status: 200, json: async () => ({ nonce: "fresh-nonce", readToken: "rt-2" }) };
      }
      const parsed = JSON.parse(String(init?.body || "{}")) as { nonce?: string };
      if (parsed.nonce === "old-nonce") {
        return { ok: false, status: 401, json: async () => ({ ok: false, code: "nonce", errors: ["session expired, reload the tab"] }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, engines: [{ id: "workboard" }] }) };
    });
    const postFn = new Function(
      "SNAPSHOT", "state", "fetch", "location", "squadQuery", "setErrors", "clearErrors", "refusalLines", "applySkin", "render", "toast",
      ["refreshSessionNonce", "reloadPanelSession", "post"].map((n) => "async " + extractFunction(PANEL_APP_SOURCE, n)).join("\n") + "\nreturn post;",
    )(
      SNAPSHOT,
      state,
      fetchMock,
      { pathname: "/plugins/clawsquads/panel", reload: vi.fn() },
      () => "&squad=media-crew",
      (errs: string[], at: string) => { state.errors = errs; state.errorsAt = at; },
      () => { state.errors = null; state.errorsAt = ""; },
      (p: { errors?: string[] }) => p.errors ?? [],
      () => {},
      () => {},
      vi.fn(),
    ) as (path: string, body: Record<string, unknown>, at: string) => Promise<Record<string, unknown> | null>;

    const res = await postFn("/plugins/clawsquads/panel/action", { nonce: "old-nonce", action: "workflow-engine-compare", args: { workflowId: "short-form" } }, "wf-compare:short-form");
    expect(res?.ok).toBe(true);
    expect(SNAPSHOT.nonce).toBe("fresh-nonce");
    expect(SNAPSHOT.readToken).toBe("rt-2");
    expect(state.sessionExpired).toBe(false);
    expect(calls).toHaveLength(3);
  });

  it("post() stops after one retry and shows a Reload session toast when nonce remains expired", async () => {
    const SNAPSHOT: Record<string, unknown> = { configured: true, squad: { id: "media-crew" }, nonce: "old", readToken: "rt-1" };
    const state: Record<string, unknown> = { sessionExpired: false, errors: null, errorsAt: "" };
    const toast = vi.fn();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("?snapshot=1")) return { ok: false, status: 401, json: async () => ({ ok: false }) };
      return { ok: false, status: 401, json: async () => ({ ok: false, code: "nonce", errors: ["session expired, reload the tab"] }) };
    });
    const postFn = new Function(
      "SNAPSHOT", "state", "fetch", "location", "squadQuery", "setErrors", "clearErrors", "refusalLines", "applySkin", "render", "toast",
      ["refreshSessionNonce", "reloadPanelSession", "post"].map((n) => "async " + extractFunction(PANEL_APP_SOURCE, n)).join("\n") + "\nreturn post;",
    )(
      SNAPSHOT, state, fetchMock, { pathname: "/panel", reload: vi.fn() }, () => "",
      (errs: string[], at: string) => { state.errors = errs; state.errorsAt = at; },
      () => {}, (p: { errors?: string[] }) => p.errors ?? [], () => {}, () => {}, toast,
    ) as (path: string, body: Record<string, unknown>, at: string) => Promise<Record<string, unknown> | null>;

    const res = await postFn("/plugins/clawsquads/panel/action", { nonce: "old", action: "workflow-engine-compare" }, "wf-compare:sf");
    expect(res?.ok).toBe(false);
    expect(state.sessionExpired).toBe(true);
    expect(state.errorsAt).toBe("wf-compare:sf");
    expect(toast).toHaveBeenCalledWith(expect.stringContaining("Session expired"), "err", expect.objectContaining({ label: "Reload session" }));
  });

  it("jobOutcome does not overwrite SNAPSHOT.nonce when a newer nonce has already replaced expectedNonce", () => {
    const SNAPSHOT = { nonce: "newer-nonce", readToken: "newer-read-token" };
    const jobOutcome = new Function(
      "SNAPSHOT", "applySkin", "clearErrors", "setErrors", "render",
      extractFunction(PANEL_APP_SOURCE, "jobOutcome") + "\nreturn jobOutcome;",
    )(SNAPSHOT, () => {}, () => {}, () => {}, () => {}) as (job: Record<string, unknown>, at: string, keep: boolean, expected?: string) => Record<string, unknown>;

    jobOutcome({ state: "done", result: { nonce: "older-job-nonce" } }, "work", false, "stale-expected");
    expect(SNAPSHOT.nonce).toBe("newer-nonce");

    const delayed = { state: "done", result: { nonce: "delayed", snapshot: { nonce: "delayed", readToken: "old-token", marker: true } } };
    jobOutcome(delayed, "work", false, "stale-expected");
    jobOutcome(delayed, "work", false);
    expect(SNAPSHOT).toMatchObject({ nonce: "newer-nonce", readToken: "newer-read-token", marker: true });

    jobOutcome({ state: "done", result: { nonce: "next-nonce" } }, "work", false, "newer-nonce");
    expect(SNAPSHOT.nonce).toBe("next-nonce");
  });

  it("runWorkflowEngineCompareAction routes errors to wf-compare:<id> and renders Retry + Reload session", async () => {
    const state: Record<string, unknown> = {};
    const post = vi.fn(async () => ({ ok: false, code: "nonce", errors: ["session expired, reload the tab"] }));
    const api = new Function(
      "state", "SNAPSHOT", "post", "render", "esc",
      extractFunctions(PANEL_APP_SOURCE, ["workflowEngineCompareEntry", "renderWorkflowEngineCompareResult"]) +
        "\nasync " + extractFunction(PANEL_APP_SOURCE, "runWorkflowEngineCompareAction") +
        "\nreturn { run: runWorkflowEngineCompareAction, render: renderWorkflowEngineCompareResult };",
    )(state, { nonce: "n1" }, post, () => {}, esc) as {
      run: (id: string) => Promise<void>;
      render: (id: string) => string;
    };

    await api.run("short-form");
    expect(post).toHaveBeenCalledWith(
      "/plugins/clawsquads/panel/action",
      { nonce: "n1", action: "workflow-engine-compare", args: { workflowId: "short-form" } },
      "wf-compare:short-form",
    );
    const html = api.render("short-form");
    expect(html).toContain('data-engine-compare-error="short-form"');
    expect(html).toContain('data-wf-engine-compare="short-form">Retry</button>');
    expect(html).toContain('data-reload-session="1">Reload session</button>');
  });
});

describe("workflows DAG, avatars, approval gate, disclosures, and picker", () => {
  it("re-invokes loadAvatars(svg) inside ResizeObserver after rewriting svg.innerHTML", () => {
    const body = extractFunction(PANEL_APP_SOURCE, "renderWorkflowsInto");
    expect(body).toMatch(/svg\.innerHTML = workflowGraphSvg\([\s\S]*?\);\s*if \(typeof loadAvatars === "function"\) loadAvatars\(svg\);/);
  });

  it("renders XHTML namespace on foreignObject avatars, role lane bars, glyphs, and status-coded edges", () => {
    const workflow = {
      id: "sf",
      steps: [
        { id: "brief", title: "Brief locked", runner: "pac" },
        { id: "cut", title: "Assemble cut", runner: "machine", needs: ["brief"] },
        { id: "approve", title: "Final approval", runner: "pac", needs: ["cut"], approval: { prompt: "Ship it?" } },
      ],
    };
    const svg = new Function(
      "esc", "findMember", "faceMarkup", "displayNameOf", "maxRowChars", "fitRow", "WORKFLOW_RUNNER_FONT",
      extractFunction(PANEL_APP_SOURCE, "workflowGraphSvg") + "\nreturn workflowGraphSvg;",
    )(
      esc,
      (id: string) => ({ id, tier: id === "pac" ? "coordinator" : "specialist", hasAvatar: id === "machine" }),
      (m: { id: string; hasAvatar?: boolean }) => (m.hasAvatar ? `<img data-avatar="${m.id}" alt="">` : "😀"),
      (id: string) => id,
      () => 20,
      (s: string) => s,
      12,
    ) as (layout: unknown, statuses: Record<string, string>, wf: unknown, cardIds: Record<string, string>) => string;

    const layout = {
      nodes: [
        { id: "brief", x: 10, y: 10, w: 180, h: 64, titleLines: ["Brief locked"], runner: "pac", runnerLabel: "pac" },
        { id: "cut", x: 220, y: 10, w: 180, h: 64, titleLines: ["Assemble cut"], runner: "machine", runnerLabel: "machine" },
        { id: "approve", x: 430, y: 10, w: 180, h: 64, titleLines: ["Final approval"], runner: "pac", runnerLabel: "pac" },
      ],
      edges: [
        { from: "brief", to: "cut", d: "M190 42 L220 42" },
        { from: "cut", to: "approve", d: "M400 42 L430 42" },
      ],
    };
    const out = svg(layout, { brief: "done", cut: "running" }, workflow, {});
    expect(out).toContain('xmlns="http://www.w3.org/1999/xhtml"');
    expect(out).toContain('class="wf-accent wf-lane-coord"');
    expect(out).toContain('class="wf-accent wf-lane-spec"');
    expect(out).toContain('class="wf-accent wf-lane-gate"');
    expect(out).toContain('class="edge lit" marker-end="url(#wf-arrow-lit)"');
    expect(out).toContain('class="edge edge-gate" marker-end="url(#wf-arrow-gate)"');
    expect(out).toContain(">✓</text>");
    expect(out).toContain(">●</text>");
    expect(out).toContain(">🔒</text>");
  });

  it("renders approval gate cards with lock icon and readable prerequisite step titles", () => {
    const workflow = {
      id: "sf",
      steps: [
        { id: "brief", title: "Brief locked", runner: "pac" },
        { id: "release-packet", title: "Release packet", runner: "machine", needs: ["brief"] },
        { id: "gate", title: "Final approval", runner: "pac", needs: ["brief", "release-packet"], approval: { prompt: "Publish video?" } },
      ],
    };
    const html = new Function(
      "esc", "displayNameOf", "ago", "SNAPSHOT", "state",
      extractFunctions(PANEL_APP_SOURCE, ["computeWaves", "workboardDependencyErrors", "renderWorkflowApprovalGates"]) +
        "\nreturn renderWorkflowApprovalGates;",
    )(
      esc,
      (id: string) => id,
      () => "now",
      { squad: { id: "media" }, ephemerals: [], workflowRevisions: { sf: "r1" } },
      { live: { cards: { ok: true, data: { workflowRuns: { sf: 1 }, workflowApprovals: {}, pendingApprovals: [] } } } },
    )(workflow, { busy: false }, { brief: "done" }) as string;

    expect(html).toContain('class="wf-gate-lock"');
    expect(html).toContain("✓ Brief locked · done");
    expect(html).toContain("○ Release packet · not started");
    expect(html).not.toContain("release-packet: not started");
    expect(html).toContain("wf-gate-btn");
    expect(html).toContain("disabled");
  });

  it("renders disclosure format/count badges and workflow picker metadata pills", () => {
    const pickHtml = new Function(
      "esc", "SNAPSHOT", "workflowCardStatusMap",
      extractFunction(PANEL_APP_SOURCE, "renderWorkflowPick") + "\nreturn renderWorkflowPick;",
    )(
      esc,
      { manifest: { projects: [] } },
      () => ({ brief: "done", cut: "running" }),
    )([
      {
        id: "sf-1",
        name: "Change CAVI Producer with a test check",
        steps: [
          { id: "brief", title: "Brief", runner: "pac" },
          { id: "cut", title: "Cut", runner: "machine" },
          { id: "gate", title: "Approve", runner: "pac", approval: { prompt: "Ok?" } },
        ],
      },
    ], 0) as string;

    expect(pickHtml).toContain('class="wf-picker-bar"');
    expect(pickHtml).toContain("3 steps");
    expect(pickHtml).toContain("1 gate");
    expect(pickHtml).toContain("● 1 running");
    expect(pickHtml).toContain("test flow");

    const inspectHtml = new Function(
      "esc", "SNAPSHOT",
      extractFunction(PANEL_APP_SOURCE, "renderWorkflowInspect") + "\nreturn renderWorkflowInspect;",
    )(esc, { workflowPipelines: { sf: { mermaid: "flowchart LR", lobster: "name: sf" } } })("sf") as string;
    expect(inspectHtml).toContain("Lobster YAML &amp; Mermaid graph");
    expect(inspectHtml).toContain('<span class="wf-sum-badge">YAML · Mermaid</span>');
  });
});

describe("Results KPI semantic tones, dual-scope hero, and embedded SVG charts", () => {
  it("renders neutral count for profiles and green badges for tool/turn token savings", () => {
    const start = PANEL_APP_SOURCE.indexOf("function renderRoiStrip()");
    const end = PANEL_APP_SOURCE.indexOf("function renderResults()", start);
    const renderRoi = new Function(
      "state", "SNAPSHOT",
      extractFunction(PANEL_APP_SOURCE, "esc") + "\n" + extractFunction(PANEL_APP_SOURCE, "fmtTokens") + "\n" +
        PANEL_APP_SOURCE.slice(start, end) + "\nreturn renderRoiStrip();",
    );
    const tools = Array.from({ length: 10 }, (_, i) => `t${i}`);
    const html = renderRoi(
      { live: null },
      {
        manifest: { ephemerals: [{ id: "a", tools: { allow: tools } }, { id: "b", tools: { allow: tools.slice(0, 7) } }] },
        members: [],
        ephemerals: [],
        fanoutEstimate: { fanoutAgents: 3, turnsPerAgent: 6, withoutClawSquadsTokens: 65000, withClawSquadsTokens: 55250, reductionPct: 15 },
      },
    ) as string;

    expect(html).toContain('class="roi-val roi-neutral">2</b>');
    expect(html).toContain('class="roi-val roi-good">-15%</b>');
    expect(html).toContain('class="roi-badge good">15% fewer estimated turn tokens</span>');
  });

  it("separates All Sessions (30d) from Board Card Runs (30d) when card runs are 0 and sessions are active", () => {
    const SNAP = {
      manifest: { coordinator: { id: "pac" }, specialists: [{ id: "machine" }] },
      members: [
        { id: "pac", displayName: "Pac", tier: "coordinator" },
        { id: "machine", displayName: "Machine", tier: "specialist" },
      ],
      ephemerals: [],
    };
    const usageData = {
      pac: { tokens30d: 5_800_000, cost30d: null },
      machine: { tokens30d: 1_450_000, cost30d: null },
    };
    const names = [
      "esc", "faceMarkup", "manifestSpecialist", "workspaceBasename", "memberCard", "memberStatus", "cardRoleLine",
      "capitalize", "roleLineOf", "firstClassIds", "ageWords", "ago", "fmtTokens", "findMember", "displayNameOf",
      "durationWords", "ledgerMemberSummary", "resultsTotals", "guardEvents", "resultsSessionSummary",
      "extractRecordsVizFigure", "resultsSessionTokensChart", "resultsRoutingFallbackChart", "resultsChartsMarkup",
      "resultsHeroMarkup", "memberLive", "renderResultsTable",
    ];
    const api = new Function(
      "state", "SNAPSHOT", "recordsFor",
      extractFunctions(PANEL_APP_SOURCE, names) +
        "\nreturn { hero: function () { return resultsHeroMarkup(resultsTotals()); }, table: renderResultsTable, charts: resultsChartsMarkup };",
    )(
      { view: "#results", live: { gateway: { ok: false }, ledger: { ok: true, data: { summary: { members: [], routing: { localTokens: 300, cloudTokens: 100, unknownTokens: 0 } } } }, usage: { ok: true, data: usageData }, cards: { ok: true, data: { list: [], byMember: {} } } } },
      SNAP,
      () => null,
    ) as { hero: () => string; table: () => string; charts: () => string };

    const hero = api.hero();
    expect(hero).toContain("All Sessions (30d)");
    expect(hero).toContain("7.3M tokens");
    expect(hero).toContain("Board Card Runs (30d)");
    expect(hero).toContain("0 card runs");
    expect(hero).not.toContain("No finished runs in the last 30 days");

    const table = api.table();
    expect(table).toContain("Workboard card runs only");
    expect(table).toContain("all sessions (direct chat, CLI, background, and cards)");

    const fallbackCharts = api.charts();
    expect(fallbackCharts).toContain('data-viz="session-tokens-by-member"');
    expect(fallbackCharts).toContain('data-viz="routing"');
    expect(fallbackCharts).toContain("<svg class=\"viz-svg\"");
    expect(fallbackCharts).toContain("75% of tokens ran on local models");
  });

  it("refreshes Results records as their revision changes and keeps the current charts until the refresh lands", () => {
    const state = { records: null };
    const waiting: Array<(body: { html: string }) => void> = [];
    const { ensureRecords, recordsFor } = new Function(
      "state", "SNAPSHOT", "recordsFetch",
      extractFunctions(PANEL_APP_SOURCE, ["recordsFor", "ensureRecords"]) + "\nreturn { recordsFor, ensureRecords };",
    )(state, { configured: true, squad: { id: "crew" } }, (_query: string, _records: unknown, done: (body: { html: string }) => void) => waiting.push(done)) as {
      ensureRecords(force: boolean, revision: string): void;
      recordsFor(): { html?: string; loading: boolean };
    };
    ensureRecords(false, "first");
    waiting.shift()!({ html: "old chart" });
    ensureRecords(false, "first");
    expect(waiting).toHaveLength(0);
    ensureRecords(false, "card finished");
    ensureRecords(false, "card finished");
    expect(waiting).toHaveLength(1);
    expect(recordsFor()).toMatchObject({ html: "old chart", loading: false });
    waiting.shift()!({ html: "new chart" });
    expect(recordsFor().html).toBe("new chart");
  });

  it("embeds server-rendered tokens-by-day, tokens-by-member, and routing SVG charts from Records when available", () => {
    const recHtml =
      '<div class="viz-pair">' +
      '<figure class="viz" data-viz="outcomes"><p>out</p></figure>' +
      '<figure class="viz" data-viz="routing"><svg class="viz-svg">routing-chart</svg></figure>' +
      "</div>" +
      '<figure class="viz" data-viz="tokens-by-member"><svg class="viz-svg">member-chart</svg></figure>' +
      '<figure class="viz" data-viz="tokens-by-day"><svg class="viz-svg">day-chart</svg></figure>';

    const charts = new Function(
      "state", "SNAPSHOT", "recordsFor", "ensureRecords",
      extractFunctions(PANEL_APP_SOURCE, [
        "esc", "findMember", "displayNameOf", "fmtTokens", "firstClassIds", "memberLive",
        "extractRecordsVizFigure", "resultsSessionTokensChart", "resultsRoutingFallbackChart", "resultsChartsMarkup",
      ]) + "\nreturn resultsChartsMarkup();",
    )(
      { view: "#results", live: { gateway: { ok: false }, usage: { ok: false }, cards: { ok: false }, ledger: { ok: true, data: { summary: {} } } } },
      { manifest: { coordinator: { id: "pac" }, specialists: [] }, members: [] },
      () => ({ loading: false, error: "", html: recHtml }),
      () => {},
    ) as string;

    expect(charts).toContain("routing-chart");
    expect(charts).toContain("member-chart");
    expect(charts).toContain("day-chart");
    expect(charts).not.toContain('data-viz="outcomes"');
  });
});
