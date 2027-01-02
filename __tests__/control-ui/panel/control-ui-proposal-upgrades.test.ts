import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import { renderPanelHtml } from "../../../src/control-ui/panel/panel-html.js";
import type { PanelSnapshot } from "../../../src/control-ui/panel/panel-data.js";
import { loadTab, tabFn } from "../../helpers/tab-script.js";

function makeSnapshot(id: string, name: string, manifestOverrides: Record<string, unknown> = {}): PanelSnapshot {
  const manifest = {
    schemaVersion: 1,
    id,
    name,
    sharedDir: `/tmp/${id}/shared`,
    privateRoot: `/tmp/${id}/private`,
    sharedMount: "/squad",
    coordinator: { id: "lead", role: "coordinator", identity: { name: "Lead" } },
    specialists: [{ id: "writer", role: "writer", domain: "docs", identity: { name: "Writer" } }],
    ephemerals: [
      { id: "browser-ops", role: "browser", purpose: "Browse docs", model: "openai/gpt-4o", tools: { allow: ["bobby-browser__*"] } },
      { id: "scout", role: "researcher", purpose: "Scan sources", model: "openai/gpt-old" },
    ],
    workflows: [{ id: "brief", name: "Brief", steps: [{ id: "s1", title: "Step 1", runner: "lead" }] }],
    sandbox: { enabled: false },
    ...manifestOverrides,
  };
  return {
    configured: true,
    manifestPath: `/tmp/${id}.json`,
    manifest,
    squads: [
      { id: "alpha-ops", name: "Alpha Ops" },
      { id: "media-lab", name: "Media Lab" },
    ],
    squadsDir: "/tmp",
    presets: [],
    team: { name },
    squad: { id, name, sharedDir: manifest.sharedDir, sharedMount: "/squad", sharedState: "present", sandboxEnabled: false },
    members: [
      { id: "lead", tier: "coordinator", role: "coordinator", source: "agent", workspaceState: "present", provisioned: true, displayName: "Lead" },
      { id: "writer", tier: "specialist", role: "writer", source: "agent", workspaceState: "present", provisioned: true, displayName: "Writer" },
    ],
    ephemerals: [],
    domains: [],
    scopes: [{ label: "squad", factCount: 0 }],
    memoryDir: `/tmp/${id}/private/.memory`,
    graph: { width: 400, height: 300, nodes: [], edges: [], domains: [] },
    archetypes: [],
    skins: [],
    dashboards: [],
    dashboardsEnabled: [],
    dashboardsSkipped: [],
    doctor: [],
    workboard: { boardId: id, path: `/workboard/${id}` },
    nonce: "n0",
    readToken: "r0",
    installed: true,
  } as unknown as PanelSnapshot;
}

function makeUpgradeProposal(overrides: Record<string, unknown> = {}) {
  return {
    id: "prop-alpha-1",
    createdAt: "2026-12-20T10:00:00.000Z",
    proposedBy: "scout",
    mode: "upgrade",
    effectiveSandbox: { enabled: true, backend: "docker" },
    goal: "Tighten browser-ops tool loadout and update scout model.",
    squad: {
      id: "alpha-ops",
      name: "Alpha Ops",
      coordinator: { id: "lead", name: "Lead", role: "coordinator", why: "Coordinates the team." },
      specialists: [{ id: "writer", name: "Writer", role: "writer", domain: "docs", why: "Writes docs." }],
      ephemerals: [
        {
          id: "browser-ops",
          name: "Browser Ops",
          role: "browser",
          purpose: "Browse docs",
          model: "openai/gpt-4o",
          modelWhy: "Reliable tool calling",
          isolation: "runtime",
          tools: { allow: ["bobby-browser__*"], deny: ["bobby-browser__cookie_set", "bobby-browser__evaluate_javascript"] },
        },
        {
          id: "scout",
          name: "Scout",
          role: "researcher",
          purpose: "Scan sources",
          model: "openai/gpt-dead",
          allowedModels: ["openai/gpt-dead", "openai/gpt-4o"],
          modelWhy: "Fast search",
        },
      ],
      workflows: [{ id: "brief", name: "Brief", steps: [{ id: "s1", title: "Step 1", runner: "lead" }] }],
    },
    upgradeDiff: {
      hasChanges: true,
      settingsChanged: [],
      members: [],
      profiles: [
        { id: "browser-ops", name: "Browser Ops", change: "updated", beforeToolCount: 0, afterToolCount: 1, beforeDenyCount: 0, afterDenyCount: 2, fields: ["tools"] },
        { id: "scout", name: "Scout", change: "updated", beforeModel: "openai/gpt-old", afterModel: "openai/gpt-dead", fields: ["model"] },
      ],
      workflows: [],
      unchangedCounts: { members: 2, profiles: 0, workflows: 1 },
    },
    doctor: {
      errors: [{ code: "model-unavailable", path: "ephemerals.1.model", message: 'model "openai/gpt-dead" is listed but not available' }],
      warnings: [
        { code: "tool-deny-overlaps-wildcard", path: "ephemerals.0.tools.deny.0", message: '"bobby-browser__cookie_set" overlaps allow wildcard "bobby-browser__*".' },
        { code: "tool-deny-overlaps-wildcard", path: "ephemerals.0.tools.deny.1", message: '"bobby-browser__evaluate_javascript" overlaps allow wildcard "bobby-browser__*".' },
      ],
    },
    status: "pending",
    ...overrides,
  };
}

function makeNewProposal() {
  return {
    id: "prop-docs-1",
    createdAt: "2026-12-20T10:00:00.000Z",
    proposedBy: "main",
    mode: "create",
    goal: "Spin up a new documentation crew.",
    squad: {
      id: "docs-crew",
      name: "Docs Crew",
      coordinator: { id: "lead", name: "Lead", role: "coordinator", why: "Coordinates docs." },
      specialists: [{ id: "scribe", name: "Scribe", role: "writer", domain: "docs", why: "Drafts docs." }],
    },
    doctor: { errors: [], warnings: [] },
    status: "pending",
  };
}

function bootConfiguredTab(snapshot: PanelSnapshot, proposals: unknown[], models: unknown[] = []) {
  const tab = loadTab({ SNAPSHOT: snapshot });
  tab.document.body.innerHTML = parseHTML(renderPanelHtml(snapshot)).document.body.innerHTML;
  tab.state.proposals = proposals;
  tab.state.proposalsLoaded = true;
  tab.state.catalog = {
    roles: ["coordinator", "writer"],
    domains: ["docs"],
    agents: { ok: true, data: [] },
    skills: { ok: true, data: { list: [] } },
    models: {
      ok: true,
      data: models.length
        ? models
        : [
            { key: "openai/gpt-4o", available: true, local: false },
            { key: "mlx/qwen-local", available: true, local: true },
            { key: "openai/gpt-dead", available: false, local: false },
          ],
    },
  };
  return tab;
}

describe("proposal upgrades and UI polish", () => {
  it("reviews and applies an upgrade on the selected card, with separate requests and visible progress", async () => {
    const proposal = makeUpgradeProposal();
    proposal.doctor.errors = [];
    const snapshot = makeSnapshot("alpha-ops", "Alpha Ops");
    const tab = bootConfiguredTab(snapshot, [proposal]);
    tab.state.view = "#fight";
    tab.render();
    const view = tab.document.getElementById("view-fight");
    const card = () => view.querySelector(".prop");
    const review = card().querySelector("[data-prop-approve]");
    expect(review.textContent).toBe("Review upgrade");
    expect(review.disabled).toBe(false);
    expect(card().querySelector("details.prop-warnings summary").textContent).toContain("2 warnings");
    const requests: Array<{ args: Record<string, unknown> }> = [];
    const preview = Promise.withResolvers<Response>();
    const apply = Promise.withResolvers<Response>();
    const refresh = Promise.withResolvers<Response>();
    tab.fetch = (path: string, options?: RequestInit) => {
      if (path.endsWith("/action")) {
        requests.push(JSON.parse(String(options?.body)));
        return requests.length === 1 ? preview.promise : apply.promise;
      }
      if (path.includes("?snapshot=")) return refresh.promise;
      return new Promise(() => {});
    };
    review.click();
    expect(requests.map((r) => r.args)).toEqual([{ id: proposal.id, confirm: false }]);
    expect(card().querySelector('[role="status"]').textContent).toContain("Checking upgrade");
    expect(card().querySelector("[data-prop-edit-focus], [data-prop-dismiss], [data-prop-approve]")).toBeNull();
    preview.resolve(Response.json({
      ok: true, mode: "upgrade", proposalReview: "reviewed-plan", upgradeDiff: proposal.upgradeDiff,
      plan: { members: [], pickerDelta: 0 },
    }));
    await vi.waitFor(() => expect(card().querySelector("[data-up-start]")?.textContent).toBe("Approve upgrade"));
    expect(view.querySelectorAll(".start")).toHaveLength(1);
    expect(card().textContent.match(/What changes/g)).toHaveLength(1);
    expect(card().textContent).not.toContain("Each member is created");
    expect(requests).toHaveLength(1);
    card().querySelector("[data-up-start]").click();
    expect(requests[1]?.args).toEqual({ id: proposal.id, confirm: true, proposalReview: "reviewed-plan" });
    expect(card().querySelector('[role="status"]').textContent).toContain("Applying upgrade");
    expect(card().querySelector("[data-up-close]")).toBeNull();
    apply.resolve(Response.json({ ok: true, mode: "upgrade", squad: "alpha-ops" }));
    await vi.waitFor(() => expect(card()?.querySelector('[role="status"]')?.textContent).toContain("Refreshing squad"));
    tab.state.proposals = [];
    tab.render();
    expect(card()?.querySelector('[role="status"]')?.textContent).toContain("Refreshing squad");
    refresh.resolve(Response.json(snapshot));
    await vi.waitFor(() => expect(view.querySelector(".prop")).toBeNull());
    expect(tab.document.body.textContent).toContain("Alpha Ops upgraded");
    expect(requests).toHaveLength(2);
  });

  it.each([
    ["fight", "create", "prop-alpha-1"],
    ["create", "fight", "prop-docs-1"],
  ])("provides a return to the active %s review from %s", async (reviewView, otherView, id) => {
    const upgrade = makeUpgradeProposal();
    upgrade.doctor.errors = [];
    const tab = bootConfiguredTab(makeSnapshot("alpha-ops", "Alpha Ops"), [upgrade, makeNewProposal()]);
    tab.history.replaceState = (_state: unknown, _title: string, url: string) => { tab.location.hash = url; };
    tab.fetch = (path: string) => path.endsWith("/action")
      ? Promise.resolve(Response.json({ ok: true, mode: reviewView === "fight" ? "upgrade" : "create", plan: { members: [] } }))
      : new Promise(() => {});
    tab.go(`#${reviewView}`);
    await tab.openStartStep(id);
    tab.go(`#${otherView}`);
    const other = tab.document.getElementById(`view-${otherView}`);
    expect(other.querySelector(".start")).toBeNull();
    expect(other.querySelector("[data-prop-approve]").disabled).toBe(true);
    other.querySelector(`[data-view="${reviewView}"]`).click();
    expect(tab.state.view).toBe(`#${reviewView}`);
    tab.document.getElementById(`view-${reviewView}`).querySelector(".prop [data-up-close]").click();
    tab.go(`#${otherView}`);
    expect(other.querySelector("[data-prop-approve]").disabled).toBe(false);
  });

  it("keeps a refused preview and recovery on the card without confirming anything", async () => {
    const proposal = makeUpgradeProposal();
    proposal.doctor.errors = [];
    const tab = bootConfiguredTab(makeSnapshot("alpha-ops", "Alpha Ops"), [proposal]);
    tab.state.view = "#fight";
    tab.fetch = () => Response.json({ ok: false, errors: ["Plan has changed"] }, { status: 409 });
    await tab.openStartStep(proposal.id);
    const view = tab.document.getElementById("view-fight");
    expect(view.querySelector('.prop [role="alert"]')?.textContent).toContain("Plan has changed");
    expect(view.querySelector("[data-up-start]")).toBeNull();
    view.querySelector(".prop [data-up-close]").click();
    expect(view.querySelector("[data-prop-approve]").disabled).toBe(false);
    expect(tab.state.up).toBeNull();
  });

  it("requires fresh review after an asynchronous upgrade refusal and preserves both risk checks", async () => {
    const proposal = makeUpgradeProposal();
    proposal.doctor.errors = [];
    const tab = bootConfiguredTab(makeSnapshot("alpha-ops", "Alpha Ops"), [proposal]);
    tab.state.view = "#fight";
    const view = tab.document.getElementById("view-fight");
    const start = () => view.querySelector(".prop [data-up-start]");
    const requests: Array<{ args: Record<string, unknown> }> = [];
    tab.fetch = (path: string, options?: RequestInit) => {
      if (path.includes("?job=")) return Response.json({
        state: "failed", result: { reviewRequired: true, errors: ["The plan changed."] },
      });
      if (!path.endsWith("/action")) return new Promise(() => {});
      const request = JSON.parse(String(options?.body));
      if (request.action === "inference-status") return Response.json({ ok: true });
      requests.push(request);
      if (request.args.confirm) return Response.json({ ok: true, jobId: "upgrade-job" }, { status: 202 });
      return Response.json({
        ok: true, mode: "upgrade", proposalReview: "review-token", upgradeDiff: proposal.upgradeDiff,
        plan: { members: [], newBackings: [{ id: "helper", workspace: "/work/helper" }], backingReview: "backing-token",
          templateRisk: { warnings: ["Review this template."] } },
      });
    };
    await tab.openStartStep(proposal.id);
    expect(requests).toEqual([expect.objectContaining({ action: "squad-proposal-approve" })]);
    expect(start().disabled).toBe(true);
    for (const attr of ["data-up-backing-ack", "data-up-ack"]) {
      expect(start().disabled).toBe(true);
      const control = view.querySelector("[" + attr + "]");
      control.checked = true;
      control.dispatchEvent(new tab.Event("change", { bubbles: true }));
    }
    expect(start().disabled).toBe(false);
    expect(requests.map((r) => r.args)).toEqual([{ id: proposal.id, confirm: false }]);
    await tab.startUp();
    expect(requests[1]?.args).toMatchObject({
      confirm: true, approvedBackings: ["helper"], backingReview: "backing-token", acknowledgeTemplateRisk: true,
    });
    expect(view.querySelector('.prop [role="alert"]').textContent).toBe("The plan changed.");
    expect(start().textContent).toBe("Review again");
    await tab.startUp();
    expect(requests[2]?.args).toEqual({ id: proposal.id, confirm: false });
    expect(start().disabled).toBe(true);
  });

  it("keeps blocking errors visible outside the optional warning details", () => {
    const proposal = makeUpgradeProposal();
    const tab = bootConfiguredTab(makeSnapshot("alpha-ops", "Alpha Ops"), [proposal]);
    tab.state.view = "#fight";
    tab.render();
    const card = tab.document.querySelector("#view-fight .prop");
    expect(card.querySelector("[data-prop-approve]").disabled).toBe(true);
    expect(card.querySelector(".prop-warnings .is-err")).toBeNull();
    expect(card.querySelector(".prop-warnings .is-warn")).toBeTruthy();
    expect(card.querySelector(".is-err").textContent).toContain("unavailable");
    expect(card.querySelector(".prop-actions").textContent).toContain("Fix 1 error");
  });

  it("scopes upgrade proposals strictly to their target squad on #view-fight and new proposals to #view-create", () => {
    const upgradeProp = makeUpgradeProposal();
    const newProp = makeNewProposal();

    const alphaTab = bootConfiguredTab(makeSnapshot("alpha-ops", "Alpha Ops"), [upgradeProp, newProp]);
    alphaTab.state.view = "#fight";
    alphaTab.render();
    const alphaFightHtml = alphaTab.document.getElementById("view-fight").innerHTML;
    expect(alphaFightHtml).toContain("Upgrade Alpha Ops");
    expect(alphaFightHtml).not.toContain("Docs Crew");

    alphaTab.dismissProposal("prop-alpha-1");
    expect(alphaTab.document.getElementById("view-fight").innerHTML).not.toContain("Upgrade Alpha Ops");

    alphaTab.onProposalChipClick();
    expect(alphaTab.document.getElementById("view-fight").innerHTML).toContain("Upgrade Alpha Ops");

    const mediaTab = bootConfiguredTab(makeSnapshot("media-lab", "Media Lab"), [upgradeProp, newProp]);
    mediaTab.state.view = "#fight";
    mediaTab.state.proposalOpen = true;
    mediaTab.render();
    const mediaFightHtml = mediaTab.document.getElementById("view-fight").innerHTML;
    expect(mediaFightHtml).not.toContain("Upgrade Alpha Ops");
    expect(mediaFightHtml).not.toContain("Docs Crew");

    mediaTab.state.view = "#create";
    mediaTab.render();
    const createHtml = mediaTab.document.getElementById("view-create").innerHTML;
    expect(createHtml).toContain("Docs Crew");
    expect(createHtml).not.toContain("Upgrade Alpha Ops");
  });

  it("renders smart #proposal-chip labels and routes to current upgrade, other squad switch, or #create", async () => {
    const upgradeProp = makeUpgradeProposal();
    const newProp = makeNewProposal();

    const alphaTab = bootConfiguredTab(makeSnapshot("alpha-ops", "Alpha Ops"), [upgradeProp, newProp]);
    alphaTab.renderProposalChip();
    const alphaChip = alphaTab.document.getElementById("proposal-chip");
    expect(alphaChip.hidden).toBe(false);
    expect(alphaChip.textContent).toBe("1 squad upgrade · +1");

    const mediaTab = bootConfiguredTab(makeSnapshot("media-lab", "Media Lab"), [upgradeProp]);
    mediaTab.renderProposalChip();
    const mediaChip = mediaTab.document.getElementById("proposal-chip");
    expect(mediaChip.textContent).toBe("Upgrade · Alpha Ops");

    const switched: string[] = [];
    mediaTab.switchSquad = async (id: string) => { switched.push(id); };
    mediaTab.onProposalChipClick();
    expect(mediaTab.state.proposalOpen).toBe(true);
    expect(switched).toEqual(["alpha-ops"]);

    const newOnlyTab = bootConfiguredTab(makeSnapshot("media-lab", "Media Lab"), [newProp]);
    newOnlyTab.history = {
      replaceState(_s: unknown, _t: string, url: string) {
        const hashIdx = String(url).indexOf("#");
        newOnlyTab.location.hash = hashIdx >= 0 ? String(url).slice(hashIdx) : String(url);
      },
      pushState() {},
      back() {},
    };
    newOnlyTab.renderProposalChip();
    expect(newOnlyTab.document.getElementById("proposal-chip").textContent).toBe("1 proposed squad");
    newOnlyTab.onProposalChipClick();
    expect(newOnlyTab.state.view).toBe("#create");
  });

  it("renders upgrade card header, readable truncated goal, diff summary, collapsed roster, and sentence-case actions", async () => {
    const longGoal = "Improve browser automation reliability and align research models across the squad. ".repeat(6).trim();
    const prop = makeUpgradeProposal({ goal: longGoal });
    const tab = bootConfiguredTab(makeSnapshot("alpha-ops", "Alpha Ops"), [prop]);
    const html = tab.proposalCardMarkup(prop, false);

    expect(html).toContain('<span class="chip prop-kind is-upgrade">Squad upgrade</span>');
    expect(html).toContain('<h2 class="prop-title" id="prop-prop-alpha-1">Upgrade Alpha Ops</h2>');
    expect(html).not.toContain('<h3 class="w-title"');
    expect(html).toContain('<p class="prop-goal">');
    expect(html).toContain('<details class="prop-goal-more"><summary>Read full rationale</summary>');
    expect(html).toContain("What changes");
    expect(html).toContain("Roster unchanged");
    expect(html).toContain("2 profiles updated");
    expect(html).toContain("Model: openai/gpt-old → openai/gpt-dead");
    expect(html).toContain("Loadout: open → 1 tool");
    expect(html).toContain("Deny: 0 → 2");
    expect(html).toContain('<details class="prop-full-roster"><summary>View full proposed roster &amp; profiles</summary>');
    expect(html).toContain("Runtime lane · bobby-browser__*");
    expect(html).not.toContain("Dedicated agent · bobby-browser__*");
    const backed = makeUpgradeProposal();
    backed.squad.ephemerals[0]!.isolation = "backing";
    expect(tab.proposalCardMarkup(backed, false)).toContain("Dedicated agent · bobby-browser__*");
    expect(html).toContain("Approve upgrade");
    expect(html).toContain("Edit plan");
    expect(html).toContain(">Reject</button>");

    expect(html).toContain("Docker sandbox");
    expect(tab.proposalEditorMarkup(prop, prop.squad, false)).toContain('<option value="docker" selected>Docker</option>');

    const collision = makeUpgradeProposal({
      mode: "create", upgradeDiff: undefined,
      doctor: { errors: [{ code: "squad-exists", message: "A squad with this ID already exists" }], warnings: [] },
    });
    tab.state.proposals = [collision];
    expect(tab.renderProposalsMarkup("fight")).toBe("");
    const collisionHtml = tab.renderProposalsMarkup("create");
    expect(collisionHtml).toContain("A squad with this ID already exists");
    expect(collisionHtml).toContain('data-prop-approve="prop-alpha-1" disabled');
    expect(collisionHtml).not.toContain("What changes");

    const asked: unknown[] = [];
    const fn = tabFn("state", "SNAPSHOT", "confirmDanger", "rejectProposal", "return askRejectProposal;")(
      { proposals: [prop] },
      makeSnapshot("alpha-ops", "Alpha Ops"),
      async (opts: unknown) => { asked.push(opts); return false; },
      async () => {},
    ) as (id: string) => Promise<void>;
    await fn("prop-alpha-1");
    expect(asked).toEqual([{
      title: "Reject this upgrade?",
      message: "The upgrade for Alpha Ops is dropped from the proposals.",
      confirmLabel: "Reject upgrade",
    }]);
  });

  it.each([
    [{ deny: ["exec"] }, "exec"],
    [{ rules: [{ tool: "exec", denyParams: ["host"] }] }, "1 tool rule"],
  ])("shows the runtime lane for a profile with %j", (tools, detail) => {
    const prop = makeUpgradeProposal();
    const profile = { ...prop.squad.ephemerals[1]!, tools };
    const tab = bootConfiguredTab(makeSnapshot("alpha-ops", "Alpha Ops"), [prop]);
    const { document } = parseHTML(tab.proposalCardMarkup({
      ...prop, squad: { ...prop.squad, ephemerals: [profile] },
    }, false));
    const roster = document.querySelector(".prop-full-roster")?.textContent;
    expect(roster).toContain("Runtime lane");
    expect(roster).toContain(detail);
    expect(roster).not.toContain("Uses the caller’s agent and permissions");
  });

  it("humanizes doctor findings, groups wildcard deny overlaps, and opens Edit plan focused on the control", () => {
    const prop = makeUpgradeProposal();
    const tab = bootConfiguredTab(makeSnapshot("alpha-ops", "Alpha Ops"), [prop]);
    tab.state.view = "#fight";
    tab.render();

    const fightHtml = tab.document.getElementById("view-fight").innerHTML;
    expect(fightHtml).toContain("<strong>Browser Ops</strong> — 2 deny rules overlap an allow wildcard (<code>bobby-browser__*</code>) and take precedence over it");
    expect(fightHtml).toContain("View rules (2)");
    expect(fightHtml).toContain('data-prop-edit-focus="prop-alpha-1:ephemeral:0:tools">Edit tools</button>');
    expect(fightHtml).toContain("<strong>Scout</strong> — model <code>openai/gpt-dead</code> is unavailable on this host");
    expect(fightHtml).toContain('data-prop-edit-focus="prop-alpha-1:ephemeral:1:model">Choose available model</button>');

    tab.focusProposalEdit("prop-alpha-1:ephemeral:0:tools");
    expect(tab.state.propEdit?.id).toBe("prop-alpha-1");
    expect(tab.state.propFocus).toBeNull();
    const toolsDetails = tab.document.querySelector('[data-pedit-eph="0"] .pedit-tools');
    expect(toolsDetails?.open).toBe(true);
  });

  it("redesigns Edit plan without spurious backingWhy, clears stale allowedModels/modelWhy, and edits tools or removes profiles", () => {
    const prop = makeUpgradeProposal();
    const tab = bootConfiguredTab(makeSnapshot("alpha-ops", "Alpha Ops"), [prop]);
    tab.state.view = "#fight";
    tab.state.propEdit = { id: prop.id, squad: structuredClone(prop.squad) };
    tab.render();

    const editorHtml = tab.document.getElementById("view-fight").innerHTML;
    expect(editorHtml).toContain("pedit-section");
    expect(editorHtml).toContain("pedit-card");
    expect(editorHtml).toContain("Unavailable model");
    expect(editorHtml).toContain("openai/gpt-dead (unavailable)");
    expect(editorHtml).toContain("Purpose &amp; tools · 1 allowed · 2 denied");
    expect(editorHtml).not.toContain('data-pf="eph.0.backingWhy"');

    // Persistent backing rationale still appears when private memory (without runtime-only isolation) or backing isolation applies.
    delete tab.state.propEdit.squad.ephemerals[0].isolation;
    tab.state.propEdit.squad.ephemerals[0].memory = "private";
    tab.render();
    expect(tab.document.getElementById("view-fight").innerHTML).toContain('data-pf="eph.0.backingWhy"');

    // Switching scout between models preserves modelWhy and drops unavailable allowedModels.
    tab.updateProposalDraftField("eph.1.model", "mlx/qwen-local");
    expect(tab.state.propEdit.squad.ephemerals[1].model).toBe("mlx/qwen-local");
    expect(tab.state.propEdit.squad.ephemerals[1].modelWhy).toBe("Fast search");
    expect(tab.state.propEdit.squad.ephemerals[1].allowedModels).toEqual(["openai/gpt-4o"]);

    // Clearing model clears model, modelWhy, and unavailable entries.
    tab.state.propEdit.squad.ephemerals[1].allowedModels = ["openai/gpt-dead"];
    tab.updateProposalDraftField("eph.1.model", "");
    expect(tab.state.propEdit.squad.ephemerals[1].model).toBeUndefined();
    expect(tab.state.propEdit.squad.ephemerals[1].modelWhy).toBeUndefined();
    expect(tab.state.propEdit.squad.ephemerals[1].allowedModels).toBeUndefined();

    // Editing ephemeral toolsAllow/toolsDeny and removing a profile.
    tab.updateProposalDraftField("ephemeral.0.toolsAllow", "bobby-browser__click, bobby-browser__snapshot");
    tab.updateProposalDraftField("ephemeral.0.toolsDeny", "");
    expect(tab.state.propEdit.squad.ephemerals[0].tools).toEqual({ allow: ["bobby-browser__click", "bobby-browser__snapshot"] });

    tab.removeProposalEphemeral(1);
    expect(tab.state.propEdit.squad.ephemerals).toHaveLength(1);
  });
});
