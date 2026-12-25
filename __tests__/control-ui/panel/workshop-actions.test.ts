import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runPanelAction, type PanelActionDeps } from "../../../src/control-ui/panel/panel-actions.js";
import { openLedger, type Ledger } from "../../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../../src/runners/claws-add-runner.js";
import { workflowCardKey } from "../../../src/workflow/workflow-run.js";
import type { WorkflowSuggestion } from "../../../src/workshop/suggest.js";

function manifest(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one" },
    specialists: [
      { id: "member-two", role: "builder" },
      { id: "member-three", role: "writer" },
    ],
    workflows: [
      {
        id: "ship",
        steps: [
          { id: "build", title: "Build the change", runner: "member-two" },
          { id: "release", title: "Release it", runner: "member-one", needs: ["build"] },
        ],
      },
    ],
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });
const fail = (stderr: string): ClawCommandResult => ({ code: 1, stdout: "", stderr });

const stepCard = (id: string, run: number) => ({
  id,
  title: "Build the change",
  status: "done",
  agentId: "member-two",
  metadata: { automation: { idempotencyKey: workflowCardKey("squad-alpha", "ship", run, "build") } },
});
const board = ok(JSON.stringify({ cards: [stepCard("c1", 1), stepCard("c2", 2)] }));

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});
async function ledgerWithTwoSendBacks(): Promise<Ledger> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-suggest-"));
  roots.push(root);
  const ledger = openLedger(path.join(root, "ledger.sqlite"));
  ledger.recordReviewOutcome({ cardId: "c1", squad: "squad-alpha", member: "member-two", decision: "sent-back", at: 1 });
  ledger.recordReviewOutcome({ cardId: "c2", squad: "squad-alpha", member: "member-two", decision: "sent-back", at: 2 });
  return ledger;
}

type Answer = (args: string[]) => ClawCommandResult | undefined;

function deps(ledger: Ledger, answer: Answer): PanelActionDeps {
  const unused = async (): Promise<never> => {
    throw new Error("not used by workshop-suggest");
  };
  const squad = manifest();
  return {
    run: vi.fn(async (args: string[]) => answer(args) ?? (args[0] === "skills" ? ok(JSON.stringify({ skills: [] })) : board)),
    getManifest: () => squad,
    manifestPath: "/s/squad.json",
    identitySet: unused,
    upsertBoard: unused,
    createCard: unused,
    createLinkedCard: unused,
    mkdir: unused,
    writeNewFile: unused,
    getLiveCards: async () => [],
    ledger,
  };
}

const skillsOf = (member: string, skills: unknown[]): Answer => (args) =>
  args[0] === "skills" && args[3] === member ? ok(JSON.stringify({ skills })) : undefined;

async function suggest(panelDeps: PanelActionDeps): Promise<{ suggestions: WorkflowSuggestion[]; notes: string[] }> {
  const result = await runPanelAction(panelDeps, "workshop-suggest", {});
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result as unknown as { suggestions: WorkflowSuggestion[]; notes: string[] };
}

describe("runPanelAction: workshop-suggest", () => {
  it("builds suggestions from the host's skills, the board's cards and the ledger's reviews", async () => {
    const panelDeps = deps(
      await ledgerWithTwoSendBacks(),
      skillsOf("member-three", [{ name: "code-review", eligible: true, source: "openclaw-workspace", bundled: false }]),
    );
    const { suggestions, notes } = await suggest(panelDeps);
    expect(notes).toEqual([]);
    expect(suggestions[0]).toMatchObject({ id: "sent-back-step:ship:build", replaces: "ship", evidence: ["c1", "c2"] });
    expect(suggestions[0]!.workflow.steps.map((step) => [step.id, step.runner])).toEqual([
      ["build", "member-two"],
      ["review-build", "member-three"],
      ["release", "member-one"],
    ]);
    expect(suggestions.map((entry) => entry.id)).toContain("skill-slot:plan-build-review");
    expect(panelDeps.run).toHaveBeenCalledWith(["skills", "list", "--agent", "member-three", "--json"]);
    expect(panelDeps.run).toHaveBeenCalledWith(["workboard", "list", "--board", "squad-alpha", "--json"]);
  });

  it("does not count a bundled skill or one the member cannot use", async () => {
    const panelDeps = deps(
      await ledgerWithTwoSendBacks(),
      skillsOf("member-three", [
        { name: "release-audit", eligible: true, bundled: true },
        { name: "qa-notes", eligible: false, bundled: false },
      ]),
    );
    const { suggestions } = await suggest(panelDeps);
    expect(suggestions.map((entry) => entry.id)).toEqual(["sent-back-step:ship:build"]);
    expect(suggestions[0]!.workflow.steps[1]).toMatchObject({ id: "accept-build", runner: "member-one" });
  });

  it("names the sources it could not read and still answers", async () => {
    const panelDeps = deps(await ledgerWithTwoSendBacks(), (args) => {
      if (args[0] === "workboard") return { code: 1, stdout: JSON.stringify({ error: { message: "board not found\n  see workboard boards" } }), stderr: "" };
      if (args[0] === "skills" && args[3] === "member-two") return fail("unknown agent member-two");
      return undefined;
    });
    const { suggestions, notes } = await suggest(panelDeps);
    expect(suggestions).toEqual([]);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain("board squad-alpha was not read: ");
    expect(notes[0]).toContain("board not found see workboard boards");
    expect(notes[1]).toContain("skills of member-two were not read: ");
    expect(notes[1]).toContain("unknown agent member-two");
  });

  it("still returns skill suggestions when the board throws and a project folder is missing", async () => {
    const panelDeps = deps(await ledgerWithTwoSendBacks(), (args) => {
      if (args[0] === "workboard") throw new Error("board transport closed");
      return skillsOf("member-three", [{ name: "code-review", eligible: true, source: "openclaw-workspace", bundled: false }])(args);
    });
    const squad = manifest();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-suggest-missing-"));
    roots.push(root);
    panelDeps.getManifest = () => ({ ...squad, projects: [{ id: "app", path: path.join(root, "missing") }] });
    const { suggestions, notes } = await suggest(panelDeps);
    expect(suggestions.map((entry) => entry.id)).toContain("skill-slot:plan-build-review");
    expect(notes).toEqual([
      "board squad-alpha was not read: board transport closed",
      expect.stringContaining("project app was not fully read: ENOENT"),
    ]);
  });
});
