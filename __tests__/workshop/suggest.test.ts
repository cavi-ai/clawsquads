import { describe, expect, it } from "vitest";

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

describe("suggestWorkflows: sent-back-step signals", () => {
  it("emits a signal targeting the workflow with send-back evidence and reviewer candidates", () => {
    const manifest = squad({
      specialists: [{ id: "brick", role: "builder" }, { id: "hawk", role: "reviewer" }],
      ephemerals: [{ id: "qa-lane", role: "reviewer", owner: "atlas", purpose: "Verify build artifacts" }],
      workflows: [ship],
    });
    const suggestions = suggestWorkflows({ manifest, ...sentBackTwice });
    expect(suggestions).toHaveLength(1);
    const signal = suggestions[0]!;
    expect(signal).toMatchObject({
      id: "sent-back-step:ship:build",
      kind: "sent-back-step",
      targetWorkflowId: "ship",
      evidence: ["c1", "c2"],
    });
    expect("workflow" in signal).toBe(false);
    expect(signal.draftInstruction).toContain('"ship"');
    expect(signal.draftInstruction).toContain('"build"');
    expect(signal.draftInstruction).toContain("2 times across 2 runs");
    expect(signal.draftInstruction).toContain("c1, c2");
    expect(signal.draftInstruction).toContain("hawk");
    expect(signal.draftInstruction).toContain("qa-lane");
    expect(signal.draftInstruction.length).toBeLessThanOrEqual(1400);
  });

  it("suggests nothing for a single send-back", () => {
    const manifest = squad({ specialists: [{ id: "brick", role: "builder" }, { id: "hawk", role: "reviewer" }], workflows: [ship] });
    expect(
      suggestWorkflows({ manifest, cards: sentBackTwice.cards, reviews: sentBackTwice.reviews.slice(1) }),
    ).toEqual([]);
  });

  it("retains signals involving authorized sharedMembers when registry is supplied", () => {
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

describe("suggestWorkflows: repeated-sequence signals", () => {
  it("emits a standalone draft signal when three ad-hoc chains match no existing workflow", () => {
    const manifest = squad();
    const suggestions = suggestWorkflows({ manifest, cards: [...chain(2, 200), ...chain(1, 100), ...chain(3, 300)] });
    expect(suggestions).toHaveLength(1);
    const signal = suggestions[0]!;
    expect(signal).toMatchObject({ kind: "repeated-sequence", evidence: ["draft-1", "draft-2", "draft-3"] });
    expect(signal.id).toMatch(/^repeated-sequence:[0-9a-f]{12}$/);
    expect(signal.targetWorkflowId).toBeUndefined();
    expect("workflow" in signal).toBe(false);
    expect(signal.why[0]).toBe("The same 2 linked cards finished 3 times outside any workflow.");
    expect(signal.draftInstruction).toContain("Draft release notes 3.0");
    expect(signal.draftInstruction).toContain("Publish release notes");
    expect(signal.draftInstruction).toContain("draft-1, draft-2, draft-3");
  });

  it("matches an existing workflow sharing >= 50% of the chain's runners and asks to fold steps in place", () => {
    const manifest = squad({
      workflows: [
        {
          id: "editorial",
          name: "Editorial Pipeline",
          steps: [
            { id: "outline", title: "Outline article", runner: "quill" },
            { id: "ship", title: "Send newsletter", runner: "atlas", needs: ["outline"] },
          ],
        },
      ],
    });
    const suggestions = suggestWorkflows({ manifest, cards: [...chain(1, 100), ...chain(2, 200), ...chain(3, 300)] });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      kind: "repeated-sequence",
      targetWorkflowId: "editorial",
    });
    expect(suggestions[0]!.title).toContain("Fold repeated ad-hoc steps into existing workflow");
    expect(suggestions[0]!.draftInstruction).toContain('"editorial"');
    expect(suggestions[0]!.draftInstruction).toContain("do not create a duplicate workflow");
  });

  it("matches an existing workflow by overlapping title keywords even when runners differ", () => {
    const manifest = squad({
      workflows: [
        {
          id: "release-comms",
          name: "Release notes distribution",
          steps: [{ id: "prep", title: "Prepare release notes", runner: "brick" }],
        },
      ],
    });
    const cards = [1, 2, 3].flatMap((n): SuggestCard[] => [
      { id: `d-${n}`, title: "Draft release notes", member: "quill", status: "done", completedAt: n },
      { id: `p-${n}`, title: "Publish release notes", member: "quill", status: "done", parents: [`d-${n}`], completedAt: n + 1 },
    ]);
    const suggestions = suggestWorkflows({ manifest, cards });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]!.targetWorkflowId).toBe("release-comms");
  });

  it("suggests nothing for two sequences, missing prerequisites, linked/unfinished/single cards, or saved exact shapes", () => {
    expect(suggestWorkflows({ manifest: squad(), cards: [...chain(1, 100), ...chain(2, 200)] })).toEqual([]);
    const missingParent = [1, 2, 3].flatMap((n) => chain(n, n * 100).map((card, i) =>
      i === 0 ? { ...card, parents: [`missing-${n}`] } : card,
    ));
    const linked = [1, 2, 3].flatMap((n) => chain(n, n * 100).map((card) => ({ ...card, link: { workflow: "ship", run: n, step: "build" } })));
    const unfinished = [1, 2, 3].flatMap((n) => chain(n, n * 100).map((card) => ({ ...card, status: "review" })));
    const single = [1, 2, 3].map((n) => chain(n, n * 100)[0]!);
    const saved = squad({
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
    for (const cards of [missingParent, linked, unfinished, single]) {
      expect(suggestWorkflows({ manifest: squad(), cards })).toEqual([]);
    }
    expect(suggestWorkflows({ manifest: saved, cards: [...chain(1, 100), ...chain(2, 200), ...chain(3, 300)] })).toEqual([]);
  });

  it("leaves out sequences with invalid members or untitled cards", () => {
    const ghost = [...chain(1, 100, "ghost"), ...chain(2, 200, "ghost"), ...chain(3, 300, "ghost")];
    const untitled = [1, 2, 3].flatMap((n) => chain(n, n * 100).map((card, position) => (position === 0 ? { ...card, title: "  " } : card)));
    expect(suggestWorkflows({ manifest: squad(), cards: ghost })).toEqual([]);
    expect(suggestWorkflows({ manifest: squad(), cards: untitled })).toEqual([]);
  });

  it("keeps deterministic signal IDs across frequency changes and parallel card ordering", () => {
    const pair = (n: number, last: string): SuggestCard[] => [
      { id: `draft-${last}-${n}`, title: "Draft", member: "quill", status: "done", completedAt: n },
      { id: `end-${last}-${n}`, title: last, member: "atlas", status: "done", parents: [`draft-${last}-${n}`], completedAt: n + 1 },
    ];
    const found = (cards: SuggestCard[]) =>
      suggestWorkflows({ manifest: squad(), cards }).map((suggestion) => suggestion.id);
    const publish = [1, 2, 3, 4].flatMap((n) => pair(n, "Publish"));
    const before = found([...publish, ...[1, 2, 3].flatMap((n) => pair(n, "Archive"))]);
    const after = found([...publish, ...[1, 2, 3, 4, 5].flatMap((n) => pair(n, "Archive"))]);
    expect(new Set(before)).toEqual(new Set(after));
    expect(before[0]).toBe(after[1]);

    const fan = (n: number, first: string, second: string): SuggestCard[] => [
      { id: `${n}-start`, title: "Start", member: "atlas", status: "done", completedAt: n },
      { id: `${n}-${first}`, title: "Probe", member: "brick", status: "done", parents: [`${n}-start`], completedAt: n },
      { id: `${n}-${second}`, title: "Probe", member: "brick", status: "done", parents: [`${n}-start`], completedAt: n },
      { id: `${n}-report`, title: "Report", member: "atlas", status: "done", parents: [`${n}-${first}`], completedAt: n },
    ];
    expect(suggestWorkflows({ manifest: squad(), cards: [...fan(1, "a", "b"), ...fan(2, "a", "b"), ...fan(3, "b", "a")] })).toHaveLength(1);
  });
});

describe("suggestWorkflows: project-check signals", () => {
  it("emits a new-workflow signal when no workflow is scoped to a project with testCommand", () => {
    const manifest = squad(appProject);
    const suggestions = suggestWorkflows({ manifest, projects: [appFacts] });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      id: "project-check-new:app",
      kind: "project-check",
      project: "app",
      evidence: ["/work/app/package.json", ".github/workflows/ci.yml"],
    });
    expect(suggestions[0]!.targetWorkflowId).toBeUndefined();
    expect(suggestions[0]!.draftInstruction).toContain("pnpm test");
    expect(suggestions[0]!.draftInstruction).toContain("docs/");
  });

  it("targets an existing scoped workflow lacking the project testCommand in step checks", () => {
    const flow = {
      id: "app-flow",
      project: "app",
      steps: [
        { id: "plan", title: "Plan", runner: "atlas" },
        { id: "build", title: "Build", runner: "brick", needs: ["plan"] },
      ],
    };
    const suggestions = suggestWorkflows({ manifest: squad({ ...appProject, workflows: [flow] }), projects: [appFacts] });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      id: "project-check:app-flow",
      kind: "project-check",
      targetWorkflowId: "app-flow",
      project: "app",
    });
    expect(suggestions[0]!.draftInstruction).toContain('"app-flow"');
    expect(suggestions[0]!.draftInstruction).toContain("pnpm test");

    const checked = { ...flow, steps: [...flow.steps, { id: "verify", title: "Verify", runner: "atlas", needs: ["build"], check: "pnpm test passes" }] };
    expect(suggestWorkflows({ manifest: squad({ ...appProject, workflows: [checked] }), projects: [appFacts] })).toEqual([]);
  });

  it("emits nothing for a project without a testCommand", () => {
    const facts: ProjectFacts = { id: "app", path: "/work/app", ciFiles: [] };
    expect(suggestWorkflows({ manifest: squad(appProject), projects: [facts] })).toEqual([]);
  });

  it("keeps both project checks when an unrelated workflow has the same ID as a project", () => {
    const manifest = squad({
      projects: [...appProject.projects, { id: "backend", path: "/work/backend" }],
      workflows: [{ ...ship, id: "app", project: "backend" }],
    });
    const suggestions = suggestWorkflows({ manifest, projects: [appFacts, { ...appFacts, id: "backend", path: "/work/backend" }] });
    expect(suggestions).toMatchObject([
      { id: "project-check-new:app", project: "app" },
      { id: "project-check:app", project: "backend", targetWorkflowId: "app" },
    ]);
  });
});

describe("suggestWorkflows: workflow-tmp-path signals", () => {
  it("flags saved workflows with temporary dir or step inputs/outputs", () => {
    const manifest = squad({
      workflows: [
        {
          id: "nightly",
          name: "Nightly Pipeline",
          dir: "/tmp/nightly",
          steps: [
            {
              id: "run",
              title: "Run job",
              runner: "atlas",
              inputs: [".tmp/brief.md"],
              outputs: ["tmp/report.md"],
            },
          ],
        },
        {
          id: "clean",
          steps: [{ id: "do", title: "Do work", runner: "atlas", inputs: ["briefs/in.md"], outputs: ["runs/out.md"] }],
        },
      ],
    });
    const signals = suggestWorkflows({ manifest });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      id: "workflow-tmp-path:nightly",
      kind: "workflow-tmp-path",
      targetWorkflowId: "nightly",
      evidence: ["/tmp/nightly", ".tmp/brief.md", "tmp/report.md"],
    });
    expect(signals[0]!.draftInstruction).toContain("briefs/");
    expect(signals[0]!.draftInstruction).toContain("inputs/");
    expect(signals[0]!.draftInstruction).toContain("runs/");
  });
});

describe("suggestWorkflows: ordering and deduplication", () => {
  it("orders sent-back-step, repeated-sequence, project-check, and workflow-tmp-path with unique IDs", () => {
    const tmpShip = {
      ...ship,
      steps: [ship.steps[0]!, { ...ship.steps[1]!, outputs: [".tmp/out.md"] }],
    };
    const manifest = squad({ ...appProject, workflows: [tmpShip] });
    const suggestions = suggestWorkflows({
      manifest,
      projects: [appFacts],
      cards: [...sentBackTwice.cards, ...chain(1, 100), ...chain(2, 200), ...chain(3, 300)],
      reviews: sentBackTwice.reviews,
    });
    expect(suggestions.map((entry) => entry.kind)).toEqual([
      "sent-back-step",
      "repeated-sequence",
      "project-check",
      "workflow-tmp-path",
    ]);
    expect(new Set(suggestions.map((entry) => entry.id)).size).toBe(suggestions.length);
  });
});
