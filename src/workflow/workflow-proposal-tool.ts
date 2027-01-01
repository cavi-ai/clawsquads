// The agent tool behind `clawsquads workflow propose`. It validates exactly as the CLI does
// (validateWorkflowProposal). A workflow submitted by the squad's own coordinator is written into the
// squad's manifest at once (workflow-apply.ts) unless it removes an approval from a saved step;
// that one, and anyone else's, is stored PENDING for the operator's approval in the tab
// (workflow-proposals.ts). The squad is the caller's own, found via the host-supplied `ctx.agentId`;
// a caller the host does not name is refused, and the `agentId` parameter is only checked against it.
// With the Workshop in `auto` mode (plugin config `workshop.mode`) every standing member's workflow
// is written at once, on that same host-supplied id.
import { Type } from "typebox";
import type { OpenClawPluginApi } from "../../api.js";
import type { WorkshopMode } from "../config.js";
import type { SquadNotifications } from "../notifications.js";
import { notAMemberMessage, resolveNamedCaller, type SquadRegistry, type SquadRouter } from "../squad/squad-registry.js";
import type { WorkflowApplier } from "./workflow-apply.js";
import { WorkflowEditError } from "./workflow-edit.js";
import { workflowRevision } from "./workflow-run.js";
import {
  findOverlappingSavedWorkflow,
  validateWorkflowProposal,
  workflowProposalId,
  type WorkflowProposalStore,
} from "./workflow-proposals.js";
import { workflowDirForAgent } from "./workflow-dirs.js";
import { SquadToolError } from "../workboard/squad-tool-context.js";
import { failureText } from "../values.js";

export type SquadWorkflowToolDeps = {
  router: SquadRouter;
  registry?: Pick<SquadRegistry, "byMember">;
  store: WorkflowProposalStore;
  apply: WorkflowApplier;
  readHostConfig?: () => unknown;
  notifications?: Pick<SquadNotifications, "workflow">;
  /** `auto` saves any standing member's workflow at once; `propose` (the default) keeps it pending. */
  mode?: WorkshopMode;
};

export function registerSquadWorkflowTool(api: OpenClawPluginApi, deps: SquadWorkflowToolDeps): void {
  const { router, store, apply, mode = "propose" } = deps;

  api.registerTool(
    (ctx) => ({
      name: "squad_workflow_propose",
      label: "Squad workflow propose",
      description:
        "Submit a workflow (steps with runners and dependencies) for your squad. " +
        (mode === "auto"
          ? "A standing member's submission is saved to the squad at once. "
          : "A coordinator's submission is saved to the squad at once. Other members' submissions wait for the operator. ") +
        "A change that removes an approval from a saved workflow waits for the operator in the Workshop. " +
        "Saving or updating a workflow never starts a run automatically; start it explicitly with squad_workflow_run when ready. " +
        "Every step's runner must be an owned or authorized shared standing member from squad_roster (ephemeral profiles cannot run a Workboard card), every `needs` id must be a step of the same workflow, and the steps must not form a cycle. Saved workflows must use durable paths for inputs/outputs (never tmp, .tmp, or /tmp). Check `squad_roster` workflows first: when adding or modifying steps on an existing workflow, update it in place by reusing its existing `workflow.id` and passing the full updated `steps` array instead of creating a duplicate or per-run/dated/shift-stamped workflow. Submitting an id that is already pending or saved replaces that workflow, so reuse an id only to change it. No agent tool deletes a workflow: the operator deletes one on the ClawSquads tab or with `openclaw clawsquads workflow remove`.",
      parameters: Type.Object({
        workflow: Type.Object(
          {
            id: Type.String({ description: "Lower-kebab workflow id, at most 48 characters." }),
            name: Type.Optional(Type.String({ description: "Display name." })),
            goal: Type.Optional(Type.String({ description: "What the workflow is for." })),
            project: Type.Optional(Type.String({ description: "A project id from the squad's projects, to scope the workflow." })),
            engine: Type.Optional(Type.String({ description: "Keep the configured engine unless the operator changes it. Omit to inherit the squad default." })),
            dir: Type.Optional(Type.String({ description: "Optional custom absolute folder for this workflow (defaults to <workflowsDir>/<id>/{briefs,inputs,runs}/; never tmp, .tmp, or /tmp)." })),
            steps: Type.Array(
              Type.Object({
                id: Type.String({ description: "Lower-kebab step id." }),
                title: Type.String({ description: "What the step does (the card title), at most 120 characters." }),
                runner: Type.String({ description: "Standing member id from squad_roster." }),
                needs: Type.Optional(Type.Array(Type.String(), { description: "Ids of steps in this workflow this step waits for." })),
                notes: Type.Optional(Type.String({ description: "Card notes / detail." })),
                priority: Type.Optional(Type.String({ description: "low, normal, high, or urgent." })),
                approval: Type.Optional(
                  Type.Object({
                    prompt: Type.String({ description: "Only for a decision explicitly reserved by the operator." }),
                  }),
                ),
                ephemeral: Type.Optional(
                  Type.String({ description: "Lane for this step: an ephemeral profile id from squad_roster, bare (\"scout\", not \"eph:scout\"). The runner's card then tells it to start that lane with sessions_spawn." }),
                ),
                ephemeralMode: Type.Optional(Type.Literal("context", { description: "Consult the runner's own private notes only. Omit when the profile does the work." })),
                inputs: Type.Optional(Type.Array(Type.String(), { description: "Durable artifact paths consumed by this step (never tmp, .tmp, or /tmp)." })),
                outputs: Type.Optional(Type.Array(Type.String(), { description: "Durable artifact paths produced by this step (never tmp, .tmp, or /tmp)." })),
                check: Type.Optional(Type.String({ description: "Verification condition checked before completing this step (<=1000 chars)." })),
              }),
            ),
          },
          { description: "The complete plan with visible steps and a review or delivery check against the brief." },
        ),
        squad: Type.Optional(Type.String({ description: "Your squad id; only needed to be explicit, it must be your own squad." })),
        agentId: Type.Optional(
          Type.String({ description: "Your own agent id. Optional: it is only checked against the caller the host names." }),
        ),
        allowSeparateWorkflow: Type.Optional(
          Type.Boolean({ description: "Set true ONLY when the operator explicitly asked for a brand-new standalone workflow separate from existing squad workflows." }),
        ),
      }),
      async execute(_toolCallId, params) {
        const input = params as { workflow?: unknown; squad?: string; agentId?: string; allowSeparateWorkflow?: boolean };
        const caller = resolveNamedCaller(ctx.agentId, input.agentId);
        if (!caller.ok) {
          throw new SquadToolError(`No workflow proposed: ${failureText(caller)}`);
        }
        const manifest = router.squadFor(caller.agentId);
        if (!manifest) {
          throw new SquadToolError(notAMemberMessage(caller.agentId, router.squadIds()));
        }
        if (input.squad && input.squad !== manifest.id) {
          throw new SquadToolError(`You are a member of squad ${manifest.id}, not ${JSON.stringify(input.squad)}; a workflow is proposed for your own squad.`);
        }
        const hostConfig = deps.readHostConfig?.();
        const checked = validateWorkflowProposal(manifest, input.workflow, hostConfig, deps.registry);
        if (!checked.ok) {
          throw new SquadToolError(`Workflow not submitted:\n- ${checked.errors.join("\n- ")}`);
        }
        let applyFailure: string | undefined;
        let needsApproval: string[] | undefined;
        let expectedProposalId: string | null | undefined;
        let retry: { retryFrom: string | null } | undefined;
        const existing = manifest.workflows?.find((wf) => wf.id === checked.workflow.id);
        const overlap = !existing && !input.allowSeparateWorkflow
          ? findOverlappingSavedWorkflow(manifest, checked.workflow)
          : undefined;
        if (overlap) {
          throw new SquadToolError(
            `Squad ${manifest.id} already has workflow ${JSON.stringify(overlap.id)}${overlap.name ? ` (${overlap.name})` : ""} with steps [${overlap.steps.map((s) => s.id).join(", ")}]. Update ${JSON.stringify(overlap.id)} in place by calling squad_workflow_propose with workflow.id = ${JSON.stringify(overlap.id)} and the full updated steps array (including your added or modified step), instead of creating a duplicate workflow. Pass allowSeparateWorkflow: true only if the operator explicitly requested a separate workflow.`,
          );
        }
        const isCoordinator = caller.agentId === manifest.coordinator.id;
        if (isCoordinator || mode === "auto") {
          retry = { retryFrom: existing ? workflowRevision(existing) : null };
          const pending = (await store.list(manifest.id)).find((entry) => entry.workflow.id === checked.workflow.id);
          expectedProposalId = pending ? workflowProposalId(pending) : null;
          let applied: Awaited<ReturnType<WorkflowApplier>>;
          try {
            applied = await apply(manifest.id, checked.workflow, {
              actor: caller.agentId, expectedRevision: retry.retryFrom,
              ...(isCoordinator ? { coordinator: caller.agentId } : {}),
            });
          } catch (error) {
            if (error instanceof WorkflowEditError) {
              throw new SquadToolError(`Workflow ${checked.workflow.id} was not updated: ${error.message}`);
            }
            throw error;
          }
          if (applied.ok) {
            const toolConfig = ctx.getRuntimeConfig?.() ?? ctx.runtimeConfig ?? ctx.config ?? hostConfig;
            const folder = workflowDirForAgent(manifest, checked.workflow, toolConfig, caller.agentId, ctx.sandboxed);
            const cleared = !expectedProposalId || await store.remove(manifest.id, checked.workflow.id, {
              proposalId: expectedProposalId,
              superseded: true,
            }).catch(() => false);
            return {
              content: [
                {
                  type: "text",
                  text: `Workflow ${checked.workflow.id} is saved to squad ${manifest.id} and live on the ClawSquads tab. Workflow folder: ${folder} (briefs/, inputs/, runs/). Saving or updating a workflow never starts a run automatically; start it explicitly with squad_workflow_run when ready.` +
                    (cleared ? "" : " Check the pending proposal in the Workshop. Its removal could not be verified."),
                },
              ],
              details: { ok: true, squad: manifest.id, workflowId: checked.workflow.id, applied: true, ...(!cleared ? { cleanupPending: true } : {}) },
            };
          }
          if (applied.editBlocked) {
            throw new SquadToolError(`Workflow ${checked.workflow.id} was not updated: ${applied.errors.join("; ")}`);
          }
          if (applied.needsApproval) needsApproval = applied.needsApproval;
          else applyFailure = applied.errors.join("; ");
        }
        // The sender recorded is the caller the host named: the startup sweep saves the coordinator's entries.
        const stored = await store.put(manifest.id, checked.workflow, caller.agentId, retry, expectedProposalId);
        if (!stored.ok) {
          throw new SquadToolError(`Workflow not submitted:\n- ${stored.errors.join("\n- ")}`);
        }
        const approval = await deps.notifications?.workflow(ctx, stored.entry, manifest, existing);
        if (approval === "saved" || approval === "rejected") {
          return {
            content: [{ type: "text", text: `Workflow ${checked.workflow.id} was ${approval} for squad ${manifest.id}.` }],
            details: { ok: true, squad: manifest.id, workflowId: checked.workflow.id, ...(approval === "saved" ? { applied: true } : { rejected: true }) },
          };
        }
        const review = approval === "requested"
          ? "An approval request showing the workflow changes was sent in OpenClaw."
          : "Review the proposal in the Workshop.";
        return {
          content: [
            {
              type: "text",
              text: `Workflow ${checked.workflow.id} is pending for squad ${manifest.id}. ${
                needsApproval
                  ? `It removes the approval on step ${needsApproval.join(", ")}, or routes a step around it. ${review}`
                  : applyFailure
                    ? isCoordinator
                      ? `It could not be saved to the squad (${applyFailure}); the plugin retries on startup if the saved workflow is unchanged.`
                      : `It could not be saved to the squad (${applyFailure}). ${review}`
                  : review
              }`,
            },
          ],
          details: { ok: true, squad: manifest.id, workflowId: checked.workflow.id, pending: true, ...(needsApproval ? { needsApproval } : {}) },
        };
      },
    }),
    { name: "squad_workflow_propose" },
  );
}
