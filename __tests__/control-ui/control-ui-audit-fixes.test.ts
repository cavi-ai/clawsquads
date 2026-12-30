import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";
import { CLAWSQUADS_GATEWAY_METHODS, registerSquadGatewayMethods, type SquadGatewayMethodDeps } from "../../src/control-ui/gateway-methods.js";
import { workSection } from "../../src/control-ui/native/session-work.js";
import { mountOverviewWidget } from "../../src/control-ui/native/overview-widget.js";
import type { SquadPayload } from "../../src/control-ui/native/payloads.js";
import { createInternalBoardPort } from "../../src/workboard/adapters/index.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { SquadRegistry } from "../../src/squad/squad-registry.js";
import { testLedger } from "../helpers/live-data-fixtures.js";
import { tabFn } from "../helpers/tab-script.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { fakeRes, harness as routeHarness, req } from "../helpers/panel-route-harness.js";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PANEL_ACTION_PATH, PANEL_PATH, registerControlUiPanel } from "../../src/control-ui/register.js";
import { openLedger } from "../../src/ledger/store.js";

function manifest(overrides: Partial<SquadManifest> = {}): SquadManifest {
  return {
    schemaVersion: 1,
    id: "studio",
    name: "Studio",
    sharedDir: "/tmp/studio/shared",
    privateRoot: "/tmp/studio/private",
    sharedMount: "/squad",
    coordinator: { id: "lead", role: "lead", identity: { name: "Lead" } },
    specialists: [{ id: "writer", role: "writer", domain: "copy", identity: { name: "Writer" } }],
    ephemerals: [],
    sandbox: { enabled: false },
    ...overrides,
  };
}

describe("control-ui audit fixes", () => {
  it("landOnReady redirects via reopenOnSquad when SNAPSHOT.configured === false and preserves ready marker", async () => {
    const state = { up: { phase: "done" }, proposalOpen: true, errors: [] as string[] };
    const reopenOnSquad = vi.fn();
    const switchSquad = vi.fn();
    const go = vi.fn();
    const victory = vi.fn();
    const toast = vi.fn();
    const win = { name: "" };
    const run = tabFn(
      "SNAPSHOT", "state", "reopenOnSquad", "switchSquad", "go", "victory", "squadTitle", "toast", "window",
      "return landOnReady;",
    )({ configured: false }, state, reopenOnSquad, switchSquad, go, victory, () => "Studio", toast, win) as (id: string) => Promise<void>;

    await run("new-squad");
    expect(state.up).toBeNull();
    expect(state.proposalOpen).toBe(false);
    expect(win.name).toBe("clawsquads-ready:new-squad");
    expect(reopenOnSquad).toHaveBeenCalledWith("new-squad", "#journey");
    expect(switchSquad).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();

    const failSwitch = vi.fn(async () => { state.errors = ["could not load squad s2: HTTP 500"]; });
    const runConfigured = tabFn(
      "SNAPSHOT", "state", "reopenOnSquad", "switchSquad", "go", "victory", "squadTitle", "toast", "window",
      "return landOnReady;",
    )({ configured: true }, state, reopenOnSquad, failSwitch, go, victory, () => "Studio", toast, win) as (id: string) => Promise<void>;
    await runConfigured("s2");
    expect(toast).toHaveBeenCalledWith("could not load squad s2: HTTP 500", "err");
    expect(go).not.toHaveBeenCalled();
  });

  it("currentForm returns null when state.cardView is active and openCard clears state.node", () => {
    const state = {
      node: "writer",
      add: null,
      move: null,
      cardView: null as string | null,
      returnFor: "",
      returnNote: "",
      cardHistoryOpen: false,
      teachFor: "old" as string | null,
      teachResult: "old" as string | null,
      teachGoal: "old" as string | null,
      teachEvidence: "old" as string | null,
      cardDetail: null,
    };
    const api = tabFn(
      "SNAPSHOT", "state", "CARD_DETAILS", "squadQuery", "journeyLiveCard", "render", "loadCardDetail", "findMember", "formForMember", "readForm",
      "return { currentForm, openCard };",
    )(
      { configured: true, squad: { id: "studio" }, members: [{ id: "writer" }] },
      state,
      new Map(),
      () => "&squad=studio",
      () => null,
      () => {},
      () => {},
      (id: string) => (id === "writer" ? { id } : null),
      (_s: unknown, id: string) => ({ kind: "member", id, isNew: false, fields: { role: "writer" } }),
      () => ({}),
    ) as { currentForm: () => unknown; openCard: (id: string) => void };

    expect(api.currentForm()).not.toBeNull();
    api.openCard("card-1");
    expect(state.cardView).toBe("card-1");
    expect(state.node).toBeNull();
    expect(state.teachGoal).toBeNull();
    expect(state.teachEvidence).toBeNull();
    expect(api.currentForm()).toBeNull();
  });

  it("decideCard allows local-only squads to approve or retry cards", async () => {
    const localManifest = manifest({ modelRouting: "local-only" });
    const registry = createStaticRegistry([{ id: localManifest.id, path: "/tmp/studio.json", manifest: localManifest }]);
    const api = {
      registerHttpRoute: () => {},
      on: () => {},
      session: { controls: { registerControlUiDescriptor: () => {} } },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    } as unknown as OpenClawPluginApi;
    const panel = registerControlUiPanel(api, {
      registry,
      ledger: openLedger(":memory:"),
      lastSquadPath: path.join(mkdtempSync(path.join(os.tmpdir(), "audit-last-squad-")), "last.json"),
      workflowProposalsDir: mkdtempSync(path.join(os.tmpdir(), "audit-wf-proposals-")),
      prewarm: false,
      run: async (args) => {
        if (args[0] === "agents") return { code: 0, stdout: JSON.stringify([{ id: "lead" }, { id: "writer" }]), stderr: "" };
        if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [] }), stderr: "" };
        return { code: 0, stdout: "{}", stderr: "" };
      },
    });
    const result = await panel.decideCard(
      localManifest,
      { action: "card-approve", cardId: "missing-card", updatedAt: 1 },
      async () => true,
    );
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).not.toContain("local-only workflow approvals");
  });

  it("action handler expires workshop and agent skill cache after grade-suggestion skill_patch", async () => {
    const m = manifest();
    const { routes } = routeHarness(createStaticRegistry([{ id: m.id, path: "/tmp/studio.json", manifest: m }]));
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
    const initial = fakeRes();
    await get.handler(req("GET", PANEL_PATH), initial.io);
    const nonce = JSON.parse(initial.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;
    const bad = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: m.id, action: "grade-suggestion", args: {} })), bad.io);
    expect(bad.res.statusCode).toBe(422);
    const handlerSource = readFileSync(new URL("../../src/control-ui/register/action-handler.ts", import.meta.url), "utf8");
    expect(handlerSource).toMatch(/parsed\.action === "grade-suggestion"[\s\S]*expireAgentSkills\(result\.member\.trim\(\)\)[\s\S]*expireWorkshop\(current\.id\)/);
  });

  it("exposes denyGate and approveWorkflow on the registerControlUiPanel handle", async () => {
    const m = manifest();
    const registry = createStaticRegistry([{ id: m.id, path: "/tmp/studio.json", manifest: m }]);
    const api = {
      registerHttpRoute: () => {},
      on: () => {},
      session: { controls: { registerControlUiDescriptor: () => {} } },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    } as unknown as OpenClawPluginApi;
    const panel = registerControlUiPanel(api, {
      registry,
      ledger: openLedger(":memory:"),
      lastSquadPath: path.join(mkdtempSync(path.join(os.tmpdir(), "audit-deny-")), "last.json"),
      workflowProposalsDir: mkdtempSync(path.join(os.tmpdir(), "audit-deny-wf-")),
      prewarm: false,
      run: async () => ({ code: 0, stdout: "{}", stderr: "" }),
    });
    expect(typeof panel.denyGate).toBe("function");
    expect(typeof panel.approveWorkflow).toBe("function");
    const denied = await panel.denyGate(m, { workflowId: "missing", stepId: "cut", runId: "r1", title: "Cut", prompt: "Ok?" });
    expect(denied.ok).toBe(false);
    const approved = await panel.approveWorkflow(m, { workflowId: "missing" });
    expect(approved.ok).toBe(false);
  });

  it("registers clawsquads.card.approve and clawsquads.card.retry and wires workSection buttons directly to them", async () => {
    expect(CLAWSQUADS_GATEWAY_METHODS).toContain("clawsquads.card.approve");
    expect(CLAWSQUADS_GATEWAY_METHODS).toContain("clawsquads.card.retry");

    const entries = new Map<string, { handler: (ctx: { params?: Record<string, unknown>; respond: (ok: boolean, payload?: unknown, error?: { code: string; message: string }) => void }) => unknown; scope?: string }>();
    const api = {
      registerGatewayMethod(name: string, handler: typeof entries extends Map<string, infer V> ? V["handler"] : never, opts?: { scope?: string }) {
        entries.set(name, { handler, scope: opts?.scope });
      },
    } as unknown as OpenClawPluginApi;
    const m = manifest();
    const port = createInternalBoardPort({ now: () => 100 });
    const registry = {
      list: () => [{ id: m.id, path: "/tmp/studio.json", manifest: m }],
      get: (id: string) => (id === m.id ? { id: m.id, path: "/tmp/studio.json", manifest: m } : undefined),
      byMember: () => undefined,
    } as unknown as SquadRegistry;
    registerSquadGatewayMethods(api, {
      registry,
      ledger: testLedger(),
      run: async () => ({ code: 0, stdout: "{}", stderr: "" }),
      expireLive: vi.fn(),
      createCard: async () => ({ ok: true as const, cardId: "c1" }),
      createLinkedCard: async () => ({ ok: true as const, cardId: "c2" }),
      upsertBoard: async () => ({ ok: true as const, boardId: m.id }),
      identitySet: async () => ({ ok: true as const }),
      workboard: port,
    } as SquadGatewayMethodDeps);

    expect(entries.get("clawsquads.card.approve")?.scope).toBe("operator.write");
    expect(entries.get("clawsquads.card.retry")?.scope).toBe("operator.write");

    let missingRes: { ok: boolean; error?: { code: string } } | undefined;
    await entries.get("clawsquads.card.approve")!.handler({
      params: { squadId: m.id },
      respond: (ok, _payload, error) => { missingRes = { ok, error }; },
    });
    expect(missingRes?.ok).toBe(false);
    expect(missingRes?.error?.code).toBe("INVALID_REQUEST");

    const { document } = parseHTML("<html><body></body></html>");
    vi.stubGlobal("document", document);
    try {
      const request = vi.fn(async () => ({ ok: true }));
      const onDecided = vi.fn();
      const host = {
        connection: { canWrite: true, canGrant: false },
        request,
      } as unknown as ControlUiHost;
      const squad: SquadPayload = {
        id: "studio",
        name: "Studio",
        panelUrl: "/panel",
        members: [{ id: "writer", name: "Writer", emoji: null, tier: "specialist", role: "writer", domain: "copy", known: true }],
        ephemerals: [],
        workflows: [],
        live: {
          cardsRunning: 0,
          cardsQueued: 0,
          cardsReview: 1,
          cardsBlocked: 1,
          cardsDone: 0,
          guardBlocked: 0,
          activeCards: [
            { id: "r1", title: "Review draft", status: "review", agentId: "writer", updatedAt: 10 },
            { id: "b1", title: "Blocked draft", status: "blocked", agentId: "writer", updatedAt: 20 },
          ],
          recent: [],
        },
      };
      const section = workSection(host, squad, onDecided)!;
      const buttons = Array.from(section.querySelectorAll("button"));
      expect(buttons.map((b) => b.textContent)).toEqual(["Accept result", "Retry once"]);
      buttons[0]!.click();
      await vi.waitFor(() => expect(request).toHaveBeenCalledWith("clawsquads.card.approve", {
        squadId: "studio", cardId: "r1", expectedUpdatedAt: 10,
      }));
      buttons[1]!.click();
      await vi.waitFor(() => expect(request).toHaveBeenCalledWith("clawsquads.card.retry", {
        squadId: "studio", cardId: "b1", expectedUpdatedAt: 20,
      }));
      await vi.waitFor(() => expect(onDecided).toHaveBeenCalledTimes(2));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("persists create sharedDir and privateRoot drafts on input", () => {
    const draft: Record<string, unknown> = {};
    const refreshCreateDerived = vi.fn();
    const { onPanelInput } = tabFn("createDraft", "refreshCreateDerived", "state", "SNAPSHOT", "document", "return { onPanelInput };")(
      () => draft,
      refreshCreateDerived,
      {},
      { skins: [] },
      { addEventListener: () => {}, querySelector: () => null },
    ) as { onPanelInput: (ev: unknown) => void };

    onPanelInput({ target: { value: "/custom/shared", matches: (sel: string) => sel === '#view-create [data-f="sharedDir"]' } });
    onPanelInput({ target: { value: "/custom/private", matches: (sel: string) => sel === '#view-create [data-f="privateRoot"]' } });
    expect(draft.sharedDir).toBe("/custom/shared");
    expect(draft.sharedDirEdited).toBe(true);
    expect(draft.privateRoot).toBe("/custom/private");
    expect(draft.privateRootEdited).toBe(true);
    expect(refreshCreateDerived).toHaveBeenCalledTimes(1);
  });

  it("stores library node selection in state.libraryNode without polluting state.node", () => {
    const state: Record<string, unknown> = { view: "#library", node: null, libraryNode: null, librarySel: null };
    const location = { hash: "#library/lib=member%3Awriter" };
    const parseHash = tabFn("SNAPSHOT", "VIEWS", "state", "location", "return parseHash;")(
      { configured: true },
      ["#fight", "#library"],
      state,
      location,
    ) as () => void;
    parseHash();
    expect(state.libraryNode).toBe("member:writer");
    expect(state.node).toBeNull();
    expect(readFileSync(new URL("../../src/control-ui/library/library-app/events-and-boot.js", import.meta.url), "utf8"))
      .toContain("#library/lib=");
  });

  it("passes idleMembers from renderTeamCheck, includes data-teach in DRAWER_FOCUS_ATTRS, and loads avatars in agent card modal", () => {
    const model = tabFn(
      "SNAPSHOT", "state", "esc", "teamCheckLine", "progressMarkup",
      "return { renderTeamCheck, DRAWER_FOCUS_ATTRS };",
    )(
      { doctor: [], manifest: { id: "studio", coordinator: { id: "lead", role: "lead" }, specialists: [], ephemerals: [] } },
      { live: { idleMembers: [{ memberId: "writer", title: "Writer idle", detail: "No tasks in 14d" }] } },
      (s: string) => s,
      () => "",
      () => "",
    ) as { renderTeamCheck: () => string; DRAWER_FOCUS_ATTRS: string[] };
    const html = model.renderTeamCheck();
    expect(html).toContain("1 note");
    expect(html).toContain("Writer idle");
    expect(model.DRAWER_FOCUS_ATTRS).toContain("data-teach");

    const modalSource = readFileSync(new URL("../../src/control-ui/panel/panel-app/drawers/10c-agent-card-modal.js", import.meta.url), "utf8");
    expect(modalSource).toContain("loadAvatars(AGENT_CARD_DIALOG)");
  });

  it("defines .cs-native-btn--ghost and host-token fallbacks on .cs-native-btn", () => {
    const css = readFileSync(new URL("../../src/control-ui/native/index.css", import.meta.url), "utf8");
    expect(css).toContain(".cs-native-btn--ghost");
    expect(css).toContain("var(--cs-tile2, var(--bg-hover, #2e334a))");
    expect(css).toContain("var(--cs-ink, var(--text-strong, #f4f5f9))");
  });

  it("subscribes overview widget to workboard/board/approval events and skips reload on unchanged props", async () => {
    const { document } = parseHTML("<html><body></body></html>");
    vi.stubGlobal("document", document);
    const listeners = new Map<string, Array<(payload: unknown) => void>>();
    const request = vi.fn(async () => ({
      squad: { id: "studio", name: "Studio", panelUrl: "/panel", members: [], ephemerals: [], workflows: [], live: null },
    }));
    const ctx = {
      host: {
        request,
        connection: { canWrite: true, canGrant: true },
        onEvent(event: string, listener: (payload: unknown) => void) {
          const list = listeners.get(event) ?? [];
          list.push(listener);
          listeners.set(event, list);
          return () => { listeners.set(event, (listeners.get(event) ?? []).filter((fn) => fn !== listener)); };
        },
      } as unknown as ControlUiHost,
      signal: new AbortController().signal,
      props: { widget: { name: "squad-overview", props: { squadId: "studio" } } },
      presented: true,
      mountDefault: () => () => {},
    };
    const widget = mountOverviewWidget(document.body, ctx);
    try {
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect([...listeners.keys()].sort()).toEqual([
        "plugin.clawsquads.approval-settled",
        "plugin.clawsquads.board-changed",
        "plugin.workboard.changed",
      ]);
      widget.update(ctx);
      expect(request).toHaveBeenCalledTimes(1);
      for (const fn of listeners.get("plugin.clawsquads.approval-settled") ?? []) fn({ squadId: "studio" });
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
      widget.update({ ...ctx, props: { widget: { name: "squad-overview", props: { squadId: "other" } } } });
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    } finally {
      widget.dispose();
      expect([...listeners.values()].every((list) => list.length === 0)).toBe(true);
      vi.unstubAllGlobals();
    }
  });

  it("retries inferenceCall once on 401 nonce failure and refuses stale nonce overwrites", async () => {
    const SNAPSHOT = { configured: true, squad: { id: "studio" }, nonce: "n0", readToken: "r0" };
    const fetch = vi.fn()
      .mockResolvedValueOnce({ status: 401, json: async () => ({ ok: false, code: "nonce", errors: ["expired"] }) })
      .mockResolvedValueOnce({ status: 200, json: async () => ({ ok: true, nonce: "n2", status: { ok: true } }) });
    const refreshSessionNonce = vi.fn(async () => {
      SNAPSHOT.nonce = "n1";
      return true;
    });
    const { inferenceCall } = tabFn("SNAPSHOT", "fetch", "refreshSessionNonce", "return { inferenceCall };")(
      SNAPSHOT, fetch, refreshSessionNonce,
    ) as { inferenceCall: (action: string, args: unknown) => Promise<{ ok: boolean; nonce?: string }> };

    const res = await inferenceCall("inference-status", {});
    expect(res.ok).toBe(true);
    expect(refreshSessionNonce).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(SNAPSHOT.nonce).toBe("n2");

    const browseSource = readFileSync(new URL("../../src/control-ui/panel/panel-app/core/13b-on-browse-click.js", import.meta.url), "utf8");
    expect(browseSource).toContain('[data-f="libraryPath"], [data-f="squadsDirPath"]');
  });

  it("hides Teach on unassigned done cards and populates teachResult on resumed Teach jobs", async () => {
    const state = { cardDetail: { id: "c1", card: { id: "c1", status: "done", title: "Done" } }, teachFor: null, live: null };
    const drawer = tabFn(
      "SNAPSHOT", "state", "journeyLiveCard", "progressMarkup", "displayNameOf", "renderTeachForm", "cardDrawerButtons",
      "cardStory", "cardBeat", "bindRefusedText", "readinessOf", "guardSectionMarkup", "cardStatusPill", "cardFactsMarkup",
      "cardOwnerMarkup", "cardApprovalMarkup", "bindSettingName", "renderMarkdown", "cardBriefMarkup", "cardReturnMarkup",
      "errorsMarkup", "cardHistoryMarkup", "esc", "return renderCardDrawer;",
    )(
      { ephemerals: [] }, state, () => null, () => "", (id: string) => id, () => "<teach/>", () => "",
      () => "", () => "", () => "", () => null, () => "", () => "", () => "",
      () => "", () => "", () => "", (s: string) => s, () => "", () => "",
      () => "", () => "", (s: string) => s,
    ) as () => string;
    expect(drawer()).not.toContain("data-teach-open");
    state.cardDetail.card = { id: "c1", status: "done", title: "Done", agentId: "writer" } as never;
    expect(drawer()).toContain("Teach writer");

    const rState: Record<string, unknown> = { jobRef: "j1.workshop-teach", teachBusy: false, cardView: "c1" };
    const resume = tabFn(
      "SNAPSHOT", "state", "PROG", "JOB_LABELS", "render", "waitJob", "finishJobRef", "jobOutcome", "jobNotice", "poll",
      "return resumeJob;",
    )(
      { configured: true, squad: { id: "studio" } }, rState, {}, { "workshop-teach": "Teach" }, vi.fn(),
      async () => ({ state: "done", args: { cardId: "c1" }, result: { ok: true, skill: "notes", changes: [{ summary: "added tip" }] } }),
      vi.fn(), () => ({ ok: true, skill: "notes", changes: [{ summary: "added tip" }] }), vi.fn(), vi.fn(),
    ) as () => Promise<void>;
    await resume();
    expect(rState.teachResult).toBe("Skill notes updated: added tip");
    expect(rState.teachFor).toBe("c1");
  });

  it("preserves focus/scroll in Library (including #lib-space canvas) and Swarm overview", async () => {
    const { document } = parseHTML("<html><body></body></html>");
    const proto = document.defaultView!.HTMLElement.prototype as { focus: () => void };
    let active: Element | null = document.body;
    Object.defineProperty(document, "activeElement", { get: () => active, configurable: true });
    proto.focus = function (this: Element) { active = this; };
    vi.stubGlobal("document", document);
    vi.stubGlobal("CSS", { escape: (s: string) => s });
    try {
      const libSec = document.createElement("section");
      libSec.id = "view-library";
      document.body.appendChild(libSec);
      const libState: Record<string, unknown> = { view: "#library", libraryScope: "all", libraryTag: "", libraryMatrix: false, libraryMap: true };
      const renderLib = () =>
        '<button data-lib-scope="shared">Shared</button><button data-lib-tag="ops">#ops</button>' +
        '<div class="lib-space-wrap"><canvas id="lib-space" aria-label="Map"></canvas></div>' +
        '<div class="lib-list"></div><article class="lib-reader"></article>';
      const renderLibraryInto = tabFn(
        "document", "CSS", "state", "libraryMapOn", "libraryApplyMatrixStyle", "renderLibrary", "libraryMaybeDecrypt",
        "return renderLibraryInto;",
      )(document, { escape: (s: string) => s }, libState, () => true, vi.fn(), renderLib, vi.fn()) as (s: Element) => void;
      renderLibraryInto(libSec);
      const canvasBefore = libSec.querySelector("#lib-space");
      const readerBefore = libSec.querySelector(".lib-reader") as HTMLElement & { scrollTop: number };
      readerBefore.scrollTop = 42;
      (libSec.querySelector('[data-lib-scope="shared"]') as HTMLElement).focus();
      renderLibraryInto(libSec);
      expect(libSec.querySelector("#lib-space")).toBe(canvasBefore);
      expect((libSec.querySelector(".lib-reader") as HTMLElement & { scrollTop: number }).scrollTop).toBe(42);
      expect(document.activeElement?.getAttribute("data-lib-scope")).toBe("shared");

      const wfSec = document.createElement("section");
      wfSec.id = "view-workflows";
      const swarmRoot = document.createElement("section");
      swarmRoot.id = "swarm-overview-root";
      wfSec.appendChild(swarmRoot);
      document.body.appendChild(wfSec);
      let tick = 0;
      const swarmState = { view: "#workflows", workflowsSubtab: "swarm", swarm: { squad: "studio", digest: "d1", loading: false, data: { runs: [] } } };
      const mountSwarm = tabFn(
        "document", "CSS", "state", "SNAPSHOT", "SWARM_HTML", "swarmCloseModal", "ensureSwarm", "renderSwarmOverviewMarkup", "swarmSyncModal", "swarmUpdateBadge",
        "return mountSwarmOverview;",
      )(
        document, { escape: (s: string) => s }, swarmState, { configured: true, squad: { id: "studio" }, manifestDigest: "d1" }, new WeakMap(),
        vi.fn(), vi.fn(), () => `<button data-swarm-export="1">Export ${++tick}</button>`, vi.fn(), vi.fn(),
      ) as () => void;
      mountSwarm();
      (swarmRoot.querySelector("[data-swarm-export]") as HTMLElement).focus();
      mountSwarm();
      expect(document.activeElement?.getAttribute("data-swarm-export")).toBe("1");
      expect(document.activeElement?.textContent).toBe("Export 2");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
