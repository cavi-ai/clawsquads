// Built-in WorkflowEngineAdapter that executes waves directly via OpenClaw agent sessions
// with zero Workboard dependency (works natively on OpenShell, Docker, Podman, or host).
import type { AgentRunPort, LedgerStatus } from "../../ledger/ledger-types.js";
import { boardPortFor, resolveBoardAdapterId } from "../../workboard/adapters/index.js";
import { resumeDirectWorkflow, runDirectWorkflow, validateDirectWorkflow } from "../direct/direct-runner.js";
import { directRunBinding, directRunStale, loadDirectWorkflowRun } from "../direct/direct-state.js";
import { submitPendingDecision } from "../approval-prompt.js";
import type {
  WorkflowEngineAdapter,
  WorkflowEngineCompatibility,
  WorkflowEngineResumeContext,
  WorkflowEngineRunContext,
  WorkflowEngineRunResult,
} from "../engine-adapter.js";

function directBoardFor(ctx: WorkflowEngineRunContext | WorkflowEngineResumeContext, run: NonNullable<WorkflowEngineRunContext["run"]>, callGateway: WorkflowEngineRunContext["callGateway"], hostConfig: unknown) {
  if (ctx.board ?? ctx.panelDeps?.workboard) return ctx.board ?? ctx.panelDeps?.workboard;
  if (resolveBoardAdapterId(ctx.manifest, hostConfig) === "openclaw") return undefined;
  return boardPortFor(ctx.manifest, {
    run,
    callGateway,
    hostConfig,
    boardRegistry: ctx.panelDeps?.boardAdapters,
    stateDir: ctx.panelDeps?.boardStateDir,
    now: ctx.panelDeps?.now,
  });
}

/** The panel and gateway pass the ledger in panelDeps; the CLI passes it in args. */
function directLedger(ctx: WorkflowEngineRunContext | WorkflowEngineResumeContext): (AgentRunPort & LedgerStatus) | undefined {
  return ctx.panelDeps?.ledger ?? (ctx.args?.ledger as (AgentRunPort & LedgerStatus) | undefined);
}

export const directEngineAdapter: WorkflowEngineAdapter = {
  id: "direct",
  label: "Direct (OpenClaw Agents)",
  description: "Runs workflow waves directly via OpenClaw agent sessions without Workboard cards (works on OpenShell, Docker, Podman, or host).",
  capabilities: {
    parallel: true,
    approvalGates: true,
    resume: true,
  },
  validate: validateDirectWorkflow,
  compatibility(): WorkflowEngineCompatibility {
    return { compatible: true };
  },
  async run(ctx: WorkflowEngineRunContext): Promise<WorkflowEngineRunResult> {
    const run = ctx.run ?? ctx.panelDeps?.run;
    if (!run) {
      return { ok: false, engine: "direct", errors: ["direct engine requires run"] };
    }
    const callGateway = ctx.callGateway ?? ctx.panelDeps?.callGateway;
    const hostConfig = ctx.hostConfig ?? ctx.panelDeps?.readHostConfig?.();
    const board = directBoardFor(ctx, run, callGateway, hostConfig);
    const authorize = ctx.panelDeps?.authorizeAssignment;
    const origin = await authorize?.();
    if (authorize && !origin) return { ok: false, engine: "direct", errors: ["OpenClaw could not verify this conversation. Reopen it and try again."] };
    const notices = origin && ctx.panelDeps?.ledger?.notificationState();
    if (origin && !notices) return { ok: false, engine: "direct", errors: ["Session notifications are unavailable."] };
    const res = await runDirectWorkflow({
      manifest: ctx.manifest,
      registry: ctx.squadRegistry ?? ctx.panelDeps?.registry,
      workflow: ctx.workflow,
      run,
      callGateway,
      hostConfig,
      board,
      stateDir: ctx.stateDir,
      ledger: directLedger(ctx),
      now: ctx.panelDeps?.now,
      rememberRunRoute: origin && notices ? (runId, at) => {
        notices.rememberDirectRunRoute(ctx.manifest.id, runId, origin, ctx.manifest.modelRouting === "local-only" || !!origin.localOnly, at);
      } : undefined,
    });
    if (!res.ok) return { ok: false, engine: "direct", errors: res.errors };
    return { ...res };
  },
  async resume(ctx: WorkflowEngineResumeContext): Promise<WorkflowEngineRunResult> {
    const run = ctx.run ?? ctx.panelDeps?.run;
    if (!run) {
      return { ok: false, engine: "direct", errors: ["direct engine resume requires run"] };
    }
    const runId = typeof ctx.args?.runId === "string" ? ctx.args.runId.trim() : "";
    if (!runId) {
      return { ok: false, engine: "direct", errors: ["direct engine resume requires runId"] };
    }
    const deps = ctx.panelDeps;
    if (deps?.ledger && !deps.approvalVia && ctx.manifest.modelRouting !== "local-only") {
      const state = await loadDirectWorkflowRun(ctx.manifest.id, runId, ctx.stateDir);
      if (state?.status === "needs_approval" && state.workflowId === ctx.workflow.id &&
          state.pendingApproval && state.pendingApproval.stepId === ctx.stepId &&
          !directRunStale(state, directRunBinding(ctx.manifest, ctx.workflow))) {
        const submitted = await submitPendingDecision(deps, ctx.manifest.id, {
          ...state.pendingApproval, runId, run: state.run, workflowId: state.workflowId, requestedAt: state.updatedAt, stale: false,
        }, ctx.approved);
        if (submitted) return submitted.ok ? { ...submitted, engine: "direct", status: "needs_approval" } : { ...submitted, engine: "direct" };
      }
    }
    const callGateway = ctx.callGateway ?? ctx.panelDeps?.callGateway;
    const hostConfig = ctx.hostConfig ?? ctx.panelDeps?.readHostConfig?.();
    const board = directBoardFor(ctx, run, callGateway, hostConfig);
    const res = await resumeDirectWorkflow({
      manifest: ctx.manifest,
      registry: ctx.squadRegistry ?? ctx.panelDeps?.registry,
      workflow: ctx.workflow,
      runId,
      stepId: ctx.stepId,
      approved: ctx.approved,
      run,
      callGateway,
      hostConfig,
      board,
      stateDir: ctx.stateDir,
      ledger: directLedger(ctx),
      now: ctx.panelDeps?.now,
    });
    if (!res.ok) return { ok: false, engine: "direct", errors: res.errors };
    return { ...res };
  },
};
