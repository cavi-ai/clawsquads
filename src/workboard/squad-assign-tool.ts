// `squad_assign`: puts a card for a standing member on its squad's board, as a plain task or a workflow step.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import fs from "node:fs/promises";
import path from "node:path";
import { Type } from "typebox";
import type { OpenClawPluginApi, OpenClawPluginToolContext } from "../../api.js";
import type { WorkboardPort } from "../host/host-port.js";
import { deletedHostAgentReason } from "../host/host-sandbox.js";
import { listProjects, listSharedMembers, listWorkflows, type SquadManifest } from "../manifest/squad-manifest.js";
import { isAuthorizedSharedRef, isWorkboardSessionKey } from "../squad/squad-registry.js";
import { cliGitPort } from "../host/git-port.js";
import { squadWorkflowSessionKey } from "../host/session-key.js";
import { squadBudgetRefusal } from "../ledger/member-budget.js";
import { formatStepCardNotes } from "../squad/squad-workflow.js";
import { verifyLocalCardRoute } from "../squad/routing/model-routing.js";
import { acpDispatchIssue } from "../squad/member-runtime.js";
import { workboardDependencyErrors } from "../tab-rules/workflow-waves.js";
import { createCardInWorktree } from "./card-worktree.js";
import { directArtifactTransferIssue } from "../workflow/artifacts.js";
import { workflowDirForAgent } from "../workflow/workflow-dirs.js";
import { readDirectRunCheckpointsForWorkflow } from "../workflow/direct/direct-state.js";
import { loadWorkflowRun } from "../workflow/workflow-gates.js";
import {
  activeWorkflowRunConflict,
  workflowCardDelivery,
  workflowCardHandoff,
  workflowCardLabels,
  holdWorkflowStepCard,
  isQueuedStatus,
  openLobsterRunConflict,
  readBoardCards,
  releaseWorkflowStepCard,
  workflowCardKey,
  workflowHoldStatus,
  withWorkflowRunLock,
} from "../workflow/workflow-run.js";
import { buildBoardUpsert } from "./board-spec.js";
import { buildSquadCardSpec, isInsideDir } from "./card-spec.js";
import { createSquadCard, upsertBoard } from "./workboard-runner.js";
import { fail, failureText } from "../values.js";
import { NO_SQUADS, SquadToolError, type SquadToolContext } from "./squad-tool-context.js";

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
          path: Type.String({ description: "Absolute directory the card runs in: one of the squad's projects (from squad_roster or ## Squad context) or a folder inside one." }),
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

type SquadAssignInput = {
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

/** The key and label of a workflow step's card in the current run; undefined for a plain task. */
async function workflowStepCard(
  tools: SquadToolContext,
  ctx: OpenClawPluginToolContext,
  manifest: SquadManifest,
  member: string,
  workflowId: string | undefined,
  stepId: string | undefined,
  boardId: string | undefined,
  port: WorkboardPort,
  adapterId: string,
) {
  const { deps, run } = tools;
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
  const registry = { byMember: (id: string) => { const m = deps.squadForMember(id); return m ? { id: m.id, path: "", manifest: m, external: false } : undefined; } };
  const transfer = usePort ? directArtifactTransferIssue(manifest, workflow, hostConfig, { board: port, nativeWorkboard: adapterId === "openclaw", registry }) : undefined;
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
  const isWorkflowSession = ctx.sessionKey === squadWorkflowSessionKey(manifest.coordinator.id, manifest.id, workflow.id);
  if (!isWorkflowSession) {
    const lobsterConflict = await openLobsterRunConflict(undefined, manifest.id, workflow.id);
    if (lobsterConflict) throw new SquadToolError(lobsterConflict);
  }
  const board = await readBoardCards(run, manifest.id, deps.callGateway, { board: port, includeArchived: true });
  if (!board.ok) {
    throw new SquadToolError(`Could not read the ${manifest.id} board: ${failureText(board)}`);
  }
  const conflict = activeWorkflowRunConflict(
    manifest, workflow, board.cards,
    await readDirectRunCheckpointsForWorkflow(manifest, workflow),
    { allowWorkboard: true },
  );
  if (conflict) throw new SquadToolError(conflict);
  const current = await loadWorkflowRun(manifest, workflow, board.cards);
  const { state } = current;
  const isWorkflowStarter = ctx.agentId === manifest.coordinator.id || isWorkflowSession;
  if (!state.cards.size && !isWorkflowStarter) {
    throw new SquadToolError(
      `Only squad ${manifest.id}'s coordinator (${manifest.coordinator.id}) or a workflow session can start a new run of ${workflow.id}; use squad_workflow_run as ${manifest.coordinator.id}.`,
    );
  }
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
  const handoffMode = workflowCardHandoff(manifest, workflow, hostConfig, adapterId);
  return {
    existing,
    parents,
    idempotencyKey: workflowCardKey(manifest.id, workflow.id, state.run, step.id),
    ...workflowCardDelivery(manifest, step, handoffMode, workflowDirForAgent(manifest, workflow, hostConfig, step.runner)),
    // A pipeline passes the step's notes as it rendered them; the card carries this run's rendering only.
    renderings: [formatStepCardNotes(step, manifest, true), formatStepCardNotes(step, manifest, false)],
    labels: workflowCardLabels(workflow, step.id, !open),
    holdStatus: open ? undefined : workflowHoldStatus(parents, state.doneCardIds),
  };
}

/** A workspace (or its nearest existing ancestor) must still be inside a project once symlinks are resolved. */
async function workspaceLeavesProjects(manifest: SquadManifest, workspacePath: string): Promise<boolean> {
  let cursor = path.resolve(workspacePath);
  const tail: string[] = [];
  let resolvedTarget: string | undefined;
  while (true) {
    const real = await fs.realpath(cursor).catch(() => undefined);
    if (real) {
      resolvedTarget = tail.length ? path.join(real, ...tail) : real;
      break;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    tail.unshift(path.basename(cursor));
    cursor = parent;
  }
  if (!resolvedTarget) return true;
  for (const project of listProjects(manifest)) {
    const projectReal = await fs.realpath(project.path).catch(() => project.path);
    if (isInsideDir(projectReal, resolvedTarget)) return false;
  }
  return true;
}

/** Which squad's board takes the card: the member's own squad, or the consumer squad of a shared member. */
async function assignTarget(tools: SquadToolContext, ctx: OpenClawPluginToolContext, input: SquadAssignInput) {
  const { deps, run } = tools;
  const targetMember = input.member?.trim() ?? "";
  const callerSquad = await tools.activeSquad(ctx);
  if (!callerSquad && isWorkboardSessionKey(ctx.sessionKey)) {
    throw new SquadToolError("This session cannot assign work on this board.");
  }
  const homeManifest = deps.squadForMember(targetMember);
  if (!homeManifest) {
    const lane = callerSquad?.ephemerals.find((entry) => entry.id === targetMember);
    if (lane) {
      throw new SquadToolError(`${JSON.stringify(lane.id)} is a lane of your squad, not a standing member, so it cannot hold a card. Start it with sessions_spawn and label "eph:${lane.id}".`);
    }
    const squads = deps.squadIds();
    const text = squads.length
      ? `No squad has a standing member ${JSON.stringify(targetMember)}. Squads: ${squads.join(", ")}; call squad_roster as a member to see who is on each.`
      : NO_SQUADS;
    throw new SquadToolError(text);
  }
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
  return { targetMember, manifest, specManifest };
}

/** Creates the card, or reuses a replayed workflow step's card, and names its board. */
async function assignCard(
  tools: SquadToolContext,
  ctx: OpenClawPluginToolContext,
  input: SquadAssignInput,
  { targetMember, manifest, specManifest }: Awaited<ReturnType<typeof assignTarget>>,
) {
  const { deps, run, portFor } = tools;
  const { adapterId, port } = portFor(manifest);
  const usePort = adapterId !== "openclaw" || deps.workboard !== undefined;
  const workflowStep = await workflowStepCard(tools, ctx, manifest, targetMember, input.workflow, input.step, input.board, port, adapterId);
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
  if (workflowStep?.handoffInputs) built.spec.handoffInputs = workflowStep.handoffInputs;
  if (workflowStep?.handoffOutputs) built.spec.handoffOutputs = workflowStep.handoffOutputs;
  const existing = workflowStep?.existing;
  // A fast worker can finish before create returns. Replays retain the original route.
  const assignedAt = existing ? undefined : Date.now();
  if (assignedAt !== undefined) {
    const missingAgent = deletedHostAgentReason(deps.readHostConfig(), built.spec.agentId);
    if (missingAgent) throw new SquadToolError(missingAgent);
    const refusal = squadBudgetRefusal(manifest, deps.ledger, assignedAt, built.spec.agentId, deps.squadForMember);
    if (refusal) throw new SquadToolError(refusal);
  }
  if (existing?.awaitingApproval && !workflowStep?.holdStatus) {
    const missingAgent = deletedHostAgentReason(deps.readHostConfig(), built.spec.agentId);
    if (missingAgent) throw new SquadToolError(missingAgent);
    const released = await releaseWorkflowStepCard(run, existing, deps.callGateway, port);
    if (!released.ok) throw new SquadToolError(`Could not release the approved card ${existing.id}: ${failureText(released)}`);
  } else if (existing?.awaitingApproval && (isQueuedStatus(existing.status) || existing.status === "triage")) {
    const held = await holdWorkflowStepCard(run, existing, deps.callGateway, port);
    if (!held.ok) throw new SquadToolError(`Could not restore the approval hold on ${existing.id}: ${failureText(held)}`);
  }
  const createCard: typeof createSquadCard = usePort
    ? async (spec) => {
        const res = await port.createCard(spec);
        return res.ok
          ? { ok: true, cardId: res.value.cardId }
          : { ...fail(...res.errors), ...(res.kind === "unreadable" ? { uncertain: true as const } : {}) };
      }
    : (spec, cmdRun, gw) => createSquadCard(spec, cmdRun, gw, port);
  // A replay already has a canonical card. Recreating it can also provision a second worktree.
  const created = existing ? { ok: true as const, cardId: existing.id }
    : await createCardInWorktree({ run, callGateway: deps.callGateway, board: port, create: createCard, git: deps.git ?? cliGitPort(), ledger: deps.ledger }, manifest, built.spec);
  if (!created.ok) {
    throw new SquadToolError(`Could not create the Workboard card: ${failureText(created)}`);
  }
  if (built.spec.boardId === manifest.id) {
    await deps.onAssignment?.(ctx, manifest.id, created.cardId, assignedAt, built.spec.parents);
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
}

export async function assignSquadTask(tools: SquadToolContext, ctx: OpenClawPluginToolContext, input: SquadAssignInput) {
  const target = await assignTarget(tools, ctx, input);
  const assign = () => assignCard(tools, ctx, input, target);
  const workflow = listWorkflows(target.manifest).find(({ id }) => id === input.workflow);
  return workflow ? withWorkflowRunLock(target.manifest.id, workflow.id, assign) : assign();
}

export function registerSquadAssignTool(api: OpenClawPluginApi, tools: SquadToolContext): void {
  api.registerTool(
    (ctx) => ({
      name: "squad_assign",
      label: "Squad assign",
      description:
        'Assign a Workboard card to a standing member of your squad. For a workflow step, give workflow and step. Workboard holds steps that require approval. Look up the returned card id with squad_card_status in a later turn. Start on-demand profiles with sessions_spawn and label "eph:<id>".',
      parameters: squadAssignParameters(),
      execute: (_toolCallId, params) => assignSquadTask(tools, ctx, params as SquadAssignInput),
    }),
    { name: "squad_assign" },
  );
}
