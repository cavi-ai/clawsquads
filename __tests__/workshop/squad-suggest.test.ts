// Squad suggestions: a host agent that fits a role nobody fills, and a member with no recent run.
import { describe, expect, it } from "vitest";

import { suggestSquadChanges } from "../../src/workshop/squad-suggest.js";
import { squad } from "../helpers/workshop-squad.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 23, 12);
const HOST = [
  { id: "zed", skills: ["code-review"] },
  { id: "scout", name: "Scout", skills: ["deep-research"] },
  { id: "mona", skills: ["cooking"] },
  { id: "abe", skills: ["review-notes", "research-digest"] },
];

describe("a host agent that fits a role nobody fills", () => {
  it("names the first agent by id whose skill fits each open role, one role per agent", () => {
    const found = suggestSquadChanges({ manifest: squad(), hostAgents: HOST, now: NOW });
    expect(found.map((entry) => entry.id)).toEqual(["squad:host-agent-fit:reviewer:abe", "squad:host-agent-fit:researcher:scout"]);
    expect(found[0]).toMatchObject({
      kind: "host-agent-fit",
      title: "Add abe as the squad's reviewer",
      evidence: ["skill review-notes (abe)"],
      agent: { id: "abe", slot: "reviewer", skill: "review-notes" },
    });
    expect(found[0]!.why.slice(0, 2)).toEqual([
      "No member of the squad fills the reviewer role.",
      "abe is an agent on this host with the skill review-notes, which fits reviewer steps.",
    ]);
    expect(found[0]!.why[2]).toMatch(/^Workflows that need a reviewer: .*Bug triage, bisect, fix/);
    expect(found[1]).toMatchObject({ title: "Add Scout (scout) as the squad's researcher", agent: { id: "scout", slot: "researcher", skill: "deep-research" } });
    expect(found[1]!.why.some((line) => /^Workflows where the coordinator takes the researcher steps until then: .*Bug triage, bisect, fix/.test(line))).toBe(true);
  });

  it("offers nothing for a role a member's role text or skill already fills", () => {
    const bySkill = suggestSquadChanges({ manifest: squad(), skills: { quill: ["code-review"] }, hostAgents: HOST, now: NOW });
    expect(bySkill.map((entry) => entry.id)).toEqual(["squad:host-agent-fit:researcher:abe"]);
    const byRole = squad({
      specialists: [
        { id: "brick", role: "builder", domain: "delivery" },
        { id: "quill", role: "reviewer", domain: "words" },
        { id: "iris", role: "researcher", domain: "facts" },
        { id: "page", role: "librarian", domain: "shelves" },
      ],
    });
    expect(suggestSquadChanges({ manifest: byRole, hostAgents: HOST, now: NOW })).toEqual([]);
  });

  it("never names a member of the squad, and says nothing when no agent fits", () => {
    expect(suggestSquadChanges({ manifest: squad(), hostAgents: [{ id: "brick", skills: ["code-review"] }, { id: "mona", skills: ["cooking"] }], now: NOW })).toEqual([]);
    expect(suggestSquadChanges({ manifest: squad(), now: NOW })).toEqual([]);
  });
});

describe("a member with no recent run", () => {
  const ship = { id: "ship", steps: [{ id: "draft", title: "Draft", runner: "quill" }, { id: "build", title: "Build", runner: "brick", needs: ["draft"] }] };

  it("is listed with its last run when another member has run in the last 14 days", () => {
    const found = suggestSquadChanges({ manifest: squad({ workflows: [ship] }), lastRunAt: { atlas: NOW - DAY, brick: NOW - 2 * DAY, quill: NOW - 20 * DAY }, now: NOW });
    expect(found).toEqual([
      {
        id: "squad:idle-member:quill",
        kind: "idle-member",
        title: "quill has not run in 20 days",
        why: [
          "Its last recorded run ended on 2026-12-03; other members have run in the last 14 days.",
          "It is the runner of 1 workflow step: ship/draft.",
          "Give it a workflow step, or remove it from the squad.",
        ],
        evidence: ["last run 2026-12-03T12:00:00.000Z"],
        member: { id: "quill", lastRunAt: NOW - 20 * DAY },
      },
    ]);
  });

  it("is not listed at 13 days, when the whole squad is quiet, or when it is the coordinator", () => {
    expect(suggestSquadChanges({ manifest: squad(), lastRunAt: { brick: NOW - DAY, quill: NOW - 13 * DAY }, now: NOW })).toEqual([]);
    expect(suggestSquadChanges({ manifest: squad(), lastRunAt: { atlas: NOW - 30 * DAY, brick: NOW - 40 * DAY, quill: NOW - 20 * DAY }, now: NOW })).toEqual([]);
    expect(suggestSquadChanges({ manifest: squad(), lastRunAt: { atlas: NOW - 30 * DAY, brick: NOW - DAY, quill: NOW - DAY }, now: NOW })).toEqual([]);
  });

  it("with no run at all is listed only once it has been known for more than 14 days", () => {
    const lastRunAt = { brick: NOW - DAY };
    expect(suggestSquadChanges({ manifest: squad(), lastRunAt, now: NOW })).toEqual([]);
    expect(suggestSquadChanges({ manifest: squad(), lastRunAt, knownSince: { quill: NOW - 3 * DAY }, now: NOW })).toEqual([]);
    const found = suggestSquadChanges({ manifest: squad(), lastRunAt, knownSince: { quill: NOW - 30 * DAY }, now: NOW });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id: "squad:idle-member:quill", title: "quill has no recorded run", member: { id: "quill" }, evidence: ["first seen 2026-11-23T12:00:00.000Z, no run since"] });
    expect(found[0]!.why.slice(0, 2)).toEqual([
      "No run of quill is recorded since it was first seen on 2026-11-23; other members have run in the last 14 days.",
      "No workflow step names quill as its runner.",
    ]);
  });
});
