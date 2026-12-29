// `squad_workflow_run`: lists or starts a squad's saved workflows directly from chat,
// without sending the user to the ClawSquads tab.
import { Type } from "typebox";
import type { OpenClawPluginApi } from "../../api.js";
import type { PanelActionDeps, PanelActionResult } from "../actions/types.js";
import type { WorkboardSessionBoardLookup } from "../host/host-port.js";
import { listWorkflows, type SquadManifest, type SquadWorkflow } from "../manifest/squad-manifest.js";
import { lookupNativeWorkboardBoard, memberSessionSquad, notAMemberMessage, resolveNamedCaller, type SquadRouter } from "../squad/squad-registry.js";
import type { SquadNotifications } from "../notifications.js";
import { requireOperatorChat, SquadToolError } from "../workboard/squad-tool-context.js";
import { failureText } from "../values.js";

export type SquadWorkflowRunToolDeps = {
  router: SquadRouter;
  workboardSessionBoard?: WorkboardSessionBoardLookup;
  captureSession: SquadNotifications["captureSession"];
  startWorkflow: (
    manifest: SquadManifest,
    workflowId: string,
    authorizeAssignment: NonNullable<PanelActionDeps["authorizeAssignment"]>,
  ) => Promise<PanelActionResult>;
};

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
        "List your squad's saved workflows or start/advance one immediately in chat without requiring the ClawSquads tab. " +
        "Omit `workflowId` to list saved workflows. In a direct operator conversation, pass `workflowId` to start ready steps.",
      parameters: Type.Object({
        workflowId: Type.Optional(Type.String({ description: "Id of the saved workflow to start or advance. Omit to list saved workflows." })),
        agentId: Type.Optional(Type.String({ description: "Your own agent id. Optional: it is only checked against the caller the host names." })),
      }),
      async execute(_toolCallId, params) {
        const input = params as { workflowId?: string; agentId?: string };
        const caller = resolveNamedCaller(ctx.agentId, input.agentId);
        if (!caller.ok) throw new SquadToolError(`Cannot run workflow: ${failureText(caller)}`);
        const home = deps.router.squadFor(caller.agentId);
        const nativeBoard = await lookupNativeWorkboardBoard(ctx.sessionKey, deps.workboardSessionBoard);
        const manifest = home && memberSessionSquad(home, caller.agentId, ctx.sessionKey, deps.router, nativeBoard);
        if (!manifest) throw new SquadToolError(notAMemberMessage(caller.agentId, deps.router.squadIds()));
        const workflows = listWorkflows(manifest);
        const workflowId = input.workflowId?.trim();
        if (!workflowId) {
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
        const result = await deps.startWorkflow(manifest, workflow.id, async () => {
          const target = await deps.captureSession(ctx);
          requireOperatorChat(ctx);
          return target;
        });
        if (!result.ok) {
          throw new SquadToolError(`Could not start workflow ${workflow.id}: ${failureText(result)}`);
        }
        const started = Array.isArray(result.started) ? result.started : [];
        const created = Array.isArray(result.created) ? result.created : [];
        const reused = Array.isArray(result.reused) ? result.reused : [];
        const startFailures = Array.isArray(result.startFailures) ? result.startFailures : [];
        const pendingApprovals = Array.isArray(result.pendingApprovals) ? result.pendingApprovals : [];
        const lines = [
          `Workflow \`${workflow.id}\` run ${String(result.run ?? "?")} is active: ` +
            `${started.length} started${started.length ? ` (${started.join(", ")})` : ""}, ` +
            `${created.length} created, ${reused.length} reused.`,
        ];
        if (startFailures.length) {
          lines.push(`Start issues: ${startFailures.map((f) => `${String((f as { stepId?: unknown }).stepId)}: ${String((f as { error?: unknown }).error)}`).join("; ")}`);
        }
        if (pendingApprovals.length) {
          lines.push(`Opt-in approval gates waiting: ${pendingApprovals.map((p) => String((p as { stepId?: unknown }).stepId)).join(", ")}`);
        }
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { ...result, squad: manifest.id },
        };
      },
    }),
    { name: "squad_workflow_run" },
  );
}
