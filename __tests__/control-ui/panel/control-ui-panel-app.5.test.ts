import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";

import { deriveDomain as tsDeriveDomain } from "../../../src/host/member/host-member-derive.js";
import { renderPanelHtml } from "../../../src/control-ui/panel/panel-html.js";
import { formForArchetype } from "../../../src/tab-rules/edit-model.js";
import { loadTab, tabFnPlainJobs as makeFn } from "../../helpers/tab-script.js";
import { loadTeamCheckHelpers } from "../../helpers/panel-app-runtime.js";
import type { DoctorFindingLike } from "../../helpers/workflow-runtime.js";

type DrawerSectionsHelpers = { drawerSections: (form: { kind: string; isNew: boolean; fields: Record<string, unknown> }) => { simple: string[]; advanced: string[] } };
function loadDrawerSectionsHelpers(): DrawerSectionsHelpers {
  return makeFn("return { drawerSections: drawerSections };")() as DrawerSectionsHelpers;
}

describe("drawerSections (T4)", () => {
  it("Existing-agent form: hostAgent simple, role/domain advanced", () => {
    const { drawerSections } = loadDrawerSectionsHelpers();
    const form = { kind: "member", isNew: true, fields: { source: "host", hostAgent: "scout-2", role: "member", domain: "delivery" } };
    expect(drawerSections(form)).toEqual({ simple: ["hostAgent"], advanced: ["role", "domain"] });
  });

  it("new fighter: id/role/model simple, domain/extraSharedRoots advanced", () => {
    const { drawerSections } = loadDrawerSectionsHelpers();
    const form = { kind: "member", isNew: true, fields: { role: "builder", model: "", domain: "delivery", extraSharedRoots: "" } };
    expect(drawerSections(form)).toEqual({ simple: ["id", "role", "model"], advanced: ["domain", "extraSharedRoots"] });
  });

  it("an existing member's edit form: no id in simple", () => {
    const { drawerSections } = loadDrawerSectionsHelpers();
    const form = { kind: "member", isNew: false, fields: { role: "builder", model: "", domain: "delivery", extraSharedRoots: "" } };
    expect(drawerSections(form)).toEqual({ simple: ["role", "model"], advanced: ["domain", "extraSharedRoots"] });
  });

  it("the coordinator's edit form has no domain key at all, so it never appears in advanced", () => {
    const { drawerSections } = loadDrawerSectionsHelpers();
    const form = { kind: "member", isNew: false, fields: { role: "commander", model: "", extraSharedRoots: "" } };
    expect(drawerSections(form)).toEqual({ simple: ["role", "model"], advanced: ["extraSharedRoots"] });
  });

  it("keeps profile owner, private memory and tool permissions together in Advanced", () => {
    const { drawerSections } = loadDrawerSectionsHelpers();
    const form = {
      kind: "ephemeral", isNew: true,
      fields: { purpose: "", model: "", thinking: "", toolsAllow: "", toolsDeny: "", skills: "", sharedRoots: "", runTimeoutSeconds: "" },
    };
    expect(drawerSections(form)).toEqual({
      simple: ["id", "purpose", "model"],
      advanced: ["allowedModels", "domain", "thinking", "runTimeoutSeconds", "owner", "memory", "toolsAllow", "toolsDeny", "skills", "sharedRoots"],
    });
  });

  it("shows name, emoji, and role when creating an ephemeral", () => {
    const { drawerSections } = loadDrawerSectionsHelpers();
    const form = formForArchetype({ tier: "ephemeral", role: "Reviewer", purpose: "Check changes" });
    expect(form.fields).toMatchObject({ name: "", emoji: "", role: "Reviewer", domain: "", purpose: "Check changes" });
    expect(drawerSections(form).simple).toEqual(["id", "name", "emoji", "role", "purpose", "model"]);
  });

  it("omits avatar from the ephemeral Change face form", () => {
    const snapshot = { ephemerals: [{ id: "scout" }] };
    const fields = makeFn("SNAPSHOT", 'return drawerSections(formForIdentity("scout")).simple;')(snapshot);
    expect(fields).toEqual(["name", "emoji"]);
  });

  it("shows the role lead of an ephemeral purpose in the wiring card", () => {
    const snapshot = { ephemerals: [{ id: "scout", purpose: "Reviewer: Check changes. Skill reference: skills/review" }] };
    const role = makeFn("SNAPSHOT", "state", 'return wireCardLines({ kind: "ephemeral", id: "scout" }).role;')(snapshot, {});
    expect(role).toBe("Reviewer");
  });

  it("squad settings: the budget fields sit in Advanced when the form carries them", () => {
    const { drawerSections } = loadDrawerSectionsHelpers();
    const form = {
      kind: "squad", isNew: false,
      fields: { name: "", runsIn: "", sandboxImage: "", sandboxNetwork: "", squadBudgetTokens: "", squadBudgetPeriod: "month", squadBudgetWarnAt: "", skin: "", dashboards: "" },
    };
    expect(drawerSections(form)).toEqual({
      simple: ["name", "skin", "runsIn", "memoryAdapter", "memoryVaultPath", "workflowsDir"],
      advanced: ["sandboxImage", "sandboxNetwork", "squadBudgetTokens", "squadBudgetPeriod", "squadBudgetWarnAt", "dashboards"],
    });
  });

  it("keeps name, look, sandbox and memory in simple squad settings", () => {
    const { drawerSections } = loadDrawerSectionsHelpers();
    const form = {
      kind: "squad", isNew: false,
      fields: { name: "", runsIn: "", sandboxImage: "", sandboxNetwork: "", skin: "", dashboards: "" },
    };
    expect(drawerSections(form)).toEqual({
      simple: ["name", "skin", "runsIn", "memoryAdapter", "memoryVaultPath", "workflowsDir"],
      advanced: ["sandboxImage", "sandboxNetwork", "dashboards"],
    });
  });

  it("give work (D12): task/assignMember simple, priority/notes advanced", () => {
    const { drawerSections } = loadDrawerSectionsHelpers();
    const form = { kind: "assign", isNew: false, fields: { assignMember: "atlas", task: "", priority: "normal", notes: "" } };
    expect(drawerSections(form)).toEqual({ simple: ["task", "assignMember"], advanced: ["priority", "notes"] });
  });

  it("an unsplit shape (CHANGE FACE) keeps every field simple", () => {
    const { drawerSections } = loadDrawerSectionsHelpers();
    const form = { kind: "identity", isNew: false, fields: { name: "", emoji: "", avatar: "" } };
    expect(drawerSections(form)).toEqual({ simple: ["name", "emoji", "avatar"], advanced: [] });
  });
});

type FormForAssignHelpers = { formForAssign: () => { kind: string; id: string; isNew: boolean; fields: Record<string, string> } };
function loadFormForAssignHelpers(snapshot: Record<string, unknown>): FormForAssignHelpers {
  return (makeFn("SNAPSHOT", "return { formForAssign: formForAssign };") as (s: unknown) => FormForAssignHelpers)(snapshot);
}

describe("formForAssign (D12)", () => {
  it("defaults assignMember to the manifest coordinator's id", () => {
    const { formForAssign } = loadFormForAssignHelpers({
      manifest: { coordinator: { id: "atlas" } },
      members: [{ id: "vale" }, { id: "atlas" }],
    });
    expect(formForAssign().fields.assignMember).toBe("atlas");
  });

  it("falls back to the first member when the manifest carries no coordinator", () => {
    const { formForAssign } = loadFormForAssignHelpers({ manifest: {}, members: [{ id: "vale" }] });
    expect(formForAssign().fields.assignMember).toBe("vale");
  });

  it("task/priority/notes still start blank/normal", () => {
    const { formForAssign } = loadFormForAssignHelpers({ manifest: { coordinator: { id: "atlas" } }, members: [{ id: "atlas" }] });
    const form = formForAssign();
    expect(form.fields.task).toBe("");
    expect(form.fields.priority).toBe("normal");
    expect(form.fields.notes).toBe("");
  });
});

type DeriveDomainHelpers = { deriveDomain: (agent: { id: string; workspace?: string }) => string };
function loadDeriveDomainHelpers(): DeriveDomainHelpers {
  return makeFn("return { deriveDomain: deriveDomain };")() as DeriveDomainHelpers;
}

describe("deriveDomain — runtime hand-port matches the TS original (T4)", () => {
  it("agrees with host-member-derive.ts's deriveDomain across a table of workspaces", () => {
    const { deriveDomain } = loadDeriveDomainHelpers();
    const cases: Array<{ id: string; workspace?: string }> = [
      { id: "atlas", workspace: "/srv/teams/marketing/workspace-marketing" },
      { id: "vale", workspace: "/srv/teams/support-desk" },
      { id: "quill", workspace: "/x/y/workspace-" },
      { id: "rue", workspace: undefined },
      { id: "scout", workspace: "/srv/teams/design/Workspace_UX Team!!" },
      { id: "hex", workspace: "/srv/teams/workspace-marketing/" },
    ];
    for (const agent of cases) {
      expect(deriveDomain(agent)).toBe(tsDeriveDomain(agent));
    }
  });
});

describe("workMemberToRestore", () => {
  const fn = makeFn("return workMemberToRestore;")() as (
    previous: string,
    options: string[],
    coordinatorId: string,
  ) => string;
  it("keeps the previous pick when the re-rendered select still offers it", () => {
    expect(fn("wes", ["tony", "wes"], "tony")).toBe("wes");
  });
  it("falls back to the coordinator when the previous pick belongs to another squad or is empty", () => {
    expect(fn("atlas", ["doctor-taken", "hm-host"], "doctor-taken")).toBe("doctor-taken");
    expect(fn("", ["doctor-taken", "hm-host"], "doctor-taken")).toBe("doctor-taken");
  });
});

describe("squadTitle", () => {
  const fn = makeFn("return squadTitle;")() as (snapshot: unknown) => string;
  it("uses the team name the marquee was rendered with, else the manifest id", () => {
    expect(fn({ team: { name: "HS Squad" }, manifest: { id: "hs-squad" } })).toBe("HS Squad");
    expect(fn({ team: {}, manifest: { id: "hs-squad" } })).toBe("hs-squad");
    expect(fn({})).toBe("No squad");
  });
});

function configuredSnap(id = "alpha", name = "Alpha Squad") {
  return {
    configured: true, nonce: "n1", readToken: "tok-1", squad: { id }, team: { name }, squads: [{ id, name }],
    manifest: { id, coordinator: { id: "orion-lead" }, specialists: [], ephemerals: [] },
    members: [{ id: "orion-lead", displayName: "Orion", tier: "coordinator" }],
    ephemerals: [], doctor: [], scopes: [],
  };
}
function configuredTab(snapshot: Record<string, unknown>, overrides: Record<string, unknown> = {}, plainJobs = false) {
  const tab = loadTab({ SNAPSHOT: snapshot, fetch: () => new Promise(() => {}), ...overrides }, { plainJobs });
  const parsed = parseHTML(renderPanelHtml(snapshot as never, { version: "test", commit: "test", builtAt: "test" } as never));
  tab.document.body.innerHTML = parsed.document.body.innerHTML;
  tab.resetCatalog();
  return tab;
}
describe("expired read token", () => {
  it("poll and switchSquad turn a 401 into the reload prompt instead of 'HTTP 401'", async () => {
    const fetch401 = vi.fn(async () => ({ status: 401, ok: false, json: async () => ({}) }));
    const tab = configuredTab(configuredSnap(), { fetch: fetch401 });
    await tab.poll();
    expect(tab.state.liveError).toBe("session expired, reload the tab");
    await tab.switchSquad("beta");
    expect(tab.state.errors).toEqual(["could not load squad beta: session expired, reload the tab"]);
  });
});
describe("enterSquad", () => {
  it("stops polling a removed squad and loads live data after switching", async () => {
    const next = configuredSnap("beta", "Beta Squad");
    const live = { at: Date.now(), gateway: { ok: true, data: {} }, cards: { ok: true, data: { list: [], byMember: {} } }, usage: { ok: false } };
    const liveReads: string[] = [];
    const tab = configuredTab(configuredSnap(), {
      fetch: async (url: string) => {
        if (url.includes("?snapshot=1")) return { ok: true, json: async () => next };
        if (url.includes("?live=1")) {
          liveReads.push(url);
          return { ok: true, json: async () => url.includes("squad=alpha")
            ? { configured: false, reason: "Squad removed", squads: next.squads }
            : live };
        }
        return { ok: false, status: 404 };
      },
    });
    await tab.poll();
    expect(tab.state.liveError).toBe("Squad removed");
    await tab.poll();
    expect(liveReads).toHaveLength(1);
    await tab.switchSquad("beta");
    expect(liveReads).toEqual([expect.stringContaining("squad=alpha"), expect.stringContaining("squad=beta")]);
    await vi.waitFor(() => expect(tab.state.live).toMatchObject(live));
  });

  it("is the one path both a switch and a create take after the snapshot swap", async () => {
    const polledUrls: string[] = [];
    const nextSnap = configuredSnap("beta", "Beta Squad");
    const fetchFn = vi.fn(async (url: string) => {
      polledUrls.push(String(url));
      if (String(url).includes("?snapshot=1")) return { ok: true, status: 200, json: async () => nextSnap };
      if (String(url).includes("?catalog=1")) return { ok: true, status: 200, json: async () => ({ roles: [], domains: [], models: { ok: false, reason: "", ms: 0 }, agents: { ok: false, reason: "", ms: 0 }, skills: { ok: false, reason: "", ms: 0 } }) };
      return { ok: true, status: 200, json: async () => ({ at: Date.now(), gateway: { ok: true, data: {} }, cards: { ok: true, data: { list: [], byMember: {} } }, usage: { ok: false } }) };
    });
    const tab = configuredTab(configuredSnap("alpha", "Alpha Squad"), { fetch: fetchFn });
    const big = tab.document.querySelector(".marquee .big") as { textContent: string };
    tab.state.live = { at: 1 };
    tab.state.view = "#select";
    await tab.switchSquad("beta");
    expect(tab.SNAPSHOT.squad.id).toBe("beta");
    expect(tab.state.view).toBe("#fight");
    expect(big.textContent).toBe("Beta Squad");
    expect(polledUrls.some((u) => u.includes("?live=1") && u.includes("squad=beta"))).toBe(true);
    const createdSnap = configuredSnap("gamma", "Gamma Squad");
    tab.state.view = "#create";
    tab.state.live = { at: 2 };
    tab.state.catalog = { roles: [], domains: [], models: { ok: false, reason: "x", ms: 0 }, agents: { ok: false, reason: "x", ms: 0 }, skills: { ok: false, reason: "x", ms: 0 } };
    tab.state.create = { name: "Gamma Squad", id: "gamma", preset: "", members: [], coordinator: "orion-lead", extraSharedRoots: "" };
    tab.post = vi.fn(async () => ({ ok: true, snapshot: createdSnap }));
    tab.createArgs = () => ({ id: "gamma", name: "Gamma Squad" });
    tab.openStartStep = async () => {};
    await tab.submitCreate();
    expect(tab.SNAPSHOT.squad.id).toBe("gamma");
    expect(tab.state.view).toBe("#fight");
    expect(big.textContent).toBe("Gamma Squad");
    expect(polledUrls.some((u) => u.includes("?live=1") && u.includes("squad=gamma"))).toBe(true);
  });
  it("drops the previous squad's catalog so the next ensureCatalog refetches for this coordinator", async () => {
    const urls: string[] = [];
    const deferred = Promise.withResolvers<{ ok: boolean; status: number; json: () => Promise<unknown> }>();
    const tab = configuredTab(configuredSnap("alpha", "Alpha"), {
      fetch: vi.fn((url: string) => {
        urls.push(String(url));
        return String(url).includes("?catalog=1") ? deferred.promise : new Promise(() => {});
      }),
    });
    tab.state.catalog = { scanWorkspaceSkills: { ok: true, data: ["old-skill"] } };
    tab.state.view = "#fight";
    tab.enterSquad();
    expect(tab.state.catalog).toBeNull();
    tab.ensureCatalog();
    tab.ensureCatalog();
    expect(urls.filter((u) => u.includes("?catalog=1"))).toHaveLength(1);
    const nextCatalog = { roles: [], domains: [], models: { ok: false, reason: "", ms: 0 }, agents: { ok: false, reason: "", ms: 0 }, skills: { ok: false, reason: "", ms: 0 }, scanWorkspaceSkills: { ok: true, data: ["new-skill"] } };
    deferred.resolve({ ok: true, status: 200, json: async () => nextCatalog });
    await new Promise((r) => setTimeout(r, 0));
    expect(tab.state.catalog).toEqual(nextCatalog);
  });
  it("invalidates a catalog fetch already in flight for the squad being left", async () => {
    const okDeferred = Promise.withResolvers<{ ok: boolean; status: number; json: () => Promise<unknown> }>();
    const failDeferred = Promise.withResolvers<{ ok: boolean; status: number; json: () => Promise<unknown> }>();
    let call = 0;
    const tab = configuredTab(configuredSnap("alpha", "Alpha"), {
      fetch: vi.fn(() => { call += 1; return call === 1 ? okDeferred.promise : failDeferred.promise; }),
    });
    tab.state.view = "#fight";
    tab.ensureCatalog();
    tab.resetCatalog();
    okDeferred.resolve({ ok: true, status: 200, json: async () => ({ stale: true }) });
    await new Promise((r) => setTimeout(r, 0));
    expect(tab.state.catalog).toBeNull();
    tab.ensureCatalog();
    tab.resetCatalog();
    failDeferred.reject(new Error("stale failure"));
    await new Promise((r) => setTimeout(r, 0));
    expect(tab.state.catalog).toBeNull();
  });
});
describe("preservedWorkTask", () => {
  const fn = makeFn("return preservedWorkTask;")() as (previous: string, justSent: boolean) => string;
  it("keeps typed text across a re-render and drops it once the task was sent", () => {
    expect(fn("Survey the shared dir", false)).toBe("Survey the shared dir");
    expect(fn("Survey the shared dir", true)).toBe("");
  });
  it("giveWork disables the form while the action runs and clears through the render, not a stale element", async () => {
    const postDeferred = Promise.withResolvers<unknown>();
    const tab = configuredTab(configuredSnap("alpha", "Alpha"), { post: vi.fn(() => postDeferred.promise) }, true);
    tab.state.view = "#fight";
    tab.render();
    const firstInput = tab.document.querySelector('[data-work="task"]') as { value: string };
    firstInput.value = "Survey the shared dir";
    const sending = tab.giveWork();
    expect(tab.state.workBusy).toBe(true);
    const sendBtn = tab.document.querySelector('[data-give-work="1"]') as { textContent: string; disabled: boolean };
    expect(sendBtn.textContent).toBe("Sending…");
    expect(sendBtn.disabled).toBe(true);
    expect((tab.document.querySelector('[data-work="task"]') as { hasAttribute: (n: string) => boolean }).hasAttribute("readonly")).toBe(true);
    postDeferred.resolve({ ok: true, cardId: "c1" });
    await sending;
    expect(tab.state.workBusy).toBe(false);
    expect(firstInput.value).toBe("Survey the shared dir");
    expect((tab.document.querySelector('[data-work="task"]') as { value: string }).value).toBe("");
  });
});

// NEXT STEPS (thin-squad landing): a freshly created squad with an empty specialists/
// ephemerals array must not land on a silent screen. renderSquad prepends this card ahead of
// everything else on the SQUAD view.
type NextStepRow = { id: string; label: string; hint: string; kind: "goto" | "action"; target: string; disabled: boolean; reason?: string };
type NextStepsHelpers = {
  nextStepsModel: (manifest: unknown, catalog: unknown) => NextStepRow[] | null;
  renderNextSteps: () => string;
};

function loadNextStepsHelpers(snapshot: Record<string, unknown>, state: Record<string, unknown>): NextStepsHelpers {
  return (makeFn("SNAPSHOT", "state", "return { nextStepsModel: nextStepsModel, renderNextSteps: renderNextSteps };") as (s: unknown, st: unknown) => NextStepsHelpers)(snapshot, state);
}

function thinSnapshot(coordinatorId = "orion-lead") {
  return { manifest: { coordinator: { id: coordinatorId }, specialists: [], ephemerals: [] } };
}
function baseNextStepsState(): Record<string, unknown> {
  return { catalog: null, syncBoardBusy: false, syncBoardResult: null };
}

describe("nextStepsModel in the tab script", () => {
  it("returns null once the manifest has a specialist or an ephemeral", () => {
    const { nextStepsModel } = loadNextStepsHelpers(thinSnapshot(), baseNextStepsState());
    expect(nextStepsModel({ coordinator: { id: "atlas" }, specialists: [{ id: "scout" }], ephemerals: [] }, null)).toBeNull();
    expect(nextStepsModel({ coordinator: { id: "atlas" }, specialists: [], ephemerals: [{ id: "scribe" }] }, null)).toBeNull();
  });

  it("returns the ordered six steps for a coordinator-only manifest, naming the coordinator in the scan step", () => {
    const { nextStepsModel } = loadNextStepsHelpers(thinSnapshot(), baseNextStepsState());
    const steps = nextStepsModel({ coordinator: { id: "orion-lead" }, specialists: [], ephemerals: [] }, null);
    expect(steps?.map((s) => s.id)).toEqual(["add-members", "add-specialist", "scan-skills", "design-workflow", "sync-board", "give-work"]);
    expect(steps?.find((s) => s.id === "scan-skills")?.label).toBe("Scan orion-lead's workspace skills");
  });

  it("design-workflow now points at a real destination (this task) — a goto to /add=workflow, never disabled", () => {
    const { nextStepsModel } = loadNextStepsHelpers(thinSnapshot(), baseNextStepsState());
    const steps = nextStepsModel({ coordinator: { id: "orion-lead" }, specialists: [], ephemerals: [] }, null);
    const row = steps?.find((s) => s.id === "design-workflow");
    expect(row).toEqual({
      id: "design-workflow",
      label: "Design a workflow",
      hint: "ask orion-lead to propose a multi-step workflow for the squad to run",
      kind: "goto",
      target: "/add=workflow",
      disabled: false,
    });
  });

  it("reports the catalog's candidate count once the scan source is ok", () => {
    const { nextStepsModel } = loadNextStepsHelpers(thinSnapshot(), baseNextStepsState());
    const catalog = { scanWorkspaceSkills: { ok: true, data: [{}, {}, {}] } };
    const steps = nextStepsModel({ coordinator: { id: "orion-lead" }, specialists: [], ephemerals: [] }, catalog);
    expect(steps?.find((s) => s.id === "scan-skills")?.hint).toBe("3 candidates found in orion-lead's workspace so far");
  });
});

describe("renderNextSteps", () => {
  it("renders nothing once the manifest has a specialist", () => {
    const { renderNextSteps } = loadNextStepsHelpers(
      { manifest: { coordinator: { id: "atlas" }, specialists: [{ id: "scout" }], ephemerals: [] } },
      baseNextStepsState(),
    );
    expect(renderNextSteps()).toBe("");
  });

  it("renders nothing once the manifest has an ephemeral", () => {
    const { renderNextSteps } = loadNextStepsHelpers(
      { manifest: { coordinator: { id: "atlas" }, specialists: [], ephemerals: [{ id: "scribe" }] } },
      baseNextStepsState(),
    );
    expect(renderNextSteps()).toBe("");
  });

  it("renders every step's real destination — none disabled any more, now that design-workflow has one too (this task)", () => {
    const { renderNextSteps } = loadNextStepsHelpers(thinSnapshot(), baseNextStepsState());
    const html = renderNextSteps();
    expect(html).toContain('<section class="panel next-steps">');
    expect(html).toContain('data-goto="/add=shape:specialist"');
    expect(html).toContain('data-goto="/add=shape:ephemeral"');
    expect(html).toContain('data-goto="/add=scan"');
    expect(html).toContain('data-goto="/add=workflow"');
    expect(html).toContain('data-goto="/move=assign"');
    expect(html).toContain('data-next-action="upsert-board"');
    expect(html).toContain("Scan orion-lead&#39;s workspace skills");
    expect((html.match(/ disabled>/g) || []).length).toBe(0);
  });

  it("disables the sync-board button and swaps its label while a sync is in flight", () => {
    const { renderNextSteps } = loadNextStepsHelpers(thinSnapshot(), { ...baseNextStepsState(), syncBoardBusy: true });
    const html = renderNextSteps();
    expect(html).toMatch(/data-next-action="upsert-board" disabled>Syncing…<\/button>/);
  });

  it("shows the sync result line once one is set", () => {
    const { renderNextSteps } = loadNextStepsHelpers(thinSnapshot(), { ...baseNextStepsState(), syncBoardResult: "board synced" });
    expect(renderNextSteps()).toContain("board synced");
  });
});

describe("renderSquad composition", () => {
  it("renders the queue, then NEXT STEPS, then Right now, and keeps the roster on Members", () => {
    const now = Date.now();
    const tab = configuredTab({ ...configuredSnap("alpha", "Alpha"), ephemerals: [{ id: "scout", purpose: "Scout" }] });
    tab.state.live = {
      at: now,
      gateway: { ok: true, data: {} },
      usage: { ok: false },
      reviews: [{ cardId: "c-returned", state: "changes" }],
      cards: {
        ok: true,
        data: {
          byMember: {},
          list: [
            { id: "c-blocked", title: "Blocked item", status: "blocked", agentId: "orion-lead", updatedAt: now - 5000, createdAt: now - 10000 },
            { id: "c-run", title: "Running item", status: "running", agentId: "orion-lead", startedAt: now - 5000, updatedAt: now - 2000, createdAt: now - 10000 },
            { id: "c-returned", title: "Returned item", status: "todo", updatedAt: now },
          ],
        },
      },
    };
    const html = tab.renderSquad() as string;
    const needsAt = html.indexOf('class="needs"');
    const nextAt = html.indexOf("next-steps");
    const rightNowAt = html.indexOf('class="rn"');
    const onCallAt = html.indexOf('class="oncall"');
    expect(needsAt).toBeGreaterThanOrEqual(0);
    expect(needsAt).toBeLessThan(nextAt);
    expect(nextAt).toBeLessThan(rightNowAt);
    expect(rightNowAt).toBeLessThan(onCallAt);
    expect(html.slice(rightNowAt, onCallAt)).toMatch(/data-review-discard="c-returned" data-card-revision="\d+">Discard branch<\/button>/);
    expect(html.slice(rightNowAt, onCallAt)).not.toContain('data-card-cancel="c-returned"');
    expect(html).not.toContain("member-cards");
  });
});

type RunSyncBoardHelpers = { runSyncBoardAction: () => Promise<void> };

function loadRunSyncBoardAction(
  post: (...args: unknown[]) => unknown,
  state: Record<string, unknown>,
  render: () => void,
  poll: () => void,
  snapshot: Record<string, unknown>,
): RunSyncBoardHelpers {
  return (makeFn("post", "state", "render", "poll", "SNAPSHOT", "return { runSyncBoardAction: runSyncBoardAction };") as (p: unknown, s: unknown, r: unknown, pl: unknown, snap: unknown) => RunSyncBoardHelpers)(post, state, render, poll, snapshot);
}

describe("runSyncBoardAction", () => {
  it("posts upsert-board exactly once, is busy until the request resolves, then reports the result", async () => {
    let resolvePost!: (value: unknown) => void;
    const postPromise = new Promise((resolve) => {
      resolvePost = resolve;
    });
    const post = vi.fn(() => postPromise);
    const render = vi.fn();
    const poll = vi.fn();
    const state: Record<string, unknown> = { syncBoardBusy: false, syncBoardResult: null };
    const { runSyncBoardAction } = loadRunSyncBoardAction(post, state, render, poll, { nonce: "n1" });

    const call = runSyncBoardAction();
    expect(state.syncBoardBusy).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", { nonce: "n1", action: "upsert-board", args: {} }, "work");

    resolvePost({ ok: true });
    await call;

    expect(state.syncBoardBusy).toBe(false);
    expect(state.syncBoardResult).toBe("board synced");
    expect(poll).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("does nothing while already busy — a double-click can't double-post", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: true }));
    const state: Record<string, unknown> = { syncBoardBusy: true, syncBoardResult: null };
    const { runSyncBoardAction } = loadRunSyncBoardAction(post, state, vi.fn(), vi.fn(), { nonce: "n1" });
    await runSyncBoardAction();
    expect(post).not.toHaveBeenCalled();
  });

  it("clears busy and sets no result on a failed post, and never polls", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: false, errors: ["nope"] }));
    const poll = vi.fn();
    const state: Record<string, unknown> = { syncBoardBusy: false, syncBoardResult: null };
    const { runSyncBoardAction } = loadRunSyncBoardAction(post, state, vi.fn(), poll, { nonce: "n1" });
    await runSyncBoardAction();
    expect(state.syncBoardBusy).toBe(false);
    expect(state.syncBoardResult).toBeNull();
    expect(poll).not.toHaveBeenCalled();
  });
});

type RunReconcileHelpers = { runReconcileAction: () => Promise<void> };

function loadRunReconcileAction(
  post: (...args: unknown[]) => unknown,
  state: Record<string, unknown>,
  render: () => void,
  poll: () => void,
  snapshot: Record<string, unknown>,
): RunReconcileHelpers {
  return (makeFn("post", "state", "render", "poll", "SNAPSHOT", "return { runReconcileAction: runReconcileAction };") as (p: unknown, s: unknown, r: unknown, pl: unknown, snap: unknown) => RunReconcileHelpers)(post, state, render, poll, snapshot);
}

describe("runReconcileAction", () => {
  it("posts reconcile exactly once, is busy until the request resolves, then reports what it created", async () => {
    let resolvePost!: (value: unknown) => void;
    const postPromise = new Promise((resolve) => {
      resolvePost = resolve;
    });
    const post = vi.fn(() => postPromise);
    const render = vi.fn();
    const poll = vi.fn();
    const state: Record<string, unknown> = { reconcileBusy: false, reconcileResult: null };
    const { runReconcileAction } = loadRunReconcileAction(post, state, render, poll, {
      nonce: "n1",
      manifest: { id: "squad-alpha" },
    });

    const call = runReconcileAction();
    expect(state.reconcileBusy).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", { nonce: "n1", action: "reconcile", args: {} }, "work");

    resolvePost({
      ok: true,
      board: { id: "squad-alpha", name: "Alpha Squad" },
      memoryDirsEnsured: ["/s/private/.memory/members", "/s/private/.memory/domains/delivery/members"],
    });
    await call;

    expect(state.reconcileBusy).toBe(false);
    expect(state.reconcileResult).toBe("board Alpha Squad synced · 2 memory folders created");
    expect(poll).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("reports memory already provisioned when reconcile created no new directory", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: true, board: { id: "squad-alpha", name: "squad-alpha" }, memoryDirsEnsured: [] }));
    const state: Record<string, unknown> = { reconcileBusy: false, reconcileResult: null };
    const { runReconcileAction } = loadRunReconcileAction(post, state, vi.fn(), vi.fn(), { nonce: "n1", manifest: { id: "squad-alpha" } });
    await runReconcileAction();
    expect(state.reconcileResult).toBe("board squad-alpha synced · memory already provisioned");
  });

  it("does nothing while already busy — a double-click can't double-post", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: true }));
    const state: Record<string, unknown> = { reconcileBusy: true, reconcileResult: null };
    const { runReconcileAction } = loadRunReconcileAction(post, state, vi.fn(), vi.fn(), { nonce: "n1", manifest: { id: "squad-alpha" } });
    await runReconcileAction();
    expect(post).not.toHaveBeenCalled();
  });

  it("clears busy and sets no result on a failed post, and never polls", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: false, errors: ["nope"] }));
    const poll = vi.fn();
    const state: Record<string, unknown> = { reconcileBusy: false, reconcileResult: null };
    const { runReconcileAction } = loadRunReconcileAction(post, state, vi.fn(), poll, { nonce: "n1", manifest: { id: "squad-alpha" } });
    await runReconcileAction();
    expect(state.reconcileBusy).toBe(false);
    expect(state.reconcileResult).toBeNull();
    expect(poll).not.toHaveBeenCalled();
  });
});

describe("syncFindings", () => {
  it("returns only the findings matching the given code, in table order", () => {
    const { syncFindings } = loadTeamCheckHelpers({});
    const board: DoctorFindingLike = { code: "board-sync", severity: "warn", path: "", message: "no board yet" };
    const mem: DoctorFindingLike = { code: "memory-sync", severity: "warn", path: "", message: "orphan scope" };
    const other: DoctorFindingLike = { code: "sandbox-off", severity: "warn", path: "sandbox.enabled", message: "sandbox disabled" };
    expect(syncFindings([board, mem, other], "board-sync")).toEqual([board]);
    expect(syncFindings([board, mem, other], "memory-sync")).toEqual([mem]);
    expect(syncFindings(undefined, "board-sync")).toEqual([]);
  });
});

// SYNC (TEAM CHECK's board/memory status + Reconcile) — DO(a)-(d): two plain states read straight
// off SNAPSHOT.doctor's board-sync/memory-sync findings, never a second source of truth; the trap
// (memory-sync would otherwise warn on literally every brand-new squad) is fixed server-side in
// register.ts's syncDoctorFields, so a squad with nothing to sync yet must show the calm default
// here even though these tests feed the runtime's OWN doctor array directly (never omitting
// memory-sync from it themselves) — proving the renderer's OK-default path independently of the
// server fix, which is proven separately in control-ui-register.test.ts.
describe("SYNC block (renderTeamCheck)", () => {
  it("renders both states from findings: a board-sync warning and a memory-sync warning at once", () => {
    const { renderTeamCheck } = loadTeamCheckHelpers({
      doctor: [
        { code: "board-sync", severity: "warn", path: "", message: "the board is named old; the squad expects alpha" },
        { code: "memory-sync", severity: "warn", path: "", message: "the memory tree holds a scope for ghost, who is no longer a member of this squad" },
      ],
    });
    const html = renderTeamCheck();
    expect(html).toContain("Board:");
    expect(html).toContain("the board is named old; the squad expects alpha");
    expect(html).toContain("Memory:");
    expect(html).toContain("holds a scope for ghost");
    expect((html.match(/class="warn"/g) || []).length).toBe(2);
    expect(html).not.toContain("Board: in sync.");
    expect(html).not.toContain("Memory: nothing to sync yet.");
  });

  it("a squad with no memory tree and no cards produces no warning — reads as the calm defaults, not alarms", () => {
    const { renderTeamCheck } = loadTeamCheckHelpers({ doctor: [] });
    const html = renderTeamCheck();
    expect(html).toContain("Board: in sync.");
    expect(html).toContain("Memory: nothing to sync yet.");
    expect(html).not.toContain('class="warn"');
  });

  it("an orphan memory scope DOES produce a warning, and the copy beside Reconcile says it will not delete", () => {
    const { renderTeamCheck } = loadTeamCheckHelpers({
      doctor: [{ code: "memory-sync", severity: "warn", path: "", message: "the memory tree holds a scope for \"ghost\", who is no longer a member of this squad" }],
    });
    const html = renderTeamCheck();
    expect(html).toContain('class="warn"');
    expect(html).toContain("who is no longer a member of this squad");
    expect(html).toContain("It never deletes: an orphan card or memory scope stays listed above until you decide.");
  });

  it("an orphan board card DOES produce a warning, with the same never-deletes copy beside Reconcile", () => {
    const { renderTeamCheck } = loadTeamCheckHelpers({
      doctor: [{ code: "board-sync", severity: "warn", path: "", message: 'a card is assigned to "ghost", who is no longer a member of this squad' }],
    });
    const html = renderTeamCheck();
    expect(html).toContain('class="warn"');
    expect(html).toContain("who is no longer a member of this squad");
    expect(html).toContain("It never deletes: an orphan card or memory scope stays listed above until you decide.");
  });

  it("excludes board-sync/memory-sync from the collapsed 'N notes' — each gets its own dedicated line instead", () => {
    const { renderTeamCheck } = loadTeamCheckHelpers({
      doctor: [
        { code: "board-sync", severity: "warn", path: "", message: "no board yet" },
        { code: "sandbox-off", severity: "warn", path: "sandbox.enabled", message: "sandbox disabled" },
      ],
    });
    const html = renderTeamCheck();
    // Only the unrelated sandbox-off warning is counted in "N notes"; board-sync shows only as its
    // own dedicated "Board:" line, never duplicated inside <details>.
    expect(html).toContain("<summary>Team check · 1 note</summary>");
    expect(html).toContain("Board: no board yet");
    expect(html.split("no board yet")).toHaveLength(2);
  });

  it("shows the Reconcile button disabled and relabelled while a reconcile is in flight", () => {
    const { renderTeamCheck } = loadTeamCheckHelpers({ doctor: [] }, { reconcileBusy: true });
    const html = renderTeamCheck();
    expect(html).toContain("data-reconcile disabled");
    expect(html).toContain("Reconciling…");
  });

  it("shows the last reconcile result under the button", () => {
    const { renderTeamCheck } = loadTeamCheckHelpers({ doctor: [] }, { reconcileResult: "board alpha synced · 1 memory folder created" });
    const html = renderTeamCheck();
    expect(html).toContain("board alpha synced · 1 memory folder created");
  });
});
