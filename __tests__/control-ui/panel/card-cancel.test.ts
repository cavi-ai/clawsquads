import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runPanelAction } from "../../../src/control-ui/panel/panel-actions.js";
import { openLedger } from "../../../src/ledger/store.js";
import { workflowLinkOfCard } from "../../../src/workflow/workflow-card-link.js";
import { createInternalBoardPort } from "../../../src/workboard/adapters/index.js";
import { drainInternalBoardRuns } from "../../../src/workboard/internal-board-store.js";
import { cliGitPort } from "../../../src/host/git-port.js";
import { makeRepo, removeAll } from "../../host/git-repo.js";
import { harness, manifest, ok } from "../../helpers/panel-actions-harness.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "card-cancel-"));
  vi.stubEnv("OPENCLAW_STATE_DIR", root);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it("checks the entire held workflow before cancelling it, discards open branches, and lets the next run start", async () => {
  const team = manifest();
  team.workflows = [{ id: "release", steps: [
    { id: "gate", title: "Gate", runner: "member-one", approval: { prompt: "Proceed?" } },
    { id: "ship", title: "Ship", runner: "member-one", needs: ["gate"] },
  ] }];
  const workboard = createInternalBoardPort({ stateDir: root });
  const ledger = openLedger(join(root, "ledger.sqlite"));
  const repos: string[] = [];
  const repo = makeRepo(repos);
  const git = cliGitPort();
  const added = await git.addCard({ repo, folder: repo, branch: "squad/member-one/release", base: "main" });
  if (!added.ok) throw new Error(added.errors.join("; "));
  const { deps } = harness({ workboard, ledger, git }, team);
  const start = () => runPanelAction(deps, "workflow-start", { workflowId: "release" });
  try {
    expect(await start()).toMatchObject({ ok: true, run: 1 });
    const listed = await workboard.listCards(team.id);
    if (!listed.ok) throw new Error(listed.errors.join("; "));
    const gate = listed.value.find((card) => workflowLinkOfCard(card)?.stepId === "gate")!;
    const ship = listed.value.find((card) => workflowLinkOfCard(card)?.stepId === "ship")!;
    const branch = {
      cardId: String(ship.id), squad: team.id, project: "release", member: "member-one", title: "Ship",
      repo, branch: "squad/member-one/release", base: "main", worktree: added.value.worktree, state: "open" as const,
      comments: [], files: [], createdAt: 1, updatedAt: 1,
    };
    ledger.saveCardBranch(branch);
    const cancel = () => runPanelAction(deps, "card-cancel", { cardId: gate.id });
    expect(await cancel()).toMatchObject({ ok: true, cardId: gate.id, archivedDependents: ["ship"] });
    expect(ledger.listCardBranches({ squad: team.id, cardId: String(ship.id) })[0]?.state).toBe("discarded");
    expect(await workboard.listCards(team.id, { includeArchived: false })).toEqual({ ok: true, value: [] });
    expect(await start()).toMatchObject({ ok: true, run: 2 });
  } finally {
    ledger.close();
    removeAll(repos);
  }
});

it("refuses cancellation when the branch ledger cannot open", async () => {
  const team = manifest();
  const workboard = createInternalBoardPort({ stateDir: root });
  const ledger = openLedger(root, { logger: { error() {} } });
  const { deps } = harness({ workboard, ledger }, team);
  const card = await workboard.createCard({ boardId: team.id, agentId: "member-one", title: "Queued", priority: "normal" });
  if (!card.ok) throw new Error(card.errors.join("; "));
  const { cardId } = card.value;
  expect(await runPanelAction(deps, "card-cancel", { cardId })).toMatchObject({ ok: false, errors: [expect.stringContaining("tracks branches is unavailable")] });
  expect(await workboard.listCards(team.id)).toMatchObject({ ok: true, value: [{ id: cardId }] });
  ledger.close();
});

it("requires explicit archival for a running card while its command continues", async () => {
  const team = manifest();
  const running = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const workboard = createInternalBoardPort({ stateDir: root, run: async () => {
    running.resolve();
    await finish.promise;
    return ok(JSON.stringify({ result: { payloads: [{ text: "Complete" }] } }));
  } });
  const ledger = openLedger(join(root, "ledger.sqlite"));
  const { deps } = harness({ workboard, ledger }, team);
  try {
    const card = await workboard.createCard({ boardId: team.id, agentId: "member-one", title: "Running", priority: "normal" });
    if (!card.ok) throw new Error(card.errors.join("; "));
    const { cardId } = card.value;
    expect(await workboard.startCard(cardId)).toMatchObject({ ok: true });
    await running.promise;
    expect(await runPanelAction(deps, "card-cancel", { cardId })).toMatchObject({ ok: false, errors: [expect.stringContaining("still running")] });
    expect(await workboard.showCard(cardId)).toMatchObject({ ok: true, value: { status: "running" } });
    expect(await runPanelAction(deps, "card-cancel", { cardId, archiveRunning: true })).toMatchObject({ ok: true, archivedRunning: true });
    expect(await workboard.listCards(team.id, { includeArchived: false })).toEqual({ ok: true, value: [] });
  } finally {
    finish.resolve();
    await drainInternalBoardRuns(team.id);
    ledger.close();
  }
});
