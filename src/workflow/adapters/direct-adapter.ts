// Built-in WorkflowEngineAdapter that executes waves directly via OpenClaw agent sessions
// with zero Workboard dependency (works natively on OpenShell, Docker, Podman, or host).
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
    boardRegistry: ctx.panelDeps?.boardAdapters,
    stateDir: ctx.panelDeps?.boardStateDir,
    now: ctx.panelDeps?.now,
  });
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
    const res = await runDirectWorkflow({
      manifest: ctx.manifest,
      registry: ctx.squadRegistry ?? ctx.panelDeps?.registry,
      workflow: ctx.workflow,
      run,
      callGateway,
      hostConfig,
      board,
      stateDir: ctx.stateDir,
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
      run,
      callGateway,
      hostConfig,
      board,
      stateDir: ctx.stateDir,
    });
    if (!res.ok) return { ok: false, engine: "direct", errors: res.errors };
    return { ...res };
  },
};
