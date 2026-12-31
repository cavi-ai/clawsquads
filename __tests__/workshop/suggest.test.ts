import { describe, expect, it } from "vitest";

import { validateWorkflowProposal } from "../../src/workflow/workflow-proposals.js";
import type { ProjectFacts } from "../../src/workshop/project-facts.js";
import { suggestWorkflows, type SuggestCard } from "../../src/workshop/suggest.js";
import { squad } from "../helpers/workshop-squad.js";

const ship = {
  id: "ship",
  name: "Ship a change",
  steps: [
    { id: "build", title: "Build the change", runner: "brick" },
    { id: "release", title: "Release it", runner: "atlas", needs: ["build"] },
  ],
};

const stepCard = (id: string, run: number, step: string): SuggestCard => ({
  id,
  title: "A step card",
  member: "brick",
  status: "done",
  link: { workflow: "ship", run, step },
});

const sentBackTwice = {
  cards: [stepCard("c1", 1, "build"), stepCard("c2", 2, "build"), stepCard("c3", 2, "release")],
  reviews: [
    { cardId: "c1", decision: "sent-back" },
    { cardId: "c2", decision: "sent-back" },
    { cardId: "c2", decision: "accepted" },
    { cardId: "c3", decision: "sent-back" },
  ],
};

const chain = (n: number, at: number, member = "quill"): SuggestCard[] => [
  { id: `draft-${n}`, title: `Draft release notes ${n}.0`, member, status: "done", completedAt: at },
  { id: `publish-${n}`, title: "Publish release notes", member: "atlas", status: "done", parents: [`draft-${n}`], completedAt: at + 10 },
];

const appFacts: ProjectFacts = {
  id: "app",
  path: "/work/app",
  testCommand: "pnpm test",
  testSource: "/work/app/package.json",
  ciFiles: [".github/workflows/ci.yml"],
  docsDir: "docs",
};
const appProject = { projects: [{ id: "app", name: "App", path: "/work/app" }] };

describe("suggestWorkflows: a skill fills a role slot", () => {
  it("binds the reviewer steps to the member whose skill names review work", () => {
    const manifest = squad();
    expect(suggestWorkflows({ manifest })).toEqual([]);

    const suggestions = suggestWorkflows({ manifest, skills: { quill: ["code-review"] } });
    expect(suggestions.map((entry) => entry.kind)).toEqual(["skill-slot", "skill-slot", "skill-slot"]);
    const planBuildReview = suggestions.find((entry) => entry.id === "skill-slot:plan-build-review")!;
    expect(planBuildReview.evidence).toEqual(["skill code-review (quill)"]);
    expect(planBuildReview.why[0]).toBe("quill has the skill code-review, which fits the reviewer steps; no role text names a reviewer.");
    expect(planBuildReview.replaces).toBeUndefined();
    expect(planBuildReview.workflow.steps.find((step) => step.id === "review")?.runner).toBe("quill");
    expect(planBuildReview.workflow.steps.find((step) => step.id === "build")?.runner).toBe("brick");
  });

  it("ignores a skill for a slot that role text already names", () => {
    expect(suggestWorkflows({ manifest: squad(), skills: { quill: ["build-tools"] } })).toEqual([]);
  });

  it("does not suggest a pattern the squad already saved", () => {
    const manifest = squad({ workflows: [{ id: "plan-build-review", steps: [{ id: "only", title: "Do it", runner: "atlas" }] }] });
    const ids = suggestWorkflows({ manifest, skills: { quill: ["code-review"] } }).map((entry) => entry.id);
    expect(ids).not.toContain("skill-slot:plan-build-review");
    expect(ids).toContain("skill-slot:bug-triage-bisect-fix");
  });
});

describe("suggestWorkflows: a repeated card sequence", () => {
  it("turns three equal finished sequences into one workflow with their first cards as evidence", () => {
    const manifest = squad();
    const suggestions = suggestWorkflows({ manifest, cards: [...chain(2, 200), ...chain(1, 100), ...chain(3, 300)] });
    expect(suggestions).toHaveLength(1);
    const suggestion = suggestions[0]!;
    expect(suggestion).toMatchObject({ kind: "repeated-sequence", evidence: ["draft-1", "draft-2", "draft-3"] });
    expect(suggestion.id).toMatch(/^repeated-sequence:[0-9a-f]{12}$/);
    expect(suggestion.workflow.id).toBe("repeat-draft-release-notes");
    expect(suggestion.why[0]).toBe("The same 2 linked cards finished 3 times outside any workflow.");
    expect(suggestion.workflow.steps).toEqual([
      { id: "draft-release-notes", title: "Draft release notes 3.0", runner: "quill" },
      { id: "publish-release-notes", title: "Publish release notes", runner: "atlas", needs: ["draft-release-notes"] },
    ]);
    expect(validateWorkflowProposal(manifest, suggestion.workflow).ok).toBe(true);
  });

  it("suggests nothing for two equal sequences", () => {
    expect(suggestWorkflows({ manifest: squad(), cards: [...chain(1, 100), ...chain(2, 200)] })).toEqual([]);
  });

  it("does not suggest a sequence with a missing prerequisite", () => {
    const cards = [1, 2, 3].flatMap((n) => chain(n, n * 100).map((card, i) =>
      i === 0 ? { ...card, parents: [`missing-${n}`] } : card,
    ));
    expect(suggestWorkflows({ manifest: squad(), cards })).toEqual([]);
  });

  it("leaves out workflow cards, unfinished cards and cards with no linked card", () => {
    const linked = [1, 2, 3].flatMap((n) => chain(n, n * 100).map((card) => ({ ...card, link: { workflow: "ship", run: n, step: "build" } })));
    const unfinished = [1, 2, 3].flatMap((n) => chain(n, n * 100).map((card) => ({ ...card, status: "review" })));
    const single = [1, 2, 3].map((n) => chain(n, n * 100)[0]!);
    for (const cards of [linked, unfinished, single]) {
      expect(suggestWorkflows({ manifest: squad(), cards })).toEqual([]);
    }
  });

  it("suggests nothing once a workflow with the same steps is saved", () => {
    const manifest = squad({
      workflows: [
        {
          id: "notes",
          steps: [
            { id: "a", title: "Draft release notes 9.9", runner: "quill" },
            { id: "b", title: "Publish release notes", runner: "atlas", needs: ["a"] },
          ],
        },
      ],
    });
    expect(suggestWorkflows({ manifest, cards: [...chain(1, 100), ...chain(2, 200), ...chain(3, 300)] })).toEqual([]);
  });

  it("leaves out a sequence run by an agent that is not a standing member", () => {
    const cards = [...chain(1, 100, "ghost"), ...chain(2, 200, "ghost"), ...chain(3, 300, "ghost")];
    expect(suggestWorkflows({ manifest: squad(), cards })).toEqual([]);
  });

  it("leaves out a sequence with an untitled card", () => {
    const cards = [1, 2, 3].flatMap((n) => chain(n, n * 100).map((card, position) => (position === 0 ? { ...card, title: "  " } : card)));
    expect(suggestWorkflows({ manifest: squad(), cards })).toEqual([]);
  });

  it("suggests nothing once its own suggestion is saved, also for a card title longer than a step title", () => {
    const long = "Summarise the incident ".repeat(20);
    const cards = [1, 2, 3].flatMap((n): SuggestCard[] => [
      { id: `sum-${n}`, title: `${long}${n}`, member: "quill", status: "done", completedAt: n },
      { id: `send-${n}`, title: "Send the summary", member: "atlas", status: "done", parents: [`sum-${n}`], completedAt: n + 1 },
    ]);
    const first = suggestWorkflows({ manifest: squad(), cards });
    expect(first.map((suggestion) => suggestion.kind)).toEqual(["repeated-sequence"]);
    expect(suggestWorkflows({ manifest: squad({ workflows: [first[0]!.workflow] }), cards })).toEqual([]);
  });

  it("keeps each finding's id when another sequence passes it in finished runs", () => {
    const pair = (n: number, last: string): SuggestCard[] => [
      { id: `draft-${last}-${n}`, title: "Draft", member: "quill", status: "done", completedAt: n },
      { id: `end-${last}-${n}`, title: last, member: "atlas", status: "done", parents: [`draft-${last}-${n}`], completedAt: n + 1 },
    ];
    const found = (cards: SuggestCard[]) =>
      suggestWorkflows({ manifest: squad(), cards }).map((suggestion) => [suggestion.workflow.steps[1]!.title, suggestion.id] as const);
    const publish = [1, 2, 3, 4].flatMap((n) => pair(n, "Publish"));
    const before = found([...publish, ...[1, 2, 3].flatMap((n) => pair(n, "Archive"))]);
    const after = found([...publish, ...[1, 2, 3, 4, 5].flatMap((n) => pair(n, "Archive"))]);
    expect(before.map(([title]) => title)).toEqual(["Publish", "Archive"]);
    expect(after.map(([title]) => title)).toEqual(["Archive", "Publish"]);
    expect(Object.fromEntries(after)).toEqual(Object.fromEntries(before));
    expect(new Set(before.map(([, id]) => id)).size).toBe(2);
  });

  it("matches sequences whose parallel cards carry ids in a different order", () => {
    const fan = (n: number, first: string, second: string): SuggestCard[] => [
      { id: `${n}-start`, title: "Start", member: "atlas", status: "done", completedAt: n },
      { id: `${n}-${first}`, title: "Probe", member: "brick", status: "done", parents: [`${n}-start`], completedAt: n },
      { id: `${n}-${second}`, title: "Probe", member: "brick", status: "done", parents: [`${n}-start`], completedAt: n },
      { id: `${n}-report`, title: "Report", member: "atlas", status: "done", parents: [`${n}-${first}`], completedAt: n },
    ];
    const suggestions = suggestWorkflows({ manifest: squad(), cards: [...fan(1, "a", "b"), ...fan(2, "a", "b"), ...fan(3, "b", "a")] });
    expect(suggestions).toHaveLength(1);
    const steps = suggestions[0]!.workflow.steps;
    const start = steps.find((step) => step.title === "Start")!;
    const probes = steps.filter((step) => step.title === "Probe");
    const report = steps.find((step) => step.title === "Report")!;
    expect(steps).toHaveLength(4);
    expect(probes.map((step) => step.needs)).toEqual([[start.id], [start.id]]);
    expect(report.needs).toHaveLength(1);
    expect(probes.map((step) => step.id)).toContain(report.needs![0]);
  });
});

describe("suggestWorkflows: a step sent back", () => {
  it("adds a review step by the reviewer after a step sent back twice", () => {
    const manifest = squad({ specialists: [{ id: "brick", role: "builder" }, { id: "hawk", role: "reviewer" }], workflows: [ship] });
    const suggestions = suggestWorkflows({ manifest, ...sentBackTwice });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      id: "sent-back-step:ship:build",
      kind: "sent-back-step",
      title: "Ship a change: add a review after build",
      replaces: "ship",
      evidence: ["c1", "c2"],
      why: ["Step build was sent back 2 times across 2 runs.", "hawk reviews the result before the next step starts."],
    });
    expect(suggestions[0]!.workflow.id).toBe("ship");
    expect(suggestions[0]!.workflow.steps.map((step) => [step.id, step.runner, step.needs ?? []])).toEqual([
      ["build", "brick", []],
      ["review-build", "hawk", ["build"]],
      ["release", "atlas", ["build", "review-build"]],
    ]);
    expect(validateWorkflowProposal(manifest, suggestions[0]!.workflow).ok).toBe(true);
  });

  it("does not add a second coordinator turn or ask for a decision when the coordinator already follows the builder", () => {
    const manifest = squad({ specialists: [{ id: "brick", role: "builder" }], workflows: [ship] });
    expect(suggestWorkflows({ manifest, ...sentBackTwice })).toEqual([]);
  });

  it("adds a review by a separate lane even when the same coordinator runs the workflow steps", () => {
    const manifest = squad({
      ephemerals: [
        { id: "build-lane", role: "builder", owner: "atlas", purpose: "Implement changes" },
        { id: "review-lane", role: "reviewer", owner: "atlas", purpose: "Review changes" },
      ],
      workflows: [{ ...ship, steps: [{ ...ship.steps[0]!, runner: "atlas", ephemeral: "build-lane" }, ship.steps[1]!] }],
    });
    const [suggestion] = suggestWorkflows({ manifest, ...sentBackTwice });
    expect(suggestion?.workflow.steps).toMatchObject([
      { id: "build", runner: "atlas", ephemeral: "build-lane" },
      { id: "review-build", runner: "atlas", ephemeral: "review-lane", needs: ["build"] },
      { id: "release", runner: "atlas", needs: ["build", "review-build"] },
    ]);
  });

  it("gives the independent reviewer the output and preserves an explicit downstream approval", () => {
    const approval = { prompt: "Release it?" };
    const steps = [{ ...ship.steps[0]!, outputs: ["result.md"] }, { ...ship.steps[1]!, approval }];
    const manifest = squad({ specialists: [{ id: "brick", role: "builder" }, { id: "hawk", role: "reviewer" }], workflows: [{ ...ship, steps }] });
    const [change] = suggestWorkflows({ manifest, ...sentBackTwice });
    expect(change!.workflow.steps[1]).toMatchObject({ runner: "hawk", needs: ["build"], inputs: ["result.md"] });
    expect(change!.workflow.steps.flatMap(step => step.approval ?? [])).toEqual([approval]);
  });

  it("suggests nothing for one send-back, or once the review step exists", () => {
    const reviewed = {
      ...ship,
      steps: [ship.steps[0]!, { id: "review-build", title: "Review: Build the change", runner: "hawk", needs: ["build"] }, { ...ship.steps[1]!, needs: ["review-build"] }],
    };
    const specialists = [{ id: "brick", role: "builder" }, { id: "hawk", role: "reviewer" }];
    expect(suggestWorkflows({ manifest: squad({ specialists, workflows: [reviewed] }), ...sentBackTwice })).toEqual([]);
    expect(
      suggestWorkflows({ manifest: squad({ specialists, workflows: [ship] }), cards: sentBackTwice.cards, reviews: sentBackTwice.reviews.slice(1) }),
    ).toEqual([]);
  });
});

describe("suggestWorkflows: a project with tests", () => {
  it("never infers a developer from marketing, engagement or the project folder", () => {
    const manifest = squad({
      ...appProject,
      coordinator: { id: "lead", role: "marketing lead" },
      specialists: [
        { id: "campaign", role: "audience engagement", domain: "marketing" },
        { id: "growth", role: "business development", domain: "growth" },
        { id: "copy", role: "content creator" },
      ],
    });
    expect(suggestWorkflows({ manifest, projects: [appFacts] })).toEqual([]);
  });

  it("uses the actual engineering lane and respects the reviewer's exec restriction", () => {
    const manifest = squad({
      ...appProject,
      coordinator: { id: "lead", role: "marketing lead" },
      specialists: [
        { id: "growth", role: "engagement strategist" },
        { id: "hawk", role: "reviewer", tools: { deny: ["exec"] } },
        { id: "tech", role: "technical director" },
      ],
      ephemerals: [{ id: "app-dev", role: "software engineer", owner: "tech", purpose: "Implement application changes and run project tests." }],
    });
    const [proposal] = suggestWorkflows({ manifest, projects: [appFacts] });
    expect(proposal?.workflow.steps).toMatchObject([{ runner: "tech", ephemeral: "app-dev", check: "pnpm test exits 0 in /work/app" }]);
  });

  it.each([{ deny: ["exec"] }, { allow: ["read"] }])("skips an attached reviewer restricted by host policy %j", tools => {
    const manifest = squad({
      ...appProject,
      coordinator: { id: "atlas", role: "producer" },
      specialists: [{ id: "hawk", role: "reviewer", source: "host" }, { id: "brick", role: "builder" }],
    });
    const hostConfig = { agents: { entries: { hawk: { tools }, brick: {}, atlas: {} } } };
    const [proposal] = suggestWorkflows({ manifest, projects: [appFacts], hostConfig });
    expect(proposal?.workflow.steps).toMatchObject([{ runner: "brick", check: "pnpm test exits 0 in /work/app" }]);
  });

  it("suggests a project workflow that ends with the project's test command", () => {
    const manifest = squad(appProject);
    const suggestions = suggestWorkflows({ manifest, projects: [appFacts] });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      id: "project-check:app-checked",
      kind: "project-check",
      evidence: ["/work/app/package.json", ".github/workflows/ci.yml"],
      why: [
        "/work/app declares a test command: pnpm test.",
        "CI is defined in .github/workflows/ci.yml.",
        "No workflow is scoped to project app yet.",
      ],
    });
    expect(suggestions[0]!.workflow).toEqual({
      id: "app-checked",
      name: "Change App with a test check",
      goal: "Make one change in App and prove it with the project's own tests.",
      project: "app",
      steps: [
        { id: "change", title: "Make the change in App", runner: "brick", notes: "Read docs/ in the project before changing code." },
        { id: "check", title: "Run pnpm test", runner: "atlas", needs: ["change"], check: "pnpm test exits 0 in /work/app" },
      ],
    });
  });

  it("adds the test check to a workflow already scoped to the project", () => {
    const flow = {
      id: "app-flow",
      project: "app",
      steps: [
        { id: "plan", title: "Plan", runner: "atlas" },
        { id: "build", title: "Build", runner: "brick", needs: ["plan"] },
        { id: "notes", title: "Write notes", runner: "quill", needs: ["plan"] },
      ],
    };
    const suggestions = suggestWorkflows({ manifest: squad({ ...appProject, workflows: [flow] }), projects: [appFacts] });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({ id: "project-check:app-flow", replaces: "app-flow" });
    expect(suggestions[0]!.workflow.steps.at(-1)).toEqual({
      id: "test-check",
      title: "Run pnpm test",
      runner: "atlas",
      needs: ["build", "notes"],
      check: "pnpm test exits 0 in /work/app",
    });

    const checked = { ...flow, steps: [...flow.steps, { id: "verify", title: "Verify", runner: "atlas", needs: ["build"], check: "pnpm test passes" }] };
    expect(suggestWorkflows({ manifest: squad({ ...appProject, workflows: [checked] }), projects: [appFacts] })).toEqual([]);
  });

  it("suggests nothing for a project without a test command", () => {
    const facts: ProjectFacts = { id: "app", path: "/work/app", ciFiles: [] };
    expect(suggestWorkflows({ manifest: squad(appProject), projects: [facts] })).toEqual([]);
  });
});

describe("suggestWorkflows: order", () => {
  it("lists sent-back steps first, then repeated sequences, project checks and skill slots, and every workflow validates", () => {
    const manifest = squad({ ...appProject, workflows: [ship] });
    const suggestions = suggestWorkflows({
      manifest,
      skills: { quill: ["code-review"] },
      projects: [appFacts],
      cards: [...sentBackTwice.cards, ...chain(1, 100), ...chain(2, 200), ...chain(3, 300)],
      reviews: sentBackTwice.reviews,
    });
    expect(suggestions.map((entry) => entry.kind)).toEqual([
      "sent-back-step",
      "repeated-sequence",
      "project-check",
      "skill-slot",
      "skill-slot",
      "skill-slot",
    ]);
    expect(suggestions[0]!.workflow.steps[1]).toMatchObject({ id: "review-build", runner: "quill" });
    expect(new Set(suggestions.map((entry) => entry.id)).size).toBe(suggestions.length);
    for (const suggestion of suggestions) {
      expect(validateWorkflowProposal(manifest, suggestion.workflow)).toMatchObject({ ok: true });
    }
  });

  it("retains suggestions involving authorized sharedMembers when registry is supplied", () => {
    const home = squad({
      id: "home",
      sharedDir: "/srv/home/shared",
      privateRoot: "/srv/home/private",
      coordinator: { id: "shared-qa", role: "reviewer", sharedWith: ["crew"] },
      specialists: [],
    });
    const manifest = squad({
      sharedMembers: [{ id: "shared-qa", homeSquad: "home" }],
      workflows: [{ id: "ship", steps: [{ id: "qa", title: "QA", runner: "shared-qa" }] }],
    });
    const registry = {
      byMember: (id: string) => (id === "shared-qa" ? { manifest: home } : undefined),
    } as never;
    const cards: SuggestCard[] = [
      { id: "c1", title: "Run QA", member: "shared-qa", status: "done", link: { workflow: "ship", run: 1, step: "qa" } },
      { id: "c2", title: "Run QA", member: "shared-qa", status: "done", link: { workflow: "ship", run: 2, step: "qa" } },
    ];
    const reviews = [
      { cardId: "c1", decision: "sent-back" },
      { cardId: "c2", decision: "sent-back" },
    ];
    expect(suggestWorkflows({ manifest, cards, reviews })).toEqual([]);
    expect(suggestWorkflows({ manifest, cards, reviews, registry })).toHaveLength(1);
  });
});
