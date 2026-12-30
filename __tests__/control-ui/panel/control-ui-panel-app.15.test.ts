import { describe, expect, it, vi } from "vitest";

import { loadTab, tabFn, tabFnPlainJobs as makeFn } from "../../helpers/tab-script.js";
import { loadWorkflowHelpers } from "../../helpers/workflow-runtime.js";
import { workflowSnapshot, baseWorkflowState } from "../../helpers/panel-app-runtime.js";

describe("MEMBERS and BOARD wording, layout and display names", () => {
  const members = [
    { id: "m-atlas", displayName: "Atlas", tier: "coordinator" },
    { id: "m-brick", displayName: "Brick", tier: "specialist" },
  ];
  const baseSnapshot = (over: Record<string, unknown> = {}) => ({
    members,
    ephemerals: [] as { id: string }[],
    scopes: [{ label: "squad", factCount: 0 }, { label: "m-atlas", factCount: 0 }],
    squad: { id: "demo", name: "Rig Starter", sharedMount: "/squad", sharedState: "present" },
    team: { name: "Rig Starter" },
    workboard: { boardId: "my-squad", path: "/workboard/my-squad" },
    configured: true,
    readToken: "tok",
    ...over,
  });

  it("colors matrix pills by the probe and card status while showing every assignment", () => {
    const matrix = {
      columns: ["Member", "Isolation", "Policy destinations", "Handoff", "Configured model", "Last model", "Skills", "Workflows", "Latest card"],
      rows: [
        ["Atlas", "OpenShell · all · unreachable", "—", "—", "—", "—", "—", "Draft, Edit, Publish", "blocked · Review metrics"],
        ["Brick", "OpenShell · non-main only · gateway ready", "—", "—", "—", "—", "—", "—", "done · Approval rules"],
      ],
      evidence: members.map((m) => ({ member: m.id, memberLabel: [m.displayName], changes: [], cards: [] })),
    };
    const html = makeFn("state", "SNAPSHOT", "return renderMemberMatrix();")({ live: { matrix } }, baseSnapshot());
    expect(html).toContain('class="mm-pill ko"><i></i>OpenShell</span><span class="mm-sub">all · unreachable');
    expect(html).toContain('class="mm-pill teal"><i></i>OpenShell</span><span class="mm-sub">non-main only · gateway ready');
    expect(html).toContain('class="mm-pill ko"><i></i>blocked</span><span class="mm-sub">Review metrics');
    expect(html).toContain('class="mm-pill ok"><i></i>done</span><span class="mm-sub">Approval rules');
    expect(html).toContain('<span class="mm-chip">Publish</span>');
  });

  it("loadAvatars shares a fetch across matching DOM slots and ignores responses from a previous squad", async () => {
    const toResponse = (src: string) => ({ ok: true, headers: { get: () => "application/json" }, json: async () => ({ url: src }) });
    let releaseOld!: (response: ReturnType<typeof toResponse>) => void;
    const old = new Promise<ReturnType<typeof toResponse>>((resolve) => { releaseOld = resolve; });
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("squad=old")) return old;
      return Promise.resolve(toResponse(url.includes("coord") ? "https://example.test/coord.png" : "https://example.test/spec.png"));
    });

    const tab = loadTab({ SNAPSHOT: baseSnapshot({ squad: { id: "demo" } }), fetch: fetchMock });
    tab.document.body.innerHTML =
      '<img data-avatar="coord" src="" />' +
      '<img data-avatar="coord" src="" />' +
      '<img data-avatar="specialist" src="" />';
    const [imgA, imgB, imgOther] = Array.from(tab.document.querySelectorAll("[data-avatar]")) as HTMLImageElement[];

    tab.loadAvatars(tab.document);
    await vi.waitFor(() => expect(imgB!.src).toBe("https://example.test/coord.png"));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(imgA!.src).toBe("https://example.test/coord.png");
    expect(imgB!.src).toBe("https://example.test/coord.png");
    expect(imgOther!.src).toBe("https://example.test/spec.png");

    tab.SNAPSHOT.squad.id = "old";
    tab.loadAvatars(tab.document);
    tab.SNAPSHOT.squad.id = "new";
    fetchMock.mockResolvedValue(toResponse("https://example.test/new.png"));
    tab.loadAvatars(tab.document);
    await vi.waitFor(() => expect(imgB!.src).toBe("https://example.test/new.png"));
    releaseOld(toResponse("https://example.test/old.png"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(imgA!.src).toBe("https://example.test/new.png");
    expect(imgB!.src).toBe("https://example.test/new.png");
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
              {
                id: "s-2",
                kind: "skill_patch",
                target: "lead",
                skillName: "release-checks",
                summary: "Check release artifacts",
                rationale: "Catches missing files",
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
    expect(html).toContain(`data-grade-decision="apply" data-grade-id="${gradeId}" data-grade-suggestion="s-1" data-wf-id="ship">Create skill</button>`);
    expect(html).toContain(`data-grade-decision="apply" data-grade-id="${gradeId}" data-grade-suggestion="s-2" data-wf-id="ship">Update skill</button>`);
    expect(html).toContain(`data-grade-decision="dismiss" data-grade-id="${gradeId}" data-grade-suggestion="s-1"`);
    expect(html).toContain(`data-grade-rate-form="${gradeId}"`);
    expect(html).toContain('value="Great visual pacing"');
  });

  it("routes workflow-grade and grade-suggestion through postJob and clears workshop + polls on skill_patch", async () => {
    const postJob = vi.fn(async (action: string) => ({
      ok: true,
      kind: action === "grade-suggestion" ? "skill_patch" : undefined,
      grade: { overallScore: 91, auditorModel: "m1" },
    }));
    const poll = vi.fn();
    const state: Record<string, unknown> = { workshop: { squad: "demo", html: "<old/>" } };
    const grade = tabFn("state", "postJob", "render", "return runWorkflowGrade;")(state, postJob, vi.fn()) as (id: string) => Promise<void>;
    await grade("ship");
    expect(postJob).toHaveBeenCalledWith("workflow-grade", { workflowId: "ship" }, "wfgrade:ship", "work");

    const decide = tabFn("state", "postJob", "poll", "render", "return decideGradeSuggestion;")(state, postJob, poll, vi.fn());
    const gradeId = "demo:ship:r2:7f2d9956-ab50-4d92-a1ad-a878ba868f1c";
    const attrs: Record<string, string> = {
      "data-grade-id": gradeId,
      "data-grade-suggestion": "sug-1",
      "data-grade-decision": "apply",
      "data-wf-id": "ship",
    };
    await decide({ getAttribute: (key: string) => attrs[key] });
    expect(postJob).toHaveBeenCalledWith(
      "grade-suggestion",
      { gradeId, suggestionId: "sug-1", decision: "apply" },
      "wfg-sug:sug-1",
      "work",
    );
    expect(state.workshop).toBeNull();
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it("renderRoiStrip computes deterministic tool-surface token savings without fabricating numbers when empty", () => {
    const renderRoi = tabFn("state", "SNAPSHOT", "return renderRoiStrip();");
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
