import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runPanelAction, type PanelActionDeps } from "../../../src/control-ui/panel/panel-actions.js";
import { runWorkshopDraft } from "../../../src/actions/workshop-draft-action.js";
import { openLedger, type Ledger } from "../../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../../src/runners/claws-add-runner.js";
import { createWorkflowProposalStore } from "../../../src/workflow/workflow-proposals.js";
import { workflowCardKey, workflowRevision } from "../../../src/workflow/workflow-run.js";
import type { WorkflowSuggestion } from "../../../src/workshop/suggest.js";
import { createWorkshopStore } from "../../../src/workshop/workshop-store.js";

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
  const ledger = openLedger(":memory:");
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
  const run = vi.fn(async (args: string[]) => answer(args) ?? (args[0] === "skills" ? ok(JSON.stringify({ skills: [] })) : board));
  const root = roots.at(-1)!;
  return {
    run,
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
    workshop: {
      sources: { run, ledger },
      proposals: createWorkflowProposalStore(path.join(root, "proposals")),
      store: createWorkshopStore(path.join(root, "workshop")),
      apply: unused,
      actor: "tab",
    },
  };
}

async function suggest(panelDeps: PanelActionDeps): Promise<{ suggestions: WorkflowSuggestion[]; notes: string[] }> {
  const result = await runPanelAction(panelDeps, "workshop-suggest", {});
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result as unknown as { suggestions: WorkflowSuggestion[]; notes: string[] };
}

describe("runPanelAction: workshop-suggest", () => {
  it("builds mechanical signals from the board's cards and the ledger's reviews without fabricating workflows", async () => {
    const panelDeps = deps(await ledgerWithTwoSendBacks(), () => undefined);
    const { suggestions, notes } = await suggest(panelDeps);
    expect(notes).toEqual([]);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      id: "sent-back-step:ship:build",
      kind: "sent-back-step",
      targetWorkflowId: "ship",
      evidence: ["c1", "c2"],
    });
    expect("workflow" in suggestions[0]!).toBe(false);
    expect(suggestions[0]!.draftInstruction).toContain("member-three");
    expect(panelDeps.run).toHaveBeenCalledWith(["workboard", "list", "--board", "squad-alpha", "--json"]);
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

  it("records missing project folder errors in notes alongside board errors", async () => {
    const panelDeps = deps(await ledgerWithTwoSendBacks(), (args) => {
      if (args[0] === "workboard") throw new Error("board transport closed");
      return undefined;
    });
    const squad = manifest();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-suggest-missing-"));
    roots.push(root);
    panelDeps.getManifest = () => ({ ...squad, projects: [{ id: "app", path: path.join(root, "missing") }] });
    const { suggestions, notes } = await suggest(panelDeps);
    expect(suggestions).toEqual([]);
    expect(notes).toEqual([
      "board squad-alpha was not read: board transport closed",
      expect.stringContaining("project app was not fully read: ENOENT"),
    ]);
  });
});

describe("runWorkshopDraft", () => {
  it("routes a signal with targetWorkflowId to runWorkflowRefine preserving the workflow id", async () => {
    const squad = manifest();
    const refined = {
      id: "ship",
      steps: [
        { id: "build", title: "Build the change", runner: "member-two", check: "Run checks before submitting" },
        { id: "review-build", title: "Review build", runner: "member-three", needs: ["build"] },
        { id: "release", title: "Release it", runner: "member-one", needs: ["review-build"] },
      ],
    };
    const panelDeps = deps(await ledgerWithTwoSendBacks(), (args) => {
      if (args[0] === "agent" && args.includes("--agent") && args.includes("member-one")) {
        return ok(JSON.stringify({ result: { payloads: [{ text: JSON.stringify(refined) }] } }));
      }
      return undefined;
    });
    const res = await runWorkshopDraft(panelDeps, squad, { id: "sent-back-step:ship:build" });
    expect(res).toMatchObject({
      ok: true,
      targetWorkflowId: "ship",
      editing: true,
      sourceRevision: workflowRevision(squad.workflows![0]!),
      signalId: "sent-back-step:ship:build",
      proposal: { id: "ship" },
    });
    const agentCall = (panelDeps.run as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[0] as string[])
      .find((args) => args[0] === "agent");
    expect(agentCall).toBeDefined();
    expect(agentCall!.join(" ")).toContain('preserving "id": "ship"');
  });

  it("routes a signal without targetWorkflowId to runWorkflowPropose", async () => {
    const squad = { ...manifest(), workflows: [] };
    const adHocCards = [1, 2, 3].flatMap((n) => [
      { id: `d-${n}`, title: "Draft memo", status: "done", agentId: "member-three", completedAt: n * 10 },
      { id: `r-${n}`, title: "Publish memo", status: "done", agentId: "member-one", parents: [`d-${n}`], completedAt: n * 10 + 1 },
    ]);
    const proposed = {
      id: "memo-flow",
      name: "Memo flow",
      steps: [
        { id: "draft", title: "Draft memo", runner: "member-three" },
        { id: "publish", title: "Publish memo", runner: "member-one", needs: ["draft"] },
      ],
    };
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-draft-new-"));
    roots.push(root);
    const ledger = openLedger(path.join(root, "ledger.sqlite"));
    const panelDeps = deps(ledger, (args) => {
      if (args[0] === "workboard") return ok(JSON.stringify({ cards: adHocCards }));
      if (args[0] === "agent") return ok(JSON.stringify({ result: { payloads: [{ text: JSON.stringify(proposed) }] } }));
      return undefined;
    });
    panelDeps.getManifest = () => squad;
    const { suggestions } = await suggest(panelDeps);
    expect(suggestions).toHaveLength(1);
    const res = await runWorkshopDraft(panelDeps, squad, { id: suggestions[0]!.id });
    expect(res).toMatchObject({
      ok: true,
      editing: false,
      signalId: suggestions[0]!.id,
      proposal: { id: "memo-flow" },
    });
    const agentCall = (panelDeps.run as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[0] as string[])
      .find((args) => args[0] === "agent");
    expect(agentCall).toBeDefined();
    expect(agentCall!.join(" ")).toContain("Design a workflow");
  });

  it("refuses missing or unknown signal ids", async () => {
    const panelDeps = deps(await ledgerWithTwoSendBacks(), () => undefined);
    expect(await runWorkshopDraft(panelDeps, manifest(), {})).toEqual({
      ok: false,
      errors: ["workshop-item-draft needs id"],
    });
    expect(await runWorkshopDraft(panelDeps, manifest(), { id: "nope" })).toEqual({
      ok: false,
      errors: ['no Workshop item "nope" in squad squad-alpha'],
    });
  });

  it("refuses a stale or discarded signal before calling the coordinator", async () => {
    const panelDeps = deps(await ledgerWithTwoSendBacks(), () => undefined);
    const id = "sent-back-step:ship:build";
    expect(await runWorkshopDraft(panelDeps, manifest(), { id, digest: "old" })).toMatchObject({
      ok: false, errors: [expect.stringContaining("changed since it was shown")],
    });
    await panelDeps.workshop!.store.discard("squad-alpha", id);
    expect(await runWorkshopDraft(panelDeps, manifest(), { id })).toMatchObject({
      ok: false, errors: [expect.stringContaining("no Workshop item")],
    });
    expect(panelDeps.run).not.toHaveBeenCalledWith(expect.arrayContaining(["agent"]));
  });
});
