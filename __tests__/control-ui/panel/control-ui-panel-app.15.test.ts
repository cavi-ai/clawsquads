import { describe, expect, it, vi } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { extractFunction, extractVarDecl, makeFn } from "../../helpers/runtime-source.js";
import { loadWorkflowHelpers } from "../../helpers/workflow-runtime.js";
import { workflowSnapshot, baseWorkflowState } from "../../helpers/panel-app-runtime.js";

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

  it("colors matrix pills by the probe and card status while showing every assignment", () => {
    const source = [
      "function modelSuggestFor() { return null; } function renderModelSuggestPanel() { return ''; }",
      fns(["esc", "mmIsEmpty", "mmToneClass", "mmPillListMarkup", "mmModelCellMarkup", "mmMemberTier", "renderMemberMatrix"]),
      "return renderMemberMatrix();",
    ].join("\n");
    const matrix = {
      columns: ["Member", "Isolation", "Policy destinations", "Handoff", "Configured model", "Last model", "Skills", "Workflows", "Latest card"],
      rows: [
        ["Atlas", "OpenShell · all · unreachable", "—", "—", "—", "—", "—", "Draft, Edit, Publish", "blocked · Review metrics"],
        ["Brick", "OpenShell · non-main only · gateway ready", "—", "—", "—", "—", "—", "—", "done · Approval rules"],
      ],
      evidence: members.map((m) => ({ member: m.id, memberLabel: [m.displayName], changes: [], cards: [] })),
    };
    const html = makeFn("state", "SNAPSHOT", source)({ live: { matrix } }, baseSnapshot());
    expect(html).toContain('class="mm-pill ko"><i></i>OpenShell</span><span class="mm-sub">all · unreachable');
    expect(html).toContain('class="mm-pill teal"><i></i>OpenShell</span><span class="mm-sub">non-main only · gateway ready');
    expect(html).toContain('class="mm-pill ko"><i></i>blocked</span><span class="mm-sub">Review metrics');
    expect(html).toContain('class="mm-pill ok"><i></i>done</span><span class="mm-sub">Approval rules');
    expect(html).toContain('<span class="mm-chip">Publish</span>');
  });

  function loadSelect(snapshot: unknown, state: Record<string, unknown>) {
    const body =
      "function memberCard() { return {}; } function memberTileMarkup() { return ''; } function renderWiring() { return '<wiring></wiring>'; } function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }\n" +
      fns(["esc", "ageWords", "ago", "updatedFooter", "displayNameOf", "findMember", "totalFacts", "gatewayKnownCount", "scopeRowLabel", "memoryScopesMarkup", "renderSelect"]) +
      "\nreturn renderSelect;";
    return makeFn("state", "SNAPSHOT", body)(state, snapshot) as () => string;
  }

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
      ...(opts.compact ? { graphCompact: { ...graph, width: 380, height: 520 } } : {}),
    });
    return makeFn("state", "SNAPSHOT", body)({ live: null }, snapshot) as () => string;
  }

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

  it("loadAvatars shares a fetch across matching slots and ignores responses from a previous squad", async () => {
    const start = PANEL_APP_SOURCE.indexOf("var avatarLoaded = new Map();");
    const end = PANEL_APP_SOURCE.indexOf("/** Applies a resolved skin", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = PANEL_APP_SOURCE.slice(start, end) + "\nreturn { loadAvatars };";

    const imgA = { dataset: { avatar: "coord" }, src: "" };
    const imgB = { dataset: { avatar: "coord" }, src: "" };
    const imgOther = { dataset: { avatar: "specialist" }, src: "" };
    const allImgs = [imgA, imgB, imgOther];
    const doc = {
      documentElement: { classList: { contains: () => false } },
      querySelectorAll: (sel: string) => (sel === "[data-avatar]" ? allImgs : []),
    };
    let squad = "demo";
    const toResponse = (src: string) => ({ ok: true, headers: { get: () => "application/json" }, json: async () => ({ url: src }) });
    let releaseOld!: (response: ReturnType<typeof toResponse>) => void;
    const old = new Promise<ReturnType<typeof toResponse>>((resolve) => { releaseOld = resolve; });
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("squad=old")) return old;
      return Promise.resolve(toResponse(url.includes("coord") ? "https://example.test/coord.png" : "https://example.test/spec.png"));
    });

    const { loadAvatars } = new Function(
      "document",
      "location",
      "squadQuery",
      "SNAPSHOT",
      "fetch",
      "URL",
      body,
    )(
      doc,
      { pathname: "/plugins/clawsquads/panel" },
      () => "&squad=" + squad,
      { readToken: "tok" },
      fetchMock,
      { revokeObjectURL: vi.fn() },
    ) as { loadAvatars: (root?: unknown) => void };

    loadAvatars(doc);
    await vi.waitFor(() => expect(imgB.src).toBe("https://example.test/coord.png"));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(imgA.src).toBe("https://example.test/coord.png");
    expect(imgB.src).toBe("https://example.test/coord.png");
    expect(imgOther.src).toBe("https://example.test/spec.png");

    squad = "old";
    loadAvatars(doc);
    squad = "new";
    fetchMock.mockResolvedValue(toResponse("https://example.test/new.png"));
    loadAvatars(doc);
    await vi.waitFor(() => expect(imgB.src).toBe("https://example.test/new.png"));
    releaseOld(toResponse("https://example.test/old.png"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(imgA.src).toBe("https://example.test/new.png");
    expect(imgB.src).toBe("https://example.test/new.png");
  });

  it("renderWorkflowCard renders grading summary, 5 rubric dims, findings, suggestions, and optional rating form", () => {
    const gradeId = "demo:ship:r2:7f2d9956-ab50-4d92-a1ad-a878ba868f1c";
    const wf = {
      id: "ship",
      name: "Ship release",
      steps: [{ id: "build", title: "Build", runner: "lead" }],
    };
    const snap = {
      ...workflowSnapshot([wf]),
      workflowGrades: {
        ship: {
          count: 2,
          avgScore: 81,
          scoreDelta: 7,
          regressionAlert: "Token usage increased 42%",
          comparison: {
            fromRun: 1,
            change: "Add independent QA",
            before: {
              tasks: 2, firstPass: 1, sentBack: 2, tokens: 8700, durationMs: 90000, cost: null,
              steps: [{ id: "build", title: "Build", firstPass: false, sentBack: 2, tokens: 7000, stampId: "a" }],
            },
          },
          latest: {
            id: gradeId,
            squad: "demo",
            workflow: "ship",
            runNumber: 2,
            trigger: "on-demand",
            auditorModel: "anthropic/claude-opus-4-7",
            impartiality: "cross-provider",
            overallScore: 84,
            summary: "Strong handoff with minor retry overhead.",
            scoredAt: 1_700_000_000_000,
            userScore: 88,
            userComment: "Great visual pacing",
            rubric: {
              quality: { score: 90, rationale: "Clean output" },
              completeness: { score: 85, rationale: "All checks met" },
              efficiency: { score: 72, rationale: "One retry" },
              adherence: { score: 88, rationale: "Followed policy" },
              reliability: { score: 85, rationale: "Passed gate" },
            },
            metrics: {
              tasks: 3,
              completed: 3,
              failed: 0,
              firstPass: 2,
              sentBack: 1,
              tokens: 12_400,
              inputTokens: 9_000,
              outputTokens: 3_400,
              cost: 0.42,
              durationMs: 120_000,
              steps: [{ id: "build", title: "Build", firstPass: true, sentBack: 0, tokens: 4000, stampId: "b" }],
              toolCalls: 11,
              denials: 1,
              successRatePct: 100,
            },
            findings: [
              { severity: "medium", stepId: "build", category: "efficiency", detail: "Retried lint pass once.", evidence: "run #2" },
            ],
            suggestions: [
              {
                id: "s-1",
                kind: "skill_patch",
                target: "lead",
                summary: "Run lint before bundle",
                rationale: "Avoids wasted rebuild cycle",
                status: "pending",
              },
            ],
          },
        },
      },
    };
    const { renderWorkflowCard } = loadWorkflowHelpers(snap, baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowCard(wf, 0);
    expect(html).toContain('data-workflow-grade="ship"');
    expect(html).toContain("Grade now");
    expect(html).toContain("84/100");
    expect(html).toContain("You 88/100");
    expect(html).toContain("Token usage increased 42%");
    expect(html).toContain("Run #1 → #2 · Add independent QA");
    expect(html).toContain("Build · skills changed");
    expect(html).toContain("No → <b>Yes</b>");
    expect(html).toContain("— → <b>$0.420</b>");
    expect(html).toContain("anthropic/claude-opus-4-7");
    for (const dim of ["Quality", "Completeness", "Efficiency", "Adherence", "Reliability"]) {
      expect(html).toContain(dim);
    }
    expect(html).toContain(`data-grade-decision="apply" data-grade-id="${gradeId}" data-grade-suggestion="s-1"`);
    expect(html).toContain(`data-grade-decision="dismiss" data-grade-id="${gradeId}" data-grade-suggestion="s-1"`);
    expect(html).toContain(`data-grade-rate-form="${gradeId}"`);
    expect(html).toContain('value="Great visual pacing"');
  });

  it("posts a suggestion decision with the complete ledger grade id", async () => {
    const body = extractFunction(PANEL_APP_SOURCE, "workflowGradeEntry") + "\nasync " + extractFunction(PANEL_APP_SOURCE, "decideGradeSuggestion");
    const post = vi.fn(async () => ({ ok: true }));
    const decide = new Function("state", "SNAPSHOT", "post", "render", body + "\nreturn decideGradeSuggestion;")({}, { nonce: "n" }, post, vi.fn());
    const gradeId = "demo:ship:r2:7f2d9956-ab50-4d92-a1ad-a878ba868f1c";
    const attrs: Record<string, string> = {
      "data-grade-id": gradeId,
      "data-grade-suggestion": "sug-1",
      "data-grade-decision": "dismiss",
      "data-wf-id": "ship",
    };
    await decide({ getAttribute: (key: string) => attrs[key] });
    expect(post).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", {
      nonce: "n",
      action: "grade-suggestion",
      args: { gradeId, suggestionId: "sug-1", decision: "dismiss" },
    }, "work");
  });

  it("renderRoiStrip computes deterministic tool-surface token savings without fabricating numbers when empty", () => {
    const start = PANEL_APP_SOURCE.indexOf("function renderRoiStrip()");
    const end = PANEL_APP_SOURCE.indexOf("function renderResults()", start);
    const body =
      extractFunction(PANEL_APP_SOURCE, "esc") + "\n" +
      extractFunction(PANEL_APP_SOURCE, "fmtTokens") + "\n" +
      PANEL_APP_SOURCE.slice(start, end) + "\nreturn renderRoiStrip();";

    const renderRoi = new Function("state", "SNAPSHOT", body);
    const emptyHtml = renderRoi(
      { live: null },
      { manifest: { ephemerals: [] }, members: [], ephemerals: [] },
    ) as string;
    expect(emptyHtml).toBe("");

    const toolsA = Array.from({ length: 10 }, (_, i) => `tool_a_${i}`);
    const toolsB = Array.from({ length: 10 }, (_, i) => `tool_b_${i}`);
    const proofHtml = renderRoi(
      { live: null },
      {
        manifest: { ephemerals: [{ id: "a", tools: { allow: toolsA } }, { id: "b", tools: { allow: toolsB } }] },
        members: [{ loadout: { mode: "narrow", count: 30 } }],
        ephemerals: [],
      },
    ) as string;
    expect(proofHtml).toContain("-50%");
    expect(proofHtml).toContain("estimated tool tokens per turn, combined allowlists vs. largest ephemeral allowlist");
  });
});
