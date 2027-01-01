import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import path from "node:path";
import { defaultTemplateExportDir, exportSquadTemplates } from "../templates/template-export.js";
import { factsFilePath } from "../memory/paths.js";
import { backingApprovalMessage } from "../profiles/ephemeral/ephemeral-backing.js";
import { listFirstClassMembers, type SquadManifest } from "../manifest/squad-manifest.js";
import { disbandSquad, managedSquadDir } from "../squad/lifecycle/squad-disband.js";
import { resolveMemberScope, resolveSquadMemoryDir } from "../squad/squad-memory.js";
import { liveSwapRefusal } from "../host/gateway-active-work.js";
import { planLibrary, type LibraryPlan } from "../library/knowledge-setup.js";
import { manifestDigest, manifestReadDigest, readSquadManifest } from "../manifest/squad-manifest-file.js";
import { ManifestConflictError } from "../manifest/squad-history.js";
import { asRecord } from "../values.js";
import { readHostLibraryConfig, runLibrarySetup } from "../library/library-run.js";
import { upFailureMessage } from "../squad/lifecycle/squad-up-exec.js";
import { writeManifestAtomic } from "../manifest/manifest-write.js";
import { writeWithWorkflowScheduleCleanup } from "../workflow/workflow-schedules.js";
import { evaluateProposal, parseSquadProposalInput, proposalReviewDigest, squadManifestPathFor, type SquadProposal } from "../squad/proposals/squad-proposals.js";
import { createSquadFromManifest } from "../squad/lifecycle/create-squad.js";
import { resolveBoardAdapterId, resolveBoardPort } from "../workboard/adapters/index.js";
import { buildBoardUpsert } from "../workboard/board-spec.js";
import { createKeyedMutex } from "../util/concurrency.js";
import { str } from "./helpers.js";
import type { PanelActionDeps, PanelActionResult, SquadProposalActionDeps } from "./types.js";

export async function runSetIdentity(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const memberId = str(args.member)?.trim();
  if (!memberId) {
    return { ok: false, errors: ["set-identity needs member"] };
  }
  const result = await deps.identitySet(
    {
      manifest,
      manifestPath: deps.manifestPath,
      memberId,
      name: str(args.name),
      emoji: str(args.emoji),
      avatar: str(args.avatar),
    },
    { run: deps.run, mutateConfig: deps.mutateConfig },
  );
  if (!result.ok) {
    return { ok: false, errors: result.errors };
  }
  return { ok: true, manifest: "written", host: result.host };
}

/**
 * `squad-up`: without `confirm` the plan (nothing changes); with `confirm: true` the CLI's `up` for this
 * squad, refused on a busy gateway and, for a template member whose Add raises host trust warnings,
 * until the operator passes `acknowledgeTemplateRisk: true`.
 */
function reviewedBackings(plan: Awaited<ReturnType<NonNullable<PanelActionDeps["squadUp"]>["plan"]>>, args: Record<string, unknown>) {
  const ids = (plan.newBackings ?? []).map((entry) => entry.id);
  const supplied = Array.isArray(args.approvedBackings) ? args.approvedBackings : [];
  if (!ids.length) return {};
  if (supplied.length !== ids.length || !ids.every((id) => supplied.includes(id))) return { error: backingApprovalMessage(ids) };
  if (!plan.backingReview || args.backingReview !== plan.backingReview) {
    return { error: "The backing review is missing or has changed. Reopen the plan and review the exact identities again." };
  }
  return { approval: { approvedBackings: ids, backingReview: plan.backingReview } };
}

export async function runSquadUp(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const ops = deps.squadUp;
  if (!ops) {
    return { ok: false, errors: ["squad-up is not available on this install"] };
  }
  if (args.confirm !== true) {
    return { ok: true, plan: await ops.plan(deps.manifestPath, manifest) };
  }
  const busy = await (deps.liveSwapRefusal ?? (() => liveSwapRefusal(deps.run)))();
  if (busy) {
    return { ok: false, errors: [busy] };
  }
  const acknowledgeTemplateRisk = args.acknowledgeTemplateRisk === true;
  const plan = await ops.plan(deps.manifestPath, manifest);
  const review = reviewedBackings(plan, args);
  if (review.error) return { ok: false, errors: [review.error] };
  if (!acknowledgeTemplateRisk) {
    const warnings = plan.templateRisk?.warnings ?? [];
    if (warnings.length) {
      return {
        ok: false,
        errors: [`template members need the operator's review: ${warnings.join("; ")}. Review the Template, then confirm with acknowledgeTemplateRisk: true`],
      };
    }
  }
  const { result, stamp } = await ops.run(deps.manifestPath, manifest, { acknowledgeTemplateRisk, ...review.approval });
  const failure = upFailureMessage(result);
  if (failure) {
    return { ok: false, errors: [failure] };
  }
  // The panel only serves squads its registry resolves, so the manifest is served by construction.
  return { ok: true, ...result, served: true, ...(stamp ? { ledger: stamp } : {}) };
}

/**
 * `library-setup`: without `confirm` the config changes the library setup would make (nothing is
 * written); with `confirm: true` the same run `clawsquads library setup` does, refused on a busy gateway.
 */
export async function runLibrarySetupAction(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const mutateConfig = deps.mutateConfig;
  if (!mutateConfig) return { ok: false, errors: ["library-setup is not available on this install"] };
  if (args.mode !== "team" && args.mode !== "own") return { ok: false, errors: ["mode must be team or own"] };
  const mode = args.mode;
  const switchMemory = args.switchMemory === true;
  const noPing = args.ping === false;
  const hostConfig = deps.readHostConfig?.();
  // Keep the intended recipients separate from the config write. A retry may only need to
  // finish the guide and cards after the first attempt already applied the reviewed changes.
  const reviewFor = (plan: LibraryPlan) => ({
    target: manifestDigest(JSON.stringify([
      manifest.id, manifest.name, manifest.sharedDir, manifest.sharedMount, manifest.sandbox,
      plan.members, mode, switchMemory, noPing, noPing ? null : resolveBoardAdapterId(manifest, hostConfig),
    ])),
    changes: manifestDigest(JSON.stringify(plan.changes)),
  });
  if (args.confirm !== true) {
    const plan = planLibrary({ manifest, hostConfig: await readHostLibraryConfig(deps.run), mode, switchMemory });
    return { ok: true, plan: { review: reviewFor(plan), changes: plan.changes, refusals: plan.refusals.map((r) => r.message) } };
  }
  const review = asRecord(args.review);
  const result = await runLibrarySetup({
    manifest, mode, switchMemory, noPing, run: deps.run, mutateConfig, ledger: deps.ledger,
    callGateway: deps.callGateway, workboard: deps.workboard, boardRegistry: deps.boardAdapters, boardStateDir: deps.boardStateDir,
    matchesPreview: plan => {
      const current = reviewFor(plan);
      return review?.target === current.target && (!plan.changes.length || review.changes === current.changes);
    },
    hostConfig,
    liveSwapRefusal: deps.liveSwapRefusal ?? (() => liveSwapRefusal(deps.run)),
  });
  if (result.refusals.length) {
    const reviewRequired = result.refusals.some(r => r.code !== "gateway-busy" && r.code !== "invalid-guide");
    return { ok: false, errors: result.refusals.map(r => r.message), ...(reviewRequired ? { reviewRequired } : {}) };
  }
  if (result.cards?.failed.length) {
    return { ok: false, errors: result.cards.failed.map(({ member, error }) => `Guide card for ${member}: ${error}`) };
  }
  return {
    ok: true,
    changes: result.applied,
    guide: result.file?.state ?? "kept",
    cards: { created: result.cards?.created.length ?? 0, reused: result.cards?.reused.length ?? 0 },
    refusals: [],
  };
}

export const SQUAD_PROPOSAL_ACTIONS: ReadonlySet<string> = new Set([
  "squad-proposal-approve",
  "squad-proposal-reject",
  "squad-proposal-update",
]);

/**
 * `squad-proposal-approve`: without `confirm` the plan `squad-up` would show for the squad the proposal
 * creates (nothing is written); with `confirm: true` the squad's manifest through create-squad, then
 * the same `up` ops as `squad-up`, then the proposal is marked approved (only after `up` succeeds).
 * `squad-proposal-update` edits a pending proposal in place and re-runs doctor.
 * `squad-proposal-reject` marks it rejected.
 */
const proposalWrites = createKeyedMutex();
const squadProvisioning = createKeyedMutex();
type ApprovedProposal = {
  review: string;
  refusal: (manifest: SquadManifest, manifestPath: string, current: SquadManifest | null | undefined) => string | undefined;
  templateWarnings?: readonly string[];
};
const changedProposal = (id: string): PanelActionResult =>
  ({ ok: false, errors: [`proposal ${id} changed after it was approved. Review the current plan again.`], reviewRequired: true });

export async function runSquadProposalAction(deps: SquadProposalActionDeps, action: string, rawArgs: unknown, approved?: ApprovedProposal): Promise<PanelActionResult> {
  const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
  const id = str(args.id);
  if (!id) {
    return { ok: false, errors: [`${action} needs id`] };
  }
  return proposalWrites.runExclusive(id, () => executeSquadProposalAction(deps, action, args, id, approved));
}

async function executeSquadProposalAction(
  deps: SquadProposalActionDeps,
  action: string,
  args: Record<string, unknown>,
  id: string,
  approved?: ApprovedProposal,
): Promise<PanelActionResult> {
  const proposal = await deps.proposals.get(id);
  if (!proposal) {
    return { ok: false, errors: [`no pending squad proposal ${JSON.stringify(id.slice(0, 80))}`], missing: true };
  }
  if (action === "squad-proposal-reject") {
    if (!await deps.proposals.resolve(id, "rejected")) return { ok: false, errors: ["Proposal is no longer pending."], missing: true };
    void deps.proposalOutcome?.(id, `The proposal for squad ${proposal.squad.id} was rejected.`, proposal.squad.modelRouting === "local-only");
    return { ok: true, rejected: id };
  }
  if (action === "squad-proposal-update") {
    const parsedInput = parseSquadProposalInput({
      goal: typeof args.goal === "string" && args.goal.trim() ? args.goal : proposal.goal,
      squad: args.squad,
    });
    if (!parsedInput.ok) {
      return { ok: false, errors: parsedInput.errors };
    }
    const evalUpdated = await evaluateProposal(parsedInput.squad, {
      registry: deps.registry,
      run: deps.run,
      allowResume: true,
      draft: true,
      ...(deps.hostConfig ? { hostConfig: deps.hostConfig() } : {}),
    });
    const conflict = evalUpdated.errors.find((issue) => issue.code === "squad-exists");
    if (conflict) return { ok: false, errors: [conflict.message] };
    const updated = await deps.proposals.update(id, { goal: parsedInput.goal, squad: parsedInput.squad });
    if (!updated) {
      return { ok: false, errors: [`no pending squad proposal ${JSON.stringify(id.slice(0, 80))}`] };
    }
    return {
      ok: true,
      proposal: {
        id: updated.id,
        createdAt: updated.createdAt,
        proposedBy: updated.proposedBy,
        goal: updated.goal,
        squad: updated.squad,
        mode: evalUpdated.mode,
        ...(evalUpdated.upgradeDiff ? { upgradeDiff: evalUpdated.upgradeDiff } : {}),
        ...(evalUpdated.effectiveSandbox ? { effectiveSandbox: evalUpdated.effectiveSandbox } : {}),
        doctor: { errors: evalUpdated.errors, warnings: evalUpdated.warnings },
        status: "pending",
      },
    };
  }
  const approve = () => approveSquadProposal(deps, proposal, args, approved);
  const squadKey = path.join(deps.registry.squadsDir, proposal.squad.id);
  return args.confirm === true ? squadProvisioning.runExclusive(squadKey, approve) : approve();
}

async function approveSquadProposal(deps: SquadProposalActionDeps, proposal: SquadProposal, args: Record<string, unknown>, approved?: ApprovedProposal): Promise<PanelActionResult> {
  const { id } = proposal;
  const confirm = args.confirm === true;
  if (confirm) {
    const busy = await (deps.liveSwapRefusal ?? (() => liveSwapRefusal(deps.run)))();
    if (busy) {
      return { ok: false, errors: [busy] };
    }
  }
  const evaluation = await evaluateProposal(proposal.squad, {
    registry: deps.registry,
    run: deps.run,
    allowResume: true,
    ...(deps.hostConfig ? { hostConfig: deps.hostConfig() } : {}),
  });
  const targetManifest = evaluation.manifest;
  if (evaluation.errors.length || !targetManifest) {
    return { ok: false, errors: evaluation.errors.map((issue) => `${issue.code}: ${issue.message}`) };
  }
  const existingEntry = evaluation.existing;
  const baseDigest = existingEntry?.manifest ? manifestReadDigest(existingEntry.manifest) : undefined;
  if (evaluation.mode === "upgrade") {
    if (!existingEntry?.manifest || !(await managedSquadDir(deps.registry, targetManifest.id, existingEntry.path))) {
      return { ok: false, errors: ["refusing to upgrade an unmanaged squad directory"] };
    }
  }
  const targetPath = existingEntry ? existingEntry.path : squadManifestPathFor(deps.registry, proposal.squad.id);
  const proposalReview = proposalReviewDigest(proposal, evaluation, targetPath);
  const suppliedReview = approved?.review ?? str(args.proposalReview);
  if (confirm && !suppliedReview) return { ok: false, errors: ["Review the plan before confirming."], reviewRequired: true };
  if (confirm && suppliedReview !== proposalReview) return changedProposal(id);
  const plan = await deps.squadUp.plan(targetPath, targetManifest);
  if (!confirm) {
    return { ok: true, mode: evaluation.mode, upgradeDiff: evaluation.upgradeDiff, proposalReview, plan };
  }
  const review = reviewedBackings(plan, args);
  if (review.error) return { ok: false, errors: [review.error] };
  let acknowledgeTemplateRisk = args.acknowledgeTemplateRisk === true;
  if (approved || !acknowledgeTemplateRisk) {
    const warnings = plan.templateRisk?.warnings ?? [];
    const approvedWarnings = approved?.templateWarnings;
    acknowledgeTemplateRisk = Boolean(approvedWarnings && JSON.stringify(warnings) === JSON.stringify(approvedWarnings));
    if (warnings.length && !acknowledgeTemplateRisk) {
      return {
        ok: false,
        errors: [`template members need the operator's review: ${warnings.join("; ")}. Review the Template, then confirm with acknowledgeTemplateRisk: true`],
      };
    }
  }
  const current = await deps.proposals.get(id);
  if (!current) return { ok: false, errors: [`proposal ${id} is no longer pending`], missing: true };
  if (proposalReviewDigest(current, evaluation, targetPath) !== proposalReview) return changedProposal(id);
  const refusal = approved?.refusal(targetManifest, targetPath, existingEntry?.manifest);
  if (refusal) return { ok: false, errors: [refusal] };
  if (evaluation.mode === "upgrade") {
    const previous = existingEntry?.manifest;
    if (!previous || !baseDigest) return changedProposal(id);
    try {
      if (evaluation.resumeSaved) {
        if (manifestReadDigest(await readSquadManifest(targetPath)) !== baseDigest) return changedProposal(id);
      } else {
        const { port } = resolveBoardPort(previous, {
          run: deps.run, callGateway: deps.callGateway, hostConfig: deps.hostConfig?.(),
          openclawWorkboard: deps.openclawWorkboard, readOnly: true,
        });
        await writeWithWorkflowScheduleCleanup(deps.run, previous, targetManifest, (cleanup) =>
          writeManifestAtomic(targetPath, targetManifest, {
            actor: "proposal-approve", summary: proposal.goal.slice(0, 140), baseDigest, workboard: port, ...cleanup,
          }));
        deps.registry.invalidate();
      }
    } catch (error) {
      if (error instanceof ManifestConflictError) return changedProposal(id);
      return { ok: false, errors: [formatErrorMessage(error)] };
    }
    const { result, stamp } = await deps.squadUp.run(targetPath, targetManifest, { acknowledgeTemplateRisk, ...review.approval });
    const failure = upFailureMessage(result);
    if (failure) {
      return { ok: false, errors: [`squad ${targetManifest.id} upgrade is saved but proposal stays pending for retry; ${failure}`], reviewRequired: true };
    }
    await deps.proposals.resolve(id, "approved");
    void deps.proposalOutcome?.(id, `Squad ${targetManifest.id} was upgraded.`, targetManifest.modelRouting === "local-only");
    return { ok: true, mode: "upgrade", squad: targetManifest.id, ...result, served: true, ...(stamp ? { ledger: stamp } : {}) };
  }
  let createdId = targetManifest.id;
  let createdPath = targetPath;
  let createdManifest = targetManifest;
  if (!evaluation.resumeSaved) {
    const created = await (deps.createSquad ?? ((manifestObject) =>
      createSquadFromManifest({ registry: deps.registry, run: deps.run, ...(deps.hostConfig ? { hostConfig: deps.hostConfig() } : {}) }, manifestObject)))(
      evaluation.manifestObject,
    );
    if (!created.ok) {
      return { ok: false, errors: created.errors };
    }
    createdId = created.id;
    createdPath = created.manifestPath;
    createdManifest = created.manifest;
  }
  const { result, stamp } = await deps.squadUp.run(createdPath, createdManifest, { acknowledgeTemplateRisk, ...review.approval });
  const failure = upFailureMessage(result);
  if (failure) {
    return { ok: false, errors: [`squad ${createdId} is saved but proposal stays pending for retry; ${failure}`], reviewRequired: true };
  }
  await deps.proposals.resolve(id, "approved");
  void deps.proposalOutcome?.(id, `Squad ${createdId} was created.`, createdManifest.modelRouting === "local-only");
  return { ok: true, squad: createdId, ...result, served: true, ...(stamp ? { ledger: stamp } : {}) };
}

/**
 * `remove-squad`: disbands a squad under `registry.squadsDir` behind `confirm: true`. Every member stays
 * an agent with its workspace (squad-disband.ts). Refuses any directory outside `squadsDir`.
 */
export async function runRemoveSquad(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  if (args.confirm !== true) {
    return { ok: false, errors: ["remove-squad needs confirm: true"] };
  }
  if (!deps.registry) {
    return { ok: false, errors: ["remove-squad is not available on this install"] };
  }
  const realSquadDir = await managedSquadDir(deps.registry, manifest.id, deps.manifestPath);
  if (!realSquadDir) {
    return { ok: false, errors: [`refusing to remove an unmanaged squad directory: ${path.dirname(path.resolve(deps.manifestPath))}`] };
  }
  if (deps.mutateConfig) {
    const busy = await (deps.liveSwapRefusal ?? (() => liveSwapRefusal(deps.run)))();
    if (busy) return { ok: false, errors: [busy] };
  }
  try {
    const result = await disbandSquad(
      { run: deps.run, mutateConfig: deps.mutateConfig, registry: deps.registry },
      manifest,
      realSquadDir,
    );
    return { ok: true, removed: manifest.id, ...result };
  } catch (error) {
    return { ok: false, errors: [`squad ${manifest.id} was not disbanded: ${formatErrorMessage(error)}`] };
  } finally {
    deps.registry.invalidate();
  }
}

/** The CLI's `export [--build]`: Template packages next to the manifest, built to `.tgz` when asked. */
export async function runExportTemplates(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  try {
    const result = await exportSquadTemplates(manifest, {
      manifestDir: path.dirname(deps.manifestPath),
      outDir: defaultTemplateExportDir(deps.manifestPath),
      ...(args.build === true ? { build: deps.run } : {}),
    });
    return { ok: true, outDir: result.outDir, members: result.members, skipped: result.skipped };
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
}

export async function runUpsertBoard(deps: PanelActionDeps, manifest: SquadManifest): Promise<PanelActionResult> {
  const spec = buildBoardUpsert(manifest, manifest.id);
  const { adapterId, port } = resolveBoardPort(manifest, {
    run: deps.run,
    callGateway: deps.callGateway,
    hostConfig: deps.readHostConfig?.(),
    workboard: deps.workboard,
    boardRegistry: deps.boardAdapters,
    stateDir: deps.boardStateDir,
    now: deps.now,
  });
  if (adapterId !== "openclaw" || deps.workboard !== undefined) {
    const upserted = await port.upsertBoard(spec);
    return upserted.ok ? { ok: true, board: upserted.value } : { ok: false, errors: upserted.errors };
  }
  const boardResult = await deps.upsertBoard(deps.run, spec, deps.callGateway);
  if (!boardResult.ok) {
    return { ok: false, errors: boardResult.errors };
  }
  return { ok: true, board: boardResult.board };
}

export async function runReconcile(deps: PanelActionDeps, manifest: SquadManifest): Promise<PanelActionResult> {
  const boardResult = await runUpsertBoard(deps, manifest);
  if (!boardResult.ok) {
    return boardResult;
  }
  // Ensures the on-disk directory for every CURRENT member's memory scope exists, so a fact-store
  // write does not fail on a missing directory. This never deletes an orphan card (board-sync's
  // concern) or an orphan memory scope (memory-sync's concern) — both stay informational doctor
  // findings, because they are data the operator did not ask this action to destroy.
  const memoryDir = resolveSquadMemoryDir(manifest, deps.memoryDir);
  const memoryDirsEnsured: string[] = [];
  for (const member of listFirstClassMembers(manifest)) {
    const scope = resolveMemberScope(manifest, member.id);
    if (!scope.ok) continue;
    const dir = path.dirname(factsFilePath(memoryDir, scope.scope));
    const createdDir = await deps.mkdir(dir);
    if (createdDir) memoryDirsEnsured.push(dir);
  }
  return { ...boardResult, memoryDirsEnsured };
}
