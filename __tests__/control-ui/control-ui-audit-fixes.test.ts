import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";
import { CLAWSQUADS_GATEWAY_METHODS, registerSquadGatewayMethods, type SquadGatewayMethodDeps } from "../../src/control-ui/gateway-methods.js";
import { workSection } from "../../src/control-ui/native/session-work.js";
import { mountOverviewWidget } from "../../src/control-ui/native/overview-widget.js";
import type { SquadPayload } from "../../src/control-ui/native/payloads.js";
import { renderPanelHtml } from "../../src/control-ui/panel/panel-html.js";
import type { PanelSnapshot } from "../../src/control-ui/panel/panel-data.js";
import { PANEL_ACTION_PATH, PANEL_PATH, registerControlUiPanel } from "../../src/control-ui/register.js";
import { openLedger } from "../../src/ledger/store.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { SquadRegistry } from "../../src/squad/squad-registry.js";
import { createInternalBoardPort } from "../../src/workboard/adapters/index.js";
import { workflowLinkOfCard } from "../../src/workflow/workflow-card-link.js";
import { latestWorkflowCards, pendingWorkflowApprovals } from "../../src/workflow/workflow-run.js";
import { testLedger } from "../helpers/live-data-fixtures.js";
import { fakeRes, harness as routeHarness, req } from "../helpers/panel-route-harness.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { loadTab } from "../helpers/tab-script.js";

const tempRoots: string[] = [];

afterEach(async () => {
  while (tempRoots.length) await fs.rm(tempRoots.pop()!, { recursive: true, force: true });
});

async function makeTempDir(prefix: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function manifest(overrides: Partial<SquadManifest> = {}): SquadManifest {
  return {
    schemaVersion: 1, id: "studio", name: "Studio",
    sharedDir: "/tmp/studio/shared", privateRoot: "/tmp/studio/private", sharedMount: "/squad",
    coordinator: { id: "lead", role: "lead", identity: { name: "Lead" } },
    specialists: [{ id: "writer", role: "writer", domain: "copy", identity: { name: "Writer" } }],
    ephemerals: [], sandbox: { enabled: false },
    ...overrides,
  };
}

function panelSnapshot(m: SquadManifest, extra: Record<string, unknown> = {}): PanelSnapshot {
  return {
    configured: true, manifestPath: "/tmp/studio.json", manifest: m,
    squads: [{ id: m.id, name: m.name ?? m.id }], squadsDir: "/tmp", presets: [],
    team: { name: m.name ?? m.id },
    squad: { id: m.id, name: m.name ?? m.id, sharedDir: m.sharedDir, sharedMount: m.sharedMount ?? "/squad", sharedState: "present", sandboxEnabled: false },
    members: [
      { id: m.coordinator.id, tier: "coordinator", role: m.coordinator.role ?? "lead", source: "agent", workspaceState: "present", provisioned: true, displayName: "Lead" },
      ...m.specialists.map((s) => ({ id: s.id, tier: "specialist" as const, role: s.role ?? "writer", source: "agent" as const, workspaceState: "present" as const, provisioned: true, displayName: s.identity?.name ?? s.id })),
    ],
    ephemerals: [], domains: [], scopes: [{ label: "squad", factCount: 0 }],
    memoryDir: "/tmp/studio/private/.memory",
    graph: { width: 400, height: 300, nodes: [], edges: [], domains: [] },
    archetypes: [], skins: [], dashboards: [], dashboardsEnabled: [], dashboardsSkipped: [],
    doctor: [], workboard: { boardId: m.id, path: `/workboard/${m.id}` },
    nonce: "n0", readToken: "r0", installed: true,
    ...extra,
  } as PanelSnapshot;
}

function loadConfiguredTab(snapshot: PanelSnapshot, overrides: Record<string, unknown> = {}) {
  const tab = loadTab({ SNAPSHOT: snapshot, ...overrides });
  tab.document.body.innerHTML = parseHTML(renderPanelHtml(snapshot)).document.body.innerHTML;
  return tab;
}

function fakePluginApi(): OpenClawPluginApi {
  return {
    registerHttpRoute: () => {}, on: () => {},
    session: { controls: { registerControlUiDescriptor: () => {} } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
}

describe("control-ui audit fixes", () => {
  it("landOnReady redirects via reopenOnSquad when SNAPSHOT.configured === false and preserves ready marker", async () => {
    const reopenOnSquad = vi.fn();
    const switchSquad = vi.fn();
    const go = vi.fn();
    const tab = loadTab({
      SNAPSHOT: { configured: false, squads: [], errors: [], nonce: "n", readToken: "r" },
      reopenOnSquad, switchSquad, go, toast: vi.fn(),
    });
    tab.state.up = { phase: "done" };
    tab.state.proposalOpen = true;
    await tab.landOnReady("new-squad");
    expect(tab.state.up).toBeNull();
    expect(tab.state.proposalOpen).toBe(false);
    expect(tab.window.name).toBe("clawsquads-ready:new-squad");
    expect(reopenOnSquad).toHaveBeenCalledWith("new-squad", "#fight");
    expect(switchSquad).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();

    const failTab = loadTab({
      SNAPSHOT: panelSnapshot(manifest()),
      reopenOnSquad: vi.fn(),
      switchSquad: vi.fn(async () => { failTab.state.errors = ["could not load squad s2: HTTP 500"]; }),
      go: vi.fn(), toast: vi.fn(),
    });
    await failTab.landOnReady("s2");
    expect(failTab.toast).toHaveBeenCalledWith("could not load squad s2: HTTP 500", "err");
    expect(failTab.go).not.toHaveBeenCalled();
  });

  it("currentForm returns null when state.cardView is active and openCard clears state.node", () => {
    const tab = loadConfiguredTab(panelSnapshot(manifest()));
    tab.state.node = "writer";
    tab.state.teachFor = "old";
    tab.state.teachResult = "old";
    tab.state.teachGoal = "old";
    tab.state.teachEvidence = "old";

    expect(tab.currentForm()).not.toBeNull();
    tab.openCard("card-1");
    expect(tab.state.cardView).toBe("card-1");
    expect(tab.state.node).toBeNull();
    expect(tab.state.teachGoal).toBeNull();
    expect(tab.state.teachEvidence).toBeNull();
    expect(tab.currentForm()).toBeNull();
  });

  it("decideCard approves a review card and retries a blocked card on a real local-only internal board", async () => {
    const dir = await makeTempDir("audit-local-decide-");
    const localManifest = manifest({
      id: "local-decide",
      modelRouting: "local-only",
      board: { adapter: "internal" },
      coordinator: { id: "lead", role: "lead", model: "ollama/llama3", identity: { name: "Lead" } },
      specialists: [{ id: "writer", role: "writer", domain: "copy", model: "ollama/llama3", identity: { name: "Writer" } }],
    });
    const registry = createStaticRegistry([{ id: localManifest.id, path: path.join(dir, "studio.json"), manifest: localManifest }]);
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));
    const port = createInternalBoardPort({
      run: async () => ({ code: 0, stdout: JSON.stringify({ result: { payloads: [{ text: "retried ok" }] } }), stderr: "" }),
    });
    try {
      await port.upsertBoard({ id: localManifest.id, name: "Studio" });
      const reviewCreated = await port.createCard({ boardId: localManifest.id, title: "Approve copy", agentId: "writer", status: "review" });
      const blockedCreated = await port.createCard({ boardId: localManifest.id, title: "Retry copy", agentId: "writer", status: "blocked" });
      expect(reviewCreated.ok && blockedCreated.ok).toBe(true);
      if (!reviewCreated.ok || !blockedCreated.ok) return;
      const reviewCard = await port.showCard(reviewCreated.value.cardId);
      const blockedCard = await port.showCard(blockedCreated.value.cardId);
      expect(reviewCard.ok && blockedCard.ok).toBe(true);
      if (!reviewCard.ok || !blockedCard.ok) return;

      const localRoute = { model: "ollama/llama3", utilityModel: "ollama/llama3", modelPolicy: { allow: ["ollama/llama3"] } };
      const panel = registerControlUiPanel(fakePluginApi(), {
        registry, ledger, lastSquadPath: path.join(dir, "last.json"),
        workflowProposalsDir: path.join(dir, "wf-proposals"), prewarm: false,
        hostConfig: {
          plugins: { entries: { workboard: { enabled: false } } },
          agents: { entries: { lead: { ...localRoute }, writer: { ...localRoute } } },
        },
        run: async (args) => {
          if (args[0] === "agents") return { code: 0, stdout: JSON.stringify([{ id: "lead" }, { id: "writer" }]), stderr: "" };
          if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [{ key: "ollama/llama3", local: true, available: true }] }), stderr: "" };
          return { code: 0, stdout: JSON.stringify({ result: { payloads: [{ text: "ok" }] } }), stderr: "" };
        },
      });

      const approved = await panel.decideCard(
        localManifest,
        { action: "card-approve", cardId: String(reviewCard.value.id), updatedAt: Number(reviewCard.value.updatedAt) },
        async () => true,
      );
      expect((approved as { errors?: string[] }).errors ?? []).toEqual([]);
      expect(approved.ok).toBe(true);
      const afterApprove = await port.showCard(String(reviewCard.value.id));
      expect(afterApprove.ok).toBe(true);
      if (afterApprove.ok) expect(afterApprove.value.status).toBe("done");

      const retried = await panel.decideCard(
        localManifest,
        { action: "card-retry", cardId: String(blockedCard.value.id), updatedAt: Number(blockedCard.value.updatedAt) },
        async () => true,
      );
      expect((retried as { errors?: string[] }).errors ?? []).toEqual([]);
      expect(retried.ok).toBe(true);
      const afterRetry = await port.showCard(String(blockedCard.value.id));
      expect(afterRetry.ok).toBe(true);
      if (afterRetry.ok) expect(afterRetry.value.status).not.toBe("blocked");
    } finally {
      ledger.close();
    }
  });

  it("action handler expires workshop and agent skill cache after real grade-suggestion skill_patch", async () => {
    const dir = await makeTempDir("audit-grade-evict-");
    const m = manifest({
      workflows: [{ id: "launch", name: "Launch", engine: "workboard", goal: "Ship", steps: [{ id: "script", title: "Draft", runner: "writer" }] }],
    });
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));
    const gradeId = "studio:launch:r1:evict";
    ledger.recordWorkflowGrade!({
      id: gradeId, squad: m.id, workflow: "launch", runNumber: 1, trigger: "on-demand",
      auditorModel: "openai/gpt-5.4", auditorProvider: "openai", impartiality: "cross-provider-elite",
      scoredAt: 1000, overallScore: 80, summary: "Tighten hook.",
      rubric: {
        quality: { score: 80, rationale: "ok" }, completeness: { score: 80, rationale: "ok" },
        efficiency: { score: 80, rationale: "ok" }, adherence: { score: 80, rationale: "ok" },
        reliability: { score: 80, rationale: "ok" },
      },
      metrics: {
        tasks: 1, completed: 1, failed: 0, firstPass: 1, sentBack: 0,
        tokens: 1000, inputTokens: 600, outputTokens: 400, cost: 0.01,
        durationMs: 100, toolCalls: 1, denials: 0, successRatePct: 100,
      },
      findings: [],
      suggestions: [
        { id: "s-skill", kind: "skill_patch", target: "writer", summary: "Tighten hook", rationale: "Faster read", skillName: "script-hooks", status: "pending" },
      ],
    });

    let skillReads = 0;
    const host = {
      listAgents: async () => [],
      agentSkills: async (agentId: string) => {
        if (agentId === "writer") skillReads += 1;
        return { ok: true as const, data: [{ name: "script-hooks", description: `rev-${skillReads}` }] };
      },
      agentSkillFiles: async () => [],
      libraryConfig: async () => ({ ok: true as const, data: {} }),
    };
    const now = Date.now();
    const { routes } = routeHarness(
      createStaticRegistry([{ id: m.id, path: path.join(dir, "studio.json"), manifest: m }]),
      {
        ledger, host: host as never,
        run: async (args, input) => {
          if (args[0] === "skills") {
            return { code: 0, stderr: "", stdout: JSON.stringify({
              changes: [{ skillName: "script-hooks", action: "patched", summary: "Tightened hook", createdAtMs: now + 60_000 }],
            }) };
          }
          const msg = args[0] === "infer" ? input ?? "" : args[args.indexOf("--message") + 1] ?? "";
          if (msg.includes("skill_workshop")) {
            return { code: 0, stderr: "", stdout: JSON.stringify({
              result: { payloads: [{ text: JSON.stringify({ skill: "script-hooks", action: "patched", summary: "Tightened hook" }) }] },
            }) };
          }
          if (args[0] === "agents") return { code: 0, stdout: JSON.stringify([]), stderr: "" };
          if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [] }), stderr: "" };
          return { code: 0, stdout: "{}", stderr: "" };
        },
      },
    );
    try {
      const get = routes.find((r) => r.path === PANEL_PATH)!;
      const post = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
      const initial = fakeRes();
      await get.handler(req("GET", PANEL_PATH), initial.io);
      const snap = JSON.parse(initial.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!) as { nonce: string; readToken: string };

      const ws1 = fakeRes();
      await get.handler(req("GET", `${PANEL_PATH}?workshop=1&squad=${m.id}&token=${encodeURIComponent(snap.readToken)}`), ws1.io);
      expect(ws1.res.statusCode).toBe(200);
      const readsAfterWarm = skillReads;
      expect(readsAfterWarm).toBeGreaterThan(0);

      const ws2 = fakeRes();
      await get.handler(req("GET", `${PANEL_PATH}?workshop=1&squad=${m.id}&token=${encodeURIComponent(snap.readToken)}`), ws2.io);
      expect(ws2.res.statusCode).toBe(200);
      expect(skillReads).toBe(readsAfterWarm);

      const applied = fakeRes();
      await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({
        nonce: snap.nonce, squad: m.id, action: "grade-suggestion",
        args: { gradeId, suggestionId: "s-skill", decision: "apply" },
      })), applied.io);
      expect(applied.res.statusCode).toBe(200);
      expect(JSON.parse(applied.res.body)).toMatchObject({ ok: true, kind: "skill_patch", member: "writer" });
      expect(ledger.getWorkflowGrade!(gradeId)?.suggestions[0]?.status).toBe("applied");

      const ws3 = fakeRes();
      await get.handler(req("GET", `${PANEL_PATH}?workshop=1&squad=${m.id}&token=${encodeURIComponent(snap.readToken)}`), ws3.io);
      expect(ws3.res.statusCode).toBe(200);
      expect(skillReads).toBeGreaterThan(readsAfterWarm);
    } finally {
      ledger.close();
    }
  });

  it("denyGate cancels a held gate and its transitive dependent, and approveWorkflow releases a held gate", async () => {
    const dir = await makeTempDir("audit-gates-");
    const m = manifest({
      id: "gates-squad",
      board: { adapter: "internal" },
      workflows: [{
        id: "release", name: "Release", engine: "workboard", goal: "Ship safely",
        steps: [
          { id: "cut", title: "Cut release", runner: "writer", approval: { prompt: "Cut now?" } },
          { id: "publish", title: "Publish release", runner: "lead", needs: ["cut"] },
        ],
      }],
    });
    const registry = createStaticRegistry([{ id: m.id, path: path.join(dir, "studio.json"), manifest: m }]);
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));
    const port = createInternalBoardPort({
      run: async () => ({ code: 0, stdout: JSON.stringify({ result: { payloads: [{ text: "step complete" }] } }), stderr: "" }),
    });
    const authorize = async () => ({ agentId: "lead", sessionKey: "agent:lead:main", sessionId: "s-1", lifecycleRevision: 1 });
    try {
      const panel = registerControlUiPanel(fakePluginApi(), {
        registry, ledger, lastSquadPath: path.join(dir, "last.json"),
        workflowProposalsDir: path.join(dir, "wf-proposals"), prewarm: false,
        hostConfig: { plugins: { entries: { workboard: { enabled: false } } } },
        run: async () => ({ code: 0, stdout: JSON.stringify({ result: { payloads: [{ text: "ok" }] } }), stderr: "" }),
      });

      const started1 = await panel.startWorkflow(m, "release", authorize);
      expect((started1 as { errors?: string[] }).errors ?? []).toEqual([]);
      expect(started1.ok).toBe(true);
      const list1 = await port.listCards(m.id);
      expect(list1.ok).toBe(true);
      if (!list1.ok) return;
      const cutCard1 = list1.value.find((c) => workflowLinkOfCard(c)?.stepId === "cut");
      const pubCard1 = list1.value.find((c) => workflowLinkOfCard(c)?.stepId === "publish");
      expect(cutCard1 && pubCard1).toBeTruthy();
      const [gate1] = pendingWorkflowApprovals(m, latestWorkflowCards(m.id, list1.value));
      expect(gate1).toBeDefined();

      const denied = await panel.denyGate(m, gate1!);
      expect((denied as { errors?: string[] }).errors ?? []).toEqual([]);
      expect(denied.ok).toBe(true);
      const afterDeny = await port.listCards(m.id);
      expect(afterDeny.ok).toBe(true);
      if (afterDeny.ok) {
        expect((afterDeny.value.find((c) => c.id === cutCard1!.id)?.metadata as { archivedAt?: number } | undefined)?.archivedAt).toBeDefined();
        expect((afterDeny.value.find((c) => c.id === pubCard1!.id)?.metadata as { archivedAt?: number } | undefined)?.archivedAt).toBeDefined();
      }

      const started2 = await panel.startWorkflow(m, "release", authorize);
      expect((started2 as { errors?: string[] }).errors ?? []).toEqual([]);
      expect(started2.ok).toBe(true);
      const list2 = await port.listCards(m.id);
      expect(list2.ok).toBe(true);
      if (!list2.ok) return;
      const cutCard2 = list2.value.find((c) => c.id !== cutCard1!.id && workflowLinkOfCard(c)?.stepId === "cut");
      expect(cutCard2).toBeTruthy();
      const [gate2] = pendingWorkflowApprovals(m, latestWorkflowCards(m.id, list2.value));
      expect(gate2).toBeDefined();

      const approved = await panel.approveWorkflow(m, { ...gate2!, approved: true });
      expect((approved as { errors?: string[] }).errors ?? []).toEqual([]);
      expect(approved.ok).toBe(true);
      const cutAfterApprove = await port.showCard(String(cutCard2!.id));
      expect(cutAfterApprove.ok).toBe(true);
      if (cutAfterApprove.ok) {
        expect(Array.isArray(cutAfterApprove.value.labels) && cutAfterApprove.value.labels.includes("clawsquads:awaiting-approval")).toBe(false);
      }
    } finally {
      ledger.close();
    }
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
      registry, ledger: testLedger(), run: async () => ({ code: 0, stdout: "{}", stderr: "" }), expireLive: vi.fn(),
      createCard: async () => ({ ok: true as const, cardId: "c1" }),
      createLinkedCard: async () => ({ ok: true as const, cardId: "c2" }),
      upsertBoard: async () => ({ ok: true as const, boardId: m.id }),
      identitySet: async () => ({ ok: true as const }), workboard: port,
    } as SquadGatewayMethodDeps);

    expect(entries.get("clawsquads.card.approve")?.scope).toBe("operator.write");
    expect(entries.get("clawsquads.card.retry")?.scope).toBe("operator.write");

    let missingRes: { ok: boolean; error?: { code: string } } | undefined;
    await entries.get("clawsquads.card.approve")!.handler({
      params: { squadId: m.id }, respond: (ok, _payload, error) => { missingRes = { ok, error }; },
    });
    expect(missingRes?.ok).toBe(false);
    expect(missingRes?.error?.code).toBe("INVALID_REQUEST");

    const { document } = parseHTML("<html><body></body></html>");
    vi.stubGlobal("document", document);
    try {
      const request = vi.fn(async () => ({ ok: true }));
      const onDecided = vi.fn();
      const host = { connection: { canWrite: true, canGrant: false }, request } as unknown as ControlUiHost;
      const squad: SquadPayload = {
        id: "studio", name: "Studio", panelUrl: "/panel",
        members: [{ id: "writer", name: "Writer", emoji: null, tier: "specialist", role: "writer", domain: "copy", known: true }],
        ephemerals: [], workflows: [],
        live: {
          cardsRunning: 0, cardsQueued: 0, cardsReview: 1, cardsBlocked: 1, cardsDone: 0, guardBlocked: 0,
          activeCards: [
            { id: "r1", title: "Review draft", status: "review", agentId: "writer", updatedAt: 10 },
            { id: "b1", title: "Blocked draft", status: "blocked", agentId: "writer", updatedAt: 20 },
          ],
          recent: [],
        },
      };
      const section = workSection(host, squad, onDecided)!;
      const buttons = Array.from(section.querySelectorAll("button"));
      expect(buttons.map((b) => b.textContent)).toEqual(["Accept result", "Cancel", "Retry once", "Cancel"]);
      buttons[0]!.click();
      await vi.waitFor(() => expect(request).toHaveBeenCalledWith("clawsquads.card.approve", { squadId: "studio", cardId: "r1", expectedUpdatedAt: 10 }));
      buttons[2]!.click();
      await vi.waitFor(() => expect(request).toHaveBeenCalledWith("clawsquads.card.retry", { squadId: "studio", cardId: "b1", expectedUpdatedAt: 20 }));
      await vi.waitFor(() => expect(onDecided).toHaveBeenCalledTimes(2));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("persists create sharedDir and privateRoot drafts on real DOM input events", () => {
    const tab = loadConfiguredTab(panelSnapshot(manifest()));
    const createView = tab.document.getElementById("view-create")!;
    createView.innerHTML = '<input data-f="sharedDir" /><input data-f="privateRoot" />';
    const sharedInput = createView.querySelector('[data-f="sharedDir"]') as HTMLInputElement;
    const privateInput = createView.querySelector('[data-f="privateRoot"]') as HTMLInputElement;
    sharedInput.value = "/custom/shared";
    sharedInput.dispatchEvent(new tab.Event("input", { bubbles: true }));
    privateInput.value = "/custom/private";
    privateInput.dispatchEvent(new tab.Event("input", { bubbles: true }));
    expect(tab.createDraft().sharedDir).toBe("/custom/shared");
    expect(tab.createDraft().sharedDirEdited).toBe(true);
    expect(tab.createDraft().privateRoot).toBe("/custom/private");
    expect(tab.createDraft().privateRootEdited).toBe(true);
  });

  it("stores library node selection in state.libraryNode without polluting state.node", () => {
    const replaceState = vi.fn();
    const tab = loadConfiguredTab(panelSnapshot(manifest()), { history: { replaceState, pushState() {}, back() {} } });
    tab.state.view = "#library";
    tab.state.node = null;
    tab.location.hash = "#library/lib=member%3Awriter";
    tab.parseHash();
    expect(tab.state.libraryNode).toBe("member:writer");
    expect(tab.state.node).toBeNull();

    tab.state.library = {
      ok: true, scopes: [], files: [], wiki: { ok: false, pages: [] },
      space: { bodies: [{ kind: "planet", ref: { member: "writer" } }] },
    };
    const libView = tab.document.getElementById("view-library")!;
    const nodeBtn = tab.document.createElement("button");
    nodeBtn.setAttribute("data-lib-node", "member:writer");
    libView.appendChild(nodeBtn);
    nodeBtn.dispatchEvent(new tab.Event("click", { bubbles: true }));
    expect(replaceState).toHaveBeenCalledWith(null, "", "#library/lib=member%3Awriter");
    expect(tab.state.node).toBeNull();
  });

  it("passes idleMembers from renderTeamCheck, includes data-teach in DRAWER_FOCUS_ATTRS, and loads avatars in agent card modal", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("?avatar=writer")) {
        return { ok: true, headers: { get: () => "application/json" }, json: async () => ({ url: "https://example.test/writer.png" }) };
      }
      return { ok: true, headers: { get: () => "application/json" }, json: async () => ({ ok: false }) };
    });
    const snap = panelSnapshot(manifest());
    (snap.members[1] as { hasAvatar?: boolean }).hasAvatar = true;
    const tab = loadConfiguredTab(snap, { fetch: fetchMock });
    tab.state.live = { idleMembers: [{ memberId: "writer", title: "Writer idle", detail: "No tasks in 14d" }] };
    const html = tab.renderTeamCheck();
    expect(html).toContain("1 note");
    expect(html).toContain("Writer idle");
    expect(tab.DRAWER_FOCUS_ATTRS).toContain("data-teach");

    tab.HTMLDialogElement = tab.HTMLElement;
    tab.HTMLElement.prototype.showModal = function () { this.open = true; };
    tab.HTMLElement.prototype.close = function () { this.open = false; };
    tab.openAgentCardModal("writer");
    expect(tab.document.querySelector("dialog.agent-card-modal")).not.toBeNull();
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes("?avatar=writer"))).toBe(true));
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
        request, connection: { canWrite: true, canGrant: true },
        onEvent(event: string, listener: (payload: unknown) => void) {
          const list = listeners.get(event) ?? [];
          list.push(listener);
          listeners.set(event, list);
          return () => { listeners.set(event, (listeners.get(event) ?? []).filter((fn) => fn !== listener)); };
        },
      } as unknown as ControlUiHost,
      signal: new AbortController().signal,
      props: { widget: { name: "squad-overview", props: { squadId: "studio" } } },
      presented: true, mountDefault: () => () => {},
    };
    const widget = mountOverviewWidget(document.body, ctx);
    try {
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect([...listeners.keys()].sort()).toEqual([
        "plugin.clawsquads.approval-settled", "plugin.clawsquads.board-changed", "plugin.workboard.changed",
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

  it("retries inferenceCall once on 401 nonce failure and ignores Enter on libraryPath/squadsDirPath", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ status: 401, json: async () => ({ ok: false, code: "nonce", errors: ["expired"] }) })
      .mockResolvedValueOnce({ status: 200, json: async () => ({ ok: true, nonce: "n2", status: { ok: true } }) });
    const tab = loadConfiguredTab(panelSnapshot(manifest(), { nonce: "n0" }), { fetch: fetchMock });
    const refreshSessionNonce = vi.fn(async () => { tab.SNAPSHOT.nonce = "n1"; return true; });
    tab.refreshSessionNonce = refreshSessionNonce;

    const res = await tab.inferenceCall("inference-status", {});
    expect(res.ok).toBe(true);
    expect(refreshSessionNonce).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tab.SNAPSHOT.nonce).toBe("n2");

    fetchMock.mockClear();
    const drawer = tab.document.getElementById("drawer")!;
    drawer.innerHTML = '<input data-f="libraryPath" value="/a" /><input data-f="squadsDirPath" value="/b" />';
    for (const sel of ['[data-f="libraryPath"]', '[data-f="squadsDirPath"]']) {
      const ev = new tab.Event("keydown", { bubbles: true, cancelable: true });
      Object.assign(ev, { key: "Enter" });
      drawer.querySelector(sel)!.dispatchEvent(ev);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("hides Teach on unassigned done cards and populates teachResult on resumed Teach jobs", async () => {
    const tab = loadConfiguredTab(panelSnapshot(manifest()), {
      fetch: vi.fn(async (url: string) => {
        if (String(url).includes("?job=j1&")) {
          return {
            ok: true, status: 200, headers: { get: () => "application/json" },
            json: async () => ({
              ok: true, id: "j1", state: "done", action: "workshop-teach", args: { cardId: "c1" },
              result: { ok: true, skill: "notes", changes: [{ summary: "added tip" }], nonce: "n1" },
            }),
          };
        }
        return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ ok: true }) };
      }),
    });
    tab.state.cardDetail = { id: "c1", card: { id: "c1", status: "done", title: "Done" } };
    expect(tab.renderCardDrawer()).not.toContain("data-teach-open");
    tab.state.cardDetail.card = { id: "c1", status: "done", title: "Done", agentId: "writer" };
    expect(tab.renderCardDrawer()).toContain("Save as skill for Writer");

    tab.state.jobRef = "j1.workshop-teach";
    tab.state.teachBusy = true;
    tab.state.cardView = "c1";
    await tab.resumeJob();
    expect(tab.state.teachResult).toBe("Skill notes updated: added tip");
    expect(tab.state.teachFor).toBe("c1");
  });

  it("preserves focus/scroll in Library (including #lib-space canvas) and Swarm overview", ({ onTestFinished }) => {
    const tab = loadConfiguredTab(panelSnapshot(manifest(), { manifestDigest: "d1" }));
    let active: Element | null = tab.document.body;
    Object.defineProperty(tab.document, "activeElement", { get: () => active, configurable: true });
    const focus = vi.spyOn(tab.document.defaultView!.Element.prototype, "focus").mockImplementation(function (this: Element) {
      active = this;
    });
    onTestFinished(() => { focus.mockRestore(); });
    tab.CSS = { escape: (s: string) => s };

    const libSec = tab.document.getElementById("view-library")!;
    tab.state.view = "#library";
    tab.state.libraryScope = "all";
    tab.state.libraryTag = "";
    tab.state.libraryMatrix = false;
    tab.state.libraryMap = true;
    tab.renderLibrary = () =>
      '<button data-lib-scope="shared">Shared</button><button data-lib-tag="ops">#ops</button>' +
      '<div class="lib-space-wrap"><canvas id="lib-space" aria-label="Map"></canvas></div>' +
      '<div class="lib-list"></div><article class="lib-reader"></article>';
    tab.renderLibraryInto(libSec);
    const canvasBefore = libSec.querySelector("#lib-space");
    const readerBefore = libSec.querySelector(".lib-reader") as HTMLElement & { scrollTop: number };
    readerBefore.scrollTop = 42;
    (libSec.querySelector('[data-lib-scope="shared"]') as HTMLElement).focus();
    tab.renderLibraryInto(libSec);
    expect(libSec.querySelector("#lib-space")).toBe(canvasBefore);
    expect((libSec.querySelector(".lib-reader") as HTMLElement & { scrollTop: number }).scrollTop).toBe(42);
    expect(tab.document.activeElement?.getAttribute("data-lib-scope")).toBe("shared");

    const wfSec = tab.document.getElementById("view-workflows")!;
    const swarmRoot = tab.document.createElement("section");
    swarmRoot.id = "swarm-overview-root";
    wfSec.appendChild(swarmRoot);
    let tick = 0;
    tab.state.view = "#workflows";
    tab.state.workflowsSubtab = "swarm";
    tab.state.swarm = { squad: "studio", digest: "d1", loading: false, data: { runs: [] } };
    tab.renderSwarmOverviewMarkup = () => `<button data-swarm-export="1">Export ${++tick}</button>`;
    tab.mountSwarmOverview();
    (swarmRoot.querySelector("[data-swarm-export]") as HTMLElement).focus();
    tab.mountSwarmOverview();
    expect(tab.document.activeElement?.getAttribute("data-swarm-export")).toBe("1");
    expect(tab.document.activeElement?.textContent).toBe("Export 2");
  });
});
