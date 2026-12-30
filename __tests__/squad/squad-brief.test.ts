import { describe, expect, it } from "vitest";

import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { buildSquadBrief, formatSquadBriefDetail, renderSquadRouting, squadBriefSchema } from "../../src/squad/health/squad-brief.js";

function manifest(over: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    version: "1.4.0",
    id: "press",
    name: "Press room",
    sharedDir: "/srv/press/shared",
    privateRoot: "/srv/press/private",
    coordinator: { id: "lead", role: "editor in chief" },
    specialists: [
      { id: "scout", role: "researcher", domain: "research", identity: { name: "Scout" } },
      { id: "writer", role: "copywriter\nlong form" },
      { id: "intern" },
    ],
    ephemerals: [{ id: "pdf-reader", purpose: "Read a PDF and return its text" }],
    workflows: [
      {
        id: "story",
        name: "Story",
        goal: "Publish a sourced story",
        steps: [
          { id: "publish", title: "Publish", runner: "lead", needs: ["draft"], approval: { prompt: "Publish it?" } },
          { id: "draft", title: "Draft", runner: "writer", needs: ["sources"] },
          { id: "sources", title: "Find sources", runner: "scout", ephemeral: "pdf-reader" },
        ],
      },
    ],
    ...over,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("the squad brief", () => {
  it("gives the coordinator the squad, the other members, the profiles, the workflows in the order their steps need, and one routing row for each", () => {
    const brief = buildSquadBrief(manifest(), "lead")!;
    expect(squadBriefSchema.parse(brief)).toEqual(brief);
    expect(brief).toEqual({
      schemaVersion: 1,
      squad: { id: "press", name: "Press room", version: "1.4.0" },
      self: { id: "lead", tier: "coordinator", role: "editor in chief" },
      members: [
        { id: "scout", name: "Scout", tier: "specialist", role: "researcher", domain: "research" },
        { id: "writer", tier: "specialist", role: "copywriter long form" },
        { id: "intern", tier: "specialist" },
      ],
      profiles: [{ id: "pdf-reader", purpose: "Read a PDF and return its text", spawn: "eph:pdf-reader" }],
      workflows: [
        {
          id: "story",
          name: "Story",
          goal: "Publish a sourced story",
          dir: "/srv/press/shared/workflows/story",
          runners: ["scout", "writer", "lead"],
          steps: [
            { id: "sources", title: "Find sources", runner: "scout", profile: "pdf-reader" },
            { id: "draft", title: "Draft", runner: "writer", needs: ["sources"] },
            { id: "publish", title: "Publish", runner: "lead", needs: ["draft"], approval: true },
          ],
        },
      ],
      routing: [
        { work: "research", kind: "member", to: "scout", how: "squad_assign with member and task" },
        { work: "copywriter long form", kind: "member", to: "writer", how: "squad_assign with member and task" },
        { work: "Publish a sourced story", kind: "workflow", to: "story", how: "squad_workflow_run with workflowId (coordinator starts; sessions_spawn for profile runners)" },
        { work: "Read a PDF and return its text", kind: "profile", to: "pdf-reader", how: 'sessions_spawn with label "eph:pdf-reader"' },
      ],
    });
  });

  it("is built for the member that asks: a specialist sees the coordinator among the others, and an outsider gets none", () => {
    const brief = buildSquadBrief(manifest(), "writer")!;
    expect(brief.self).toEqual({ id: "writer", tier: "specialist", role: "copywriter long form" });
    expect(brief.members.map((member) => member.id)).toEqual(["lead", "scout", "intern"]);
    expect(brief.routing.find((route) => route.to === "lead")).toMatchObject({ work: "editor in chief", kind: "member" });
    expect(buildSquadBrief(manifest(), "stranger")).toBeUndefined();
  });

  it("keeps the manifest's step order for a workflow whose steps cannot be ordered", () => {
    const squad = manifest();
    squad.workflows = [{ id: "loop", steps: [{ id: "a", title: "A", runner: "scout", needs: ["b"] }, { id: "b", title: "B", runner: "writer", needs: ["a"] }] }];
    expect(buildSquadBrief(squad, "lead")!.workflows[0]!.steps.map((step) => step.id)).toEqual(["a", "b"]);
  });

  it("cuts a long goal between characters, never inside one", () => {
    const briefOf = (goal: string) =>
      buildSquadBrief(manifest({ workflows: [{ id: "story", goal, steps: [{ id: "draft", title: "Draft", runner: "writer" }] }] }), "lead")!;
    expect(briefOf("x".repeat(198) + "😀" + "y".repeat(20)).workflows[0]!.goal).toBe("x".repeat(198) + "…");
    const routing = renderSquadRouting(briefOf("x".repeat(98) + "😀" + "y".repeat(20)), 2000);
    expect(routing).toContain("x".repeat(98) + "…");
    expect([...routing].filter((ch) => ch.length === 1 && ch.charCodeAt(0) >= 0xd800 && ch.charCodeAt(0) <= 0xdfff)).toEqual([]);
  });

  it("renders the routing block one line per member, workflow and profile", () => {
    expect(renderSquadRouting(buildSquadBrief(manifest(), "lead")!, 2_000)).toBe(
      [
        "Use the squad in every session: hand work that matches a line below to its owner, and do the rest yourself.",
        "Members, by squad_assign (member, task):",
        "- `scout`: researcher; owns research",
        "- `writer`: copywriter long form",
        "- `intern`: specialist",
        "Workflows, by squad_workflow_run (workflowId; coordinator starts):",
        "- `story`: Publish a sourced story (scout → writer → lead)",
        'Profiles, by sessions_spawn label "eph:<id>":',
        "- `pdf-reader`: Read a PDF and return its text",
        "squad_roster gives each one's detail; squad_board shows the cards in flight.",
      ].join("\n"),
    );
  });

  it("takes lines from every list in turn within the budget, and says how many each list left out", () => {
    const squad = manifest({
      specialists: Array.from({ length: 30 }, (_, index) => ({ id: `member-number-${index}`, role: "a specialist with a long role description", domain: `domain-${index}` })),
      ephemerals: Array.from({ length: 30 }, (_, index) => ({ id: `profile-number-${index}`, purpose: "A profile with a long purpose that says what it is for" })),
      workflows: [],
    });
    const text = renderSquadRouting(buildSquadBrief(squad, "lead")!, 1_500);
    expect(text.length).toBeLessThanOrEqual(1_500);
    const lines = text.split("\n");
    const members = lines.filter((line) => line.startsWith("- `member-number-")).length;
    const profiles = lines.filter((line) => line.startsWith("- `profile-number-")).length;
    expect(members).toBeGreaterThan(2);
    expect(Math.abs(members - profiles)).toBeLessThanOrEqual(1);
    expect(lines).toContain(`- (+${30 - members} more in squad_roster)`);
    expect(lines).toContain(`- (+${30 - profiles} more in squad_roster)`);
    expect(lines.at(-1)).toBe("squad_roster gives each one's detail; squad_board shows the cards in flight.");
  });

  it("renders nothing for a squad with no one and nothing to route to, or a budget no line fits", () => {
    const alone = manifest({ specialists: [], ephemerals: [], workflows: [] });
    expect(renderSquadRouting(buildSquadBrief(alone, "lead")!, 2_000)).toBe("");
    expect(renderSquadRouting(buildSquadBrief(manifest(), "lead")!, 120)).toBe("");
  });

  it("lists every workflow step and every routing row in the detail", () => {
    expect(formatSquadBriefDetail(buildSquadBrief(manifest(), "lead")!)).toBe(
      [
        "Workflows:",
        "- story (Story): Publish a sourced story [folder: /srv/press/shared/workflows/story]",
        "  1. sources, run by scout: Find sources (profile pdf-reader)",
        "  2. draft, run by writer: Draft (needs sources)",
        "  3. publish, run by lead: Publish (needs draft; waits for approval)",
        "",
        "Routing:",
        "- research: member scout, by squad_assign with member and task",
        "- copywriter long form: member writer, by squad_assign with member and task",
        "- Publish a sourced story: workflow story, by squad_workflow_run with workflowId (coordinator starts; sessions_spawn for profile runners)",
        '- Read a PDF and return its text: profile pdf-reader, by sessions_spawn with label "eph:pdf-reader"',
      ].join("\n"),
    );
  });
});
