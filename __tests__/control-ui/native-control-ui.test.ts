import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { activate } from "../../src/control-ui/native/entry.js";
import { mountSquadPanel } from "../../src/control-ui/native/squad-panel.js";
import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const noop = () => () => {};
const ignoredUiRegistrations = { registerNoticeView: noop, registerNavigation: noop };

type FakeNode = {
  tagName: string;
  className: string;
  textContent: string;
  type: string;
  value: string;
  placeholder: string;
  href: string;
  target: string;
  rel: string;
  hidden: boolean;
  disabled: boolean;
  selected: boolean;
  children: FakeNode[];
  attrs: Record<string, string>;
  listeners: Record<string, Array<(ev: unknown) => unknown>>;
  style: { props: Record<string, string>; setProperty: (k: string, v: string) => void; removeProperty: (k: string) => void };
  classList: {
    set: Set<string>;
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    contains: (cls: string) => boolean;
  };
  append: (...nodes: FakeNode[]) => void;
  replaceChildren: (...nodes: FakeNode[]) => void;
  remove: () => void;
  focus: () => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  addEventListener: (event: string, cb: (ev: unknown) => unknown) => void;
  removeEventListener: (event: string, cb: (ev: unknown) => unknown) => void;
};

function makeNode(tag: string): FakeNode {
  const clsSet = new Set<string>();
  const styleProps: Record<string, string> = {};
  const node: FakeNode = {
    tagName: tag.toUpperCase(),
    className: "",
    textContent: "",
    type: "",
    value: "",
    placeholder: "",
    href: "",
    target: "",
    rel: "",
    hidden: false,
    disabled: false,
    selected: false,
    children: [],
    attrs: {},
    listeners: {},
    style: {
      props: styleProps,
      setProperty(k, v) {
        styleProps[k] = v;
      },
      removeProperty(k) {
        delete styleProps[k];
      },
    },
    classList: {
      set: clsSet,
      add(...cls) {
        for (const c of cls) clsSet.add(c);
      },
      remove(...cls) {
        for (const c of cls) clsSet.delete(c);
      },
      contains(c) {
        return clsSet.has(c);
      },
    },
    append(...nodes) {
      node.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      node.children = [...nodes];
    },
    remove() {},
    focus() {},
    setAttribute(k, v) {
      node.attrs[k] = v;
    },
    getAttribute(k) {
      return node.attrs[k] ?? null;
    },
    addEventListener(event, cb) {
      (node.listeners[event] ??= []).push(cb);
    },
    removeEventListener(event, cb) {
      node.listeners[event] = (node.listeners[event] ?? []).filter((f) => f !== cb);
    },
  };
  return node;
}

function findAll(root: FakeNode, pred: (n: FakeNode) => boolean, out: FakeNode[] = []): FakeNode[] {
  if (pred(root)) out.push(root);
  for (const child of root.children) findAll(child, pred, out);
  return out;
}

describe("native Control UI plugin", () => {
  it("shows a shared model without chat or assignment controls and removes it when access ends", async () => {
    const prevDoc = globalThis.document;
    globalThis.document = { createElement: (tag: string) => makeNode(tag) } as unknown as Document;
    const controller = new AbortController();
    try {
      const container = makeNode("div");
      const member = { id: "scout", name: "Scout", role: "research", homeSquad: "research", model: "provider/search" };
      const squad = { id: "studio", name: "Studio", members: [member], workflows: [], ephemerals: [] };
      let refresh!: (value: unknown) => void;
      const status = new Promise(resolve => { refresh = resolve; });
      mountSquadPanel(container as unknown as HTMLElement, {
        host: { connection: { canWrite: true, canGrant: true }, onEvent: () => () => {},
          request: async (method: string) => method === "clawsquads.squad.status" ? status : { squad, squads: [] } },
        props: { agentId: "scout" }, signal: controller.signal,
      } as unknown as Parameters<typeof mountSquadPanel>[1]);
      const models = () => findAll(container, node => node.textContent === "search");
      await vi.waitFor(() => expect(models()).toHaveLength(1));
      expect(findAll(container, node => node.attrs["aria-label"]?.includes("Scout") || node.value === "scout")).toHaveLength(0);
      refresh({ squad: { ...squad, members: [] } });
      await vi.waitFor(() => expect(models()).toHaveLength(0));
    } finally {
      controller.abort();
      globalThis.document = prevDoc;
    }
  });

  it("keeps a newer widget target when an older squad request finishes last", async () => {
    const prevDoc = globalThis.document;
    globalThis.document = { createElement: (tag: string) => makeNode(tag) } as unknown as Document;
    try {
      const widgets = new Map<string, Function>();
      let resolveOld!: (reply: unknown) => void;
      const oldReply = new Promise((resolve) => { resolveOld = resolve; });
      const payload = (id: string) => ({
        squad: { id, name: id, members: [], workflows: [] },
      });
      const host = {
        connection: { canWrite: true, canGrant: true },
        onEvent: noop,
        request: (_method: string, params: { squadId: string }) =>
          params.squadId === "First squad" ? oldReply : Promise.resolve(payload(params.squadId)),
        ui: {
          ...ignoredUiRegistrations,
          registerPanel: noop,
          registerAccessory: noop,
          registerWidget: (widget: { id: string; mount: Function }) => {
            widgets.set(widget.id, widget.mount);
            return () => widgets.delete(widget.id);
          },
        },
      } as unknown as ControlUiHost;
      const dispose = activate(host);
      const container = makeNode("div");
      const signal = new AbortController().signal;
      const context = (squadId: string) => ({ host, signal, props: { widget: { name: "overview", props: { squadId } } } });
      const handle = widgets.get("squad-overview")!(container, context("First squad"));
      handle.update(context("Second squad"));
      await vi.waitFor(() => expect(findAll(container, (node) => node.textContent === "Second squad")).toHaveLength(1));
      resolveOld(payload("First squad"));
      await oldReply;
      expect(findAll(container, (node) => node.textContent === "Second squad")).toHaveLength(1);
      expect(findAll(container, (node) => node.textContent === "First squad")).toHaveLength(0);
      handle.dispose();
      dispose();
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it("lets the host theme paint an OpenClaw Native squad and paints a squad's own skin over it", async () => {
    const css = fs.readFileSync(path.join(repoRoot, "src/control-ui/native/index.css"), "utf8");
    const root = css.slice(css.indexOf(".cs-native-root {"), css.indexOf("}", css.indexOf(".cs-native-root {")));
    for (const [own, host] of [["bg", "bg"], ["tile", "bg-elevated"], ["ink", "text-strong"], ["dim", "muted"], ["gold", "accent"], ["lime", "ok"], ["red", "danger"], ["on-accent", "primary-foreground"], ["radius", "radius-md"]]) {
      expect(root).toMatch(new RegExp("--cs-" + own + ": var\\(--" + host + ", [^)]+\\);"));
    }
    expect(root).toContain("font-family: var(--font-body, ");
    const prevDoc = globalThis.document;
    globalThis.document = { createElement: (tag: string) => makeNode(tag) } as unknown as Document;
    try {
      const widgets = new Map<string, Function>();
      const skins: Record<string, unknown> = {
        native: { id: "openclaw", label: "OpenClaw Native", tokens: { bg: "#0b0d12", gold: "#5b8cff" }, shape: { radius: "md" } },
        camp: { id: "campfire", label: "Campfire", tokens: { bg: "#120e24", gold: "#ffc857" }, shape: { radius: "lg" } },
      };
      const host = {
        connection: { canWrite: true, canGrant: true },
        onEvent: noop,
        request: (_method: string, params: { squadId: string }) => Promise.resolve({ squad: { id: params.squadId, name: params.squadId, members: [], workflows: [], skin: skins[params.squadId] } }),
        ui: { ...ignoredUiRegistrations, registerPanel: noop, registerAccessory: noop, registerWidget: (widget: { id: string; mount: Function }) => { widgets.set(widget.id, widget.mount); return () => widgets.delete(widget.id); } },
      } as unknown as ControlUiHost;
      const dispose = activate(host);
      const container = makeNode("div");
      const signal = new AbortController().signal;
      const context = (squadId: string) => ({ host, signal, props: { widget: { name: "overview", props: { squadId } } } });
      const handle = widgets.get("squad-overview")!(container, context("camp"));
      await vi.waitFor(() => expect(findAll(container, (node) => node.textContent === "camp")).toHaveLength(1));
      const painted = findAll(container, (node) => Object.keys(node.style.props).length > 0);
      expect(painted).toHaveLength(1);
      expect(painted[0]!.style.props).toMatchObject({ "--cs-bg": "#120e24", "--cs-gold": "#ffc857", "--cs-on-accent": "#1f1600" });
      expect(painted[0]!.style.props["--cs-radius"]).toBeDefined();
      handle.update(context("native"));
      await vi.waitFor(() => expect(findAll(container, (node) => node.textContent === "native")).toHaveLength(1));
      expect(findAll(container, (node) => Object.keys(node.style.props).some((k) => k.startsWith("--cs-")))).toHaveLength(0);
      handle.dispose();
      dispose();
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it("registers ClawSquads navigation, Squad panel, header chip and dashboard widgets, and dispatches dashboard.design", async () => {
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: (tag: string) => makeNode(tag),
    } as unknown as Document;

    try {
      const panels = new Map<string, { id: string; label: string; icon?: string; mount: Function }>();
      const accessories = new Map<string, { id: string; placement: string; mount: Function }>();
      const widgets = new Map<string, { id: string; label: string; mount: Function }>();
      const requests: Array<{ method: string; params?: Record<string, unknown> }> = [];
      const unregisterNavigation = vi.fn();
      const registerNavigation = vi.fn(() => unregisterNavigation);
      let approvedOnce = false;
      const events = new EventEmitter();

      const host = {
        connection: { canGrant: true, canWrite: true },
        onEvent(event: string, listener: (payload: unknown) => void) {
          events.on(event, listener);
          return () => { events.off(event, listener); };
        },
        request: vi.fn(async (method: string, params?: Record<string, unknown>) => {
          requests.push({ method, params });
          if (method === "clawsquads.squad.forSession" || method === "clawsquads.squad.status") {
            const cold = params?.preferCachedLive === true;
            return {
              matched: true,
              agentId: "director",
              squads: [{ id: "studio", name: "Creative Studio", memberCount: 2, workflowCount: 1 }],
              squad: {
                id: "studio",
                name: "Creative Studio",
                panelUrl: "/plugins/clawsquads/panel?squad=studio",
                skin: { id: "campfire", label: "Campfire", tokens: { bg: "#1b1440", gold: "#ffc857" }, shape: { radius: "lg" } },
                sandbox: { enabled: true, backend: "openshell" },
                members: [
                  { id: "director", name: "Director", emoji: "🎬", tier: "coordinator", role: "planner", domain: null, model: "google/gemini-4-neon", laneCount: 1, known: true },
                  { id: "writer", name: "Writer", emoji: null, tier: "specialist", role: "writer", domain: null, model: cold ? null : "anthropic/claude-sonnet-5-5", laneCount: 0, known: !cold },
                ],
                ephemerals: [
                  { id: "mix-check", name: "Echo", role: "Mixer", purpose: "Check audio sync", emoji: null, owner: "director", domain: "audio", model: "google/gemini-4-hydrogen", toolCount: 3 },
                ],
                workflows: [{
                  id: "launch-reel",
                  name: "Launch reel",
                  goal: "Ship it",
                  project: null,
                  stepCount: 2,
                  waves: [["script"], ["cut"]],
                  hasApproval: true,
                  latestGrade: { id: "g-1", runNumber: 1, overallScore: 88, auditorModel: "openai/gpt-5.4", impartiality: "cross-provider-elite", scoredAt: 1000 },
                }],
                ...(cold ? {} : approvedOnce
                  ? { approvalError: "Workboard is taking too long to respond." }
                  : { pendingApprovals: [{ workflowId: "launch-reel", stepId: "cut", cardId: "card-cut", run: 1, revision: "rev", updatedAt: 42, title: "Publish reel", prompt: "Approve final cut?", agentId: "director" }] }),
                live: cold
                  ? null
                  : {
                      cardsRunning: 1,
                      cardsQueued: 2,
                      cardsReview: 0,
                      cardsBlocked: 0,
                      cardsDone: 2,
                      guardBlocked: 0,
                      activeCards: [
                        { id: "c-1", title: "Mix chorus", status: "running", agentId: "director", updatedAt: 100 },
                        { id: "c-2", title: "Lock brief", status: "todo", agentId: "director", updatedAt: 90 },
                      ],
                    },
              },
            };
          }
          if (method === "clawsquads.workflow.approve") {
            approvedOnce = true;
            return { ok: true, approved: { stepId: "cut", run: 1 }, startFailures: [{ stepId: "cut", error: "Member is unavailable" }] };
          }
          if (method === "clawsquads.dashboard.design") {
            return { ok: true, coordinatorId: "director" };
          }
          if (method === "clawsquads.dashboard.seed") {
            return { ok: true, skipped: false, createdTab: true, placedWidgets: ["squad-overview", "workflow-dag"], tabId: "squad" };
          }
          if (method === "clawsquads.workflow.start") {
            return { started: [], pendingApprovals: [{ title: "Publish reel" }] };
          }
          return { ok: true };
        }),
        sessions: {
          normalizeKey: (key: string) => key,
          rows: [{ key: "agent:director:main", agentId: "director", sessionId: "sid-dir", lifecycleRevision: 1 }],
          create: vi.fn(async () => "agent:director:chat"),
          open: vi.fn(),
        },
        ui: {
          registerNavigation,
          registerPanel: (p: { id: string; label: string; icon?: string; mount: Function }) => {
            panels.set(p.id, p);
            return () => panels.delete(p.id);
          },
          registerAccessory: (a: { id: string; placement: string; mount: Function }) => {
            accessories.set(a.id, a);
            return () => accessories.delete(a.id);
          },
          registerNoticeView: () => () => {},
          registerWidget: (w: { id: string; label: string; mount: Function }) => {
            widgets.set(w.id, w);
            return () => widgets.delete(w.id);
          },
          openPanel: vi.fn(),
        },
      } as unknown as ControlUiHost;

      const dispose = activate(host);
      expect(registerNavigation).toHaveBeenCalledExactlyOnceWith({
        id: "clawsquads", label: "ClawSquads", page: { id: "clawsquads" },
      });
      expect(panels.has("squad")).toBe(true);
      expect(panels.get("squad")?.label).toBe("Squad");
      expect(panels.get("squad")?.icon).toBeUndefined();
      expect(accessories.get("squad-chip")?.placement).toBe("session-header");
      expect([...widgets.keys()].sort()).toEqual(["squad-overview", "workflow-dag"]);

      const container = makeNode("div");
      const ac = new AbortController();
      const handle = panels.get("squad")!.mount(container, {
        host,
        signal: ac.signal,
        props: { agentId: "director", sessionKey: "agent:director:main" },
        presented: true,
        mountDefault: () => () => {},
      });

      await vi.waitFor(() => expect(findAll(container, (n) => n.textContent === "Publish reel")).toHaveLength(1));
      expect(requests).toContainEqual({ method: "clawsquads.squad.status", params: { squadId: "studio" } });
      expect.soft(findAll(container, (n) => n.tagName === "A" && n.textContent === "View board")[0]?.href)
        .toBe("/plugins/clawsquads/panel?squad=studio#cabinet");
      expect(findAll(container, (n) => n.textContent === "claude-sonnet-5-5")).toHaveLength(1);
      expect(findAll(container, (n) => n.className.includes("cs-native-dot--ok"))).toHaveLength(2);

      const labels = findAll(container, (n) => n.tagName === "LABEL").map((n) => n.textContent);
      expect(labels).toContain("Want a different dashboard?");
      const designerInput = findAll(container, (n) => n.tagName === "INPUT" && n.placeholder.includes("Unleash your creativity"))[0];
      expect(designerInput).toBeDefined();
      expect(designerInput.placeholder).toBe("Unleash your creativity and design your ideal dashboard");

      const designerForm = findAll(container, (n) => n.tagName === "FORM" && n.className.includes("cs-native-designer"))[0];
      designerInput.value = "Show live video renders and audio waveforms";
      const event = "plugin.workboard.changed";
      events.emit(event, { epoch: "board", cardsRevision: 1 });
      events.emit(event, { epoch: "board", cardsRevision: 3 });
      events.emit(event, { epoch: "board", cardsRevision: 2 });
      await vi.waitFor(() => expect(requests.filter(({ params }) => params?.workboardChange)).toEqual([{
        method: "clawsquads.squad.status", params: { squadId: "studio", workboardChange: { epoch: "board", cardsRevision: 3 } },
      }]));
      expect(findAll(container, (node) => node === designerInput)).toHaveLength(1);
      await designerForm.listeners.submit[0]({ preventDefault() {} });

      expect(requests).toContainEqual({
        method: "clawsquads.dashboard.design",
        params: {
          squadId: "studio",
          prompt: "Show live video renders and audio waveforms",
          session: { sessionKey: "agent:director:main", agentId: "director", sessionId: "sid-dir", lifecycleRevision: 1 },
        },
      });

      const run = findAll(container, (n) => n.tagName === "BUTTON" && n.textContent === "Run")[0];
      await run.listeners.click[0]({});
      expect(requests).toContainEqual({
        method: "clawsquads.workflow.start",
        params: {
          squadId: "studio",
          workflowId: "launch-reel",
          session: { sessionKey: "agent:director:main", agentId: "director", sessionId: "sid-dir", lifecycleRevision: 1 },
        },
      });
      expect(findAll(container, (n) => n.textContent === "Approval required: Publish reel.")).toHaveLength(1);

      const seedBtn = findAll(container, (n) => n.tagName === "BUTTON" && n.textContent === "Seed dashboard")[0];
      expect(seedBtn).toBeUndefined();
      expect(findAll(container, (n) => n.textContent === "Running")).toHaveLength(2);
      expect(findAll(container, (n) => n.textContent === "Queued")).toHaveLength(2);
      expect(findAll(container, (n) => n.textContent === "Guard")).toHaveLength(1);
      expect(findAll(container, (n) => n.textContent === "Mix chorus")).toHaveLength(1);
      expect(findAll(container, (n) => n.textContent === "Lock brief")).toHaveLength(1);
      expect(findAll(container, (n) => n.textContent === "gemini-4-neon")).toHaveLength(1);
      expect(findAll(container, (n) => n.textContent === "1 lane")).toHaveLength(1);
      expect(findAll(container, (n) => n.textContent === "On-demand profiles")).toHaveLength(1);
      expect(findAll(container, (n) => n.textContent === "3 tools")).toHaveLength(1);
      expect(findAll(container, (n) => n.textContent === "Echo")).toHaveLength(1);

      expect(findAll(container, (n) => n.textContent === "Crew")).toHaveLength(0);
      expect(findAll(container, (n) => n.textContent === "Members")).toHaveLength(2);

      const chatBtn = findAll(container, (n) => n.tagName === "BUTTON" && n.textContent === "Chat")[0];
      chatBtn.listeners.click[0]({});
      expect(host.sessions.create).not.toHaveBeenCalled();
      expect(host.sessions.open).toHaveBeenCalledWith({ sessionKey: "agent:director:main", agentId: "director" });

      const newChatBtn = findAll(container, (n) => n.tagName === "BUTTON" && n.textContent === "New")[0];
      await newChatBtn.listeners.click[0]({});
      expect(host.sessions.create).toHaveBeenCalledWith({ agentId: "director", label: "Director" });
      expect(host.sessions.open).toHaveBeenCalledWith({ sessionKey: "agent:director:chat", agentId: "director" });

      const approveBtn = findAll(container, (n) => n.tagName === "BUTTON" && n.textContent === "Approve")[0];
      expect(approveBtn).toBeDefined();
      await approveBtn.listeners.click[0]({});
      expect(requests).toContainEqual({
        method: "clawsquads.workflow.approve",
        params: { squadId: "studio", workflowId: "launch-reel", stepId: "cut", cardId: "card-cut", run: 1, revision: "rev", updatedAt: 42 },
      });
      await vi.waitFor(() => expect(findAll(container, (n) => n.textContent === "Approved Publish reel. cut: Member is unavailable")).toHaveLength(1));
      await vi.waitFor(() => expect(findAll(container, (n) => n.textContent === "Workboard is taking too long to respond.")).toHaveLength(1));
      // Non-destructive refresh keeps the dashboard designer element mounted across gate approval, Grade, Run, and rating submit.
      expect(findAll(container, (node) => node === designerInput)).toHaveLength(1);

      handle.dispose();
      expect(events.listenerCount(event)).toBe(0);
      dispose();
      expect(unregisterNavigation).toHaveBeenCalledOnce();
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it("shows recent results next to the blocker and sends a decision to the same OpenClaw request", async () => {
    const prevDoc = globalThis.document;
    globalThis.document = { createElement: (tag: string) => makeNode(tag) } as unknown as Document;
    try {
      const panels = new Map<string, { mount: Function }>();
      const request = vi.fn(async () => ({
        matched: true, agentId: "writer", squads: [],
        squad: {
          id: "studio", name: "Studio", members: [{ id: "writer", name: "Editor" }], workflows: [], ephemerals: [],
          live: { cardsRunning: 0, cardsQueued: 0, cardsReview: 0, cardsBlocked: 1, cardsDone: 5, guardBlocked: 0,
            activeCards: [{ id: "blocked", status: "blocked", title: "Save receipts", agentId: "writer", updatedAt: 120,
              result: "Export still running", approvalId: "plugin:retry" }],
            recent: [{ id: "done", status: "done", title: "Publish", agentId: "writer", updatedAt: 110, result: "Two items published" }],
          },
        },
      }));
      const host = { request, connection: { canGrant: true, canWrite: true }, onEvent: noop, ui: {
        ...ignoredUiRegistrations,
        registerPanel: (p: { id: string; mount: Function }) => { panels.set(p.id, p); return noop(); },
        registerAccessory: noop, registerWidget: noop,
      } } as unknown as ControlUiHost;
      const dispose = activate(host);
      const container = makeNode("div");
      const handle = panels.get("squad")!.mount(container, {
        host, signal: new AbortController().signal, props: { agentId: "writer", sessionKey: "agent:writer:main" },
      });
      const find = (text: string) => findAll(container, (n) => n.textContent === text);
      await vi.waitFor(() => expect(find("Two items published")).toHaveLength(1));
      expect(find("Export still running")).toHaveLength(1);
      expect(request).toHaveBeenCalledTimes(1);
      await find("Retry once")[0]!.listeners.click![0]!({});
      expect(request).toHaveBeenLastCalledWith("clawsquads.card.retry", { squadId: "studio", cardId: "blocked", expectedUpdatedAt: 120 });
      expect(find("Retrying")).toHaveLength(1);
      handle.dispose();
      dispose();
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it("removes a Direct approval after the plugin settles it without a Workboard event", async () => {
    const prevDoc = globalThis.document;
    globalThis.document = { createElement: (tag: string) => makeNode(tag) } as unknown as Document;
    try {
      const panels = new Map<string, { mount: Function }>();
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
      const host = { request, connection: { canGrant: true, canWrite: true }, onEvent(event: string, listener: (payload: unknown) => void) {
        events.on(event, listener);
        return () => events.off(event, listener);
      }, ui: {
        ...ignoredUiRegistrations,
        registerPanel: (p: { id: string; mount: Function }) => { panels.set(p.id, p); return noop(); },
        registerAccessory: noop, registerWidget: noop,
      } } as unknown as ControlUiHost;
      const dispose = activate(host);
      const container = makeNode("div");
      const handle = panels.get("squad")!.mount(container, {
        host, signal: new AbortController().signal, props: { agentId: "writer", sessionKey: "agent:writer:main" },
      });
      const gate = () => findAll(container, (node) => node.textContent === "Publish report");
      try {
        await vi.waitFor(() => expect(gate()).toHaveLength(1));
        events.emit("plugin.approval.resolved", { id: "plugin:publish" });
        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
        expect(gate()).toHaveLength(1);
        pending = false;
        events.emit("plugin.clawsquads.approval-settled", { squadId: "studio" });
        await vi.waitFor(() => expect(gate()).toHaveLength(0));
      } finally {
        handle.dispose();
        dispose();
      }
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it("hides Guard KPI on unsandboxed host runtime squads with zero guard blocks", async () => {
    const prevDoc = globalThis.document;
    globalThis.document = { createElement: (tag: string) => makeNode(tag) } as unknown as Document;
    try {
      const panels = new Map<string, { mount: Function }>();
      const host = {
        onEvent: noop,
        connection: { canWrite: true, canGrant: true },
        request: vi.fn(async () => ({
          matched: true,
          agentId: "atlas",
          squads: [{ id: "media", name: "Media", memberCount: 1, workflowCount: 0 }],
          squad: {
            id: "media",
            name: "Media",
            panelUrl: "/plugins/clawsquads/panel?squad=media",
            sandbox: { enabled: false },
            members: [{ id: "atlas", name: "Atlas", emoji: null, tier: "coordinator", role: "Orchestrator", domain: null, known: true }],
            ephemerals: [],
            workflows: [],
            live: { cardsRunning: 0, cardsQueued: 18, cardsReview: 0, cardsBlocked: 0, cardsDone: 0, guardBlocked: 0, activeCards: [] },
          },
        })),
        sessions: { create: vi.fn(), open: vi.fn() },
        ui: {
          ...ignoredUiRegistrations,
          registerPanel: (p: { id: string; mount: Function }) => { panels.set(p.id, p); return noop(); },
          registerAccessory: noop,
          registerWidget: noop,
        },
      } as unknown as ControlUiHost;
      const dispose = activate(host);
      const container = makeNode("div");
      const ac = new AbortController();
      const handle = panels.get("squad")!.mount(container, {
        host,
        signal: ac.signal,
        props: { agentId: "atlas", sessionKey: "agent:atlas:main" },
      });
      await vi.waitFor(() => expect(findAll(container, (n) => n.textContent === "18")).toHaveLength(1));
      expect(findAll(container, (n) => n.textContent === "Running")).toHaveLength(1);
      expect(findAll(container, (n) => n.textContent === "Queued")).toHaveLength(1);
      expect(findAll(container, (n) => n.textContent === "In flight")).toHaveLength(0);
      expect(findAll(container, (n) => n.textContent === "Guard")).toHaveLength(0);
      handle.dispose();
      dispose();
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it("workflow-dag widget honors widget.props.workflowId and switches workflows via <select>", async () => {
    const prevDoc = globalThis.document;
    globalThis.document = { createElement: (tag: string) => makeNode(tag) } as unknown as Document;
    try {
      const widgets = new Map<string, { id: string; label: string; mount: Function }>();
      const host = {
        connection: { canWrite: true, canGrant: true },
        onEvent: () => () => {},
        request: vi.fn(async (method: string) => {
          if (method === "clawsquads.squad.status") {
            return {
              squad: {
                id: "studio",
                name: "Studio",
                panelUrl: "/plugins/clawsquads/panel?squad=studio",
                members: [],
                ephemerals: [],
                workflows: [],
                live: null,
              },
            };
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
        sessions: { open: vi.fn(), create: vi.fn() },
        ui: {
          ...ignoredUiRegistrations,
          registerPanel: () => () => {},
          registerAccessory: () => () => {},
          registerWidget: (w: { id: string; label: string; mount: Function }) => {
            widgets.set(w.id, w);
            return () => widgets.delete(w.id);
          },
          openPanel: vi.fn(),
        },
      } as unknown as ControlUiHost;

      const dispose = activate(host);
      const container = makeNode("div");
      const ac = new AbortController();
      const ctx = {
        host,
        signal: ac.signal,
        props: { widget: { name: "workflow-dag", props: { squadId: "studio", workflowId: "wf-b" } } },
        presented: true,
        mountDefault: () => () => {},
      };
      const handle = widgets.get("workflow-dag")!.mount(container, ctx);

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(findAll(container, (n) => n.textContent === "Second pipeline")).toHaveLength(1);
      const picker = findAll(container, (n) => n.tagName === "SELECT")[0];
      expect(picker).toBeDefined();
      expect(findAll(picker, (n) => n.tagName === "OPTION").map((o) => o.value)).toEqual(["wf-a", "wf-b"]);

      picker.value = "wf-a";
      picker.listeners.change[0]({});
      expect(findAll(container, (n) => n.textContent === "First pipeline")).toHaveLength(1);
      expect(findAll(container, (n) => n.textContent === "Start Alpha")).toHaveLength(1);

      handle.update(ctx);
      await vi.waitFor(() => expect(findAll(container, (n) => n.textContent === "First pipeline")).toHaveLength(1));

      handle.dispose();
      dispose();
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("lines the header chip up with the session title and gives a hidden chip no room, in Chrome", async ({ onTestFinished }) => {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    const page = await browser.newPage({ viewport: { width: 1100, height: 400 } });
    onTestFinished(async () => { await page.close(); await browser.close(); }, 30_000);
    const css = fs.readFileSync(path.join(repoRoot, "src/control-ui/native/index.css"), "utf8");
    const host = "body { margin: 0; } openclaw-plugin-contributions { display: contents; } "
      + ".chat-pane__header { display: flex; align-items: center; min-height: 44px; padding-inline: 12px 8px; } "
      + ".chat-pane__session-title { padding: 8px; border: 0; font: 500 13px system-ui; }";
    await page.setContent("<style>" + host + "</style><style>" + css + "</style>"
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
