// Built-in WorkflowEngineAdapter that executes waves directly via OpenClaw agent sessions
// with zero Workboard dependency (works natively on OpenShell, Docker, Podman, or host).
import type { Ledger } from "../../ledger/ledger-types.js";
import { boardPortFor, resolveBoardAdapterId } from "../../workboard/adapters/index.js";
import { resumeDirectWorkflow, runDirectWorkflow, validateDirectWorkflow } from "../direct/direct-runner.js";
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
    readHostConfig: ctx.panelDeps?.readHostConfig,
    squadForMember: (id) => ctx.panelDeps?.registry?.byMember(id)?.manifest,
    ledger: directLedger(ctx),
    boardRegistry: ctx.panelDeps?.boardAdapters,
    stateDir: ctx.panelDeps?.boardStateDir,
    now: ctx.panelDeps?.now,
  });
}

/** The panel and gateway pass the ledger in panelDeps; the CLI passes it in args. */
function directLedger(ctx: WorkflowEngineRunContext | WorkflowEngineResumeContext): Ledger | undefined {
  return ctx.panelDeps ? ctx.panelDeps.ledger : ctx.args?.ledger as Ledger | undefined;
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
      manifestPath: ctx.manifestPath ?? ctx.panelDeps?.manifestPath,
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
      approvalVia: ctx.panelDeps?.approvalVia,
      resolveWorkflowPrompt: ctx.panelDeps?.resolveWorkflowPrompt,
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
