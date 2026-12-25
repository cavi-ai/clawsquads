import { describe, expect, it, vi } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { extractFunction, extractVarDecl, makeFn } from "../../helpers/runtime-source.js";
import { loadWorkflowHelpers } from "../../helpers/workflow-runtime.js";
import { workflowStep, baseWorkflowState } from "../../helpers/panel-app-runtime.js";

// DESIGN A WORKFLOW (/add=workflow) + WORKFLOWS (BOARD view): "ask the specialist to design a workflow"
// end to end — the goal box posts workflow-propose, the reply is an editable proposal (runner is
// always a <select> of real ids, needs always a checkbox list of earlier steps only) that Approve
// posts through the existing manifest route, and the BOARD view's Workflows block renders a saved
// workflow's own SVG graph, steps, doctor findings, and a Start workflow button that renders
// created/reused/guidance honestly.


describe("MEMBERS and BOARD wording, layout and display names", () => {
  const fns = (names: string[]) => names.map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n");
  const members = [
    { id: "m-atlas", displayName: "Atlas", tier: "coordinator" },
    { id: "m-brick", displayName: "Brick", tier: "specialist" },
  ];
  const baseSnapshot = (over: Record<string, unknown> = {}) => ({
    members,
    ephemerals: [] as { id: string }[],
    scopes: [{ label: "squad", factCount: 0 }, { label: "m-atlas", factCount: 0 }],
    squad: { sharedMount: "/squad", sharedState: "present" },
    team: { name: "Rig Starter" },
    workboard: { boardId: "my-squad", path: "/workboard/my-squad" },
    ...over,
  });
  const gateway = (known: boolean) => ({ ok: true, data: { "m-atlas": { known }, "m-brick": { known: true } } });

  function loadSelect(snapshot: unknown, state: Record<string, unknown>) {
    const body =
      "function memberCard() { return {}; } function memberTileMarkup() { return ''; } function renderWiring() { return '<wiring></wiring>'; } function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }\n" +
      fns(["esc", "ageWords", "ago", "updatedFooter", "displayNameOf", "findMember", "totalFacts", "gatewayKnownCount", "scopeRowLabel", "memoryScopesMarkup", "renderSelect"]) +
      "\nreturn renderSelect;";
    return makeFn("state", "SNAPSHOT", body)(state, snapshot) as () => string;
  }

  it("MEMBERS titles the roster by member count, naming specialists only when the squad has them", () => {
    const html = loadSelect(baseSnapshot(), { live: null })();
    expect(html).toContain("<h2>2 members</h2>");
    expect(html).not.toMatch(/standing|spawnable/i);
    const withEph = loadSelect(baseSnapshot({ ephemerals: [{ id: "s1" }, { id: "s2" }] }), { live: null })();
    expect(withEph).toContain("<h2>2 members, 2 on-demand profiles</h2>");
  });

  it("MEMBERS shows only 'Nothing remembered yet.' and no Show all while no fact exists anywhere", () => {
    const html = loadSelect(baseSnapshot(), { live: null, showAllScopes: false })();
    expect(html).toContain("Nothing remembered yet.");
    expect(html).not.toContain("data-toggle-scopes");
    expect(loadSelect(baseSnapshot(), { live: null, showAllScopes: true })()).not.toContain("data-toggle-scopes");
  });

  it("MEMBERS offers Show all scopes when facts exist and an empty scope is hidden, and Hide empty once shown", () => {
    const snap = baseSnapshot({ scopes: [{ label: "squad", factCount: 3 }, { label: "m-atlas", factCount: 0 }] });
    const closed = loadSelect(snap, { live: null, showAllScopes: false })();
    expect(closed).toContain("Whole squad");
    expect(closed).toContain(">Show all scopes</button>");
    expect(closed).not.toContain("Atlas <b>0</b>");
    const open = loadSelect(snap, { live: null, showAllScopes: true })();
    expect(open).toContain("Atlas <b>0</b>");
    expect(open).toContain(">Hide empty</button>");
    const allShown = loadSelect(baseSnapshot({ scopes: [{ label: "squad", factCount: 2 }] }), { live: null, showAllScopes: false })();
    expect(allShown).not.toContain("data-toggle-scopes");
  });

  it("MEMBERS replaces redundant raw fact bullet dumps with a compact Library summary strip and Open Library link", () => {
    const snap = baseSnapshot({ scopes: [{ label: "squad", factCount: 5, recent: ["Ship on Fridays", "Use <b> sparingly", "Tests first"] }, { label: "m-atlas", factCount: 2, recent: ["Always verify"] }] });
    const html = loadSelect(snap, { live: null, showAllScopes: false })();
    expect(html).toContain("Roster readiness &amp; memory");
    expect(html).toContain("7 facts");
    expect(html).toContain("Whole squad <b>5</b>");
    expect(html).toContain("Atlas <b>2</b>");
    expect(html).toContain('data-view="library">Open Library →</button>');
    expect(html).not.toContain("Ship on Fridays");
    expect(html).not.toContain('class="mfacts"');
  });

  it("MEMBERS footer states the shared folder and the gateway count in words", () => {
    const ok = loadSelect(baseSnapshot(), { live: { at: Date.now(), gateway: gateway(true) } })();
    expect(ok).toContain("Shared folder: ready");
    expect(ok).toContain("On the gateway: 2 of 2");
    expect(ok).not.toMatch(/PRESENT|Gateway knows/);
    const bad = loadSelect(
      baseSnapshot({ squad: { sharedMount: "/squad", sharedState: "missing" } }),
      { live: { at: Date.now(), gateway: gateway(false) } },
    )();
    expect(bad).toContain("Shared folder: missing");
    expect(bad).toContain("On the gateway: 1 of 2");
  });

  it("MEMBERS footer words its age like the home view: lowercase unit, a space", () => {
    const at = (ms: number) => ({ live: { at: Date.now() - ms, gateway: gateway(true) } });
    expect(loadSelect(baseSnapshot(), at(5_000))()).toContain("<span>Updated now</span>");
    expect(loadSelect(baseSnapshot(), at(5 * 60_000))()).toContain("<span>Updated 5 min ago</span>");
    expect(loadSelect(baseSnapshot(), at(76 * 86_400_000))()).toContain("<span>Updated 76 d ago</span>");
    expect(loadSelect(baseSnapshot(), { live: null })()).toContain("<span>Updated —</span>");
    expect(loadSelect(baseSnapshot(), at(3 * 3_600_000))()).not.toMatch(/Updated \d+[SMHD]\b/);
  });

  it("MEMBERS adds a member from a button in the panel head, not from a tile in the roster", () => {
    const html = loadSelect(baseSnapshot(), { live: null })();
    expect(html).toContain('<div class="head-actions"><button type="button" class="btn sm" data-goto="/add=*">Add member</button>');
    expect(html).not.toContain('<div class="name">Add</div>');
  });

  it("BOARD's workflow select takes the squad switcher's styling", () => {
    expect(PANEL_STYLE).toMatch(/\.home-head \.hh-switch, select\[data-workflow-pick\][^{]*\{[^}]*appearance: none/);
    expect(PANEL_STYLE).toMatch(/\.home-head \.hh-switch:hover, select\[data-workflow-pick\]:hover[^{]*\{[^}]*background-color: var\(--tile2\)/);
  });

  type MemberLive = Record<string, { u?: { tokens30d: number; cost30d: number | null } | null; c?: { counts: Record<string, number>; lastEventAt?: number } | null }>;
  function loadCabinet(snapshot: unknown, state: Record<string, unknown>, live: MemberLive = {}, view = "board", workflowsBlock = "<workflows></workflows>") {
    const body =
      "function renderKanban() { return '<kanban></kanban>'; }\n" +
      "function renderWorkflowsBlock() { return WORKFLOWS_BLOCK; } function renderDashboards(designer) { return '<dashboards>' + designer + '</dashboards>'; }\n" +
      "function memberLive(id) { return MEMBER_LIVE[id] || { u: null, c: null }; }\n" +
      fns(["esc", "ageWords", "boardList", "inFlightModel", "needsGate", "needsYouModel", "statTileMarkup", "boardStats", "renderDashboardDesigner", "renderCabinet", "renderWorkflowsView"]) +
      "\nreturn " + (view === "workflows" ? "renderWorkflowsView" : "renderCabinet") + ";";
    return makeFn("state", "SNAPSHOT", "MEMBER_LIVE", "WORKFLOWS_BLOCK", body)({
      dashboardDesigner: { prompt: "", busy: false, status: "", error: "" },
      ...state,
    }, snapshot, live, workflowsBlock) as () => string;
  }
  const tileOf = (html: string, label: string) => new RegExp("<b>([^<]*)</b><small>" + label + "</small>").exec(html)?.[1];

  it("BOARD opens with five tiles (Done, Running, Waiting on you, To do, Last activity); To do is todo + ready + backlog and Waiting on you is the queue", () => {
    const now = Date.now();
    const list = [
      { id: "r1", status: "review", agentId: "m-brick" },
      { id: "b1", status: "blocked", agentId: "m-brick" },
      { id: "n1", status: "running", agentId: "m-atlas" },
      { id: "d1", status: "done", agentId: "m-atlas" },
      { id: "t1", status: "todo", updatedAt: now - 6 * 60000 },
      { id: "t2", status: "ready", agentId: "outside-squad" },
      { id: "t3", status: "backlog" },
    ];
    const cards = { ok: true, data: { list } };
    const html = loadCabinet(baseSnapshot({ scopes: [{ label: "squad", factCount: 3 }, { label: "m-atlas", factCount: 2 }] }), { live: { at: now, gateway: gateway(true), cards } })();
    expect([...html.matchAll(/<small>([^<]*)<\/small>/g)].map((m) => m[1])).toEqual(["Done", "Running", "Waiting on you", "To do", "Last activity"]);
    expect(tileOf(html, "Done")).toBe("1");
    expect(tileOf(html, "To do")).toBe("3");
    expect(tileOf(html, "Running")).toBe("1");
    expect(tileOf(html, "Waiting on you")).toBe("2");
    expect(tileOf(html, "Last activity")).toBe("6 min");
    expect(html).not.toContain("<dashboards>");
    expect(html).not.toContain('class="scopes"');
    expect(html).not.toMatch(/<small>(Members|Specialists|On the gateway|Cards done)<\/small>|DELIVERY|Shared \/squad|PRESENT/);
  });

  it("BOARD renders Dashboards on its dedicated first-class sub-tab with the designer", () => {
    const dashHtml = loadCabinet(baseSnapshot(), { live: { at: Date.now(), gateway: gateway(true) }, boardSubtab: "dashboards" })();
    expect(dashHtml).not.toContain("<kanban>");
    expect(dashHtml).toContain("<dashboards>");
    expect(dashHtml).toContain("Want a different dashboard?");
    expect(dashHtml).toContain('for="board-dashboard-prompt"');
    expect(dashHtml).toContain('id="board-dashboard-prompt"');
    expect(dashHtml).toContain("Unleash your creativity and design your ideal dashboard");
    expect(dashHtml).toContain("Design dashboard");
    expect(dashHtml).not.toContain("Seed dashboard");
  });

  it("BOARD no longer draws the squad graph or the versus block", () => {
    const html = loadCabinet(baseSnapshot(), { live: { at: Date.now(), gateway: gateway(true) } })();
    expect(html).not.toMatch(/graphwrap|squadgraph|graph-caption|class="hud"|fighter|Squad graph|Squad memory|Live usage/);
    expect(html).toMatch(/<kanban><\/kanban><\/div>$/);
    expect(html).not.toContain("Tokens, last 30 days");
    expect(PANEL_APP_SOURCE).not.toMatch(/function renderHud|function hudLedgerLine|function hpSegments|class="hud"/);
  });

  it("BOARD leaves the workflows to their own view, which wraps the workflow block or offers the first one", () => {
    const state = { live: { at: Date.now(), gateway: gateway(true) } };
    expect(loadCabinet(baseSnapshot(), state)()).not.toContain("<workflows>");
    expect(loadCabinet(baseSnapshot(), state, {}, "workflows")()).toBe('<div class="wfv"><workflows></workflows></div>');
    const none = loadCabinet(baseSnapshot(), state, {}, "workflows", "")();
    expect(none).toContain("No workflow yet.");
    expect(none).toContain('<button type="button" class="btn" data-wf-new="1">New workflow</button>');
  });

  function loadTokens(state: Record<string, unknown>, live: MemberLive) {
    const body =
      "function memberLive(id) { return MEMBER_LIVE[id] || { u: null, c: null }; } function faceMarkup(m) { return 'F:' + m.id; } function roleLineOf(id) { return id === 'm-atlas' ? 'Coordinator' : 'Builder'; }\n" +
      "function firstClassIds() { return ['m-atlas', 'm-brick']; }\n" +
      fns(["esc", "displayNameOf", "findMember", "fmtTokens", "durationWords", "ledgerMemberSummary", "renderResultsTable"]) +
      "\nreturn renderResultsTable;";
    return makeFn("state", "SNAPSHOT", "MEMBER_LIVE", body)(state, baseSnapshot(), live) as () => string;
  }
  const run = (member: string, runs: number, failed: number, tokensPerRun: number) => ({ member, runs, completed: runs - failed, failed, tokensPerRun, costPerRun: null, medianDurationMs: 90_000, toolCallsPerRun: 4 });
  const ledger = { ok: true, data: { summary: { members: [run("m-atlas", 1, 0, 120000), run("m-brick", 3, 1, 103250)] } } };

  it("RESULTS holds one table: a row per member with its runs and a 30-day token bar sized against the largest member", () => {
    const html = loadTokens({ live: { ledger } }, { "m-atlas": { u: { tokens30d: 413000, cost30d: null } }, "m-brick": { u: { tokens30d: 206500, cost30d: null } } })();
    expect([...html.matchAll(/<th scope="col"[^>]*>([^<]*)<\/th>/g)].map((m) => m[1])).toEqual(["Member", "Finished", "Stopped", "Tokens a run", "Typical time", "Tool calls a run", "Tokens, 30 days"]);
    expect(html.match(/<tr><th scope="row">/g)).toHaveLength(2);
    expect(html).toContain('<span class="rt-name">Atlas</span><span class="rt-role">Coordinator</span>');
    expect(html).toContain('<td class="num">2</td><td class="num bad">1</td><td class="num">103K</td>');
    expect(html).toContain('<i class="gold" style="width:100%"></i></span><b>413K</b>');
    expect(html).toContain('<i class="cyan" style="width:50%"></i></span><b>207K</b>');
    expect(html).not.toContain("Cost");
    expect(loadTokens({ live: { ledger: { ok: true, data: { summary: { members: [] } } } } }, {})()).toBe("");
  });

  it("RESULTS adds the cost column and the 30-day cost line only when the host reports cost", () => {
    const paid = { ok: true, data: { summary: { members: [{ ...run("m-atlas", 2, 0, 1000), costPerRun: 0.25 }, { ...run("m-brick", 1, 0, 1000), costPerRun: 0.5 }] } } };
    const html = loadTokens({ live: { ledger: paid } }, { "m-atlas": { u: { tokens30d: 10, cost30d: 0.5 } }, "m-brick": { u: { tokens30d: 10, cost30d: 0.5 } } })();
    expect(html).toContain('<th scope="col" class="num">Cost a run</th>');
    expect(html).toContain('<td class="num">$0.25</td>');
    expect(html).toContain('<p class="rt-cap">Cost, 30 days: $1.00</p>');
  });

  function loadWiring(opts: { gw?: boolean | null; compact?: boolean } = {}) {
    const body =
      PANEL_APP_SOURCE.match(/var WIRE_PAD_X = \d+;/)![0] + " var CHAR_WIDTH_EM = 0.7; var ROW_INSET_PX = 24;\n" +
      "function memberLive() { return { c: { counts: { todo: 1, done: 1 } } }; } function gwStatus() { return " + JSON.stringify(opts.gw === undefined ? true : opts.gw) + "; } function isHostMember() { return false; } function loadoutChipText() { return '24 tools'; }\n" +
      "function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }\n" +
      fns(["esc", "maxRowChars", "fitRow", "displayNameOf", "findMember", "findEphemeral", "wireFit", "wireCardLines", "graphMarkup", "renderMemberMatrix", "renderWiring"]) +
      "\nreturn renderWiring;";
    const graph = {
      width: 600, height: 350,
      domains: [{ id: "delivery", x: 290, y: 132, w: 282, h: 106 }],
      edges: [{ kind: "assign", to: ["m-brick"], d: "M135 104 L135 128 L415 128 L415 160" }, { kind: "spawn", to: ["scout"], d: "M260 60 L590 60 L590 290" }],
      captions: [{ x: 145, y: 120, text: "Assigns cards", anchor: "start" }, { x: 580, y: 286, text: "Spawns on demand", anchor: "end" }],
      nodes: [
        { id: "m-atlas", kind: "coordinator", x: 10, y: 20, w: 250, h: 84 },
        { id: "m-brick", kind: "specialist", x: 306, y: 160, w: 220, h: 84 },
        { id: "scout", kind: "ephemeral", x: 306, y: 270, w: 172, h: 66 },
      ],
    };
    const snapshot = baseSnapshot({
      scopes: [{ label: "squad", factCount: 1 }],
      members: [{ id: "m-atlas", displayName: "Atlas", tier: "coordinator" }, { id: "m-brick", displayName: "Brick", tier: "specialist", role: "builder" }],
      ephemerals: [{ id: "scout", purpose: "Reads the repo", applied: { model: "anthropic/claude-haiku-5-5" } }],
      graph,
      ...(opts.compact ? {
        graphTablet: { ...graph, width: 640, height: 520 },
        graphCompact: { ...graph, width: 380, height: 520 },
      } : {}),
    });
    return makeFn("state", "SNAPSHOT", body)({ live: null }, snapshot) as () => string;
  }

  it("MEMBERS holds How the squad is wired: a card per member and per on-demand profile, one connector and caption per tier, a tray per domain", () => {
    const html = loadWiring()();
    expect(html).toContain("<h2>How the squad is wired</h2>");
    expect(html.match(/class="wnode/g)).toHaveLength(3);
    expect(html).toContain(
      '<g class="wnode coordinator" data-id="m-atlas" tabindex="0" role="button" aria-label="Atlas, Coordinator · 24 tools"><title>Atlas\nCoordinator · 24 tools\n2 cards · 1 done</title>' +
        '<rect x="10" y="20" width="250" height="84" rx="12"></rect><circle class="wdot ok" cx="242" cy="43" r="4"></circle>' +
        '<text x="24" y="48" class="wire-name">Atlas</text><text x="24" y="69" class="wire-role">Coordinator · 24 tools</text><text x="24" y="87" class="wire-status">2 cards · 1 done</text></g>',
    );
    expect(html).toContain('<g class="wnode" data-id="m-brick" tabindex="0" role="button" aria-label="Brick, Builder · 24 tools">');
    expect(html).toContain(
      '<g class="wnode eph" data-id="scout" tabindex="0" role="button" aria-label="Scout, Reads the repo"><title>Scout\nReads the repo\nModel claude-haiku-5-5</title>' +
        '<rect x="306" y="270" width="172" height="66" rx="12"></rect>' +
        '<text x="320" y="294" class="wire-name">Scout</text><text x="320" y="311" class="wire-role">Reads the repo</text><text x="320" y="326" class="wire-status">Model claude-haiku-5-5</text></g>',
    );
    expect(html).toContain('<path class="wire-edge" d="M135 104 L135 128 L415 128 L415 160"></path><path class="wire-edge spawn" d="M260 60 L590 60 L590 290"></path>');
    expect(html).toContain('<text x="145" y="120" class="wire-cap" text-anchor="start">Assigns cards</text><text x="580" y="286" class="wire-cap" text-anchor="end">Spawns on demand</text>');
    expect(html).toContain('<rect class="wire-tray" x="284" y="130" width="294" height="114" rx="14"></rect>');
    expect(html).toContain('<text x="292" y="146" class="wire-domain">Delivery</text>');
    expect(html).not.toContain("graph-caption");
    expect(html).not.toMatch(/dasharray|GATEWAY|COORDINATOR|DELIVERY/);
    expect(PANEL_STYLE).toMatch(/#view-select \.wire-edge \{[^}]*stroke: color-mix\(in srgb, var\(--ink\) 25%, transparent\); stroke-width: 1\.5/);
    expect(PANEL_STYLE).toMatch(/#view-select \.wire-edge\.spawn \{ stroke-dasharray: 2 6; \}/);
    expect(PANEL_STYLE).toMatch(/#view-select \.wnode rect \{[^}]*fill: var\(--tile2\); stroke: color-mix\(in srgb, var\(--ink\) 10%, transparent\)/);
    expect(PANEL_STYLE).toMatch(/#view-select \.wire-name \{[^}]*font-size: 15px; font-weight: 800/);
  });

  it("MEMBERS selects wide, tablet and phone wiring by the available panel width", () => {
    const wide = loadWiring()();
    expect(wide.match(/<svg class="wire/g)).toHaveLength(1);
    expect(wide).toContain('<svg class="wire wide" viewBox="0 0 600 350" width="600" height="350" role="group" aria-label="Squad structure">');
    const all = loadWiring({ compact: true })();
    expect(all.match(/<svg class="wire/g)).toHaveLength(3);
    expect(all).toContain('<svg class="wire tablet" viewBox="0 0 640 520" width="640" height="520" role="group" aria-label="Squad structure">');
    expect(all).toContain('<svg class="wire compact" viewBox="0 0 380 520" width="380" height="520" role="group" aria-label="Squad structure">');
    expect(all.indexOf('class="wire wide"')).toBeLessThan(all.indexOf('class="wire compact"'));
    expect(PANEL_STYLE).toContain("@container squad-wiring (width < 850px)");
    expect(PANEL_STYLE).toContain("@container squad-wiring (width < 550px)");
  });

  it("MEMBERS marks a member that is not on the gateway on its wiring card, and one not checked yet with a plain dot", () => {
    const off = loadWiring({ gw: false })();
    expect(off).toContain('<circle class="wdot off" cx="242" cy="43" r="4"></circle>');
    expect(off).toContain(">2 cards · not on the gateway<");
    const unknown = loadWiring({ gw: null })();
    expect(unknown).toContain('<circle class="wdot" cx="242" cy="43" r="4"></circle>');
    expect(unknown).toContain(">2 cards · 1 done<");
  });

  it("MEMBERS draws the wiring under the member tiles and BOARD's route to a node still opens the member drawer", () => {
    const html = loadSelect(baseSnapshot(), { live: null })();
    expect(html.indexOf('class="grid"')).toBeLessThan(html.indexOf("<wiring></wiring>"));
    expect(PANEL_APP_SOURCE).toContain('var t = ev.target.closest("[data-id]");');
  });

    it("the member drawer copies the Workboard link and shows no board path text", () => {
    const body =
      "function memberLive() { return {}; } function isHostMember() { return false; } function hostWorkspaceFor() { return ''; } function memberTemplateRef() { return ''; } function upCommand() { return 'up'; } function fmtTokens(n) { return String(n); }\n" +
      fns(["esc", "renderMemberFacts"]) +
      "\nreturn renderMemberFacts;";
    const html = (makeFn("state", "SNAPSHOT", body)({ live: null }, baseSnapshot()) as (m: unknown) => string)({
      id: "m-atlas", tier: "coordinator", source: "own", workspaceState: "present",
    });
    expect(html).toContain("Copy Workboard link</button>");
    expect(html).toContain('data-copy="/workboard/my-squad"');
    expect(html).not.toContain("Copy board path");
    expect(html).not.toContain("<code>/workboard/my-squad</code>");
  });

  function loadKanban(cards: { id: string; title: string; status: string; agentId?: string; updatedAt: number }[]) {
    const body =
      "function faceMarkup(m) { return 'F:' + (m.displayName || '?'); }\n" +
      fns(["esc", "ago", "displayNameOf", "findMember", "capitalize", "ageWords", "cardAgeSource", "kanbanLabel", "kanbanModel", "kanbanCardMarkup", "renderKanban"]) +
      extractVarDecl(PANEL_APP_SOURCE, "KANBAN_STATUSES") + extractVarDecl(PANEL_APP_SOURCE, "KANBAN_DONE_SHOWN") + extractVarDecl(PANEL_APP_SOURCE, "KANBAN_ALWAYS_SHOWN") +
      extractVarDecl(PANEL_APP_SOURCE, "KANBAN_LABELS") + extractVarDecl(PANEL_APP_SOURCE, "KANBAN_DOTS") +
      "\nreturn renderKanban;";
    const live = { cards: { ok: true, data: { list: cards } } };
    return (makeFn("state", "SNAPSHOT", body)({ live }, baseSnapshot()) as () => string)();
  }
  const headsOf = (html: string) => [...html.matchAll(/<span class="kname">([^<]+)<\/span><span class="kcount"> · (\d+)<\/span>/g)].map((m) => m[1] + " · " + m[2]);

  it("BOARD shows only populated columns plus To do, Doing and Done, with the Workboard link button and no path text", () => {
    const html = loadKanban([{ id: "c1", title: "Fix the flaky export so nightly runs stop failing", status: "blocked", agentId: "m-brick", updatedAt: Date.now() }]);
    expect(headsOf(html)).toEqual(["To do · 0", "Doing · 0", "Blocked · 1", "Done · 0"]);
    expect(html).toContain('<button type="button" class="quiet" data-copy="/workboard/my-squad">Copy Workboard link</button>');
    expect(html).toContain('<button type="button" class="btn ghost" data-goto="/move=assign">Give work</button>');
    expect(html).not.toContain("<code>");
    expect(html).not.toContain("Copy board path");
    expect(html).toContain("Fix the flaky export so nightly runs stop failing");
    expect(html).toContain("Brick");
    expect(html).not.toContain("m-brick");
  });

  it("BOARD titles the panel Board with the card count, heads each column in sentence case with its count and a status dot, and puts a face on every card", () => {
    const now = Date.now();
    const mk = (id: string, status: string, agentId = "m-brick") => ({ id, title: "Card " + id, status, agentId, updatedAt: now });
    const html = loadKanban([mk("a", "todo"), mk("b", "todo"), mk("c", "todo"), mk("d", "running"), mk("e", "review"), mk("f", "blocked"), mk("g", "done"), mk("h", "done", "m-atlas")]);
    expect(html).toContain('<h2 title="my-squad">Board <span class="dim">8 cards</span></h2>');
    expect(headsOf(html)).toEqual(["To do · 3", "Doing · 1", "Review · 1", "Blocked · 1", "Done · 2"]);
    expect([...html.matchAll(/<i class="kdot ([a-z]+)"><\/i>/g)].map((m) => m[1])).toEqual(["dim", "cyan", "gold", "hot", "lime"]);
    expect(html.match(/class="kcard/g)).toHaveLength(8);
    expect(html.match(/<span class="kface">F:(Brick|Atlas)<\/span>/g)).toHaveLength(8);
    expect(html).toContain('<span class="kmeta">Brick · now</span>');
  });

  it("BOARD columns wrap onto a second row and card titles clamp to two lines", () => {
    const kcols = PANEL_STYLE.match(/#view-cabinet \.kcols \{[^}]*\}/)![0];
    expect(kcols).toContain("repeat(auto-fit, minmax(");
    expect(kcols).not.toContain("overflow-x");
    const ktitle = PANEL_STYLE.match(/#view-cabinet \.kcard \.ktitle \{[^}]*\}/)![0];
    expect(ktitle).toContain("-webkit-line-clamp: 2");
    expect(PANEL_STYLE).not.toContain("#view-cabinet .scopes");
  });

  it("JOURNEY's HUD sets a 14px pill bar filled lime to gold, the percent beside it at 22px in the content face, and 13px pills on tile2 with 16px icons", () => {
    const bar = PANEL_STYLE.match(/\.jbar \{[^}]*\}/)![0];
    expect(bar).toContain("height: 14px");
    expect(bar).toContain("border-radius: min(999px, calc(var(--radius) * 100))");
    expect(PANEL_STYLE).toMatch(/\.jbar i \{[^}]*background: linear-gradient\(90deg, var\(--lime\), var\(--gold\)\)/);
    const pct = PANEL_STYLE.match(/\.jpct \{[^}]*\}/)![0];
    expect(pct).toContain("font-size: 22px");
    expect(pct).toContain("font-family: var(--font-content)");
    expect(pct).not.toContain("position: absolute");
    const pill = PANEL_STYLE.match(/\.jpills \.pill, html\.soft \.jpills \.pill \{[^}]*\}/)![0];
    for (const decl of ["font-size: 13px", "font-weight: 700", "background: var(--tile2)", "border-radius: min(999px"]) expect(pill).toContain(decl);
    expect(PANEL_STYLE).toMatch(/\.jpills \.jico \{ width: 16px; height: 16px; \}/);
  });

  it("shows a member's displayName, not its id, in workflow runner options and skill changes", () => {
    const wf = loadWorkflowHelpers({ members, ephemerals: [{ id: "rue" }] }, baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const steps = [workflowStep("build", "Build it", "m-brick")];
    const row = wf.renderWorkflowStepRow(steps[0], 0, steps);
    expect(row).toContain('<option value="m-brick" selected>Brick</option>');
    expect(row).toContain('<option value="m-atlas">Atlas</option>');
    expect(row).toContain('<option value="rue">Rue</option>');
    expect(row).not.toContain(">m-brick<");
    const body =
      fns(["esc", "ageWords", "ago", "displayNameOf", "findMember", "errorsMarkup", "renderSkillChangesStrip"]) + "\nreturn renderSkillChangesStrip;";
    const change = { id: "c1", member: "m-atlas", skillName: "debugging", action: "updated", source: "workshop", updatedAt: new Date().toISOString() };
    const strip = (makeFn("state", "SNAPSHOT", body)({}, baseSnapshot({ skillChanges: [change] })) as () => string)();
    expect(strip).toContain('<span class="sc-member">Atlas</span>');
    expect(strip).not.toContain(">m-atlas<");
  });

  it("pollTick skips overlapping reads while one is in flight and pauses when document.hidden is true", async () => {
    let release!: () => void;
    const poll = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    const timers: Array<() => void> = [];
    const cleared: number[] = [];
    const doc = { hidden: false };
    const state = { stale: false, live: null, liveRequest: 1, view: "#fight" };
    const body =
      "var POLL_TIMER = 0; var POLL_IN_FLIGHT = false;\n" +
      "async " + extractFunction(PANEL_APP_SOURCE, "pollTick") + "\n" +
      extractFunction(PANEL_APP_SOURCE, "syncLibraryLivePoll") +
      "\nreturn { pollTick, syncLibraryLivePoll, getTimer: function() { return POLL_TIMER; } };";
    const ctx = new Function(
      "poll",
      "pollDelay",
      "state",
      "document",
      "setTimeout",
      "clearTimeout",
      body,
    )(
      poll,
      () => 5000,
      state,
      doc,
      (fn: () => void) => {
        timers.push(fn);
        return timers.length;
      },
      (id: number) => cleared.push(id),
    ) as { pollTick: () => Promise<void>; syncLibraryLivePoll: () => void; getTimer: () => number };

    const first = ctx.pollTick();
    await ctx.pollTick();
    expect(poll).toHaveBeenCalledTimes(1);
    release();
    await first;
    expect(timers).toHaveLength(1);

    doc.hidden = true;
    await ctx.pollTick();
    expect(poll).toHaveBeenCalledTimes(1);
    expect(ctx.getTimer()).toBe(0);
    expect(cleared.length).toBeGreaterThanOrEqual(1);

    doc.hidden = false;
    const pending = ctx.pollTick();
    state.view = "#library";
    ctx.syncLibraryLivePoll();
    release();
    await pending;
    await ctx.pollTick();
    expect(poll).toHaveBeenCalledTimes(2);
    expect(ctx.getTimer()).toBe(0);
    expect(timers).toHaveLength(1);

    state.view = "#fight";
    ctx.syncLibraryLivePoll();
    ctx.syncLibraryLivePoll();
    expect(timers).toHaveLength(2);
    state.view = "#library";
    ctx.syncLibraryLivePoll();
    expect(ctx.getTimer()).toBe(0);
    expect(cleared).toContain(2);
  });
});
