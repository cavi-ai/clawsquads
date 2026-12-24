// Built-in WorkflowEngineAdapter that executes waves directly via OpenClaw agent sessions
// with zero Workboard dependency (works natively on OpenShell, Docker, Podman, or host).
import { createInternalBoardPort, resolveBoardAdapterId } from "../../workboard/adapters/index.js";
import { resumeDirectWorkflow, runDirectWorkflow, validateDirectWorkflow } from "../direct/direct-runner.js";
import type {
  WorkflowEngineAdapter,
  WorkflowEngineCompatibility,
  WorkflowEngineResumeContext,
  WorkflowEngineRunContext,
  WorkflowEngineRunResult,
} from "../engine-adapter.js";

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
    const board =
      ctx.board ??
      ctx.panelDeps?.workboard ??
      (resolveBoardAdapterId(ctx.manifest, hostConfig) === "internal"
        ? createInternalBoardPort({ run, callGateway, hostConfig, stateDir: ctx.panelDeps?.boardStateDir })
        : undefined);
    const res = await runDirectWorkflow({
      manifest: ctx.manifest,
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
    const board =
      ctx.board ??
      ctx.panelDeps?.workboard ??
      (resolveBoardAdapterId(ctx.manifest, hostConfig) === "internal"
        ? createInternalBoardPort({ run, callGateway, hostConfig, stateDir: ctx.panelDeps?.boardStateDir })
        : undefined);
    const res = await resumeDirectWorkflow({
      manifest: ctx.manifest,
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
