import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activate } from "../../src/control-ui/native/entry.js";
import { mountOverviewWidget } from "../../src/control-ui/native/overview-widget.js";
import { mountSquadPanel } from "../../src/control-ui/native/squad-panel.js";
import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function createDom() {
  const { document, Event } = parseHTML("<html><body></body></html>");
  vi.stubGlobal("document", document);
  return { document, container: document.body, Event };
}

function findByText(root: Element, text: string): Element[] {
  return [...root.querySelectorAll("*")].filter((node) => node.textContent === text && node.children.length === 0);
}

function submitForm(form: Element, EventCtor: typeof Event) {
  form.dispatchEvent(new EventCtor("submit", { bubbles: true, cancelable: true }));
}

function makeHost(overrides: Partial<ControlUiHost> & Record<string, unknown>) {
  const noop = () => () => {};
  return {
    connection: { canWrite: true, canGrant: true },
    onEvent: noop,
    request: vi.fn(async () => ({})),
    sessions: {
      normalizeKey: (key: string) => key,
      rows: [],
      create: vi.fn(async () => "agent:lead:new"),
      open: vi.fn(),
    },
    ...overrides,
    ui: {
      registerNoticeView: noop,
      registerNavigation: noop,
      registerPanel: noop,
      registerAccessory: noop,
      registerWidget: noop,
      openPanel: vi.fn(),
      ...overrides.ui,
    },
  } as unknown as ControlUiHost;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("native Control UI plugin", () => {
  it("shows a shared model without chat or assignment controls and removes it when access ends", async () => {
    const { container } = createDom();
    const controller = new AbortController();
    const member = { id: "scout", name: "Scout", role: "research", homeSquad: "research", model: "provider/search" };
    const squad = { id: "studio", name: "Studio", members: [member], workflows: [], ephemerals: [] };
    let refresh!: (value: unknown) => void;
    const status = new Promise((resolve) => { refresh = resolve; });
    try {
      mountSquadPanel(container, {
        host: makeHost({
          request: async (method: string) => method === "clawsquads.squad.status" ? status : { squad, squads: [] },
        }),
        props: { agentId: "scout" },
        signal: controller.signal,
      } as unknown as Parameters<typeof mountSquadPanel>[1]);
      const models = () => findByText(container, "search");
      await vi.waitFor(() => expect(models()).toHaveLength(1));
      const labeled = [...container.querySelectorAll("[aria-label]")].filter((n) => n.getAttribute("aria-label")?.includes("Scout"));
      const scoutValues = [...container.querySelectorAll("option")].filter((n) => n.value === "scout");
      expect(labeled).toHaveLength(0);
      expect(scoutValues).toHaveLength(0);
      refresh({ squad: { ...squad, members: [] } });
      await vi.waitFor(() => expect(models()).toHaveLength(0));
    } finally {
      controller.abort();
    }
  });

  it("keeps a newer widget target when an older squad request finishes last", async () => {
    const { container } = createDom();
    const widgets = new Map<string, Function>();
    let resolveOld!: (reply: unknown) => void;
    const oldReply = new Promise((resolve) => { resolveOld = resolve; });
    const payload = (id: string) => ({ squad: { id, name: id, members: [], workflows: [] } });
    const noop = () => () => {};
    const host = makeHost({
      request: (_method: string, params: { squadId: string }) =>
        params.squadId === "First squad" ? oldReply : Promise.resolve(payload(params.squadId)),
      ui: {
        registerNoticeView: noop,
        registerPanel: noop,
        registerAccessory: noop,
        registerWidget: (widget: { id: string; mount: Function }) => {
          widgets.set(widget.id, widget.mount);
          return () => widgets.delete(widget.id);
        },
      },
    });
    const dispose = activate(host);
    const signal = new AbortController().signal;
    const context = (squadId: string) => ({ host, signal, props: { widget: { name: "overview", props: { squadId } } } });
    const handle = widgets.get("squad-overview")!(container, context("First squad"));
    handle.update(context("Second squad"));
    await vi.waitFor(() => expect(findByText(container, "Second squad")).toHaveLength(1));
    resolveOld(payload("First squad"));
    await oldReply;
    expect(findByText(container, "Second squad")).toHaveLength(1);
    expect(findByText(container, "First squad")).toHaveLength(0);
    handle.dispose();
    dispose();
  });

  it("paints a squad's own skin tokens and clears them for OpenClaw Native", async () => {
    const { container } = createDom();
    const widgets = new Map<string, Function>();
    const skins: Record<string, unknown> = {
      native: { id: "openclaw", label: "OpenClaw Native", tokens: { bg: "#0b0d12", gold: "#5b8cff" }, shape: { radius: "md" } },
      camp: { id: "campfire", label: "Campfire", tokens: { bg: "#120e24", gold: "#ffc857" }, shape: { radius: "lg" } },
    };
    const noop = () => () => {};
    const host = makeHost({
      request: (_method: string, params: { squadId: string }) =>
        Promise.resolve({ squad: { id: params.squadId, name: params.squadId, members: [], workflows: [], skin: skins[params.squadId] } }),
      ui: {
        registerPanel: noop,
        registerAccessory: noop,
        registerNoticeView: noop,
        registerWidget: (widget: { id: string; mount: Function }) => {
          widgets.set(widget.id, widget.mount);
          return () => widgets.delete(widget.id);
        },
      },
    });
    const dispose = activate(host);
    const signal = new AbortController().signal;
    const context = (squadId: string) => ({ host, signal, props: { widget: { name: "overview", props: { squadId } } } });
    const handle = widgets.get("squad-overview")!(container, context("camp"));
    await vi.waitFor(() => expect(findByText(container, "camp")).toHaveLength(1));
    const root = container.querySelector<HTMLElement>(".cs-native-root")!;
    expect(root.style.getPropertyValue("--cs-bg")).toBe("#120e24");
    expect(root.style.getPropertyValue("--cs-gold")).toBe("#ffc857");
    expect(root.style.getPropertyValue("--cs-on-accent")).toBe("#1f1600");
    expect(root.style.getPropertyValue("--cs-radius")).toBe("14px");
    handle.update(context("native"));
    await vi.waitFor(() => expect(findByText(container, "native")).toHaveLength(1));
    expect(root.style.getPropertyValue("--cs-bg")).toBe("");
    expect(root.style.getPropertyValue("--cs-gold")).toBe("");
    expect(root.style.getPropertyValue("--cs-on-accent")).toBe("");
    expect(root.style.getPropertyValue("--cs-radius")).toBe("");
    handle.dispose();
    dispose();
  });

  it("registers Squad panel, header chip, and dashboard widgets, and dispatches dashboard.design", async () => {
    const { container, Event } = createDom();
    const panels = new Map<string, { id: string; label: string; mount: Function }>();
    const accessories = new Map<string, { id: string; placement: string; mount: Function }>();
    const widgets = new Map<string, { id: string; label: string; mount: Function }>();
    const requests: Array<{ method: string; params?: Record<string, unknown> }> = [];
    let approvedOnce = false;
    const events = new EventEmitter();
    const host = makeHost({
      onEvent: (event: string, listener: (payload: unknown) => void) => { events.on(event, listener); return () => { events.off(event, listener); }; },
      request: vi.fn(async (method: string, params?: Record<string, unknown>) => {
        requests.push({ method, params });
        if (method === "clawsquads.squad.forSession" || method === "clawsquads.squad.status") {
          const cold = params?.preferCachedLive === true;
          return {
            matched: true, agentId: "director",
            squads: [{ id: "studio", name: "Creative Studio", memberCount: 2, workflowCount: 1 }],
            squad: {
              id: "studio", name: "Creative Studio", panelUrl: "/plugins/clawsquads/panel?squad=studio",
              skin: { id: "campfire", label: "Campfire", tokens: { bg: "#1b1440", gold: "#ffc857" }, shape: { radius: "lg" } },
              sandbox: { enabled: true, backend: "openshell" },
              members: [
                { id: "director", name: "Director", emoji: "🎬", tier: "coordinator", role: "planner", domain: null, model: "google/gemini-4-neon", laneCount: 1, known: true },
                { id: "writer", name: "Writer", emoji: null, tier: "specialist", role: "writer", domain: null, model: cold ? null : "anthropic/claude-sonnet-5-5", laneCount: 0, known: !cold },
              ],
              ephemerals: [{ id: "mix-check", name: "Echo", role: "Mixer", purpose: "Check audio sync", emoji: null, owner: "director", domain: "audio", model: "google/gemini-4-hydrogen", toolCount: 3 }],
              workflows: [{
                id: "launch-reel", name: "Launch reel", goal: "Ship it", project: null, stepCount: 2, waves: [["script"], ["cut"]], hasApproval: true,
                latestGrade: { id: "g-1", runNumber: 1, overallScore: 88, auditorModel: "openai/gpt-5.4", impartiality: "cross-provider-elite", scoredAt: 1000 },
              }],
              ...(cold ? {} : approvedOnce
                ? { approvalError: "Workboard is taking too long to respond." }
                : { pendingApprovals: [{ workflowId: "launch-reel", stepId: "cut", cardId: "card-cut", run: 1, revision: "rev", updatedAt: 42, title: "Publish reel", prompt: "Approve final cut?", agentId: "director" }] }),
              live: cold ? null : {
                cardsRunning: 1, cardsQueued: 2, cardsReview: 0, cardsBlocked: 0, cardsDone: 2, guardBlocked: 0,
                activeCards: [
                  { id: "c-1", title: "Mix chorus", status: "running", agentId: "director", updatedAt: 100 },
                  { id: "c-2", title: "Lock brief", status: "todo", agentId: "director", updatedAt: 90 },
                ],
              },
            },
          };
        }
        if (method === "clawsquads.workflow.approve") { approvedOnce = true; return { ok: true, approved: { stepId: "cut", run: 1 }, startFailures: [{ stepId: "cut", error: "Member is unavailable" }] }; }
        if (method === "clawsquads.dashboard.design") return { ok: true, coordinatorId: "director" };
        if (method === "clawsquads.workflow.start") return { started: [], pendingApprovals: [{ title: "Publish reel" }] };
        return { ok: true };
      }),
      sessions: { normalizeKey: (key: string) => key, rows: [{ key: "agent:director:main", agentId: "director", sessionId: "sid-dir", lifecycleRevision: 1 }], create: vi.fn(async () => "agent:director:chat"), open: vi.fn() },
      ui: {
        registerNoticeView: () => () => {},
        registerPanel: (p: { id: string; label: string; mount: Function }) => { panels.set(p.id, p); return () => panels.delete(p.id); },
        registerAccessory: (a: { id: string; placement: string; mount: Function }) => { accessories.set(a.id, a); return () => accessories.delete(a.id); },
        registerWidget: (w: { id: string; label: string; mount: Function }) => { widgets.set(w.id, w); return () => widgets.delete(w.id); },
        openPanel: vi.fn(),
      },
    });

    const dispose = activate(host);
    expect(panels.has("squad")).toBe(true);
    expect(panels.get("squad")?.label).toBe("Squad");
    expect(accessories.get("squad-chip")?.placement).toBe("session-header");
    expect([...widgets.keys()].sort()).toEqual(["squad-overview", "workflow-dag"]);

    const handle = panels.get("squad")!.mount(container, {
      host,
      signal: new AbortController().signal,
      props: { agentId: "director", sessionKey: "agent:director:main" },
      presented: true,
      mountDefault: () => () => {},
    });

    await vi.waitFor(() => expect(findByText(container, "Publish reel")).toHaveLength(1));
    expect(requests).toContainEqual({ method: "clawsquads.squad.status", params: { squadId: "studio" } });
    expect.soft(findByText(container, "View board")[0]?.getAttribute("href")).toBe("/plugins/clawsquads/panel?squad=studio#cabinet");
    expect(findByText(container, "claude-sonnet-5-5")).toHaveLength(1);
    expect(container.querySelectorAll(".cs-native-dot--ok")).toHaveLength(2);
    const designerInput = container.querySelector<HTMLInputElement>("form.cs-native-designer input")!;
    const designerForm = container.querySelector<HTMLFormElement>("form.cs-native-designer")!;
    expect(designerInput.placeholder).toBe("Unleash your creativity and design your ideal dashboard");
    designerInput.value = "Show live video renders and audio waveforms";
    const profiles = container.querySelector<HTMLDetailsElement>("details.cs-native-details")!;
    const profileSummary = profiles.querySelector("summary");
    profiles.open = true;
    const event = "plugin.workboard.changed";
    events.emit(event, { epoch: "board", cardsRevision: 1 });
    events.emit(event, { epoch: "board", cardsRevision: 3 });
    events.emit(event, { epoch: "board", cardsRevision: 2 });
    await vi.waitFor(() => expect(requests.filter(({ params }) => params?.workboardChange)).toEqual([{
      method: "clawsquads.squad.status", params: { squadId: "studio", workboardChange: { epoch: "board", cardsRevision: 3 } },
    }]));
    expect(container.querySelector("form.cs-native-designer input")).toBe(designerInput);
    expect(container.querySelector("details.cs-native-details")).toBe(profiles);
    expect(profiles.open).toBe(true);
    expect(profiles.querySelector("summary")).toBe(profileSummary);
    submitForm(designerForm, Event);
    await vi.waitFor(() => expect(requests).toContainEqual({
      method: "clawsquads.dashboard.design",
      params: {
        squadId: "studio",
        prompt: "Show live video renders and audio waveforms",
        session: { sessionKey: "agent:director:main", agentId: "director", sessionId: "sid-dir", lifecycleRevision: 1 },
      },
    }));
    const run = [...container.querySelectorAll("button")].find((b) => b.textContent === "Run")!;
    run.click();
    await vi.waitFor(() => expect(requests).toContainEqual({
      method: "clawsquads.workflow.start",
      params: {
        squadId: "studio",
        workflowId: "launch-reel",
        session: { sessionKey: "agent:director:main", agentId: "director", sessionId: "sid-dir", lifecycleRevision: 1 },
      },
    }));
    await vi.waitFor(() => expect(findByText(container, "Approval required: Publish reel.")).toHaveLength(1));

    expect(findByText(container, "Seed dashboard")).toHaveLength(0);
    expect(findByText(container, "Running")).toHaveLength(2);
    expect(findByText(container, "Queued")).toHaveLength(2);
    expect(findByText(container, "Guard")).toHaveLength(1);
    expect(findByText(container, "Mix chorus")).toHaveLength(1);
    expect(findByText(container, "Lock brief")).toHaveLength(1);
    expect(findByText(container, "gemini-4-neon")).toHaveLength(1);
    expect(findByText(container, "1 lane")).toHaveLength(1);
    expect(findByText(container, "On-demand profiles")).toHaveLength(1);
    expect(findByText(container, "3 tools")).toHaveLength(1);
    expect(findByText(container, "Echo")).toHaveLength(1);
    expect(findByText(container, "Crew")).toHaveLength(0);
    expect(findByText(container, "Members")).toHaveLength(2);

    const chatBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Chat")!;
    chatBtn.click();
    expect(host.sessions.create).not.toHaveBeenCalled();
    expect(host.sessions.open).toHaveBeenCalledWith({ sessionKey: "agent:director:main", agentId: "director" });

    const newChatBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "New")!;
    newChatBtn.click();
    await vi.waitFor(() => expect(host.sessions.open).toHaveBeenCalledWith({ sessionKey: "agent:director:chat", agentId: "director" }));

    const approveBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Approve")!;
    approveBtn.click();
    await vi.waitFor(() => expect(requests).toContainEqual({
      method: "clawsquads.workflow.approve",
      params: { squadId: "studio", workflowId: "launch-reel", stepId: "cut", cardId: "card-cut", run: 1, revision: "rev", updatedAt: 42 },
    }));
    await vi.waitFor(() => expect(findByText(container, "Approved Publish reel. cut: Member is unavailable")).toHaveLength(1));
    await vi.waitFor(() => expect(findByText(container, "Workboard is taking too long to respond.")).toHaveLength(1));
    expect(container.querySelector("form.cs-native-designer input")).toBe(designerInput);

    handle.dispose();
    expect(events.listenerCount(event)).toBe(0);
    dispose();
  });

  it("uses the latest host after update() rotates host.request and flips canWrite in panel and overview widget", async () => {
    const { container, Event } = createDom();
    const squad = {
      id: "studio", name: "Studio", panelUrl: "/panel?squad=studio",
      members: [{ id: "lead", name: "Lead", emoji: null, tier: "coordinator", role: "lead", domain: null, known: true }],
      ephemerals: [], workflows: [], live: null,
    };
    const oldRequest = vi.fn(async (method: string) =>
      method === "clawsquads.squad.forSession" || method === "clawsquads.squad.status" ? { squad, squads: [] } : { ok: true });
    const newRequest = vi.fn(async () => ({ ok: true, coordinatorId: "lead" }));
    const sessions = { normalizeKey: (key: string) => key, rows: [{ key: "agent:lead:main", agentId: "lead", sessionId: "s-1", lifecycleRevision: 1 }] };
    const ctx1 = { host: makeHost({ request: oldRequest, sessions }), signal: new AbortController().signal, props: { agentId: "lead", sessionKey: "agent:lead:main" } };
    const panel = mountSquadPanel(container, ctx1 as unknown as Parameters<typeof mountSquadPanel>[1]);
    await vi.waitFor(() => expect(container.querySelector("form.cs-native-designer")).not.toBeNull());

    const rotatedHost = makeHost({ request: newRequest, sessions, connection: { canWrite: true, canGrant: true } });
    panel.update({ ...ctx1, host: rotatedHost } as unknown as Parameters<typeof mountSquadPanel>[1]);
    const panelInput = container.querySelector<HTMLInputElement>("form.cs-native-designer input")!;
    panelInput.value = "Build metrics view";
    submitForm(container.querySelector("form.cs-native-designer")!, Event);
    await vi.waitFor(() => expect(newRequest).toHaveBeenCalledWith("clawsquads.dashboard.design", {
      squadId: "studio", prompt: "Build metrics view",
      session: { sessionKey: "agent:lead:main", agentId: "lead", sessionId: "s-1", lifecycleRevision: 1 },
    }));
    expect(oldRequest.mock.calls.some(([m]) => m === "clawsquads.dashboard.design")).toBe(false);

    // Flipping canWrite to false on the rotated host blocks submission and hides the designer.
    panel.update({ ...ctx1, host: makeHost({ request: newRequest, sessions, connection: { canWrite: false, canGrant: false } }) } as unknown as Parameters<typeof mountSquadPanel>[1]);
    expect(container.querySelector<HTMLElement>("form.cs-native-designer")!.hidden).toBe(true);
    panelInput.value = "Blocked prompt";
    submitForm(container.querySelector("form.cs-native-designer")!, Event);
    await new Promise((r) => setTimeout(r, 15));
    expect(newRequest).toHaveBeenCalledTimes(1);
    panel.dispose();

    // Same contract on overview-widget.
    const widgetContainer = container.ownerDocument.createElement("div");
    container.append(widgetContainer);
    const widgetOld = vi.fn(async () => ({ squad, squads: [] }));
    const widgetNew = vi.fn(async () => ({ ok: true, coordinatorId: "lead" }));
    const wCtx1 = {
      host: makeHost({ request: widgetOld, sessions }),
      signal: new AbortController().signal,
      props: { agentId: "lead", sessionKey: "agent:lead:main", widget: { name: "overview", props: { squadId: "studio" } } },
    };
    const widget = mountOverviewWidget(widgetContainer, wCtx1 as unknown as Parameters<typeof mountOverviewWidget>[1]);
    await vi.waitFor(() => expect(widgetContainer.querySelector("form.cs-native-designer")).not.toBeNull());
    widget.update({ ...wCtx1, host: makeHost({ request: widgetNew, sessions }) } as unknown as Parameters<typeof mountOverviewWidget>[1]);
    widgetContainer.querySelector<HTMLInputElement>("form.cs-native-designer input")!.value = "Widget design";
    submitForm(widgetContainer.querySelector("form.cs-native-designer")!, Event);
    await vi.waitFor(() => expect(widgetNew).toHaveBeenCalledWith("clawsquads.dashboard.design", {
      squadId: "studio", prompt: "Widget design",
      session: { sessionKey: "agent:lead:main", agentId: "lead", sessionId: "s-1", lifecycleRevision: 1 },
    }));
    expect(widgetOld.mock.calls.some(([m]) => m === "clawsquads.dashboard.design")).toBe(false);
    widget.dispose();
  });

  it("refreshes workflows without dropping a pending run or rating draft", async () => {
    const { container } = createDom();
    const events = new EventEmitter();
    const baseSquad = {
      id: "studio", name: "Studio", panelUrl: "/panel?squad=studio",
      members: [{ id: "lead", name: "Lead", emoji: null, tier: "coordinator", role: "lead", domain: null, known: true }],
      ephemerals: [], live: { cardsRunning: 0, cardsQueued: 0, cardsReview: 0, cardsBlocked: 0, cardsDone: 0, guardBlocked: 0 },
    };
    let currentWorkflows: Array<Record<string, unknown>> = [];
    const start = Promise.withResolvers<{ started: string[] }>();
    const request = vi.fn(async (method: string) => method === "clawsquads.workflow.start"
      ? start.promise : { squad: { ...baseSquad, workflows: currentWorkflows }, squads: [] });
    const host = makeHost({
      request,
      onEvent(event: string, listener: (payload: unknown) => void) {
        events.on(event, listener);
        return () => { events.off(event, listener); };
      },
    });
    const panel = mountSquadPanel(container, {
      host, signal: new AbortController().signal, props: { agentId: "lead" },
    } as unknown as Parameters<typeof mountSquadPanel>[1]);
    const emitChange = (rev: number) => events.emit("plugin.workboard.changed", { epoch: "e1", cardsRevision: rev });

    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(findByText(container, "Workflows")).toHaveLength(0);

    currentWorkflows = [{
      id: "wf-a", name: "Alpha", stepCount: 1, waves: [["s1"]], hasApproval: false,
      latestGrade: { id: "g1", runNumber: 1, overallScore: 80, auditorModel: "m", impartiality: "x", scoredAt: 1 },
    }];
    emitChange(1);
    await vi.waitFor(() => expect(findByText(container, "Alpha")).toHaveLength(1));
    const scoreInput = container.querySelector<HTMLInputElement>("input.cs-native-rate-score")!;
    expect(scoreInput).not.toBeNull();

    currentWorkflows = [{
      ...currentWorkflows[0],
      latestGrade: { id: "g1", runNumber: 1, overallScore: 92, auditorModel: "m", impartiality: "x", scoredAt: 2 },
    }];
    emitChange(2);
    await vi.waitFor(() => expect(findByText(container, "Audit 92/100")).toHaveLength(1));
    expect(container.querySelector("input.cs-native-rate-score")).toBe(scoreInput);

    scoreInput.value = "86";
    (findByText(container, "Run")[0] as HTMLButtonElement).click();
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith("clawsquads.workflow.start", { squadId: "studio", workflowId: "wf-a" }));
    currentWorkflows = [
      { ...currentWorkflows[0], name: "Alpha v2" },
      { id: "wf-b", name: "Beta", stepCount: 2, waves: [["s1"], ["s2"]], hasApproval: true },
    ];
    emitChange(3);
    await vi.waitFor(() => expect(findByText(container, "Alpha v2")).toHaveLength(1));
    expect(findByText(container, "Alpha")).toHaveLength(0);
    expect(findByText(container, "Beta")).toHaveLength(1);
    expect(findByText(container, "Run")).toHaveLength(2);
    const run = findByText(container, "Run")[0] as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    expect(container.textContent).toContain("Starting Alpha");
    run.click();
    expect(container.querySelector<HTMLInputElement>("input.cs-native-rate-score")?.value).toBe("86");
    start.resolve({ started: ["s1"] });
    await vi.waitFor(() => expect(run.disabled).toBe(false));
    expect(request.mock.calls.filter(([method]) => method === "clawsquads.workflow.start")).toHaveLength(1);

    currentWorkflows = [];
    emitChange(4);
    await vi.waitFor(() => expect(findByText(container, "Beta")).toHaveLength(0));
    expect(findByText(container, "Run")).toHaveLength(0);
    expect(findByText(container, "Workflows")).toHaveLength(0);
    panel.dispose();
  });

  it("re-renders liveRegion buttons immediately when canWrite or canGrant changes on the same session", async () => {
    const { container } = createDom();
    const squad = {
      id: "studio", name: "Studio", panelUrl: "/panel?squad=studio",
      members: [{ id: "writer", name: "Editor", emoji: null, tier: "specialist", role: "writer", domain: null, known: true }],
      ephemerals: [], workflows: [],
      pendingApprovals: [
        { workflowId: "wf-direct", stepId: "pub", runId: "wf-direct-r1", run: 1, title: "Direct Gate", prompt: "Ship?", approvalId: "plugin:p1" },
        { workflowId: "wf-board", stepId: "rev", cardId: "c-gate", run: 1, revision: "r1", updatedAt: 10, title: "Board Gate", prompt: "Approve?", agentId: "writer" },
      ],
      live: {
        cardsRunning: 0, cardsQueued: 0, cardsReview: 1, cardsBlocked: 1, cardsDone: 0, guardBlocked: 0,
        activeCards: [
          { id: "c-rev", status: "review", title: "Draft memo", agentId: "writer", updatedAt: 20 },
          { id: "c-blk", status: "blocked", title: "Upload zip", agentId: "writer", updatedAt: 30 },
        ],
      },
    };
    const request = vi.fn(async () => ({ squad, squads: [] }));
    const ctx = {
      host: makeHost({ request, connection: { canWrite: true, canGrant: true } }),
      signal: new AbortController().signal,
      props: { agentId: "writer", sessionKey: "agent:writer:main" },
    };
    const panel = mountSquadPanel(container, ctx as unknown as Parameters<typeof mountSquadPanel>[1]);
    const buttons = (label: string) => [...container.querySelectorAll("button")].filter((b) => b.textContent === label);

    await vi.waitFor(() => expect(buttons("Approve")).toHaveLength(2));
    expect(buttons("Accept result")).toHaveLength(1);
    expect(buttons("Retry once")).toHaveLength(1);
    const fetches = request.mock.calls.length;

    // Revoke canGrant only: Direct Gate Approve disappears, Board Gate Approve + card buttons stay.
    panel.update({ ...ctx, host: makeHost({ request, connection: { canWrite: true, canGrant: false } }) } as unknown as Parameters<typeof mountSquadPanel>[1]);
    expect(buttons("Approve")).toHaveLength(1);
    expect(buttons("Approve")[0]!.getAttribute("aria-label")).toBe("Approve Board Gate");
    expect(buttons("Accept result")).toHaveLength(1);
    expect(buttons("Retry once")).toHaveLength(1);

    // Revoke canWrite too: all mutation buttons vanish immediately with no extra fetch.
    panel.update({ ...ctx, host: makeHost({ request, connection: { canWrite: false, canGrant: false } }) } as unknown as Parameters<typeof mountSquadPanel>[1]);
    expect(buttons("Approve")).toHaveLength(0);
    expect(buttons("Accept result")).toHaveLength(0);
    expect(buttons("Retry once")).toHaveLength(0);

    // Restore both: all buttons return immediately without refetching.
    panel.update({ ...ctx, host: makeHost({ request, connection: { canWrite: true, canGrant: true } }) } as unknown as Parameters<typeof mountSquadPanel>[1]);
    expect(buttons("Approve")).toHaveLength(2);
    expect(buttons("Accept result")).toHaveLength(1);
    expect(buttons("Retry once")).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(fetches);
    panel.dispose();
  });

  it("shows recent results next to the blocker and sends a decision to the same OpenClaw request", async () => {
    const { container } = createDom();
    const panels = new Map<string, { mount: Function }>();
    const noop = () => () => {};
    const request = vi.fn(async () => ({
      matched: true, agentId: "writer", squads: [],
      squad: {
        id: "studio", name: "Studio", members: [{ id: "writer", name: "Editor" }], workflows: [], ephemerals: [],
        live: {
          cardsRunning: 0, cardsQueued: 0, cardsReview: 0, cardsBlocked: 1, cardsDone: 5, guardBlocked: 0,
          activeCards: [{ id: "blocked", status: "blocked", title: "Save receipts", agentId: "writer", updatedAt: 120,
            result: "Export still running", approvalId: "plugin:retry" }],
          recent: [{ id: "done", status: "done", title: "Publish", agentId: "writer", updatedAt: 110, result: "Two items published" }],
        },
      },
    }));
    const host = makeHost({
      request,
      ui: {
        registerNoticeView: noop,
        registerPanel: (p: { id: string; mount: Function }) => { panels.set(p.id, p); return noop(); },
        registerAccessory: noop,
        registerWidget: noop,
      },
    });
    const dispose = activate(host);
    const handle = panels.get("squad")!.mount(container, {
      host, signal: new AbortController().signal, props: { agentId: "writer", sessionKey: "agent:writer:main" },
    });
    await vi.waitFor(() => expect(findByText(container, "Two items published")).toHaveLength(1));
    expect(findByText(container, "Export still running")).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(1);
    findByText(container, "Retry once")[0]!.dispatchEvent(new (container.ownerDocument.defaultView?.Event ?? Event)("click", { bubbles: true }));
    await vi.waitFor(() => expect(request).toHaveBeenLastCalledWith("clawsquads.card.retry", { squadId: "studio", cardId: "blocked", expectedUpdatedAt: 120 }));
    await vi.waitFor(() => expect(findByText(container, "Retrying")).toHaveLength(1));
    handle.dispose();
    dispose();
  });

  it("removes a Direct approval after the plugin settles it without a Workboard event", async () => {
    const { container } = createDom();
    const panels = new Map<string, { mount: Function }>();
    const noop = () => () => {};
    const events = new EventEmitter();
    let pending = true;
    const request = vi.fn(async () => ({
      matched: true, agentId: "writer", squads: [],
      squad: {
        id: "studio", name: "Studio", members: [{ id: "writer", name: "Editor" }], workflows: [], ephemerals: [],
        live: { cardsRunning: 0, cardsQueued: 0, cardsReview: 0, cardsBlocked: 0, cardsDone: 0, guardBlocked: 0 },
        pendingApprovals: pending ? [{ workflowId: "write", stepId: "publish", runId: "write-r1", run: 1,
          title: "Publish report", prompt: "Publish?", runner: "writer", approvalId: "plugin:publish" }] : [],
      },
    }));
    const host = makeHost({
      request,
      onEvent(event: string, listener: (payload: unknown) => void) {
        events.on(event, listener);
        return () => events.off(event, listener);
      },
      ui: {
        registerNoticeView: noop,
        registerPanel: (p: { id: string; mount: Function }) => { panels.set(p.id, p); return noop(); },
        registerAccessory: noop,
        registerWidget: noop,
      },
    });
    const dispose = activate(host);
    const handle = panels.get("squad")!.mount(container, {
      host, signal: new AbortController().signal, props: { agentId: "writer", sessionKey: "agent:writer:main" },
    });
    try {
      await vi.waitFor(() => expect(findByText(container, "Publish report")).toHaveLength(1));
      events.emit("plugin.approval.resolved", { id: "plugin:publish" });
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
      expect(findByText(container, "Publish report")).toHaveLength(1);
      pending = false;
      events.emit("plugin.clawsquads.approval-settled", { squadId: "studio" });
      await vi.waitFor(() => expect(findByText(container, "Publish report")).toHaveLength(0));
    } finally {
      handle.dispose();
      dispose();
    }
  });

  it("hides Guard KPI on unsandboxed host runtime squads with zero guard blocks", async () => {
    const { container } = createDom();
    const panels = new Map<string, { mount: Function }>();
    const noop = () => () => {};
    const host = makeHost({
      request: vi.fn(async () => ({
        matched: true,
        agentId: "atlas",
        squads: [{ id: "media", name: "Media", memberCount: 1, workflowCount: 0 }],
        squad: {
          id: "media", name: "Media", panelUrl: "/plugins/clawsquads/panel?squad=media", sandbox: { enabled: false },
          members: [{ id: "atlas", name: "Atlas", emoji: null, tier: "coordinator", role: "Orchestrator", domain: null, known: true }],
          ephemerals: [], workflows: [],
          live: { cardsRunning: 0, cardsQueued: 18, cardsReview: 0, cardsBlocked: 0, cardsDone: 0, guardBlocked: 0, activeCards: [] },
        },
      })),
      ui: {
        registerNoticeView: noop,
        registerPanel: (p: { id: string; mount: Function }) => { panels.set(p.id, p); return noop(); },
        registerAccessory: noop,
        registerWidget: noop,
      },
    });
    const dispose = activate(host);
    const handle = panels.get("squad")!.mount(container, {
      host, signal: new AbortController().signal, props: { agentId: "atlas", sessionKey: "agent:atlas:main" },
    });
    await vi.waitFor(() => expect(findByText(container, "18")).toHaveLength(1));
    expect(findByText(container, "Running")).toHaveLength(1);
    expect(findByText(container, "Queued")).toHaveLength(1);
    expect(findByText(container, "In flight")).toHaveLength(0);
    expect(findByText(container, "Guard")).toHaveLength(0);
    handle.dispose();
    dispose();
  });

  it("workflow-dag widget honors widget.props.workflowId and switches workflows via <select>", async () => {
    const { container, Event } = createDom();
    const widgets = new Map<string, { id: string; label: string; mount: Function }>();
    const host = makeHost({
      request: vi.fn(async (method: string) => {
        if (method === "clawsquads.squad.status") {
          return { squad: { id: "studio", name: "Studio", panelUrl: "/plugins/clawsquads/panel?squad=studio", members: [], ephemerals: [], workflows: [], live: null } };
        }
        if (method === "clawsquads.workflows.list") {
          return {
            squadId: "studio",
            workflows: [
              { id: "wf-a", name: "Alpha", goal: "First pipeline", waves: [["s1"]], steps: [{ id: "s1", title: "Draft", runner: "lead" }] },
              { id: "wf-b", name: "Beta", goal: "Second pipeline", waves: [["s2"]], steps: [{ id: "s2", title: "Render", runner: "lead" }] },
            ],
          };
        }
        return {};
      }),
      ui: {
        registerNoticeView: () => () => {},
        registerPanel: () => () => {},
        registerAccessory: () => () => {},
        registerWidget: (w: { id: string; label: string; mount: Function }) => { widgets.set(w.id, w); return () => widgets.delete(w.id); },
        openPanel: vi.fn(),
      },
    });
    const dispose = activate(host);
    const ctx = {
      host, signal: new AbortController().signal,
      props: { widget: { name: "workflow-dag", props: { squadId: "studio", workflowId: "wf-b" } } },
      presented: true, mountDefault: () => () => {},
    };
    const handle = widgets.get("workflow-dag")!.mount(container, ctx);

    await vi.waitFor(() => expect(findByText(container, "Second pipeline")).toHaveLength(1));
    const picker = container.querySelector<HTMLSelectElement>("select")!;
    expect([...picker.querySelectorAll("option")].map((o) => o.value)).toEqual(["wf-a", "wf-b"]);

    picker.querySelectorAll("option").forEach((option) => { option.selected = option.value === "wf-a"; });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    expect(findByText(container, "First pipeline")).toHaveLength(1);
    expect(findByText(container, "Start Alpha")).toHaveLength(1);

    handle.update(ctx);
    await vi.waitFor(() => expect(findByText(container, "First pipeline")).toHaveLength(1));
    handle.dispose();
    dispose();
  });

  it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("lines the header chip up with the session title and gives a hidden chip no room, in Chrome", async ({ onTestFinished }) => {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    const page = await browser.newPage({ viewport: { width: 1100, height: 400 } });
    onTestFinished(async () => { await page.close(); await browser.close(); }, 30_000);
    const css = fs.readFileSync(path.join(repoRoot, "src/control-ui/native/index.css"), "utf8");
    const hostCss = "body { margin: 0; } openclaw-plugin-contributions { display: contents; } "
      + ".chat-pane__header { display: flex; align-items: center; min-height: 44px; padding-inline: 12px 8px; } "
      + ".chat-pane__session-title { padding: 8px; border: 0; font: 500 13px system-ui; }";
    await page.setContent("<style>" + hostCss + "</style><style>" + css + "</style>"
      + '<div class="sidebar-region__header"><div class="chat-pane__header"><button class="chat-pane__session-title">'
      + '<span class="chat-pane__session-title-text">Main session</span></button></div>'
      + '<openclaw-plugin-contributions><button type="button" class="cs-native-header-chip">Squad · Media</button></openclaw-plugin-contributions></div>');
    const measure = () => page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      return {
        chipLeft: box(".cs-native-header-chip").left,
        titleLeft: box(".chat-pane__session-title-text").left,
        regionHeight: box(".sidebar-region__header").height,
        headerHeight: box(".chat-pane__header").height,
      };
    });
    const shown = await measure();
    expect(shown.chipLeft).toBe(shown.titleLeft);
    expect(shown.regionHeight).toBeGreaterThan(shown.headerHeight);
    await page.evaluate(() => { document.querySelector<HTMLElement>(".cs-native-header-chip")!.hidden = true; });
    const hidden = await measure();
    expect(hidden.regionHeight).toBe(hidden.headerHeight);
  });
});
