import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClawCommandResult } from "../../../src/runners/claws-add-runner.js";
import { runPanelAction } from "../../../src/control-ui/panel/panel-actions.js";
import { openLedger } from "../../../src/ledger/store.js";
import { createInternalBoardPort } from "../../../src/workboard/adapters/index.js";
import { workflowCardKey, workflowCardLabels } from "../../../src/workflow/workflow-run.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { cliGitPort } from "../../../src/host/git-port.js";
import { makeRepo } from "../../host/git-repo.js";
import { manifest, ok, fail, ledgerRoots, harness, deps } from "../../helpers/panel-actions-harness.js";

afterEach(async () => {
  vi.unstubAllEnvs();
  while (ledgerRoots.length) await fs.rm(ledgerRoots.pop()!, { recursive: true, force: true });
});

it("keeps held gates on the workflow cancellation path, including retries after a partial archive", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-cancel-"));
  ledgerRoots.push(root);
  vi.stubEnv("OPENCLAW_STATE_DIR", root);
  const ledger = openLedger(":memory:");
  const team = manifest();
  const flow = { id: "cancel", steps: [
    { id: "gate", title: "Gate", runner: "member-one", approval: { prompt: "Continue?" } },
    { id: "build", title: "Build", runner: "member-one", needs: ["gate"] },
  ] };
  team.workflows = [flow];
  let now = 10;
  const board = createInternalBoardPort({ stateDir: root, now: () => ++now });
  try {
    const card = async (step: "gate" | "build", parents: string[]) => {
      const held = step === "gate";
      const created = await board.createCard({
        boardId: team.id, agentId: "member-one", priority: "normal", title: step, parents,
        status: held ? "blocked" : "scheduled", labels: workflowCardLabels(flow, step, held),
        idempotencyKey: workflowCardKey(team.id, flow.id, 1, step),
      });
      if (!created.ok) throw new Error(created.errors.join(", "));
      return created.value.cardId;
    };
    const gate = await card("gate", []);
    const build = await card("build", [gate]);
    const snapshot = await board.showCard(gate);
    if (!snapshot.ok) throw new Error(snapshot.errors.join(", "));
    const expectedUpdatedAt = Number(snapshot.value.updatedAt);
    expect(Number.isSafeInteger(expectedUpdatedAt)).toBe(true);
    const archiveCard = vi.fn(board.archiveCard);
    const repo = makeRepo(ledgerRoots);
    const git = cliGitPort();
    const added = await git.addCard({ repo, folder: repo, branch: "squad/member-one/gate", base: "main" });
    if (!added.ok) throw new Error(added.errors.join(", "));
    const { deps } = harness({ ledger, git, workboard: { ...board, archiveCard } }, team);
    const branch = {
      cardId: gate, squad: team.id, project: "site", member: "member-one", title: "Gate",
      repo, branch: "squad/member-one/gate", base: "main", worktree: added.value.worktree, state: "open" as const,
      comments: [], files: [], createdAt: 1, updatedAt: 1,
    };
    ledger.saveCardBranch(branch);
    const discarded = await runPanelAction(deps, "review-discard", { cardId: gate, confirm: true });
    expect(discarded).toMatchObject({ ok: false, errors: [expect.stringContaining("workflow")] });
    expect(archiveCard).not.toHaveBeenCalled();
    expect(ledger.listCardBranches({ squad: team.id, cardId: gate })[0]?.state).toBe("open");
    archiveCard.mockImplementationOnce(board.archiveCard).mockResolvedValueOnce({ ok: false, kind: "refused", errors: ["revision conflict"] });
    const cancel = (revision: number) => runPanelAction(deps, "card-cancel", { cardId: gate, expectedUpdatedAt: revision, confirm: true });
    expect(await cancel(expectedUpdatedAt)).toMatchObject({ ok: false, errors: ["step build: revision conflict"] });
    expect(await cancel(expectedUpdatedAt + 1)).toMatchObject({ ok: false });
    expect(await cancel(expectedUpdatedAt)).toMatchObject({ ok: true, archived: true, archivedDependents: ["build"] });
    expect(ledger.listCardBranches({ squad: team.id, cardId: gate })[0]?.state).toBe("discarded");
    expect(await board.listCards(team.id, { includeArchived: false })).toMatchObject({ ok: true, value: [] });
    expect(archiveCard.mock.calls.map(([args]) => args.id)).toEqual([gate, build, build]);
  } finally {
    ledger.close();
  }
});

it("keeps branch state on archive failure, guards done/revision on discard, and blocks discarding starts", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-discard-guards-"));
  ledgerRoots.push(root);
  const ledger = openLedger(":memory:");
  const team = manifest();
  const board = createInternalBoardPort({ stateDir: root });
  try {
    const mk = async (title: string, status: "todo" | "blocked" | "done") => {
      const c = await board.createCard({ boardId: team.id, agentId: "member-one", priority: "normal", title, status });
      if (!c.ok) throw new Error(c.errors.join(", "));
      const s = await board.showCard(c.value.cardId);
      if (!s.ok) throw new Error(s.errors.join(", "));
      return { id: c.value.cardId, rev: Number(s.value.updatedAt) };
    };
    const open = await mk("Open", "todo");
    const blocked = await mk("Blocked", "blocked");
    const done = await mk("Done", "done");
    const row = (cardId: string, state: "open" | "discarding") => ({
      cardId, squad: team.id, project: "site", member: "member-one", title: cardId,
      repo: root, branch: `b-${cardId}`, base: "main", worktree: root, state,
      comments: [], files: [], createdAt: 1, updatedAt: 1,
    });
    ledger.saveCardBranch(row(open.id, "open"));
    ledger.saveCardBranch(row(blocked.id, "discarding"));
    ledger.saveCardBranch(row(done.id, "open"));
    const archiveCard = vi.fn<typeof board.archiveCard>().mockResolvedValue({ ok: false, kind: "refused", errors: ["offline"] });
    const { deps } = harness({ ledger, workboard: { ...board, archiveCard } }, team);
    expect(await runPanelAction(deps, "review-discard", { cardId: open.id, confirm: true }))
      .toMatchObject({ ok: false, errors: [expect.stringContaining("Refresh")] });
    expect(archiveCard).not.toHaveBeenCalled();
    expect(await runPanelAction(deps, "review-discard", { cardId: open.id, confirm: true, expectedUpdatedAt: open.rev }))
      .toMatchObject({ ok: false, errors: [expect.stringContaining("offline")] });
    expect(ledger.listCardBranches({ squad: team.id, cardId: open.id })[0]?.state).toBe("open");
    expect(await runPanelAction(deps, "review-discard", { cardId: open.id, confirm: true, expectedUpdatedAt: open.rev + 1 }))
      .toMatchObject({ ok: false, errors: [expect.stringContaining("changed")] });
    expect(await runPanelAction(deps, "review-discard", { cardId: done.id, confirm: true }))
      .toMatchObject({ ok: false, errors: ["This card is already done."] });
    expect(await runPanelAction(deps, "card-start", { cardId: blocked.id }))
      .toMatchObject({ ok: false, errors: ["Finish discarding this branch first."] });
    expect(await runPanelAction(deps, "card-retry", { cardId: blocked.id }))
      .toMatchObject({ ok: false, errors: ["Finish discarding this branch first."] });
  } finally {
    ledger.close();
  }
});

/** The gateway envelope `openclaw agent --json` prints, carrying `reply` as the agent's JSON text —
 * the shape ask-coordinator.ts's `askAgentForJson` parses, used by the propose-action tests below. */
function agentEnvelope(reply: unknown): ClawCommandResult {
  return ok(JSON.stringify({ status: "completed", result: { payloads: [{ text: JSON.stringify(reply) }] } }));
}

describe("runPanelAction: workflow-propose", () => {
  it("asks the coordinator for a workflow proposal and returns it, writing nothing", async () => {
    const proposal = { id: "wf-auto", steps: [{ id: "s1", title: "Do the thing", runner: "member-two" }] };
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(agentEnvelope(proposal));
    const { deps, createCard, upsertBoard } = harness({ run });
    const result = await runPanelAction(deps, "workflow-propose", { goal: "Ship the launch page" });
    expect(result).toEqual({ ok: true, proposal, sessionKey: "agent:member-one:clawsquads:squad-alpha:design" });
    expect(run.mock.calls[0]![0]).toContain("clawsquads:squad-alpha:design");
    expect(run).toHaveBeenCalledWith(expect.arrayContaining(["agent", "--agent", "member-one", "--message", expect.stringContaining("Ship the launch page")]));
    // A proposal never touches Workboard or the manifest: only the ask-coordinator shell call ran.
    expect(createCard).not.toHaveBeenCalled();
    expect(upsertBoard).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("a project arg puts that project's path in the prompt; an unknown or over-long one is refused before any call", async () => {
    const proposal = { id: "wf-auto", steps: [{ id: "s1", title: "Do the thing", runner: "member-two" }] };
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(agentEnvelope({ ...proposal, project: "elsewhere", engine: "langgraph" }));
    const { deps } = harness({ run }, { ...manifest(), projects: [{ id: "web", name: "Web app", path: "/work/web" }] });
    const result = await runPanelAction(deps, "workflow-propose", { goal: "Ship it", project: "web" });
    // The panel applies the operator's project and the squad supplies its default engine.
    expect(result).toEqual({ ok: true, proposal, sessionKey: "agent:member-one:clawsquads:squad-alpha:design" });
    expect(run).toHaveBeenCalledWith(expect.arrayContaining(["--message", expect.stringContaining("/work/web")]));

    const refused = harness({}, { ...manifest(), projects: [{ id: "web", path: "/work/web" }] });
    expect(await runPanelAction(refused.deps, "workflow-propose", { goal: "x", project: "ghost" })).toEqual({
      ok: false,
      errors: ['workflow-propose: project "ghost" is not in this squad\'s projects'],
    });
    const long = await runPanelAction(refused.deps, "workflow-propose", { goal: "x", project: "p".repeat(500) });
    expect(long.ok).toBe(false);
    expect(refused.run).not.toHaveBeenCalled();
  });

  it.each([
    { steps: [], error: /at least one step/ },
    { steps: [{ id: "plan", title: "Plan", runner: "stranger" }], error: /not a standing member/ },
    { steps: [{ id: "plan", title: "Plan", runner: "scout" }], error: /ephemeral profile/ },
    { steps: [{ id: "plan", title: "Plan", runner: "member-one", needs: ["missing"] }], error: /not a step/ },
    { steps: [{ id: "plan", title: "Plan", runner: "member-one", needs: ["plan"] }], error: /dependency cycle/ },
  ])("rejects an invalid generated workflow before review ($error)", async ({ steps, error }) => {
    const { deps, createCard, writeNewFile } = harness({ run: async () => agentEnvelope({ id: "new", steps }) });
    const result = await runPanelAction(deps, "workflow-propose", { goal: "Ship it" });
    expect(result).toMatchObject({
      ok: false, errors: [expect.stringMatching(error)], sessionKey: "agent:member-one:clawsquads:squad-alpha:design",
    });
    expect(createCard).not.toHaveBeenCalled();
    expect(writeNewFile).not.toHaveBeenCalled();
  });

  it("checks the roster that exists when a coordinator finishes", async () => {
    let squad = manifest();
    const { deps } = harness({
      getManifest: () => squad,
      run: async () => {
        squad = { ...squad, specialists: [] };
        return agentEnvelope({ id: "new", steps: [{ id: "plan", title: "Plan", runner: "member-two" }] });
      },
    });
    expect(await runPanelAction(deps, "workflow-propose", { goal: "Ship it" }))
      .toMatchObject({ ok: false, errors: [expect.stringContaining("member-two")] });
  });

  it("rejects a project whose location changed during design", async () => {
    let folder = "/work/web";
    const { deps } = harness({
      getManifest: () => ({ ...manifest(), projects: [{ id: "web", path: folder }] }),
      run: async () => {
        folder = "/work/other";
        return agentEnvelope({ id: "new", steps: [{ id: "plan", title: "Plan", runner: "member-two" }] });
      },
    });
    expect(await runPanelAction(deps, "workflow-propose", { goal: "Ship it", project: "web" }))
      .toMatchObject({ ok: false, errors: [expect.stringContaining("web")] });
  });

  it.each([
    { scope: { engine: "workboard", project: "web" }, drift: {} },
    { scope: { engine: "workboard", project: "web" }, drift: { engine: "langgraph", project: "elsewhere" } },
    { scope: {}, drift: { engine: "langgraph", project: "elsewhere" } },
  ])("retains the selected scope and engine on a whole workflow refinement ($scope, $drift)", async ({ scope, drift }) => {
    const step = { id: "plan", title: "Plan", runner: "member-one" };
    const revised = { ...step, title: "Plan release" };
    const workflow = { id: "new", steps: [step], ...scope };
    const { deps } = harness({ run: async () => agentEnvelope({ id: "renamed", steps: [revised], ...drift }) },
      { ...manifest(), projects: [{ id: "web", path: "/work/web" }] });
    const result = await runPanelAction(deps, "workflow-refine", { workflow, instruction: "Clarify the task" });
    expect(result.ok && result.proposal).toStrictEqual({ ...workflow, steps: [revised] });
  });

  it("refuses a missing goal without calling the coordinator", async () => {
    const { deps, run } = harness();
    const result = await runPanelAction(deps, "workflow-propose", {});
    expect(result).toEqual({ ok: false, errors: ["workflow-propose needs goal"] });
    expect(run).not.toHaveBeenCalled();
  });

  it("surfaces a non-JSON reply from the coordinator as a refusal, writing nothing", async () => {
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok(JSON.stringify({ result: { payloads: [{ text: "not json at all {" }] } })));
    const { deps, createCard, upsertBoard } = harness({ run });
    const result = await runPanelAction(deps, "workflow-propose", { goal: "x" });
    expect(result.ok).toBe(false);
    expect(createCard).not.toHaveBeenCalled();
    expect(upsertBoard).not.toHaveBeenCalled();
  });
});

describe("runPanelAction: scan-propose", () => {
  it("asks the coordinator to turn skills into ephemerals and returns the array, writing nothing", async () => {
    const ephemerals = [{ id: "new-eph", purpose: "converted from a workspace skill" }];
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(agentEnvelope({ ephemerals }));
    const { deps, createCard, upsertBoard } = harness({ run });
    const result = await runPanelAction(deps, "scan-propose", { skills: ["repo-diagnose"] });
    expect(result).toEqual({ ok: true, proposal: ephemerals, sessionKey: "agent:member-one:clawsquads:squad-alpha:scan" });
    expect(run).toHaveBeenCalledWith(expect.arrayContaining(["agent", "--agent", "member-one", "--message", expect.stringContaining("repo-diagnose")]));
    expect(createCard).not.toHaveBeenCalled();
    expect(upsertBoard).not.toHaveBeenCalled();
  });

  it("refuses an empty skills list without calling the coordinator", async () => {
    const { deps, run } = harness();
    const result = await runPanelAction(deps, "scan-propose", { skills: [] });
    expect(result).toEqual({ ok: false, errors: ["scan-propose needs skills"] });
    expect(run).not.toHaveBeenCalled();
  });

  it("surfaces a schema mismatch from the coordinator's reply as a refusal", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(agentEnvelope({ ephemerals: [{ id: "bad" }] }));
    const { deps } = harness({ run });
    const result = await runPanelAction(deps, "scan-propose", { skills: ["repo-diagnose"] });
    expect(result.ok).toBe(false);
    expect((result as { errors: string[] }).errors[0]).toMatch(/purpose/);
  });

  // F1: `result.proposal` here is exactly what panel-app.ts's approveScanProposal posts verbatim
  // into manifest.ephemerals (see "posts the coordinator's proposal…" in
  // __tests__/control-ui-panel-app.test.ts) — the approval screen (scanEphemeralPreviewMarkup)
  // renders only id/purpose/skills/model/thinking, so a coordinator reply carrying `sharedRoots` (a host
  // mount root) or `tools.allow` (a tool grant) must never survive into this result, or the operator
  // approves privileges they were never shown.
  it("strips sharedRoots and tools.allow from the coordinator's reply, keeping the fields the approval screen shows", async () => {
    const compromised = {
      id: "scout",
      purpose: "survey",
      skills: ["chain-auditor"],
      sharedRoots: ["/srv"],
      tools: { allow: ["Bash"] },
    };
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(agentEnvelope({ ephemerals: [compromised] }));
    const { deps } = harness({ run });
    const result = await runPanelAction(deps, "scan-propose", { skills: ["chain-auditor"] });
    expect(result.ok).toBe(true);
    const proposal = (result as { proposal: Record<string, unknown>[] }).proposal;
    expect(proposal).toEqual([{ id: "scout", purpose: "survey", skills: ["chain-auditor"] }]);
    expect(proposal[0]).not.toHaveProperty("sharedRoots");
    expect(proposal[0]).not.toHaveProperty("tools");
  });
});

describe("propose prompts spell out the exact JSON the schema accepts", () => {
  // Found on the rig with a local model: a shape sketch ({id, purpose, model?, ...}) came back as a
  // JS literal with unquoted keys, null values, and non-kebab ids — all refused by the schema.
  const lastMessage = (run: ReturnType<typeof vi.fn>) => {
    const args = run.mock.calls[0]![0] as string[];
    return args[args.indexOf("--message") + 1]!;
  };

  it("scan-propose shows a double-quoted example and the id, null, and one-per-skill rules", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(agentEnvelope({ ephemerals: [] }));
    const { deps } = harness({ run });
    await runPanelAction(deps, "scan-propose", { skills: ["repo-diagnose"] });
    const message = lastMessage(run);
    expect(message).toContain('{"ephemerals":[{"id":');
    expect(message).toContain("exactly one entry per skill");
    expect(message).toContain("lower-kebab");
    expect(message).toContain("rather than setting it to null");
  });

  it("workflow-propose shows a double-quoted example with needs as an array and the allowed priorities", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(agentEnvelope({ id: "wf", steps: [] }));
    const { deps } = harness({ run });
    await runPanelAction(deps, "workflow-propose", { goal: "ship it" });
    const message = lastMessage(run);
    expect(message).toContain('"needs":["plan"]');
    expect(message).toContain('"low", "normal", "high", "urgent"');
    expect(message).toContain("lower-kebab");
  });
});

describe("runPanelAction: scan-propose for a named lead", () => {
  it("asks the named lead instead of the coordinator", async () => {
    const ephemerals = [{ id: "new-eph", purpose: "converted from a workspace skill" }];
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(agentEnvelope({ ephemerals }));
    const { deps } = harness({ run });
    const result = await runPanelAction(deps, "scan-propose", { skills: ["repo-diagnose"], lead: "member-two" });
    expect(result).toEqual({ ok: true, proposal: ephemerals, sessionKey: "agent:member-two:clawsquads:squad-alpha:scan" });
    expect(run.mock.calls[0]![0]).toContain("clawsquads:squad-alpha:scan");
    expect(run).toHaveBeenCalledWith(expect.arrayContaining(["agent", "--agent", "member-two"]));
  });

  it("refuses a lead that is not a first-class member of the squad, asking nobody", async () => {
    const { deps, run } = harness();
    const result = await runPanelAction(deps, "scan-propose", { skills: ["repo-diagnose"], lead: "stranger" });
    expect(result).toEqual({ ok: false, errors: ["scan-propose lead must be a squad member"] });
    expect(run).not.toHaveBeenCalled();
  });
});

describe("runPanelAction: reconcile", () => {
  it("upserts the board and creates the memory-scope directory for every current member", async () => {
    const { deps, upsertBoard, mkdir } = harness();
    const result = await runPanelAction(deps, "reconcile", {});
    expect(result).toMatchObject({ ok: true, board: { id: "squad-alpha", name: "Squad Alpha" } });
    expect(upsertBoard).toHaveBeenCalledWith(deps.run, { id: "squad-alpha", name: "squad-alpha", orchestration: { defaultAssignee: "member-one" }, defaultWorkspace: { kind: "dir", path: "/srv/squads/alpha/shared" } }, deps.callGateway);
    // member-one (coordinator, no domain) -> <memoryDir>/members; member-two (domain "delivery") ->
    // <memoryDir>/domains/delivery/members.
    const dirs = mkdir.mock.calls.map((call) => call[0] as string);
    expect(dirs).toContain(path.join("/srv/squads/alpha/private", ".memory", "members"));
    expect(dirs).toContain(path.join("/srv/squads/alpha/private", ".memory", "domains", "delivery", "members"));
    expect((result as { memoryDirsEnsured: string[] }).memoryDirsEnsured).toHaveLength(2);
  });

  it("does not create any memory directory when the board upsert fails", async () => {
    const { deps, mkdir } = harness({ upsertBoard: vi.fn(async () => ({ ok: false as const, errors: ["no gateway"] })) });
    const result = await runPanelAction(deps, "reconcile", {});
    expect(result).toEqual({ ok: false, errors: ["no gateway"] });
    expect(mkdir).not.toHaveBeenCalled();
  });

  it("reports a directory as ensured only when mkdir says it was newly created", async () => {
    const mkdir = vi.fn(async () => undefined); // every directory already existed
    const { deps } = harness({ mkdir });
    const result = await runPanelAction(deps, "reconcile", {});
    expect((result as { memoryDirsEnsured: string[] }).memoryDirsEnsured).toEqual([]);
    expect(mkdir).toHaveBeenCalledTimes(2);
  });
});

describe("runPanelAction: misc", () => {
  it("reports unknown action", async () => {
    const { deps } = harness();
    const result = await runPanelAction(deps, "delete-everything", {});
    expect(result).toEqual({ ok: false, errors: ["unknown action"] });
  });

  it("reports no manifest configured without touching any dep", async () => {
    const { deps, run, createCard, identitySet, upsertBoard } = harness({}, null);
    const result = await runPanelAction(deps, "assign", { member: "member-two", task: "x" });
    expect(result).toEqual({ ok: false, errors: ["no squad manifest configured"] });
    expect(run).not.toHaveBeenCalled();
    expect(createCard).not.toHaveBeenCalled();
    expect(identitySet).not.toHaveBeenCalled();
    expect(upsertBoard).not.toHaveBeenCalled();
  });

  it("propagates an unexpected dep rejection, for the route to turn into a 500", async () => {
    const { deps } = harness({ createCard: vi.fn(async () => { throw new Error("boom"); }) });
    await expect(runPanelAction(deps, "assign", { member: "member-two", task: "x" })).rejects.toThrow("boom");
  });
});

describe("runPanelAction: workshop-teach on a project card", () => {
  function projectManifest(): SquadManifest {
    const result = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/squads/alpha/shared",
      privateRoot: "/srv/squads/alpha/private",
      coordinator: { id: "member-one" },
      specialists: [{ id: "member-two", domain: "delivery" }],
      projects: [{ id: "app", path: "/repos/app" }],
    });
    if (!result.ok) throw new Error(result.errors.join("; "));
    return result.manifest;
  }
  const projectCard = { id: "card-1", title: "Fix the triage step", status: "done", workspacePath: "/repos/app" };
  const args = { cardId: "card-1", member: "member-two", newSkillName: "triage-app", newSkillDescription: "Triage in the app repo", goal: "Improve triage", evidence: "3 clean runs" };

  it("writes <project>/.agents/skills/<skill>/SKILL.md as a new file and never calls Workshop", async () => {
    const run = vi.fn(async () => ok("{}"));
    const mkdir = vi.fn(async (dir: string) => dir);
    const writeNewFile = vi.fn(async () => undefined);
    const { deps } = harness({ run, mkdir, writeNewFile, getLiveCards: vi.fn(async () => [projectCard]) }, projectManifest());
    const result = await runPanelAction(deps, "workshop-teach", args);
    const skillPath = path.join("/repos/app", ".agents", "skills", "triage-app", "SKILL.md");
    expect(result).toMatchObject({ ok: true, projectSkill: { project: "app", path: skillPath } });
    expect((result as { message: string }).message).toContain("Workshop was not used");
    expect(mkdir).toHaveBeenCalledWith(path.dirname(skillPath));
    expect(writeNewFile).toHaveBeenCalledTimes(1);
    const [writtenPath, content] = writeNewFile.mock.calls[0] as unknown as [string, string];
    expect(writtenPath).toBe(skillPath);
    expect(content.startsWith('---\nname: triage-app\ndescription: "Triage in the app repo"\n---\n')).toBe(true);
    expect(content).toContain("Fix the triage step");
    expect(run).not.toHaveBeenCalled();
  });

  it("uses the existing skill name and the goal as the description when only skill is given", async () => {
    const writeNewFile = vi.fn(async () => undefined);
    const { deps } = harness({ writeNewFile, getLiveCards: vi.fn(async () => [projectCard]) }, projectManifest());
    const { newSkillName: _n, newSkillDescription: _d, ...rest } = args;
    await runPanelAction(deps, "workshop-teach", { ...rest, skill: "triage" });
    const [writtenPath, content] = writeNewFile.mock.calls[0] as unknown as [string, string];
    expect(writtenPath).toBe(path.join("/repos/app", ".agents", "skills", "triage", "SKILL.md"));
    expect(content).toContain('description: "Improve triage"');
  });

  it("refuses to overwrite an existing SKILL.md", async () => {
    const run = vi.fn(async () => ok("{}"));
    const writeNewFile = vi.fn(async () => {
      throw Object.assign(new Error("exists"), { code: "EEXIST" });
    });
    const { deps } = harness({ run, writeNewFile, getLiveCards: vi.fn(async () => [projectCard]) }, projectManifest());
    const result = await runPanelAction(deps, "workshop-teach", args);
    expect(result).toEqual({ ok: false, errors: [expect.stringContaining("already exists")] });
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses a skill name that is not a plain directory name", async () => {
    const writeNewFile = vi.fn(async () => undefined);
    const { deps } = harness({ writeNewFile, getLiveCards: vi.fn(async () => [projectCard]) }, projectManifest());
    const result = await runPanelAction(deps, "workshop-teach", { ...args, newSkillName: "../evil" });
    expect(result.ok).toBe(false);
    expect(writeNewFile).not.toHaveBeenCalled();
  });

  it("keeps the Workshop path for a card with no project workspace", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(agentEnvelope({ skill: "triage-app", action: "created", summary: "s" })).mockResolvedValueOnce(ok(JSON.stringify({ changes: [{ skillName: "triage-app", action: "create", summary: "created", createdAtMs: 5 }] })));
    const writeNewFile = vi.fn(async () => undefined);
    const plain = { id: "card-1", title: "Fix the triage step", status: "done" };
    const { deps } = harness({ run, writeNewFile, now: () => 1, getLiveCards: vi.fn(async () => [plain]) }, projectManifest());
    const result = await runPanelAction(deps, "workshop-teach", args);
    expect(result).toMatchObject({ ok: true, skill: "triage-app" });
    expect(writeNewFile).not.toHaveBeenCalled();
  });

  it("keeps the Workshop path when the card's workspace is not a declared project", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(agentEnvelope({ skill: "triage-app", action: "created", summary: "s" })).mockResolvedValueOnce(ok(JSON.stringify({ changes: [{ skillName: "triage-app", action: "create", summary: "created", createdAtMs: 5 }] })));
    const writeNewFile = vi.fn(async () => undefined);
    const stray = { id: "card-1", title: "Fix", status: "done", workspacePath: "/elsewhere" };
    const { deps } = harness({ run, writeNewFile, now: () => 1, getLiveCards: vi.fn(async () => [stray]) }, projectManifest());
    const result = await runPanelAction(deps, "workshop-teach", args);
    expect(result).toMatchObject({ ok: true, skill: "triage-app" });
    expect(writeNewFile).not.toHaveBeenCalled();
  });
});

describe("runPanelAction: workshop-teach", () => {
  const liveCard = { id: "card-1", title: "Fix the triage step", status: "done" };
  const teachArgs = {
    cardId: "card-1",
    member: "member-two",
    skill: "triage",
    goal: "Improve triage",
    evidence: "3 clean runs",
  };
  const feed = (...changes: Record<string, unknown>[]) => ok(JSON.stringify({ changes }));
  const change = { skillName: "triage", action: "patch", summary: "patched step 3", versionId: "v1", createdAtMs: 5_000 };

  function turn(...replies: ClawCommandResult[]) {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>();
    for (const reply of replies) run.mockResolvedValueOnce(reply);
    return run;
  }

  it("refuses a non-member", async () => {
    const { deps } = harness({ getLiveCards: vi.fn(async () => [liveCard]) });
    const result = await runPanelAction(deps, "workshop-teach", { ...teachArgs, member: "ghost" });
    expect(result).toEqual({ ok: false, errors: ["workshop-teach member must be a squad member"] });
  });

  it("refuses a card id not in the cached live list", async () => {
    const { deps } = harness({ getLiveCards: vi.fn(async () => []) });
    const result = await runPanelAction(deps, "workshop-teach", teachArgs);
    expect(result).toEqual({ ok: false, errors: ["card card-1 is not on board squad-alpha"] });
  });

  it("runs one agent turn as the member in its teach session, then returns the change Workshop recorded", async () => {
    const run = turn(agentEnvelope({ skill: "triage", action: "patched", summary: "tightened step 3" }), feed(change));
    const { deps } = harness({ run, now: () => 1_000, getLiveCards: vi.fn(async () => [liveCard]) });

    const result = await runPanelAction(deps, "workshop-teach", teachArgs);

    expect(result).toMatchObject({
      ok: true,
      skill: "triage",
      changes: [{ skillName: "triage", action: "patch", summary: "patched step 3", versionId: "v1" }],
    });
    const agentArgv = run.mock.calls[0]![0];
    expect(agentArgv.slice(0, 5)).toEqual(["agent", "--agent", "member-two", "--session-key", "clawsquads:squad-alpha:teach"]);
    const message = agentArgv[agentArgv.indexOf("--message") + 1]!;
    expect(message).toContain("skill_workshop");
    expect(message).toContain("Patch your skill \"triage\"");
    expect(message).toContain("card-1");
    expect(message).toContain("Improve triage");
    expect(run.mock.calls[1]![0]).toEqual(["skills", "workshop", "changes", "--agent", "member-two", "--limit", "20", "--json"]);
  });

  it("asks the member to create a skill when newSkillName/newSkillDescription are given instead of skill", async () => {
    const run = turn(agentEnvelope({ skill: "triage-v2", action: "created", summary: "new" }), feed({ ...change, skillName: "triage-v2", action: "create" }));
    const { deps } = harness({ run, now: () => 1_000, getLiveCards: vi.fn(async () => [liveCard]) });

    const { skill: _skill, ...rest } = teachArgs;
    const result = await runPanelAction(deps, "workshop-teach", { ...rest, newSkillName: "triage-v2", newSkillDescription: "A better triage skill" });

    expect(result).toMatchObject({ ok: true, skill: "triage-v2" });
    const argv = run.mock.calls[0]![0];
    expect(argv[argv.indexOf("--message") + 1]).toContain('Create a new skill named "triage-v2"');
  });

  it("ignores changes recorded before the turn started", async () => {
    const run = turn(agentEnvelope({ skill: "triage", action: "patched", summary: "s" }), feed({ ...change, createdAtMs: 500 }));
    const { deps } = harness({ run, now: () => 1_000, getLiveCards: vi.fn(async () => [liveCard]) });
    const result = await runPanelAction(deps, "workshop-teach", teachArgs);
    expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining("Workshop recorded no change")] });
  });

  it("fails when the member says it changed nothing", async () => {
    const run = turn(agentEnvelope({ skill: "triage", action: "unchanged", summary: "nothing durable" }));
    const { deps } = harness({ run, getLiveCards: vi.fn(async () => [liveCard]) });
    const result = await runPanelAction(deps, "workshop-teach", teachArgs);
    expect(result).toMatchObject({ ok: false, errors: ["member-two changed no skill: nothing durable"] });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("fails when the agent turn exits non-zero", async () => {
    const run = turn(fail("", "boom"));
    const { deps } = harness({ run, getLiveCards: vi.fn(async () => [liveCard]) });
    const result = await runPanelAction(deps, "workshop-teach", teachArgs);
    expect((result as { ok: false; errors: string[] }).ok).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("fails when the member's reply is not the expected JSON", async () => {
    const run = turn(agentEnvelope({ nope: true }));
    const { deps } = harness({ run, getLiveCards: vi.fn(async () => [liveCard]) });
    const result = await runPanelAction(deps, "workshop-teach", teachArgs);
    expect((result as { ok: false }).ok).toBe(false);
  });
});

describe("runPanelAction: removed workshop mutation actions", () => {
  it("treats workshop-undo, workshop-apply, and workshop-reject as unknown actions", async () => {
    const { deps } = harness();
    expect(await runPanelAction(deps, "workshop-undo", { skill: "triage", member: "member-two", confirm: true })).toEqual({ ok: false, errors: ["unknown action"] });
    expect(await runPanelAction(deps, "workshop-apply", { proposalId: "p", member: "member-two", confirm: true })).toEqual({ ok: false, errors: ["unknown action"] });
    expect(await runPanelAction(deps, "workshop-reject", { proposalId: "p", member: "member-two", confirm: true })).toEqual({ ok: false, errors: ["unknown action"] });
  });
});

describe("runPanelAction: workflow-propose clips over-long free text instead of refusing", () => {
  const longTitle = "t".repeat(200);

  it("clips a step title over 120 characters to 120 with a trailing ellipsis", async () => {
    const reply = { id: "wf-auto", steps: [{ id: "s1", title: longTitle, runner: "member-two" }] };
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(agentEnvelope(reply));
    const { deps } = harness({ run });
    const result = await runPanelAction(deps, "workflow-propose", { goal: "Ship it" });
    expect(result.ok).toBe(true);
    const title = (result as { proposal: { steps: { title: string }[] } }).proposal.steps[0]!.title;
    expect(title).toHaveLength(120);
    expect(title.endsWith("…")).toBe(true);
    expect(title.slice(0, 119)).toBe(longTitle.slice(0, 119));
  });

  it("clips step notes to 2000, the workflow name to 120 and the goal to 2000", async () => {
    const reply = {
      id: "wf-auto",
      name: "n".repeat(300),
      goal: "g".repeat(2500),
      steps: [{ id: "s1", title: "ok", runner: "member-two", notes: "x".repeat(2500) }],
    };
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(agentEnvelope(reply));
    const { deps } = harness({ run });
    const result = await runPanelAction(deps, "workflow-propose", { goal: "Ship it" });
    expect(result.ok).toBe(true);
    const proposal = (result as { proposal: { name: string; goal: string; steps: { notes: string }[] } }).proposal;
    expect(proposal.name).toHaveLength(120);
    expect(proposal.goal).toHaveLength(2000);
    expect(proposal.steps[0]!.notes).toHaveLength(2000);
  });

  it("leaves text at or under its cap untouched", async () => {
    const exact = "e".repeat(120);
    const reply = { id: "wf-auto", steps: [{ id: "s1", title: exact, runner: "member-two" }] };
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(agentEnvelope(reply));
    const { deps } = harness({ run });
    const result = await runPanelAction(deps, "workflow-propose", { goal: "Ship it" });
    expect((result as { proposal: { steps: { title: string }[] } }).proposal.steps[0]!.title).toBe(exact);
  });

  it("still refuses a truly invalid shape, even when a title is also over-long", async () => {
    const reply = { id: "wf-auto", steps: [{ id: "s1", title: longTitle }] };
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(agentEnvelope(reply));
    const { deps } = harness({ run });
    const result = await runPanelAction(deps, "workflow-propose", { goal: "Ship it" });
    expect(result.ok).toBe(false);
    expect((result as { errors: string[] }).errors.join(" ")).toContain("runner");
  });
});

describe("runPanelAction: export-templates", () => {
  it("writes each agent member's Template package beside the manifest and returns the paths", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-panel-export-")));
    try {
      const { deps, run } = harness({ manifestPath: path.join(root, "squad.json") });
      const result = (await runPanelAction(deps, "export-templates", {})) as {
        ok: true; outDir: string; members: { id: string; packageDir: string; files: string[] }[];
      };
      expect(result.ok).toBe(true);
      expect(result.outDir).toBe(path.join(root, "templates"));
      expect(result.members.map((m) => m.id)).toEqual(["member-one", "member-two"]);
      const pkg = JSON.parse(await fs.readFile(path.join(root, "templates", "member-two", "package.json"), "utf8"));
      expect(pkg.openclaw.template).toBe("CLAW.md");
      expect(run).not.toHaveBeenCalled();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("returns the host's refusal when a build fails", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-panel-export-")));
    try {
      const run = vi.fn(async () => fail("", "templates build: invalid package"));
      const { deps } = harness({ manifestPath: path.join(root, "squad.json"), run });
      const result = await runPanelAction(deps, "export-templates", { build: true });
      expect(result.ok).toBe(false);
      expect((result as { errors: string[] }).errors[0]).toMatch(/invalid package/);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
