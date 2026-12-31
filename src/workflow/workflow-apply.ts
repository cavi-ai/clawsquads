// A squad's coordinator sets up its own workflows: the workflow is upserted by id into that squad's
// squad.json through the tab's manifest path (applyManifestEdit + writeManifestAtomic), with no
// approval click, unless it would remove an approval from a saved step: only the operator removes a
// gate they set. Anyone else's proposal stays pending (workflow-proposals.ts). This module owns the
// one direct writer, shared by the squad_workflow_propose tool and the startup sweep below.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { applyManifestEdit, writeManifestAtomic } from "../manifest/manifest-write.js";
import type { ManifestChange } from "../manifest/squad-history.js";
import { manifestReadDigest } from "../manifest/squad-manifest-file-sync.js";
import type { SquadManifest, SquadWorkflow } from "../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { SquadRegistry } from "../squad/squad-registry.js";
import { proposalDigest, validateWorkflowProposal, type WorkflowProposalStore } from "./workflow-proposals.js";
import { WorkflowEditError } from "./workflow-edit.js";
import { ensureWorkflowDirs } from "./workflow-dirs.js";
import { workflowRevision } from "./workflow-run.js";
import { writeWithWorkflowScheduleCleanup } from "./workflow-schedules.js";

/** `needsApproval`: the step ids whose approval the write would have removed; the operator decides. */
export type WorkflowApplyResult =
  | { ok: true; saved?: SquadWorkflow; pendingRemoved?: boolean }
  | { ok: false; errors: string[]; needsApproval?: string[]; editBlocked?: true };

/** For each step, the approval steps it waits for: its own, and those of every step it needs, directly or through others. */
function approvalsBefore(workflow: SquadWorkflow): Map<string, Set<string>> {
  const steps = new Map(workflow.steps.map((step) => [step.id, step]));
  const known = new Map<string, Set<string>>();
  const visit = (id: string): Set<string> => {
    const done = known.get(id);
    if (done) return done;
    const waitsFor = new Set<string>();
    known.set(id, waitsFor);
    const step = steps.get(id);
    if (step?.approval) waitsFor.add(id);
    for (const need of step?.needs ?? []) for (const approval of visit(need)) waitsFor.add(approval);
    return waitsFor;
  };
  for (const step of workflow.steps) visit(step.id);
  return known;
}

/** Step ids whose approval `next` takes away from `saved`: the step is gone, renamed or kept without it,
 * or a step that waited for it stays and does not any more. */
export function removedApprovalSteps(saved: SquadWorkflow | undefined, next: SquadWorkflow): string[] {
  if (!saved) return [];
  const before = approvalsBefore(saved);
  const after = approvalsBefore(next);
  const lost = new Set<string>();
  for (const step of saved.steps) {
    const waitsFor = after.get(step.id);
    if (step.approval && !waitsFor?.has(step.id)) lost.add(step.id);
    if (waitsFor) for (const approval of before.get(step.id) ?? []) if (!waitsFor.has(approval)) lost.add(approval);
  }
  return saved.steps.filter((step) => lost.has(step.id)).map((step) => step.id);
}
type WorkflowApplyOptions = ManifestChange & {
  operatorApproved?: boolean;
  sourceRevision?: string;
  expectedRevision?: string | null;
  coordinator?: string;
  pending?: { store: WorkflowProposalStore; digest: string; removeOnSuccess?: boolean };
};
export type WorkflowApplier = (squadId: string, workflow: SquadWorkflow, options?: WorkflowApplyOptions) => Promise<WorkflowApplyResult>;

export type WorkflowApplierDeps = {
  registry: SquadRegistry;
  run?: ClawCommandRunner;
  readHostConfig?: () => unknown;
  workboard?: ManifestChange["workboard"];
  workboardFor?: (manifest: SquadManifest) => ManifestChange["workboard"];
  write?: typeof writeManifestAtomic;
};

export function createWorkflowApplier(deps: WorkflowApplierDeps): WorkflowApplier {
  const write = deps.write ?? writeManifestAtomic;
  // Writes run one after another so two applies never read the same manifest and drop each other's workflow.
  let chain: Promise<unknown> = Promise.resolve();

  const apply = async (squadId: string, workflow: SquadWorkflow, options?: WorkflowApplyOptions): Promise<WorkflowApplyResult> => {
    deps.registry.invalidate();
    const entry = deps.registry.get(squadId);
    const current = entry?.manifest;
    if (!entry || !current) {
      return { ok: false, errors: [`squad ${JSON.stringify(squadId)} is not served by this install`] };
    }
    if (options?.coordinator && options.coordinator !== current.coordinator.id) {
      return { ok: false, errors: ["The squad coordinator changed before the write."] };
    }
    const checked = validateWorkflowProposal(current, workflow, deps.readHostConfig?.(), deps.registry);
    if (!checked.ok) return checked;
    const existing = current.workflows ?? [];
    const previous = existing.find((wf) => wf.id === checked.workflow.id);
    const revision = previous ? workflowRevision(previous) : null;
    // A verified pending item may be retried after a successful save interrupted before cleanup.
    if (options?.pending && previous && revision === workflowRevision(checked.workflow)) {
      return options.sourceRevision ? { ok: true, saved: previous } : { ok: true };
    }
    if (options?.sourceRevision && revision !== options.sourceRevision) {
      return { ok: false, errors: ["The graded workflow changed. Review the current version before applying a draft."] };
    }
    if (options?.expectedRevision !== undefined && revision !== options.expectedRevision) {
      return { ok: false, errors: ["The saved workflow changed. Review the current version before replacing it."] };
    }
    const removed = removedApprovalSteps(previous, checked.workflow);
    if (removed.length && !options?.operatorApproved) {
      return {
        ok: false,
        needsApproval: removed,
        errors: [`it removes the approval on step ${removed.join(", ")}, or routes a step around it; the operator approves that change in the ClawSquads tab`],
      };
    }
    const workflows = previous
      ? existing.map((wf) => (wf.id === checked.workflow.id ? checked.workflow : wf))
      : [...existing, checked.workflow];
    const edit = applyManifestEdit(current, { ...current, workflows }, []);
    if (!edit.ok) return edit;
    try {
      const baseDigest = options?.baseDigest ?? manifestReadDigest(current);
      const change: ManifestChange = {
        actor: options?.actor ?? current.coordinator.id,
        summary: options?.summary,
        workboard: deps.workboardFor?.(current) ?? deps.workboard,
        ...(baseDigest ? { baseDigest } : {}),
      };
      if (deps.run) {
        await writeWithWorkflowScheduleCleanup(deps.run, current, edit.manifest, (cleanup) =>
          write(entry.path, edit.manifest, { ...change, ...cleanup }),
        );
      } else {
        await write(entry.path, edit.manifest, change);
      }
    } catch (error) {
      return {
        ok: false,
        errors: [formatErrorMessage(error)],
        ...(error instanceof WorkflowEditError ? { editBlocked: true as const } : {}),
      };
    }
    deps.registry.invalidate();
    const saved = deps.registry.get(squadId)?.manifest?.workflows?.find((wf) => wf.id === checked.workflow.id);
    if (!saved || workflowRevision(saved) !== workflowRevision(checked.workflow)) {
      return { ok: false, errors: ["The saved workflow could not be verified. Refresh the Workshop."] };
    }
    await ensureWorkflowDirs(edit.manifest, saved).catch(() => undefined);
    return options?.sourceRevision ? { ok: true, saved } : { ok: true };
  };

  return (squadId, workflow, options) => {
    const run = chain.then(async (): Promise<WorkflowApplyResult> => {
      const pending = options?.pending;
      if (!pending) return apply(squadId, workflow, options);
      try {
        const result = await pending.store.withPending(squadId, pending.digest, async (remove) => {
          const applied = await apply(squadId, workflow, options);
          if (!applied.ok || !pending.removeOnSuccess) return applied;
          const pendingRemoved = await remove({ saved: applied.saved }).catch(() => false);
          return { ...applied, pendingRemoved };
        });
        return result ?? { ok: false, errors: ["The pending workflow proposal changed before the write."] };
      } catch (error) {
        return { ok: false, errors: [formatErrorMessage(error)] };
      }
    });
    chain = run.catch(() => undefined);
    return run;
  };
}

export type WorkflowRemoveResult = { ok: true; remaining: string[] } | { ok: false; errors: string[] };

/** Deletes one workflow from a squad's manifest as the operator's change; the squad's history keeps the revision before it. */
export async function removeSquadWorkflow(
  deps: WorkflowApplierDeps & { run: ClawCommandRunner },
  squadId: string,
  workflowId: string,
  options?: ManifestChange,
): Promise<WorkflowRemoveResult> {
  deps.registry.invalidate();
  const entry = deps.registry.get(squadId);
  const current = entry?.manifest;
  if (!entry || !current) {
    return { ok: false, errors: [`squad ${JSON.stringify(squadId)} is not served by this install`] };
  }
  const existing = current.workflows ?? [];
  const remaining = existing.filter((wf) => wf.id !== workflowId);
  if (remaining.length === existing.length) {
    return { ok: false, errors: [`squad ${squadId} has no workflow ${JSON.stringify(workflowId)} (workflows: ${existing.map((wf) => wf.id).join(", ") || "none"})`] };
  }
  const { workflows: _removed, ...rest } = current;
  const edit = applyManifestEdit(current, remaining.length ? { ...rest, workflows: remaining } : rest, []);
  if (!edit.ok) return edit;
  try {
    const baseDigest = options?.baseDigest ?? manifestReadDigest(current);
    await writeWithWorkflowScheduleCleanup(deps.run, current, edit.manifest, (cleanup) => (deps.write ?? writeManifestAtomic)(entry.path, edit.manifest, {
      workboard: deps.workboardFor?.(current) ?? deps.workboard,
      actor: options?.actor ?? "operator",
      summary: options?.summary ?? `Removed workflow ${workflowId}`,
      ...(baseDigest ? { baseDigest } : {}),
      ...cleanup,
    }));
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
  deps.registry.invalidate();
  return { ok: true, remaining: remaining.map((wf) => wf.id) };
}

export type CoordinatorSweepDeps = {
  registry: SquadRegistry;
  store: WorkflowProposalStore;
  apply: WorkflowApplier;
  logger?: { warn?: (message: string) => void };
};

/**
 * Applies the pending proposals each served squad's coordinator submitted, one by one, removing an
 * entry from pending only after its write succeeded. A failing entry stays pending and is logged once.
 */
export async function applyCoordinatorProposals(deps: CoordinatorSweepDeps): Promise<void> {
  for (const entry of deps.registry.list()) {
    const manifest = entry.manifest;
    if (!manifest) continue;
    const pending = await deps.store.list(manifest.id);
    for (const proposal of pending) {
      if (proposal.audit || proposal.submittedBy !== manifest.coordinator.id) continue;
      // A submission without a recorded base may create a workflow but cannot replace a different one.
      const digest = proposalDigest(proposal);
      const result = await deps.apply(manifest.id, proposal.workflow, {
        coordinator: proposal.submittedBy,
        expectedRevision: proposal.retryFrom ?? null,
        pending: { store: deps.store, digest },
      });
      if (result.ok) {
        const removed = await deps.store.remove(manifest.id, proposal.workflow.id, {
          only: (entry) => proposalDigest(entry) === digest,
        }).catch(() => false);
        if (!removed) deps.logger?.warn?.(
          `clawsquads: workflow ${proposal.workflow.id} for squad ${manifest.id} was saved but pending cleanup could not be verified.`,
        );
      } else if (!result.needsApproval) {
        deps.logger?.warn?.(
          `clawsquads: workflow ${proposal.workflow.id} for squad ${manifest.id} stays pending: ${result.errors.join("; ")}`,
        );
      }
    }
  }
}
