// Plugin tool `squad_step_run`: executes one squad workflow step directly via OpenClaw agent
// sessions with zero Workboard dependency (used by direct-mode Lobster pipelines).
import { Type } from "typebox";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";

import type { OpenClawPluginApi } from "../../../api.js";
import { listFirstClassMembers, listWorkflows, type SquadWorkflowStep } from "../../manifest/squad-manifest.js";
import { openclawCliRunner, type ClawCommandRunner } from "../../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../../runners/gateway-rpc.js";
import { acpDispatchIssue } from "../../squad/member-runtime.js";
import { verifyModelRoutes } from "../../squad/routing/model-routing.js";
import type { SquadRouter } from "../../squad/squad-registry.js";
import { SquadToolError } from "../../workboard/tools.js";
import { runDirectWorkflowStep } from "./direct-runner.js";

export type SquadStepRunToolDeps = {
  router: SquadRouter;
  readHostConfig: () => unknown;
  run?: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
};

const stepRunSchema = Type.Object({
  member: Type.String({ description: "Standing member id that runs this step." }),
  task: Type.String({ description: "Step title or task description." }),
  workflow: Type.String({ description: "Workflow id owning this step." }),
  step: Type.String({ description: "Step id within the workflow." }),
  run: Type.Optional(Type.Integer({ minimum: 1, description: "Optional run number for session scoping." })),
  notes: Type.Optional(Type.String()),
  inputs: Type.Optional(Type.Array(Type.String())),
  outputs: Type.Optional(Type.Array(Type.String())),
  check: Type.Optional(Type.String()),
  ephemeral: Type.Optional(Type.String()),
  ephemeralMode: Type.Optional(Type.Union([Type.Literal("execute"), Type.Literal("context")])),
  priorOutputs: Type.Optional(Type.Record(Type.String(), Type.String())),
});

export function registerSquadStepRunTool(api: OpenClawPluginApi, deps: SquadStepRunToolDeps): void {
  api.registerTool(
    (ctx) => ({
      name: "squad_step_run",
      label: "Run squad workflow step directly",
      description:
        "Execute one standing member's workflow step directly in its own OpenClaw agent session without creating a Workboard card.",
      parameters: stepRunSchema,
      async execute(_toolCallId, raw) {
        const input = (raw ?? {}) as {
          member?: string;
          task?: string;
          workflow?: string;
          step?: string;
          run?: number;
          notes?: string;
          inputs?: string[];
          outputs?: string[];
          check?: string;
          ephemeral?: string;
          ephemeralMode?: "execute" | "context";
          priorOutputs?: Record<string, string>;
        };
        const memberId = input.member?.trim() ?? "";
        const manifest = deps.router.squadFor(ctx.agentId) ?? deps.router.squadFor(memberId);
        if (!manifest) {
          throw new SquadToolError(`No squad found for member ${JSON.stringify(memberId)}.`);
        }
        const callerSquad = ctx.agentId ? deps.router.squadFor(ctx.agentId) : null;
        if (callerSquad && callerSquad.id !== manifest.id) {
          throw new SquadToolError(
            `${JSON.stringify(memberId)} is in squad ${manifest.id}, not your squad ${callerSquad.id}.`,
          );
        }
        if (!listFirstClassMembers(manifest).some((m) => m.id === memberId)) {
          throw new SquadToolError(`${JSON.stringify(memberId)} is not a standing member of squad ${manifest.id}.`);
        }
        const workflowId = input.workflow?.trim() ?? "";
        const stepId = input.step?.trim() ?? "";
        const task = input.task?.trim() ?? "";
        if (!workflowId || !stepId || !task) {
          throw new SquadToolError("squad_step_run requires member, task, workflow, and step.");
        }
        const hostConfig = deps.readHostConfig();
        const run = deps.run ?? openclawCliRunner();
        const runtimeIssue = await acpDispatchIssue(manifest, [memberId], hostConfig);
        if (runtimeIssue) throw new SquadToolError(runtimeIssue);
        if (manifest.modelRouting === "local-only") {
          try {
            await verifyModelRoutes(manifest, run, hostConfig, { agentId: memberId, model: undefined }, deps.callGateway);
          } catch (error) {
            throw new SquadToolError(formatErrorMessage(error));
          }
        }
        const declared = listWorkflows(manifest).find((wf) => wf.id === workflowId);
        const workflow = declared ?? { id: workflowId, steps: [] };
        const step: SquadWorkflowStep = {
          id: stepId,
          title: task,
          runner: memberId,
          ...(input.notes ? { notes: input.notes } : {}),
          ...(input.inputs?.length ? { inputs: input.inputs } : {}),
          ...(input.outputs?.length ? { outputs: input.outputs } : {}),
          ...(input.check ? { check: input.check } : {}),
          ...(input.ephemeral ? { ephemeral: input.ephemeral } : {}),
          ...(input.ephemeralMode === "context" ? { ephemeralMode: "context" as const } : {}),
        };
        const result = await runDirectWorkflowStep(
          { run },
          {
            manifest,
            workflow,
            step,
            runNumber: input.run ?? 1,
            priorOutputs: input.priorOutputs ?? {},
          },
        );
        if (!result.ok) {
          throw new SquadToolError(`Direct step ${stepId} failed: ${result.error}`);
        }
        return {
          content: [{ type: "text", text: result.text }],
          details: {
            step: {
              stepId: result.stepId,
              member: result.runner,
              sessionKey: result.sessionKey,
              status: "done",
              text: result.text,
            },
          },
        };
      },
    }),
    { name: "squad_step_run" },
  );
}
