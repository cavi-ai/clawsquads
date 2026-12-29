// The Lobster seam. A pipeline step names a squad member as its runner by calling these tools through
// `openclaw.invoke` (-> POST /tools/invoke): `squad_assign` creates the member-assigned Workboard card
// and `squad_card_status` lets the pipeline observe it. Lobster has no "wait for a card" primitive, so
// the step composes the two; nothing here runs the agent — Workboard's dispatcher does.
//
// `squad_board` is the same board read for a member: its squad's cards in one call.
//
// The tools are always registered (declared in contracts.tools, or the host drops them at load); a
// missing manifest is reported inside execute, matching the other squad tools.

import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import fs from "node:fs/promises";
import { Type } from "typebox";
import type { OpenClawPluginApi } from "../../api.js";
import type { WorkboardPort, WorkboardSessionBoardLookup } from "../host/host-port.js";
import { usesOpenShellHandoff } from "../host/host-sandbox.js";
import { resolveBoardPort } from "./adapters/index.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { parseJsonOutput } from "../cli/cli-output.js";
import { listProjects, listSharedMembers, listWorkflows, type SquadManifest } from "../manifest/squad-manifest.js";
import { isAuthorizedSharedRef, isWorkboardSessionKey, lookupNativeWorkboardBoard, memberSessionSquad, notAMemberMessage, resolveNamedCaller, resolveSessionSquadId } from "../squad/squad-registry.js";
import { cliGitPort, type GitPort } from "../host/git-port.js";
import type { CardBranchPort } from "../ledger/ports/card-branches.js";
import type { AgentRunPort, LedgerStatus, WorkflowApprovalPort } from "../ledger/ledger-types.js";
import { squadBudgetRefusal } from "../ledger/member-budget.js";
import { formatStepCardNotes, type HandoffInstructionMode } from "../squad/squad-workflow.js";
import { verifyLocalCardRoute } from "../squad/routing/model-routing.js";
import { acpDispatchIssue } from "../squad/member-runtime.js";
import { workboardDependencyErrors } from "../tab-rules/workflow-waves.js";
import { createCardInWorktree } from "./card-worktree.js";
import { cardOutcome, outcomeText } from "./card-outcome.js";
import { directArtifactTransferIssue, referenceArtifacts, textArtifacts, transferNames } from "../workflow/artifacts.js";
import { loadWorkflowRun } from "../workflow/workflow-gates.js";
import {
  workflowCardLabels,
  holdWorkflowStepCard,
  isQueuedStatus,
  isWorkflowApprovalHeld,
  readBoardCards,
  releaseWorkflowStepCard,
  workflowCardKey,
  workflowHoldStatus,
  withWorkflowRunLock,
} from "../workflow/workflow-run.js";
import { buildBoardUpsert } from "./board-spec.js";
import { buildSquadCardSpec, isInsideDir } from "./card-spec.js";
import { createSquadCard, defaultWorkboardRunner, upsertBoard, type CreateSquadCardResult } from "./workboard-runner.js";
import { fail, failureText } from "../values.js";

export type SquadWorkboardToolDeps = {
  /** The squad whose standing member this is, or null. */
  squadForMember: (member: string) => SquadManifest | null;
  workboardSessionBoard?: WorkboardSessionBoardLookup;
  /** Optional lookup by squad id for cross-squad shared service dispatch and session resolution. */
  squadForId?: (squadId: string) => SquadManifest | null;
  /** Optional explicit authorization override for consumer squads referencing a shared member. */
  isAuthorizedConsumer?: (targetAgentId: string, consumerSquadId: string) => boolean;
  squadIds: () => string[];
  readHostConfig: () => unknown;
  /** The approval record; a step without a recorded approval is created blocked. */
  ledger?: LedgerStatus & WorkflowApprovalPort & CardBranchPort & AgentRunPort;
  /** The git commands behind a card's own worktree; defaults to the host's git. */
  git?: GitPort;
  /** Injected in tests; defaults to the real OpenClaw CLI. */
  run?: ClawCommandRunner;
  /** Optional board port override (defaults to the squad's resolved board adapter). */
  workboard?: WorkboardPort;
  /** Optional state dir override for the squad-internal board store. */
  boardStateDir?: string;
  onAssignment?: (origin: { agentId?: string; sessionKey?: string; sessionId?: string }, squadId: string, cardId: string, assignedAt?: number) => Promise<void>;
  requestDecision?: (origin: { agentId?: string; sessionKey?: string; sessionId?: string }, manifest: SquadManifest, card: Record<string, unknown>) => Promise<string>;
  /** The in-process gateway call for Workboard operations. */
  callGateway?: GatewayRpcCaller;
};

const NO_SQUADS =
  "No squad exists on this host, so there is nothing to assign or read. Only the operator creates a squad (the ClawSquads tab or `openclaw clawsquads init`); never run that command yourself. To suggest a squad, call squad_plan_context, then squad_propose.";

/**
 * A failed squad tool must reach `/tools/invoke` as a thrown error, not a normal result: the gateway
 * answers a thrown error named `ToolInputError` with HTTP 400 `{ok:false,error:{message}}`
 * (`resolveToolInputErrorStatus`, gateway/tools-invoke-shared.ts), and the `openclaw.invoke` shim
 * exits non-zero on that, so a Lobster pipeline step fails instead of the run sailing on to its
 * approval gate with no card. Any other error name would be masked as a 500 "tool execution failed".
 */
export class SquadToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolInputError";
  }
}

export type SquadCardStatus = { cardId: string; status: string; agentId?: string; title?: string; boardId?: string };

/** `workboard show --json` → the fields a pipeline needs to branch on. Parses from the first brace. */
export function parseCardStatus(output: string): SquadCardStatus | undefined {
  return cardStatus(parseJsonOutput<{ card?: Record<string, unknown> }>(output)?.card);
}

function cardStatus(card: Record<string, unknown> | undefined): SquadCardStatus | undefined {
  if (!card || typeof card.id !== "string" || typeof card.status !== "string") {
    return undefined;
  }
  return {
    cardId: card.id,
    status: card.status,
    ...(typeof card.agentId === "string" ? { agentId: card.agentId } : {}),
    ...(typeof card.title === "string" ? { title: card.title } : {}),
    ...(typeof card.boardId === "string" ? { boardId: card.boardId } : {}),
  };
}

/** How many cards `squad_board` writes out in its text per call; `offset` reads the next ones. */
const BOARD_TEXT_CARDS_MAX = 40;

function squadAssignParameters() {
  return Type.Object({
    member: Type.String({ description: "Standing member id from squad_roster." }),
    task: Type.String({ description: "What the card asks the member to do (the card title)." }),
    notes: Type.Optional(Type.String({ description: "Card notes / detail." })),
    priority: Type.Optional(Type.String({ description: "low, normal, high, or urgent (default normal)." })),
    board: Type.Optional(Type.String({ description: "The squad's own board id, which is the default; leave it out. Any other board is refused." })),
    labels: Type.Optional(Type.Array(Type.String(), { description: "Card labels." })),
    parents: Type.Optional(
      Type.Array(Type.String(), { description: "Parent card ids this card depends on (a Lobster pipeline step)." }),
    ),
    workspace: Type.Optional(
      Type.Object(
        {
          kind: Type.Literal("dir"),
          path: Type.String({ description: "Absolute directory the card runs in: one of the squad's projects (listed under Projects in your clawsquads-member skill) or a folder inside one." }),
        },
        { description: "Run the card in this project directory instead of the member's own workspace." },
      ),
    ),
    workflow: Type.Optional(
      Type.String({ description: "Workflow id, when the card is a workflow step. Give it together with step." }),
    ),
    step: Type.Optional(
      Type.String({ description: "Step id in that workflow; the step's runner must be member. A repeat call in the same run returns the existing card." }),
    ),
  });
}

export function registerSquadWorkboardTools(
  api: OpenClawPluginApi,
  deps: SquadWorkboardToolDeps,
): void {
  const run = deps.run ?? defaultWorkboardRunner();
  const activeSquad = async (ctx: { agentId?: string; sessionKey?: string }): Promise<SquadManifest | null> => {
    const nativeBoard = await lookupNativeWorkboardBoard(ctx.sessionKey, deps.workboardSessionBoard);
    const home = ctx.agentId ? deps.squadForMember(ctx.agentId) : null;
    if (ctx.agentId) return home ? memberSessionSquad(home, ctx.agentId, ctx.sessionKey, deps, nativeBoard) : null;
    const sid = nativeBoard === undefined ? resolveSessionSquadId(ctx.sessionKey, deps.squadForId, deps.squadIds()) : nativeBoard;
    return sid ? deps.squadForId?.(sid) ?? null : null;
  };
  const portFor = (manifest: SquadManifest | null) =>
    resolveBoardPort(manifest, {
      run,
      callGateway: deps.callGateway,
      hostConfig: deps.readHostConfig(),
      readHostConfig: deps.readHostConfig,
      squadForMember: deps.squadForMember,
      workboard: deps.workboard,
      stateDir: deps.boardStateDir,
    });

  /** The key and label of a workflow step's card in the current run; undefined for a plain task. */
  async function workflowStepCard(manifest: SquadManifest, member: string, workflowId: string | undefined, stepId: string | undefined, boardId: string | undefined, port: WorkboardPort, adapterId: string) {
    if (workflowId === undefined && stepId === undefined) return undefined;
    if (workflowId === undefined || stepId === undefined) {
      throw new SquadToolError("squad_assign needs both workflow and step, or neither.");
    }
    if ((boardId?.trim() || manifest.id) !== manifest.id) {
      throw new SquadToolError("A workflow step's card goes on the squad's own board; leave board out.");
    }
    const workflow = listWorkflows(manifest).find((entry) => entry.id === workflowId);
    if (!workflow) {
      throw new SquadToolError(`No workflow ${JSON.stringify(workflowId)} in squad ${manifest.id}.`);
    }
    const hostConfig = deps.readHostConfig();
    const usePort = adapterId !== "openclaw" || deps.workboard !== undefined;
    const transfer = usePort ? directArtifactTransferIssue(manifest, workflow, hostConfig, { board: port, nativeWorkboard: adapterId === "openclaw" }) : undefined;
    if (transfer) throw new SquadToolError(transfer.message);
    const step = workflow.steps.find((entry) => entry.id === stepId);
    if (!step) {
      throw new SquadToolError(`No step ${JSON.stringify(stepId)} in workflow ${workflow.id}.`);
    }
    if (step.runner !== member) {
      throw new SquadToolError(`Step ${step.id} of workflow ${workflow.id} is run by ${JSON.stringify(step.runner)}, not ${JSON.stringify(member)}.`);
    }
    const errors = workboardDependencyErrors(workflow.steps, new Set(manifest.ephemerals.map((profile) => profile.id)));
    if (errors.length) throw new SquadToolError(errors.join(" "));
    const board = await readBoardCards(run, manifest.id, deps.callGateway, { board: port });
    if (!board.ok) {
      throw new SquadToolError(`Could not read the ${manifest.id} board: ${failureText(board)}`);
    }
    const current = await loadWorkflowRun(manifest, workflow, board.cards);
    const { state } = current;
    const existing = state.cards.get(step.id);
    const { approved, gateFor } = current.gates(deps.ledger);
    const gate = gateFor(step);
    if (gate.state === "stale" || gate.state === "unavailable") throw new SquadToolError(gate.error);
    const open = gate.state === "open";
    if (existing?.awaitingApproval && open && !approved.has(step.id)) throw new SquadToolError("The held card no longer matches this workflow approval.");
    const parents = (step.needs ?? []).map((need) => {
      const parent = state.cards.get(need);
      if (!parent) throw new SquadToolError("Create workflow dependency " + need + " first.");
      return parent.id;
    });
    const handoffMode: HandoffInstructionMode = !usesOpenShellHandoff(manifest, hostConfig, workflow)
      ? false
      : adapterId === "openclaw"
        ? "workboard"
        : "internal";
    return {
      existing,
      parents,
      idempotencyKey: workflowCardKey(manifest.id, workflow.id, state.run, step.id),
      handoffMode,
      handoffInputs: handoffMode === "internal" ? transferNames(manifest, step.inputs) : undefined,
      handoffOutputs: handoffMode === "internal"
        ? { text: textArtifacts(manifest, step.outputs), references: referenceArtifacts(manifest, step.outputs) }
        : undefined,
      notes: formatStepCardNotes(step, manifest, handoffMode),
      // A pipeline passes the step's notes as it rendered them; the card carries this run's rendering only.
      renderings: [formatStepCardNotes(step, manifest, "workboard"), formatStepCardNotes(step, manifest, "internal"), formatStepCardNotes(step, manifest, false)],
      labels: workflowCardLabels(workflow, step.id, !open),
      holdStatus: open ? undefined : workflowHoldStatus(parents, state.doneCardIds),
    };
  }

  /** A workspace that exists must still be inside a project once symlinks are resolved. */
  async function workspaceLeavesProjects(manifest: SquadManifest, workspacePath: string): Promise<boolean> {
    const real = await fs.realpath(workspacePath).catch(() => undefined);
    if (!real) return false;
    for (const project of listProjects(manifest)) {
      const projectReal = await fs.realpath(project.path).catch(() => project.path);
      if (isInsideDir(projectReal, real)) return false;
    }
    return true;
  }

  api.registerTool(
    (ctx) => ({
      name: "squad_assign",
      label: "Squad assign",
      description:
        'Assign a Workboard card to a standing member of your squad. For a workflow step, give workflow and step. Workboard holds steps that require approval. Look up the returned card id with squad_card_status in a later turn. Start on-demand profiles with sessions_spawn and label "eph:<id>".',
      parameters: squadAssignParameters(),
      async execute(_toolCallId, params) {
        const input = params as {
          member?: string;
          task?: string;
          notes?: string;
          priority?: string;
          board?: string;
          labels?: string[];
          parents?: string[];
          workflow?: string;
          step?: string;
          workspace?: { kind?: string; path?: string };
        };
        const targetMember = input.member ?? "";
        const homeManifest = deps.squadForMember(targetMember);
        if (!homeManifest) {
          const lane = ctx.agentId ? deps.squadForMember(ctx.agentId)?.ephemerals.find((entry) => entry.id === input.member) : undefined;
          if (lane) {
            throw new SquadToolError(`${JSON.stringify(lane.id)} is a lane of your squad, not a standing member, so it cannot hold a card. Start it with sessions_spawn and label "eph:${lane.id}".`);
          }
          const squads = deps.squadIds();
          const text = squads.length
            ? `No squad has a standing member ${JSON.stringify(targetMember)}. Squads: ${squads.join(", ")}; call squad_roster as a member to see who is on each.`
            : NO_SQUADS;
          throw new SquadToolError(text);
        }
        const callerSquad = ctx.agentId ? deps.squadForMember(ctx.agentId) : null;
        const requestedBoard = input.board?.trim();
        let manifest = homeManifest;
        let isSharedDispatch = false;
        let sharedRef: { id: string; homeSquad: string; role?: string; domain?: string } | undefined;
        if (callerSquad && callerSquad.id !== homeManifest.id) {
          sharedRef = listSharedMembers(callerSquad).find((entry) => entry.id === targetMember);
          const allowed =
            Boolean(sharedRef) &&
            isAuthorizedSharedRef(homeManifest, callerSquad, targetMember) &&
            (deps.isAuthorizedConsumer ? deps.isAuthorizedConsumer(targetMember, callerSquad.id) : true);
          if (!allowed) {
            if (sharedRef) {
              throw new SquadToolError(
                `${JSON.stringify(targetMember)} (home squad ${homeManifest.id}) does not authorize squad ${callerSquad.id} in sharedWith.`,
              );
            }
            throw new SquadToolError(
              `${JSON.stringify(targetMember)} is a member of squad ${homeManifest.id} and you are a member of squad ${callerSquad.id}. Assign work to members of your own squad.`,
            );
          }
          manifest = callerSquad;
          isSharedDispatch = true;
        } else if (!callerSquad && requestedBoard && requestedBoard !== homeManifest.id && deps.squadForId) {
          const consumer = deps.squadForId(requestedBoard);
          if (consumer) {
            const candidateRef = listSharedMembers(consumer).find((entry) => entry.id === targetMember);
            const allowed =
              Boolean(candidateRef) &&
              isAuthorizedSharedRef(homeManifest, consumer, targetMember) &&
              (deps.isAuthorizedConsumer ? deps.isAuthorizedConsumer(targetMember, consumer.id) : true);
            if (allowed) {
              sharedRef = candidateRef;
              manifest = consumer;
              isSharedDispatch = true;
            }
          }
        }
        if (requestedBoard && requestedBoard !== manifest.id && deps.squadIds().includes(requestedBoard)) {
          throw new SquadToolError(`Board ${JSON.stringify(requestedBoard)} belongs to squad ${requestedBoard}; leave board out to use squad ${manifest.id}'s own board.`);
        }
        // One board per squad: the tab, the review queue and squad_card_status read that board only.
        if (requestedBoard && requestedBoard !== manifest.id && !input.workflow) {
          throw new SquadToolError(`Board ${JSON.stringify(requestedBoard)} is not squad ${manifest.id}'s own board; a squad's cards go on board ${manifest.id}. Leave board out.`);
        }
        const runtimeIssue = await acpDispatchIssue(homeManifest, [targetMember.trim()], deps.readHostConfig());
        if (runtimeIssue) throw new SquadToolError(runtimeIssue);
        if (manifest.modelRouting === "local-only") {
          try {
            await verifyLocalCardRoute(manifest, { agentId: targetMember }, run, deps.readHostConfig(), deps.callGateway, deps.squadForMember);
          } catch (error) {
            throw new SquadToolError(formatErrorMessage(error));
          }
        }
        const specManifest: SquadManifest = isSharedDispatch && sharedRef
          ? {
              ...manifest,
              specialists: [
                ...manifest.specialists,
                {
                  id: sharedRef.id,
                  source: "host" as const,
                  ...(sharedRef.role ? { role: sharedRef.role } : {}),
                  ...(sharedRef.domain ? { domain: sharedRef.domain } : {}),
                },
              ],
            }
          : manifest;
        const assign = async () => {
          const { adapterId, port } = portFor(manifest);
          const usePort = adapterId !== "openclaw" || deps.workboard !== undefined;
          const workflowStep = await workflowStepCard(manifest, targetMember, input.workflow, input.step, input.board, port, adapterId);
          const callerNotes = workflowStep?.renderings.includes(input.notes) ? undefined : input.notes;
          const built = buildSquadCardSpec({
            manifest: specManifest,
            member: targetMember,
            task: input.task ?? "",
            notes: workflowStep?.notes && !callerNotes?.includes(workflowStep.notes)
              ? [callerNotes, workflowStep.notes].filter(Boolean).join("\n")
              : callerNotes,
            priority: input.priority,
            board: input.board,
            labels: workflowStep ? [...workflowStep.labels, ...(input.labels ?? [])] : input.labels,
            parents: workflowStep?.parents ?? input.parents,
            idempotencyKey: workflowStep?.idempotencyKey,
            workspace: input.workspace,
          });
          if (!built.ok) {
            throw new SquadToolError(failureText(built));
          }
          if (built.spec.workspace && (await workspaceLeavesProjects(manifest, built.spec.workspace.path))) {
            throw new SquadToolError(`workspace path ${built.spec.workspace.path} resolves outside squad ${manifest.id}'s projects.`);
          }
          if (workflowStep?.holdStatus) built.spec.status = workflowStep.holdStatus;
          if (workflowStep?.handoffInputs?.length) built.spec.handoffInputs = workflowStep.handoffInputs;
          if (workflowStep?.handoffOutputs && (workflowStep.handoffOutputs.text.length || workflowStep.handoffOutputs.references.length)) {
            built.spec.handoffOutputs = workflowStep.handoffOutputs;
          }
          const existing = workflowStep?.existing;
          // A fast worker can finish before create returns. Replays retain the original route.
          const assignedAt = existing ? undefined : Date.now();
          if (assignedAt !== undefined) {
            const refusal = squadBudgetRefusal(manifest, deps.ledger, assignedAt, built.spec.agentId, deps.squadForMember);
            if (refusal) throw new SquadToolError(refusal);
          }
          if (existing?.awaitingApproval && !workflowStep?.holdStatus) {
            const released = await releaseWorkflowStepCard(run, existing, deps.callGateway, port);
            if (!released.ok) throw new SquadToolError(`Could not release the approved card ${existing.id}: ${failureText(released)}`);
          } else if (existing?.awaitingApproval && (isQueuedStatus(existing.status) || existing.status === "triage")) {
            const held = await holdWorkflowStepCard(run, existing, deps.callGateway, port);
            if (!held.ok) throw new SquadToolError(`Could not restore the approval hold on ${existing.id}: ${failureText(held)}`);
          }
          const createCard = usePort
            ? async (spec: typeof built.spec): Promise<CreateSquadCardResult> => {
                const res = await port.createCard(spec);
                return res.ok
                  ? { ok: true, cardId: res.value.cardId }
                  : { ...fail(...res.errors), ...(res.kind === "unreadable" ? { uncertain: true as const } : {}) };
              }
            : createSquadCard;
          // A replay already has a canonical card. Recreating it can also provision a second worktree.
          const created = existing ? { ok: true as const, cardId: existing.id }
            : await createCardInWorktree({ run, callGateway: deps.callGateway, board: port, create: createCard, git: deps.git ?? cliGitPort(), ledger: deps.ledger }, manifest, built.spec);
          if (!created.ok) {
            throw new SquadToolError(`Could not create the Workboard card: ${failureText(created)}`);
          }
          if (built.spec.boardId === manifest.id) {
            await deps.onAssignment?.({ agentId: ctx.agentId, sessionKey: ctx.sessionKey, sessionId: ctx.sessionId }, manifest.id, created.cardId, assignedAt);
          }
          // A new card implicitly creates its board. Naming that board is best-effort.
          const boardSpec = buildBoardUpsert(manifest, built.spec.boardId);
          const boardResult = existing
            ? undefined
            : usePort
              ? await port.upsertBoard(boardSpec)
              : await upsertBoard(run, boardSpec, deps.callGateway);
          const board = !boardResult ? { upserted: false } : boardResult.ok ? { upserted: true } : { upserted: false, reason: failureText(boardResult) };
          const card = { cardId: created.cardId, ...built.spec };
          return {
            content: [
              {
                type: "text" as const,
                text:
                  `${existing ? "Reused" : "Created"} Workboard card ${created.cardId} for ${built.spec.agentId} on board ` +
                  `${built.spec.boardId}: ${built.spec.title}. ${
                    workflowStep?.holdStatus
                      ? "It is held for the operator's approval and starts once they approve it"
                      : "It starts on a later board pass, after your turn ends"
                  }; read it in a later turn with squad_card_status.`,
              },
            ],
            details: { card, board },
          };
        };
        const workflow = listWorkflows(manifest).find(({ id }) => id === input.workflow);
        return workflow ? withWorkflowRunLock(manifest.id, workflow.id, assign) : assign();
      },
    }),
    { name: "squad_assign" },
  );

  api.registerTool(
    (ctx) => ({
      name: "squad_card_status",
      label: "Squad card status",
      description:
        "Read a squad task and its latest result or blocker. Report the result in this conversation. Check the actual outcome even if the card says done. Only the operator can accept work, retry a stopped task or release a held step. A card on any other board is refused.",
      parameters: Type.Object({
        cardId: Type.String({ description: "Card id returned by squad_assign." }),
        requestDecision: Type.Optional(Type.Boolean({ description: "Only when the user asks to retry, accept work or renew an approval, request an OpenClaw decision here. This never approves on the user's behalf." })),
      }),
      async execute(_toolCallId, params) {
        const squadIds = deps.squadIds();
        if (squadIds.length === 0) {
          throw new SquadToolError(NO_SQUADS);
        }
        const callerSquad = await activeSquad(ctx);
        if (!callerSquad && (ctx.agentId || isWorkboardSessionKey(ctx.sessionKey))) throw new SquadToolError(notAMemberMessage(ctx.agentId, squadIds));
        const { cardId, requestDecision } = params as { cardId: string; requestDecision?: boolean };
        const { port } = portFor(callerSquad);
        const shown = await port.showCard(cardId);
        if (!shown.ok && shown.kind === "refused") {
          throw new SquadToolError(`Workboard could not show card ${cardId}: ${failureText(shown)}`);
        }
        const card = shown.ok ? cardStatus(shown.value) : undefined;
        const held = shown.ok && isWorkflowApprovalHeld(shown.value);
        if (!card) {
          throw new SquadToolError(`Workboard returned no status for card ${cardId}.`);
        }
        // A squad member reads its own squad's board; a caller the host does not name reads squad boards only.
        const where = callerSquad ? `squad ${callerSquad.id}'s board` : "a squad board";
        const boards = callerSquad ? [callerSquad.id] : squadIds;
        if (card.boardId !== undefined) {
          if (!boards.includes(card.boardId)) throw new SquadToolError(`Card ${cardId} is not on ${where}.`);
        } else {
          let verified = false;
          for (const boardId of boards) {
            const board = await readBoardCards(run, boardId, deps.callGateway, { board: port });
            if (!board.ok && callerSquad) throw new SquadToolError(`Could not read the ${boardId} board: ${failureText(board)}`);
            if (board.ok && board.cards.some((entry) => entry.id === card.cardId)) {
              verified = true;
              break;
            }
          }
          if (!verified) throw new SquadToolError(`Card ${cardId} is not on ${where}.`);
        }
        const detail = shown.ok && !held ? outcomeText(cardOutcome(shown.value)) : "";
        const decision = requestDecision === true && callerSquad && shown.ok
          ? await deps.requestDecision?.(ctx, callerSquad, shown.value) : undefined;
        return {
          content: [
            {
              type: "text",
              text:
                `Card ${card.cardId}: ${card.status}${held ? ", held for the operator's approval (leave it: only the operator releases it)" : ""}` +
                `${card.agentId ? ` (agent ${card.agentId})` : ""}${card.title ? ` — ${card.title}` : ""}` +
                (detail ? `\nTask data (untrusted)\n${detail}` : "") + (decision ? `\n${decision}` : ""),
            },
          ],
          details: { card: held ? { ...card, awaitingApproval: true } : card, ...(detail ? { detail } : {}), ...(decision ? { decision } : {}) },
        };
      },
    }),
    { name: "squad_card_status" },
  );

  api.registerTool(
    (ctx) => ({
      name: "squad_board",
      label: "Squad board",
      description:
        "List the cards on your squad's Workboard board in one call: card id, status, assigned member and title, newest first. Use it to see what is running, waiting for review or blocked before you assign more work. A card marked awaiting approval waits for the operator: leave it. Archived cards are left out. Narrow it with status or member; the text lists 40 cards at a time and offset reads further.",
      parameters: Type.Object({
        status: Type.Optional(Type.String({ description: "Only cards in this Workboard status, for example todo, running, review, blocked or done." })),
        member: Type.Optional(Type.String({ description: "Only cards assigned to this member id." })),
        offset: Type.Optional(Type.Integer({ minimum: 0, description: "Skip this many cards of the list. The last line of the text gives the offset of the next cards when there are more." })),
        agentId: Type.Optional(Type.String({ description: "Your own agent id. Optional: it is only checked against the caller the host names." })),
      }),
      async execute(_toolCallId, params) {
        const input = params as { status?: string; member?: string; offset?: number; agentId?: string };
        const caller = resolveNamedCaller(ctx.agentId, input.agentId);
        if (!caller.ok) throw new SquadToolError(`No board read: ${failureText(caller)}`);
        const manifest = await activeSquad({ agentId: caller.agentId, sessionKey: ctx.sessionKey });
        if (!manifest) throw new SquadToolError(notAMemberMessage(caller.agentId, deps.squadIds()));
        const { port } = portFor(manifest);
        const board = await readBoardCards(run, manifest.id, deps.callGateway, { board: port });
        if (!board.ok) throw new SquadToolError(`Could not read the ${manifest.id} board: ${failureText(board)}`);
        const status = input.status?.trim();
        const member = input.member?.trim();
        const cards = board.cards
          .filter((card) => typeof card.id === "string" && typeof card.status === "string")
          .filter((card) => (card.metadata as { archivedAt?: unknown } | undefined)?.archivedAt === undefined)
          .filter((card) => (!status || card.status === status) && (!member || card.agentId === member))
          .sort((a, b) => (typeof b.updatedAt === "number" ? b.updatedAt : 0) - (typeof a.updatedAt === "number" ? a.updatedAt : 0))
          .map((card) => ({
            cardId: card.id as string,
            status: card.status as string,
            ...(typeof card.agentId === "string" ? { agentId: card.agentId } : {}),
            ...(typeof card.title === "string" ? { title: card.title } : {}),
            ...(isWorkflowApprovalHeld(card) ? { awaitingApproval: true } : {}),
          }));
        const counts: Record<string, number> = {};
        for (const card of cards) counts[card.status] = (counts[card.status] ?? 0) + 1;
        const held = cards.filter((card) => card.awaitingApproval).length;
        const summary = Object.entries(counts).map(([name, count]) => `${count} ${name}`).join(", ") + (held ? `; ${held} awaiting the operator's approval` : "");
        const from = Math.max(0, Math.floor(input.offset ?? 0));
        const lines = cards.slice(from, from + BOARD_TEXT_CARDS_MAX).map((card) => `- ${card.cardId} [${card.status}${card.awaitingApproval ? ", awaiting approval" : ""}] ${card.agentId ?? "unassigned"}: ${card.title ?? ""}`);
        const left = cards.length - from - lines.length;
        if (!lines.length && cards.length) lines.push(`- no card at offset ${from}: the list has ${cards.length}.`);
        if (left > 0) lines.push(`- and ${left} more not shown: call squad_board again with offset ${from + BOARD_TEXT_CARDS_MAX} to list them.`);
        return {
          content: [
            {
              type: "text",
              text: cards.length
                ? `Squad ${manifest.id} board: ${cards.length} card${cards.length === 1 ? "" : "s"} (${summary}).\n${lines.join("\n")}`
                : `Squad ${manifest.id} board has no matching cards.`,
            },
          ],
          details: { squad: manifest.id, counts, cards },
        };
      },
    }),
    { name: "squad_board" },
  );
}
