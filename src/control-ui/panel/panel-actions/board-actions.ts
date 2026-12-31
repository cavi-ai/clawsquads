import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { createGatewayRpcCaller } from "../../../runners/gateway-rpc.js";
import { cliGitPort } from "../../../host/git-port.js";
import { squadBudgetRefusal } from "../../../ledger/member-budget.js";
import type { AgentRunPort, LedgerStatus } from "../../../ledger/ledger-types.js";
import type { CardBranchPort } from "../../../ledger/ports/card-branches.js";
import { cardAssigneeGoneReason, deletedHostAgentReason, usesOpenShellHandoff } from "../../../host/host-sandbox.js";
import { listFirstClassMembers, listWorkflows, type SquadManifest } from "../../../manifest/squad-manifest.js";
import { verifyBoardDispatch, verifyLocalCardRoute, verifyModelRoutes, verifySharedRunnerRoute } from "../../../squad/routing/model-routing.js";
import { acpDispatchIssue } from "../../../squad/member-runtime.js";
import { isDirectWorkflowCard, workflowLinkOfCard } from "../../../workflow/workflow-card-link.js";
import { loadWorkflowRun } from "../../../workflow/workflow-gates.js";
import { hasWorkflowApprovalLabel, heldApproval, isWorkflowApprovalHeld, recordedWorkflowRevision, staleWorkflowCard, workflowRevision } from "../../../workflow/workflow-run.js";
import { runWorkflowApprove } from "../../../workflow/workboard-workflow.js";
import { resolveBoardPort } from "../../../workboard/adapters/index.js";
import { blockOrphanedQueuedCards, dispatchBoardWithStaleGuard } from "../../../workboard/advance-hook.js";
import { reassignBoardCard } from "../../../workboard/card-reassign.js";
import { unrestrictedWorkboardAgents } from "../../../workboard/adapters/openclaw-board-adapter.js";
import { cardConfinementIssue, dispatchDiagnostic } from "../../../workboard/dispatch-confinement.js";
import { buildBoardUpsert } from "../../../workboard/board-spec.js";
import { branchDiffRevision } from "../../../workboard/branch-diff.js";
import { cardBranchActions, cardBranchArchiveRefusal, commentLine, discardCardBranch, mergeCardBranch, returnCardWithNotes, reviewWaitingBranches } from "../../../workboard/branch-review.js";
import { handoffFor, verifyOutputs } from "../../../workboard/handoff.js";
import { buildSquadCardSpec } from "../../../workboard/card-spec.js";
import { createSquadCard, startSquadCardViaGateway, WORKBOARD_REVIEW_NOTE_LIMIT } from "../../../workboard/workboard-runner.js";
import { str, strArray } from "../../../actions/helpers.js";
import type { PanelActionDeps, PanelActionResult } from "../../../actions/types.js";
import { asRecord, fail, failureText } from "../../../values.js";

export type CardReassignDeps = Pick<
  PanelActionDeps,
  "run" | "callGateway" | "readHostConfig" | "registry" | "workboard" | "boardAdapters" | "boardStateDir" | "now" | "startCard"
> & {
  ledger?: AgentRunPort & LedgerStatus & CardBranchPort;
  squadForMember?: (id: string) => SquadManifest | null | undefined;
};

function boardOps(deps: CardReassignDeps, manifest: SquadManifest) {
  const hostConfig = deps.readHostConfig?.();
  const squadForMember = (id: string) => deps.squadForMember?.(id) ?? deps.registry?.byMember(id)?.manifest;
  const { adapterId, port } = resolveBoardPort(manifest, {
    run: deps.run,
    callGateway: deps.callGateway,
    hostConfig,
    readHostConfig: deps.readHostConfig,
    squadForMember,
    ledger: deps.ledger,
    workboard: deps.workboard,
    boardRegistry: deps.boardAdapters,
    stateDir: deps.boardStateDir,
    now: deps.now,
  });
  const usePort = adapterId !== "openclaw" || deps.workboard !== undefined;
  const startCard = usePort
    ? async (cardId: string) => {
        const started = await port.startCard(cardId);
        return started.ok ? { ok: true as const } : fail(...started.errors);
      }
    : (cardId: string, agentId?: string) => deps.startCard
        ? deps.startCard(cardId, deps.run, deps.callGateway)
        : startSquadCardViaGateway(cardId, deps.run, deps.callGateway, port, agentId);
  return { adapterId, hostConfig, port, usePort, startCard, squadForMember };
}

function cardWorkspaceReconciliation(
  adapterId: string,
  manifest: SquadManifest,
  hostConfig: unknown,
  card: BoardCard,
): { agentId: string; expectedUpdatedAt: number; workspace: Record<string, unknown> } | undefined {
  if (adapterId !== "openclaw") return;
  const access = card.metadata?.automation?.workspaceAccess;
  if (access?.unrestricted !== false || access.writable !== true) return;
  const { agentId, updatedAt } = card;
  if (typeof agentId !== "string" || !unrestrictedWorkboardAgents(manifest, hostConfig).has(agentId)) return;
  if (typeof updatedAt !== "number" || !Number.isSafeInteger(updatedAt)) return;
  const current = card.metadata?.automation?.workspace;
  const workspace = asRecord(current);
  if (current != null && !workspace) return;
  return { agentId, expectedUpdatedAt: updatedAt, workspace: workspace ?? { kind: "scratch" } };
}

function unrestrictedStartAssignee(card: BoardCard, reconciled: boolean): string | undefined {
  if (!reconciled && card.metadata?.automation?.workspaceAccess?.unrestricted === false) return;
  return typeof card.agentId === "string" ? card.agentId : undefined;
}

export async function runAssign(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const built = buildSquadCardSpec({
    manifest,
    member: str(args.member) ?? "",
    task: str(args.task) ?? "",
    notes: str(args.notes),
    priority: str(args.priority),
    labels: strArray(args.labels),
    idempotencyKey: deps.clipIngest?.idempotencyKey,
  });
  if (!built.ok) {
    return { ok: false, errors: built.errors };
  }
  const { port, usePort, startCard, squadForMember } = boardOps(deps, manifest);
  if (manifest.modelRouting === "local-only") {
    try {
      await verifyModelRoutes(manifest, deps.run, deps.readHostConfig?.(), true, deps.callGateway);
    } catch (error) {
      return { ok: false, errors: [formatErrorMessage(error)] };
    }
  }
  if (deps.clipIngest?.reconcile) {
    // A lost create response can hide a committed card, including one already archived.
    const listed = await port.listCards(built.spec.boardId, { includeArchived: true });
    if (!listed.ok) return { ok: false, errors: listed.errors };
    const prior = listed.value.find((card: BoardCard) => card.metadata?.automation?.idempotencyKey === built.spec.idempotencyKey);
    if (prior) {
      return typeof prior.id === "string" && prior.id.trim()
        ? { ok: true, cardId: prior.id }
        : { ok: false, errors: ["Workboard returned a clip card without an id."] };
    }
  }
  const missingAgent = deletedHostAgentReason(deps.readHostConfig?.(), built.spec.agentId);
  if (missingAgent) return fail(missingAgent);
  const refusal = squadBudgetRefusal(manifest, deps.ledger, (deps.now ?? Date.now)(), built.spec.agentId, squadForMember);
  if (refusal) return fail(refusal);
  const issue = await acpDispatchIssue(manifest, [built.spec.agentId], deps.readHostConfig?.());
  if (issue) return { ok: false, errors: [issue] };
  const origin = await deps.authorizeAssignment?.();
  if (deps.authorizeAssignment && !origin) return fail("OpenClaw could not verify this conversation. Reopen it and try again.");
  const notices = origin && deps.ledger?.notificationState();
  if (origin && !notices) return fail("Session notifications are unavailable. No task was created.");
  const assignedAt = (deps.now ?? Date.now)();
  const created = usePort
    ? await port.createCard(built.spec)
    : deps.createCard === createSquadCard
      ? await createSquadCard(built.spec, deps.run, deps.callGateway, port)
      : await deps.createCard(built.spec, deps.run, deps.callGateway);
  if (!created.ok) {
    return { ok: false, errors: created.errors };
  }
  const cardId = usePort ? (created as { ok: true; value: { cardId: string } }).value.cardId : (created as { ok: true; cardId: string }).cardId;
  if (origin && notices) {
    // A fast worker can finish inside startCard. Bind the host-approved generation first.
    try {
      if (!notices.rememberAssignment(manifest.id, cardId, origin, manifest.modelRouting === "local-only" || !!origin.localOnly, assignedAt)) {
        return { ok: true, cardId, started: false, startError: "This task already belongs to a conversation." };
      }
    } catch {
      return { ok: true, cardId, started: false, startError: "Could not save the conversation for this task." };
    }
  }
  // Best-effort, same as the CLI: Workboard already created the board implicitly, so a failure here
  // never fails the assign — the board just keeps its bare id as a name.
  const boardSpec = buildBoardUpsert(manifest, built.spec.boardId);
  const boardResult = usePort
    ? await port.upsertBoard(boardSpec)
    : await deps.upsertBoard(deps.run, boardSpec, deps.callGateway);
  const board = boardResult.ok
    ? { upserted: true as const }
    : { upserted: false as const, reason: failureText(boardResult) };
  const started = await startCard(cardId, built.spec.agentId);
  return started.ok
    ? { ok: true, cardId, board, started: true }
    : { ok: true, cardId, board, started: false, startError: failureText(started) };
}

type BoardCard = {
  id?: unknown;
  status?: unknown;
  labels?: unknown;
  updatedAt?: unknown;
  agentId?: unknown;
  metadata?: {
    archivedAt?: unknown;
    comments?: unknown[];
    artifacts?: unknown;
    automation?: {
      idempotencyKey?: unknown;
      workspace?: unknown;
      workspaceAccess?: { unrestricted?: unknown; writable?: unknown };
    };
  };
};

/** The named card from this squad's board list, or the refusal to return. */
async function boardCard(deps: CardReassignDeps, manifest: SquadManifest, action: string, args: Record<string, unknown>): Promise<{ cardId: string; card: BoardCard; cards: BoardCard[] } | { errors: string[] }> {
  const cardId = str(args.cardId)?.trim();
  if (!cardId) {
    return { errors: [`${action} needs cardId`] };
  }
  const { port, usePort, squadForMember } = boardOps(deps, manifest);
  const cancelling = action === "card-cancel";
  const discarding = action === "review-discard";
  const retryingCancel = cancelling && Number.isSafeInteger(args.expectedUpdatedAt);
  const listed = await port.listCards(manifest.id, discarding || retryingCancel ? { includeArchived: true } : undefined);
  if (!listed.ok) {
    return { errors: listed.errors };
  }
  const cards = listed.value as BoardCard[];
  const card = cards.find((c) => c.id === cardId &&
    (c.metadata?.archivedAt === undefined || discarding || (retryingCancel && hasWorkflowApprovalLabel(c))));
  if (!card) return { errors: ["card is not on this squad's board"] };
  const retryingArchivedGate = retryingCancel && card.metadata?.archivedAt !== undefined;
  if (args.expectedUpdatedAt !== undefined && args.expectedUpdatedAt !== card.updatedAt && !retryingArchivedGate) {
    return { errors: ["The task changed after the request. Check its latest status before deciding."] };
  }
  const link = workflowLinkOfCard(card);
  const dispatching = ["card-start", "card-retry", "card-return"].includes(action);
  if (dispatching && isDirectWorkflowCard(card, link)) return { errors: ["Manage this card through its Direct workflow run."] };
  if (link && link.squadId === manifest.id && dispatching) {
    const workflow = listWorkflows(manifest).find((entry) => entry.id === link.workflowId);
    const step = workflow?.steps.find((entry) => entry.id === link.stepId);
    const stale = staleWorkflowCard(workflow, step, card);
    if (stale) return { errors: [stale] };
  }
  if (!discarding && !cancelling && hasWorkflowApprovalLabel(card)) {
    return { errors: [isWorkflowApprovalHeld(card)
      ? "Approve this step in the workflow before starting it."
      : "This card advanced while awaiting approval. Review the run before continuing."] };
  }
  if (dispatching) {
    const branch = deps.ledger?.listCardBranches({ squad: manifest.id, cardId })[0];
    if (branch?.state === "discarding") return { errors: ["Finish discarding this branch first."] };
    const config = deps.readHostConfig?.();
    const assignee = typeof card.agentId === "string" ? card.agentId.trim() : "";
    const assigneeGone = assignee ? cardAssigneeGoneReason(manifest, config, assignee, squadForMember) : undefined;
    if (assigneeGone) return { errors: [assigneeGone] };
    if (link?.squadId === manifest.id && typeof card.agentId === "string" &&
        !listFirstClassMembers(manifest).some((member) => member.id === card.agentId)) {
      try {
        await verifySharedRunnerRoute(manifest, card.agentId, squadForMember(card.agentId), { run: deps.run, hostConfig: config, callGateway: deps.callGateway });
      } catch (error) {
        return { errors: [formatErrorMessage(error)] };
      }
    }
    const issue = await acpDispatchIssue(manifest, [card.agentId], config) ?? (usePort ? undefined : cardConfinementIssue(card, config));
    if (issue) return { errors: [issue] };
  }
  if (manifest.modelRouting === "local-only" && action !== "card-approve" && action !== "review-discard" && action !== "card-reassign" && action !== "card-cancel") {
    try {
      await verifyLocalCardRoute(manifest, card, deps.run, deps.readHostConfig?.(), deps.callGateway, squadForMember);
    } catch (error) {
      return { errors: [formatErrorMessage(error)] };
    }
  }
  return { cardId, card, cards };
}

/** `card-start`: starts one card that is on this squad's board. */
export async function runCardStart(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const found = await boardCard(deps, manifest, "card-start", args);
  if ("errors" in found) return { ok: false, errors: found.errors };
  const ops = boardOps(deps, manifest);
  const reconcile = cardWorkspaceReconciliation(ops.adapterId, manifest, ops.hostConfig, found.card);
  if (reconcile) {
    const updated = await ops.port.updateCard({
      id: found.cardId,
      expectedUpdatedAt: reconcile.expectedUpdatedAt,
      patch: { workspace: reconcile.workspace },
    }, reconcile.agentId);
    if (!updated.ok) return { ok: false, errors: updated.errors };
  }
  const started = await ops.startCard(found.cardId, unrestrictedStartAssignee(found.card, !!reconcile));
  return started.ok ? { ok: true, cardId: found.cardId } : { ok: false, errors: started.errors };
}

/** Keeps the operator's review decision on a card in the ledger. */
function recordReview(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  found: { cardId: string; card: BoardCard },
  decision: "accepted" | "sent-back",
  note?: string,
): { reviewError?: string } {
  try {
    deps.ledger?.recordReviewOutcome({
      cardId: found.cardId,
      squad: manifest.id,
      ...(typeof found.card.agentId === "string" ? { member: found.card.agentId } : {}),
      decision,
      ...(note ? { note } : {}),
      at: (deps.now ?? Date.now)(),
    });
    const unavailable = deps.ledger?.unavailable;
    return unavailable ? { reviewError: unavailable } : {};
  } catch (error) {
    return { reviewError: formatErrorMessage(error) };
  }
}

/** `card-approve`: moves a card that waits for review to done. */
export async function runCardApprove(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  return withCardBranchAction(args, () => approveCard(deps, manifest, args));
}

async function approveCard(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const found = await boardCard(deps, manifest, "card-approve", args);
  if ("errors" in found) return { ok: false, errors: found.errors };
  if (found.card.status !== "review") return { ok: false, errors: ["this card is not waiting for review"] };
  const { port } = boardOps(deps, manifest);
  const hostConfig = deps.readHostConfig?.();
  if (port.getAttachment && listWorkflows(manifest).some((workflow) => usesOpenShellHandoff(manifest, hostConfig, workflow))) {
    try {
      const transfer = handoffFor(manifest, found.cards, found.cardId, {}, true, hostConfig);
      if (transfer) await verifyOutputs(deps.callGateway ?? createGatewayRpcCaller({ run: deps.run }), transfer, found.card.metadata?.artifacts, port);
    } catch (error) {
      return { ok: false, errors: [formatErrorMessage(error)] };
    }
  }
  const expectedUpdatedAt = found.card.updatedAt;
  if (typeof expectedUpdatedAt !== "number") return { ok: false, errors: ["Workboard did not report the review card's revision."] };
  // A card with its own branch is accepted by merging that branch first; a merge that fails leaves the card in review.
  const ledger = deps.ledger;
  const branch = ledger?.listCardBranches({ squad: manifest.id, cardId: found.cardId })[0];
  if (branch && deps.approvalVia === "prompt") return { ok: false, errors: ["This review requires a branch merge."] };
  if (branch && ledger) {
    const merged = await mergeCardBranch({ git: deps.git ?? cliGitPort(), ledger, now: deps.now }, branch);
    if (!merged.ok) return { ok: false, errors: merged.errors };
  }
  const moved = await port.moveCard({ id: found.cardId, status: "done", expectedUpdatedAt });
  if (!moved.ok) return { ok: false, errors: moved.errors };
  return { ok: true, cardId: found.cardId, ...recordReview(deps, manifest, found, "accepted") };
}

/** `card-retry`: puts a stopped card back in To do and starts it again. */
export async function runCardRetry(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const found = await boardCard(deps, manifest, "card-retry", args);
  if ("errors" in found) return { ok: false, errors: found.errors };
  if (found.card.status !== "blocked") return { ok: false, errors: ["this card is not stopped"] };
  const expectedUpdatedAt = found.card.updatedAt;
  if (typeof expectedUpdatedAt !== "number" || !Number.isSafeInteger(expectedUpdatedAt)) return { ok: false, errors: ["Workboard did not report the stopped card's revision."] };
  const ops = boardOps(deps, manifest);
  const reconcile = cardWorkspaceReconciliation(ops.adapterId, manifest, ops.hostConfig, found.card);
  const moved = reconcile
    ? await ops.port.updateCard({
        id: found.cardId,
        expectedUpdatedAt,
        patch: { status: "todo", workspace: reconcile.workspace },
      }, reconcile.agentId)
    : await ops.port.moveCard({ id: found.cardId, status: "todo", expectedUpdatedAt });
  if (!moved.ok) return { ok: false, errors: moved.errors };
  const started = await ops.startCard(found.cardId, unrestrictedStartAssignee(found.card, !!reconcile));
  return started.ok ? { ok: true, cardId: found.cardId, started: true } : { ok: true, cardId: found.cardId, started: false, startError: failureText(started) };
}

/** Saves the review note and returns the same revision to To do before attempting to restart it. */
export async function runCardReturn(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  return withCardBranchAction(args, () => returnCard(deps, manifest, args));
}

async function withCardBranchAction(args: Record<string, unknown>, execute: () => Promise<PanelActionResult>): Promise<PanelActionResult> {
  const id = str(args.cardId)?.trim();
  if (!id) return execute();
  if (cardBranchActions.isLocked(id)) return { ok: false, errors: ["This card has a review action in progress."] };
  return cardBranchActions.runExclusive(id, execute);
}

async function currentWorkflowGate(manifest: SquadManifest, card: BoardCard, cards: BoardCard[]) {
  if (!isWorkflowApprovalHeld(card)) return undefined;
  const link = workflowLinkOfCard(card);
  if (!link || link.squadId !== manifest.id || isDirectWorkflowCard(card, link)) return undefined;
  const workflow = listWorkflows(manifest).find((entry) => entry.id === link.workflowId);
  const step = workflow?.steps.find((entry) => entry.id === link.stepId);
  const revision = recordedWorkflowRevision([card]);
  if (!workflow || !step?.approval || !revision || workflowRevision(workflow) !== revision) return undefined;
  const { state } = await loadWorkflowRun(manifest, workflow, cards);
  if (state.run !== link.run) return undefined;
  const current = state.cards.get(step.id);
  if (!current || current.id !== card.id) return undefined;
  if (!current.archived && !heldApproval(workflow, state, step, revision)) return undefined;
  return { workflowId: link.workflowId, stepId: link.stepId, run: link.run, revision };
}

const RETURN_COMMENTS_MAX = 50;
type LineComment = { file: string; line?: number; body: string };

/** The operator's comments on lines of a card's diff, or why they cannot be sent. */
function lineComments(value: unknown): { list: LineComment[] } | { error: string } {
  if (value === undefined) return { list: [] };
  if (!Array.isArray(value) || value.length > RETURN_COMMENTS_MAX) return { error: `comments is a list of at most ${RETURN_COMMENTS_MAX} comments` };
  const list: LineComment[] = [];
  for (const entry of value) {
    const { file, line, body } = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const text = typeof body === "string" ? body.trim() : "";
    if (typeof file !== "string" || !file || !text) return { error: "each comment names a file and says what should change" };
    if (line !== undefined && (typeof line !== "number" || !Number.isSafeInteger(line) || line < 1)) return { error: `the line of a comment on ${file} is not a line number` };
    const comment = { file, ...(line !== undefined ? { line } : {}), body: text };
    if (`Review: ${commentLine(comment)}`.length > WORKBOARD_REVIEW_NOTE_LIMIT) return { error: `Keep each comment to ${WORKBOARD_REVIEW_NOTE_LIMIT} characters with its file and line.` };
    list.push(comment);
  }
  return { list };
}

async function returnCard(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const found = await boardCard(deps, manifest, "card-return", args);
  if ("errors" in found) return { ok: false, errors: found.errors };
  if (found.card.status !== "review") return { ok: false, errors: ["this card is not waiting for review"] };
  const note = str(args.note)?.trim();
  const comments = lineComments(args.comments);
  if ("error" in comments) return { ok: false, errors: [comments.error] };
  if (!note && !comments.list.length) return { ok: false, errors: ["Say what should change before sending it back."] };
  if (note && note.length > WORKBOARD_REVIEW_NOTE_LIMIT) return { ok: false, errors: [`Keep the review note to ${WORKBOARD_REVIEW_NOTE_LIMIT} characters.`] };
  const expectedUpdatedAt = found.card.updatedAt;
  if (typeof expectedUpdatedAt !== "number") return { ok: false, errors: ["Workboard did not report the review card's revision."] };
  const branch = deps.ledger?.listCardBranches({ squad: manifest.id, cardId: found.cardId })[0];
  if (branch?.state === "merged") return { ok: false, errors: ["The branch has already merged. Approve the card to finish closing it."] };
  if (branch?.state === "discarded" || branch?.state === "discarding") return { ok: false, errors: ["Finish discarding this branch first."] };
  if (comments.list.length) {
    if (!branch) return { ok: false, errors: ["This card has no branch of its own, so a comment cannot name a file. Send a note instead."] };
    const git = deps.git ?? cliGitPort();
    const current = await branchDiffRevision(git, branch);
    if (!current.ok) return { ok: false, errors: current.errors };
    if (args.diffRevision !== current.value.revision) return { ok: false, errors: ["The diff changed. Open it again before sending comments."] };
    const changed = await git.card(branch).changedFiles({ base: current.value.base, head: current.value.branch });
    if (!changed.ok) return { ok: false, errors: changed.errors };
    const stray = comments.list.find((comment) => !changed.value.includes(comment.file));
    if (stray) return { ok: false, errors: [`${stray.file} is not a file this branch changed.`] };
  }
  const ops = boardOps(deps, manifest);
  const at = (deps.now ?? Date.now)();
  const notes = [...(note ? [note] : []), ...comments.list.map((comment) => `Review: ${commentLine(comment)}`)];
  const reconcile = cardWorkspaceReconciliation(ops.adapterId, manifest, ops.hostConfig, found.card);
  const moved = await returnCardWithNotes(ops.port, { id: found.cardId, updatedAt: expectedUpdatedAt, metadata: found.card.metadata }, notes, at, reconcile);
  if (!moved.ok) return { ok: false, errors: moved.errors };
  // The card's branch waits for a new commit before it is reviewed again.
  if (branch) deps.ledger?.saveCardBranch({ ...branch, state: "changes", error: undefined, ...(comments.list.length ? { comments: comments.list } : {}), updatedAt: at });
  const review = recordReview(deps, manifest, found, "sent-back", note || commentLine(comments.list[0]!));
  const started = await ops.startCard(found.cardId, unrestrictedStartAssignee(found.card, !!reconcile));
  return started.ok
    ? { ok: true, cardId: found.cardId, started: true, ...review }
    : { ok: true, cardId: found.cardId, started: false, startError: failureText(started), ...review };
}

/** `review-discard`: archive the exact card revision before deleting its branch. */
export async function runReviewDiscard(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  if (args.confirm !== true) return { ok: false, errors: ["review-discard needs confirm: true: it deletes the card's worktree and its unmerged commits."] };
  return withCardBranchAction(args, async () => {
    const found = await boardCard(deps, manifest, "review-discard", args);
    if ("errors" in found) return { ok: false, errors: found.errors };
    if (found.card.status === "running") return { ok: false, errors: ["The card is still running. Wait for it to stop before discarding its branch."] };
    if (found.card.status === "done") return fail("This card is already done.");
    if (!found.card.metadata?.archivedAt && isWorkflowApprovalHeld(found.card) &&
        (isDirectWorkflowCard(found.card) || await currentWorkflowGate(manifest, found.card, found.cards))) {
      return fail("Manage this approval through its workflow run.");
    }
    const ledger = deps.ledger;
    const branch = ledger?.listCardBranches({ squad: manifest.id, cardId: found.cardId })[0];
    if (!branch || !ledger) return { ok: false, errors: ["This card has no branch of its own to discard."] };
    if (branch.state === "merged") return { ok: false, errors: ["The branch has already merged; there is nothing to discard."] };
    const revision = found.card.updatedAt;
    const expectedUpdatedAt = typeof revision === "number" && Number.isSafeInteger(revision) ? revision : undefined;
    if (!found.card.metadata?.archivedAt && expectedUpdatedAt === undefined) return { ok: false, errors: ["Workboard did not report the card's revision."] };
    if (!found.card.metadata?.archivedAt) {
      const archived = await boardOps(deps, manifest).port.archiveCard({ id: found.cardId, expectedUpdatedAt });
      if (!archived.ok) return { ok: false, errors: [`The card could not be archived: ${failureText(archived)}`] };
    }
    const pending = branch.state === "discarded" || branch.state === "discarding"
      ? branch
      : { ...branch, state: "discarding" as const, updatedAt: (deps.now ?? Date.now)() };
    if (pending !== branch) ledger.saveCardBranch(pending);
    const discarded = await discardCardBranch({ git: deps.git ?? cliGitPort(), ledger, now: deps.now }, pending);
    if (!discarded.ok) return { ok: false, errors: discarded.errors };
    return { ok: true, cardId: found.cardId, archived: true };
  });
}

/** `review-run`: reviews the branch of one card that waits for review, or every such card of the squad. */
export async function runBranchReview(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const ledger = deps.ledger;
  if (!ledger || ledger.unavailable) {
    return { ok: false, errors: [`The ledger that tracks branches is unavailable${ledger?.unavailable ? `: ${ledger.unavailable}` : "."}`] };
  }
  const result = await reviewWaitingBranches(
    {
      run: deps.run,
      git: deps.git ?? cliGitPort(),
      ledger,
      callGateway: deps.callGateway,
      readHostConfig: deps.readHostConfig,
      squadForMember: (id) => deps.registry?.byMember(id)?.manifest,
      startCard: deps.startCard,
      now: deps.now,
    },
    manifest,
    str(args.cardId)?.trim() || undefined,
    true,
  );
  return result.errors.length && !result.reviewed.length
    ? { ok: false, errors: result.errors }
    : { ok: true, reviewed: result.reviewed.map((row) => ({ cardId: row.cardId, state: row.state })), errors: result.errors };
}

/** `card-cancel`: routes held gates to their workflow and archives other eligible cards. */
export async function runCardCancel(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const found = await boardCard(deps, manifest, "card-cancel", args);
  if ("errors" in found) return fail(...found.errors);
  const { card, cardId } = found;
  if (card.status === "done") return fail("This card is already done.");
  const link = workflowLinkOfCard(card);
  if (isDirectWorkflowCard(card, link)) return fail("Manage this card through its workflow run.");
  const gate = await currentWorkflowGate(manifest, card, found.cards);
  if (gate) {
    const result = await runWorkflowApprove(deps, manifest, {
      ...gate, cardId, updatedAt: args.expectedUpdatedAt ?? card.updatedAt,
    }, false);
    return result.ok && !result.decisionSent ? { ...result, cardId, archived: true } : result;
  }
  if (card.metadata?.archivedAt !== undefined) {
    return fail("This approval is out of date. Refresh the workflow to see the current step.");
  }
  const running = card.status === "running";
  if (running && args.archiveRunning !== true) return fail("The card is still running. Archive it to remove it from the board.");
  if (!running && args.archiveRunning === true) return fail("The card has stopped running. Refresh before continuing.");
  const refusal = cardBranchArchiveRefusal(deps.ledger, manifest.id, cardId);
  if (refusal) return fail(refusal);
  const expectedUpdatedAt = card.updatedAt;
  if (typeof expectedUpdatedAt !== "number" || !Number.isSafeInteger(expectedUpdatedAt)) return fail("Workboard did not report the card's revision.");
  const archived = await boardOps(deps, manifest).port.archiveCard({ id: cardId, expectedUpdatedAt });
  return archived.ok ? { ok: true, cardId, archived: true, ...(running ? { archivedRunning: true } : {}) } : fail(...archived.errors);
}

/** `card-reassign`: reroutes a non-running, non-done, non-held, non-direct card to an active standing or authorized shared member. */
export async function runCardReassign(
  deps: CardReassignDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const ops = boardOps(deps, manifest);
  const expectedUpdatedAt = typeof args.expectedUpdatedAt === "number" ? args.expectedUpdatedAt : undefined;
  return reassignBoardCard(
    {
      port: ops.port,
      run: deps.run,
      callGateway: deps.callGateway,
      hostConfig: ops.hostConfig,
      squadForMember: ops.squadForMember,
      ledger: deps.ledger,
      now: deps.now,
    },
    manifest,
    {
      cardId: str(args.cardId) ?? "",
      member: str(args.member) ?? "",
      ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
      ...(str(args.note) !== undefined ? { note: str(args.note) } : {}),
    },
  );
}

export async function runDispatch(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  if (args.confirm !== true) {
    return { ok: false, errors: ["dispatch needs confirm:true"] };
  }
  const { adapterId, port, hostConfig, squadForMember } = boardOps(deps, manifest);
  const quarantined = await blockOrphanedQueuedCards(port, manifest, hostConfig, squadForMember);
  if (quarantined.errors.length) {
    return { ok: false, errors: quarantined.errors };
  }
  try {
    await verifyBoardDispatch(manifest, port, deps.run, hostConfig, deps.callGateway, squadForMember, quarantined.cards);
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
  const dispatched = await dispatchBoardWithStaleGuard({
    adapterId,
    port,
    manifest,
    hostConfig,
    cards: quarantined.cards,
  });
  const diagnostic = dispatchDiagnostic(dispatched);
  if (!dispatched.ok) {
    return { ok: false, errors: diagnostic ? [diagnostic] : dispatched.errors };
  }
  const started = Array.isArray(dispatched.value.started) ? dispatched.value.started.length : 0;
  const failures = Array.isArray(dispatched.value.startFailures) ? dispatched.value.startFailures.length : 0;
  return { ok: true, started, failures, ...(quarantined.blocked.length ? { blocked: quarantined.blocked.length } : {}), ...(diagnostic ? { diagnostic } : {}) };
}
