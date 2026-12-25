// Squad suggestions: Workshop excludes host-agent-fit and relocates staffing health checks to Team Check.
import { describe, expect, it } from "vitest";

import { suggestSquadChanges, suggestSquadHealthChecks } from "../../src/workshop/squad-suggest.js";
import { squad } from "../helpers/workshop-squad.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 23, 12);
const HOST = [
  { id: "zed", skills: ["code-review"] },
  { id: "scout", name: "Scout", skills: ["deep-research"] },
  { id: "mona", skills: ["cooking"] },
  { id: "abe", skills: ["review-notes", "research-digest"] },
];

describe("host-agent-fit removed from Workshop suggestions", () => {
  it("never emits host-agent-fit cards from suggestSquadChanges or suggestSquadHealthChecks", () => {
    expect(suggestSquadChanges({ manifest: squad(), hostAgents: HOST, now: NOW })).toEqual([]);
    expect(suggestSquadHealthChecks({ manifest: squad(), hostAgents: HOST, now: NOW })).toEqual([]);
  });
});

describe("a member with no recent run (relocated to suggestSquadHealthChecks)", () => {
  const ship = { id: "ship", steps: [{ id: "draft", title: "Draft", runner: "quill" }, { id: "build", title: "Build", runner: "brick", needs: ["draft"] }] };

  it("is listed with its last run when another member has run in the last 14 days", () => {
    const found = suggestSquadHealthChecks({ manifest: squad({ workflows: [ship] }), lastRunAt: { atlas: NOW - DAY, brick: NOW - 2 * DAY, quill: NOW - 20 * DAY }, now: NOW });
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
    expect(suggestSquadHealthChecks({ manifest: squad(), lastRunAt: { brick: NOW - DAY, quill: NOW - 13 * DAY }, now: NOW })).toEqual([]);
    expect(suggestSquadHealthChecks({ manifest: squad(), lastRunAt: { atlas: NOW - 30 * DAY, brick: NOW - 40 * DAY, quill: NOW - 20 * DAY }, now: NOW })).toEqual([]);
    expect(suggestSquadHealthChecks({ manifest: squad(), lastRunAt: { atlas: NOW - 30 * DAY, brick: NOW - DAY, quill: NOW - DAY }, now: NOW })).toEqual([]);
  });

  it("with no run at all is listed only once it has been known for more than 14 days", () => {
    const lastRunAt = { brick: NOW - DAY };
    expect(suggestSquadHealthChecks({ manifest: squad(), lastRunAt, now: NOW })).toEqual([]);
    expect(suggestSquadHealthChecks({ manifest: squad(), lastRunAt, knownSince: { quill: NOW - 3 * DAY }, now: NOW })).toEqual([]);
    const found = suggestSquadHealthChecks({ manifest: squad(), lastRunAt, knownSince: { quill: NOW - 30 * DAY }, now: NOW });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id: "squad:idle-member:quill", title: "quill has no recorded run", member: { id: "quill" }, evidence: ["first seen 2026-11-23T12:00:00.000Z, no run since"] });
    expect(found[0]!.why.slice(0, 2)).toEqual([
      "No run of quill is recorded since it was first seen on 2026-11-23; other members have run in the last 14 days.",
      "No workflow step names quill as its runner.",
    ]);
  });
});
