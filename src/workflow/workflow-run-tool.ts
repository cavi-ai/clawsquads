// `squad_workflow_run`: lists or starts a squad's saved workflows directly from chat,
// without sending the user to the ClawSquads tab.
import { Type } from "typebox";
import type { OpenClawPluginApi } from "../../api.js";
import type { PanelActionDeps, PanelActionResult } from "../actions/types.js";
import type { WorkboardSessionBoardLookup } from "../host/host-port.js";
import { listWorkflows, type SquadManifest, type SquadWorkflow } from "../manifest/squad-manifest.js";
import { lookupNativeWorkboardBoard, memberSessionSquad, notAMemberMessage, resolveNamedCaller, type SquadRouter } from "../squad/squad-registry.js";
import type { SquadNotifications } from "../notifications.js";
import { latestWorkflowCards, type WorkflowBoardCard } from "./workflow-run.js";
import { requireOperatorChat, SquadToolError } from "../workboard/squad-tool-context.js";
import { failureText } from "../values.js";

export type WorkflowResumeInput = {
  workflowId: string;
  approve: boolean;
  runId?: string;
  stepId?: string;
  token?: string;
  approvalId?: string;
};

export type SquadWorkflowRunToolDeps = {
  router: SquadRouter;
  workboardSessionBoard?: WorkboardSessionBoardLookup;
  captureSession: SquadNotifications["captureSession"];
  onAssignment?: SquadNotifications["onAssignment"];
  listCards?: (manifest: SquadManifest) => Promise<WorkflowBoardCard[] | undefined>;
  startWorkflow: (
    manifest: SquadManifest,
    workflowId: string,
    authorizeAssignment: NonNullable<PanelActionDeps["authorizeAssignment"]>,
  ) => Promise<PanelActionResult>;
  approveWorkflow?: (
    manifest: SquadManifest,
    input: WorkflowResumeInput,
  ) => Promise<PanelActionResult>;
};

function summarizeRunResult(workflowId: string, result: Extract<PanelActionResult, { ok: true }>, fallbackStatus = "ok"): string[] {
  const started = Array.isArray(result.started) ? result.started : [];
  const created = Array.isArray(result.created) ? result.created : [];
  const reused = Array.isArray(result.reused) ? result.reused : [];
  const startFailures = Array.isArray(result.startFailures) ? result.startFailures : [];
  const pendingApprovals = Array.isArray(result.pendingApprovals) ? result.pendingApprovals : [];
  const engine = typeof result.engine === "string" ? result.engine : undefined;
  const hasWorkboardCounts = Array.isArray(result.started) || Array.isArray(result.created) || Array.isArray(result.reused);
  const lines: string[] = [];
  if (hasWorkboardCounts) {
    lines.push(
      `Workflow \`${workflowId}\` run ${String(result.run ?? "?")} is active: ` +
        `${started.length} started${started.length ? ` (${started.join(", ")})` : ""}, ` +
        `${created.length} created, ${reused.length} reused.`,
    );
  } else if (engine === "direct") {
    const completed = Array.isArray(result.completedSteps) ? result.completedSteps : [];
    const runLabel = result.runId ?? result.run ?? "?";
    lines.push(
      `Workflow \`${workflowId}\` (direct) run ${String(runLabel)}: status \`${String(result.status ?? "ok")}\`` +
        `${completed.length ? `, ${completed.length} completed (${completed.join(", ")})` : ""}.`,
    );
  } else if (engine === "lobster") {
    const outputCount = Array.isArray(result.output) ? result.output.length : 0;
    const approval = result.requiresApproval as { prompt?: unknown } | null | undefined;
    lines.push(
      `Workflow \`${workflowId}\` (lobster): status \`${String(result.status ?? "ok")}\`` +
        `${outputCount ? `, ${outputCount} output item(s)` : ""}.`,
    );
    if (approval?.prompt) lines.push(`Approval required: ${String(approval.prompt)}`);
  } else if (engine === "swarm") {
    const runDir = typeof result.runDir === "string" ? result.runDir : undefined;
    lines.push(`Workflow \`${workflowId}\` (swarm) bundle exported for run \`${String(result.runId ?? "?")}\`${runDir ? ` at ${runDir}` : ""}.`);
    if (typeof result.message === "string" && result.message) lines.push(result.message);
  } else if (engine === "langgraph") {
    const threadId = typeof result.threadId === "string" ? result.threadId : undefined;
    lines.push(`Workflow \`${workflowId}\` (langgraph)${threadId ? ` thread \`${threadId}\`` : ""}: status \`${String(result.status ?? "ok")}\`.`);
  } else {
    lines.push(`Workflow \`${workflowId}\`${engine ? ` (${engine})` : ""}: status \`${String(result.status ?? fallbackStatus)}\`.`);
  }
  if (startFailures.length) {
    lines.push(`Start issues: ${startFailures.map((f) => `${String((f as { stepId?: unknown }).stepId)}: ${String((f as { error?: unknown }).error)}`).join("; ")}`);
  }
  if (pendingApprovals.length) {
    lines.push(`Opt-in approval gates waiting: ${pendingApprovals.map((p) => typeof p === "string" ? p : String((p as { stepId?: unknown }).stepId)).join(", ")}`);
  }
  return lines;
}

async function bindResultRoutes(
  deps: SquadWorkflowRunToolDeps,
  ctx: Parameters<SquadNotifications["onAssignment"]>[0],
  manifest: SquadManifest,
  workflowId: string,
  result: Extract<PanelActionResult, { ok: true }>,
  assignedAt: number,
): Promise<void> {
  if (!deps.onAssignment) return;
  const created = Array.isArray(result.created) ? result.created : [];
  const reused = Array.isArray(result.reused) ? result.reused : [];
  const cardIds = new Set<string>();
  for (const entry of created) {
    const id = (entry as { cardId?: unknown } | undefined)?.cardId;
    if (typeof id === "string" && id) cardIds.add(id);
  }
  const reusedSteps: string[] = [];
  for (const entry of reused) {
    if (typeof entry === "string" && entry) reusedSteps.push(entry);
    else {
      const id = (entry as { cardId?: unknown } | undefined)?.cardId;
      if (typeof id === "string" && id) cardIds.add(id);
    }
  }
  if (reusedSteps.length && deps.listCards) {
    const cards = await deps.listCards(manifest).catch(() => undefined);
    const runCards = cards ? latestWorkflowCards(manifest.id, cards, "workboard").get(workflowId)?.cards : undefined;
    for (const stepId of reusedSteps) {
      const cardId = runCards?.get(stepId)?.id;
      if (typeof cardId === "string" && cardId) cardIds.add(cardId);
    }
  }
  for (const cardId of cardIds) await deps.onAssignment(ctx, manifest.id, cardId, assignedAt);
}

function summarizeWorkflow(wf: SquadWorkflow): string {
  const head = `- \`${wf.id}\`${wf.name ? ` — ${wf.name}` : ""}${wf.goal ? `: ${wf.goal}` : ""}`;
  const steps = wf.steps.map((step, i) => {
    const tags = [
      step.needs?.length ? `after ${step.needs.join(", ")}` : undefined,
      step.check ? `verify: ${step.check}` : undefined,
      step.approval ? "approval gate" : undefined,
    ].filter(Boolean);
    return `  ${i + 1}. \`${step.id}\` (${step.runner})${tags.length ? ` [${tags.join("; ")}]` : ""}`;
  });
  return [head, ...steps].join("\n");
}

export function registerSquadWorkflowRunTool(api: OpenClawPluginApi, deps: SquadWorkflowRunToolDeps): void {
  api.registerTool(
    (ctx) => ({
      name: "squad_workflow_run",
      label: "Squad workflow run",
      description:
        "List your squad's saved workflows, start/advance one, or approve/cancel a paused Direct or Lobster checkpoint in chat without requiring the ClawSquads tab. " +
        "Omit `workflowId` to list saved workflows. In a direct operator conversation, pass `workflowId` to start ready steps, or pass `approve` with a checkpoint handle (`runId`, `stepId`, `token`, or `approvalId`) to resume.",
      parameters: Type.Object({
        workflowId: Type.Optional(Type.String({ description: "Id of the saved workflow to start, advance, or resume. Omit to list saved workflows." })),
        agentId: Type.Optional(Type.String({ description: "Your own agent id. Optional: it is only checked against the caller the host names." })),
        approve: Type.Optional(Type.Boolean({ description: "When resuming a paused Direct or Lobster checkpoint, true to approve or false to cancel." })),
        runId: Type.Optional(Type.String({ description: "Paused Direct workflow run id to resume." })),
        stepId: Type.Optional(Type.String({ description: "Paused workflow step id to approve or cancel." })),
        token: Type.Optional(Type.String({ description: "Paused Lobster checkpoint token to resume." })),
        approvalId: Type.Optional(Type.String({ description: "Paused workflow approval id to resume." })),
      }),
      async execute(_toolCallId, params) {
        const input = params as {
          workflowId?: string;
          agentId?: string;
          approve?: boolean;
          runId?: string;
          stepId?: string;
          token?: string;
          approvalId?: string;
        };
        const caller = resolveNamedCaller(ctx.agentId, input.agentId);
        if (!caller.ok) throw new SquadToolError(`Cannot run workflow: ${failureText(caller)}`);
        const home = deps.router.squadFor(caller.agentId);
        const nativeBoard = await lookupNativeWorkboardBoard(ctx.sessionKey, deps.workboardSessionBoard);
        const manifest = home && memberSessionSquad(home, caller.agentId, ctx.sessionKey, deps.router, nativeBoard);
        if (!manifest) throw new SquadToolError(notAMemberMessage(caller.agentId, deps.router.squadIds()));
        const workflows = listWorkflows(manifest);
        const workflowId = input.workflowId?.trim();
        const runId = input.runId?.trim() || undefined;
        const stepId = input.stepId?.trim() || undefined;
        const token = input.token?.trim() || undefined;
        const approvalId = input.approvalId?.trim() || undefined;
        const isResume = typeof input.approve === "boolean" || Boolean(runId || stepId || token || approvalId);
        if (!workflowId) {
          if (isResume) throw new SquadToolError("Resuming a paused workflow requires `workflowId`.");
          const text = workflows.length
            ? `Saved workflows for squad ${manifest.id}:\n${workflows.map(summarizeWorkflow).join("\n")}`
            : `Squad ${manifest.id} has no saved workflows yet.`;
          return {
            content: [{ type: "text", text }],
            details: {
              ok: true,
              squad: manifest.id,
              workflows: workflows.map((wf) => ({
                id: wf.id,
                ...(wf.name ? { name: wf.name } : {}),
                ...(wf.goal ? { goal: wf.goal } : {}),
                steps: wf.steps.map((s) => ({ id: s.id, title: s.title, runner: s.runner, ...(s.needs?.length ? { needs: s.needs } : {}) })),
              })),
            },
          };
        }
        const workflow = workflows.find((entry) => entry.id === workflowId);
        if (!workflow) {
          const known = workflows.map((entry) => entry.id);
          throw new SquadToolError(
            `No workflow ${JSON.stringify(workflowId)} in squad ${manifest.id}` +
              (known.length ? ` (known: ${known.join(", ")})` : " (this squad declares none)") +
              ".",
          );
        }
        requireOperatorChat(ctx);
        const assignedAt = Date.now();
        if (isResume) {
          if (typeof input.approve !== "boolean") {
            throw new SquadToolError("Resuming a paused workflow requires `approve: true` or `approve: false`.");
          }
          if (!runId && !stepId && !token && !approvalId) {
            throw new SquadToolError("Resuming a paused workflow requires at least one of `runId`, `stepId`, `token`, or `approvalId`.");
          }
          if (!deps.approveWorkflow) {
            throw new SquadToolError("Workflow resume is not available in this chat session.");
          }
          const result = await deps.approveWorkflow(manifest, {
            workflowId: workflow.id,
            approve: input.approve,
            ...(runId ? { runId } : {}),
            ...(stepId ? { stepId } : {}),
            ...(token ? { token } : {}),
            ...(approvalId ? { approvalId } : {}),
          });
          if (!result.ok) {
            throw new SquadToolError(`Could not ${input.approve ? "approve" : "cancel"} workflow ${workflow.id}: ${failureText(result)}`);
          }
          await bindResultRoutes(deps, ctx, manifest, workflow.id, result, assignedAt);
          const lines = summarizeRunResult(workflow.id, result, input.approve ? "ok" : "cancelled");
          return {
            content: [{ type: "text", text: lines.join("\n") }],
            details: { ...result, squad: manifest.id },
          };
        }
        const result = await deps.startWorkflow(manifest, workflow.id, async () => {
          const target = await deps.captureSession(ctx);
          requireOperatorChat(ctx);
          return target;
        });
        if (!result.ok) {
          throw new SquadToolError(`Could not start workflow ${workflow.id}: ${failureText(result)}`);
        }
        await bindResultRoutes(deps, ctx, manifest, workflow.id, result, assignedAt);
        const lines = summarizeRunResult(workflow.id, result);
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { ...result, squad: manifest.id },
        };
      },
    }),
    { name: "squad_workflow_run" },
  );
}
