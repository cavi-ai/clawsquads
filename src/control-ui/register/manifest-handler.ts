import { isDeepStrictEqual } from "node:util";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation";
import { listDashboardsForManifest } from "../panel/dashboards.js";
import { applyManifestEdit, savedManifestDigest } from "../../manifest/manifest-write.js";
import { listSkinsForManifest, resolveSkinsUserDir, skinSchema, type Skin } from "../../manifest/skins.js";
import { ManifestConflictError } from "../../manifest/squad-history.js";
import { WorkflowEditError } from "../../workflow/workflow-edit.js";
import { missingBoardMessage, resolveBoardAdapter, resolveBoardAdapterId, resolveBoardPort } from "../../workboard/adapters/index.js";
import { manifestReadDigest } from "../../manifest/squad-manifest-file-sync.js";
import { listFirstClassMembers, squadWorkflowSchema, type SquadManifest } from "../../manifest/squad-manifest.js";
import { readSquadManifest } from "../../manifest/squad-manifest-file.js";
import { workflowRevision } from "../../workflow/workflow-run.js";
import { ensureSquadWorkflowDirs } from "../../workflow/workflow-dirs.js";
import { planWorkflowPathRepair } from "../../tab-rules/workflow-path-repair.js";
import { repairHandoffError, workflowPathEditError, workflowPathRepairError } from "../../workflow/verify-path-repair.js";
import { writeWithWorkflowScheduleCleanup } from "../../workflow/workflow-schedules.js";
import { validateWorkflowProposal, workflowProposalId } from "../../workflow/workflow-proposals.js";
import { formatDoctorFindings, listHostModelsFull } from "../../squad/health/squad-doctor.js";
import { prepareMemberModels } from "../../squad/routing/member-model-write.js";
import { listHostAgents, listHostAgentsFromConfig } from "../../host/host-roster.js";
import { agentEntry } from "../../host/host-sandbox.js";
import { backingAgentId, hasEphemeralBacking } from "../../profiles/ephemeral/ephemeral-backing.js";
import { commandErrorMessage } from "../../runners/claws-add-runner.js";
import { syncBackingIdentity } from "../../runners/identity-set.js";
import { isMemberProvisioned, readSquadStatus } from "../../squad/health/squad-status.js";
import { MAX_EDIT_BODY_BYTES } from "./constants.js";
import { asRecord, fail, failureText } from "../../values.js";
import { answerFailure, denyNonce, json, readPanelPost } from "./http-helpers.js";
import type { PanelRouteContext, RouteHandler } from "./types.js";

const STALE_SAVE_MESSAGE = "Not saved: this squad changed after this page read it. The page now shows the squad as it is; make the change again.";

function modelSelection(manifest: SquadManifest) {
  return [
    manifest.modelRouting,
    manifest.audit?.auditorModel,
    listFirstClassMembers(manifest).map(({ id, source, model }) => [id, source, model]),
    manifest.ephemerals.map(({ id, model, allowedModels }) => [id, model, allowedModels]),
  ];
}

async function syncStandingIdentity(
  ctx: PanelRouteContext, before: SquadManifest, manifest: SquadManifest, workspaceIds: readonly string[], editMember: unknown,
): Promise<string[]> {
  const previous = new Map(listFirstClassMembers(before).map((member) => [member.id, member.identity]));
  const changed = listFirstClassMembers(manifest).filter(({ id, identity }) =>
    (identity?.name && (id === editMember || identity.name !== previous.get(id)?.name)) ||
    (identity?.emoji && (id === editMember || identity.emoji !== previous.get(id)?.emoji)));
  if (!changed.length) return [];
  const errors: string[] = [];
  try {
    const configured = listHostAgentsFromConfig(ctx.deps.readHostConfig?.() ?? ctx.deps.hostConfig);
    if (!configured && !changed.some((member) => member.source === "host" || workspaceIds.includes(member.id))) return [];
    const agents = configured ?? await listHostAgents(ctx.run);
    const roster = new Map(agents.map((agent) => [agent.id, agent]));
    const status = await readSquadStatus(manifest, { listHostAgentIds: async () => agents });
    const provisioned = new Set(status.members.filter(isMemberProvisioned).map((member) => member.id));
    for (const { id, source, identity } of changed) {
      const agent = roster.get(id);
      if (!agent || (source !== "host" && !provisioned.has(id))) continue;
      const prev = previous.get(id);
      const reconcile = source !== "host" || id === editMember;
      const name = (reconcile || identity?.name !== prev?.name) && identity?.name !== agent.identityName ? identity?.name : undefined;
      const emoji = (reconcile || identity?.emoji !== prev?.emoji) && identity?.emoji !== agent.identityEmoji ? identity?.emoji : undefined;
      if (!name && !emoji) continue;
      try {
        const result = await ctx.run([
          "agents", "set-identity", "--agent", id,
          ...(name ? ["--name", name] : []), ...(emoji ? ["--emoji", emoji] : []), "--json",
        ]);
        if (result.code !== 0) errors.push(`OpenClaw did not update ${id}: ${commandErrorMessage(result)}`);
      } catch (error) {
        errors.push(`OpenClaw did not update ${id}: ${formatErrorMessage(error)}`);
      }
    }
  } catch (error) {
    errors.push(`Could not verify OpenClaw member identities: ${formatErrorMessage(error)}`);
  }
  return errors;
}

type ManifestPostBody = {
  nonce?: unknown;
  squad?: unknown;
  manifest?: unknown;
  baseDigest?: unknown;
  openshellPresets?: unknown;
  skinDraft?: unknown;
  approvedWorkflow?: unknown;
  approvedProposalId?: unknown;
  editMember?: unknown;
  editModel?: unknown;
  repairWorkflowPaths?: unknown;
  pathRepairSource?: unknown;
};

type PostResponder = Parameters<typeof json>[0];
type PostCors = Parameters<typeof json>[2];

function parseSkinDraft(raw: unknown): { ok: true; draft?: Skin } | { ok: false; errors: string[] } {
  if (raw === undefined) return { ok: true };
  const result = skinSchema.safeParse(raw);
  if (result.success) return { ok: true, draft: result.data };
  return {
    ok: false,
    errors: result.error.issues.map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message)),
  };
}

async function computeNewDoctorErrors(
  ctx: PanelRouteContext,
  current: SquadManifest,
  next: SquadManifest,
) {
  const refreshModels = !isDeepStrictEqual(modelSelection(current), modelSelection(next));
  const doctorFor = await ctx.saveDoctor(next.id, refreshModels);
  const findings = await doctorFor(next);
  const findingKey = (finding: { code: string; message: string }) => `${finding.code}|${finding.message}`;
  const inherited = new Map<string, number>();
  try {
    for (const finding of findings.some((f) => f.severity === "error") ? await doctorFor(current) : []) {
      if (finding.severity !== "error") continue;
      inherited.set(findingKey(finding), (inherited.get(findingKey(finding)) ?? 0) + 1);
    }
  } catch {
    inherited.clear();
  }
  const errors = findings.filter((finding) => {
    if (finding.severity !== "error") return false;
    const left = inherited.get(findingKey(finding)) ?? 0;
    if (left > 0) {
      inherited.set(findingKey(finding), left - 1);
      return false;
    }
    return true;
  });
  return { findings, errors };
}

async function checkApprovedProposal(
  ctx: PanelRouteContext,
  current: SquadManifest,
  next: SquadManifest,
  parsed: ManifestPostBody,
  skinDraft: Skin | undefined,
): Promise<
  | { ok: true; workflowId?: string; proposalId?: string; edited?: NonNullable<SquadManifest["workflows"]>[number]; cleanupOnly: boolean }
  | { ok: false; status: 409 | 422; errors: string[] }
> {
  const workflowId = typeof parsed.approvedWorkflow === "string" ? parsed.approvedWorkflow : undefined;
  if (!workflowId) return { ok: true, cleanupOnly: false };
  const pending = (await ctx.workflowProposals.list(current.id)).find((entry) => entry.workflow.id === workflowId);
  const proposal = pending?.audit?.proposal;
  const proposalId = pending && workflowProposalId(pending);
  const edited = next.workflows?.find((workflow) => workflow.id === workflowId);
  const base = current.workflows?.find((workflow) => workflow.id === workflowId);
  const revision = base && workflowRevision(base);
  let cleanupOnly = false;
  if (proposal && base && edited && revision === proposal.revision && workflowRevision(edited) === revision) {
    const workflows = next.workflows?.map((workflow) => (workflow.id === workflowId ? base : workflow));
    cleanupOnly = !skinDraft && parsed.openshellPresets === undefined && isDeepStrictEqual(current, { ...next, workflows });
  }
  if (!pending || !proposalId || !edited || parsed.approvedProposalId !== proposalId || (proposal && !cleanupOnly && revision !== proposal.sourceRevision)) {
    return { ok: false, status: 409, errors: ["This proposal or its source workflow changed. Review the current version."] };
  }
  const checked = validateWorkflowProposal(next, edited, ctx.deps.readHostConfig?.() ?? ctx.deps.hostConfig, ctx.registry);
  if (!checked.ok) return { ok: false, status: 422, errors: checked.errors };
  if (!cleanupOnly) {
    const error = await workflowPathEditError({ ...current, workflows: [pending.workflow] }, { ...next, workflows: [edited] });
    if (error) return { ok: false, status: 422, errors: [error] };
  }
  return { ok: true, workflowId, proposalId, edited, cleanupOnly };
}

async function writeSquadManifestEdit(
  ctx: PanelRouteContext,
  manifestPath: string,
  current: SquadManifest,
  next: SquadManifest,
  readDigest: string | undefined,
): Promise<void> {
  const boardContext = {
    run: ctx.run,
    callGateway: ctx.directGateway,
    hostConfig: ctx.deps.readHostConfig?.() ?? ctx.deps.hostConfig,
    openclawWorkboard: ctx.deps.host?.workboard,
  };
  const currentBoard = resolveBoardPort(current, { ...boardContext, readOnly: true });
  const nextAdapter = resolveBoardAdapter(next, boardContext.hostConfig);
  if (!nextAdapter) throw new WorkflowEditError(missingBoardMessage(resolveBoardAdapterId(next, boardContext.hostConfig)));
  if (nextAdapter.id !== currentBoard.adapterId) {
    const cards = await currentBoard.port.listCards(current.id, { includeArchived: false });
    if (!cards.ok) throw new WorkflowEditError(`Cannot verify the current board: ${failureText(cards)}`);
    if (cards.value.some((card) => asRecord(card.metadata)?.archivedAt === undefined && card.status !== "done" && card.status !== "cancelled")) {
      throw new WorkflowEditError("Finish or archive the remaining cards before switching board adapters.");
    }
  }
  await writeWithWorkflowScheduleCleanup(ctx.run, current, next, (cleanup) =>
    ctx.writeManifest(manifestPath, next, {
      actor: "tab", workboard: currentBoard.port, ...(readDigest ? { baseDigest: readDigest } : {}), ...cleanup,
    }));
}

async function syncBackingIdentities(
  ctx: PanelRouteContext, current: SquadManifest, next: SquadManifest, editMember: unknown,
): Promise<string[]> {
  const previous = new Map(current.ephemerals.map((profile) => [profile.id, profile.identity]));
  const errors: string[] = [];
  for (const profile of next.ephemerals) {
    if (!hasEphemeralBacking(profile)) continue;
    try {
      const prev = profile.id === editMember
        ? asRecord(agentEntry(ctx.deps.readHostConfig?.() ?? ctx.deps.hostConfig, backingAgentId(next.id, profile.id))?.identity)
        : previous.get(profile.id);
      const name = profile.identity?.name !== prev?.name ? profile.identity?.name : undefined;
      const emoji = profile.identity?.emoji !== prev?.emoji ? profile.identity?.emoji : undefined;
      if (!name && !emoji) continue;
      const { writeError } = await syncBackingIdentity(next, profile.id, { name, emoji }, ctx.deps.mutateConfig);
      if (writeError !== undefined) errors.push(`OpenClaw did not update ${profile.id}: ${writeError}`);
    } catch (error) {
      errors.push(`OpenClaw did not update ${profile.id}: ${formatErrorMessage(error)}`);
    }
  }
  return errors;
}

async function saveSquadEdit(
  ctx: PanelRouteContext,
  res: PostResponder,
  cors: PostCors,
  squadId: string,
  parsed: ManifestPostBody,
): Promise<boolean> {
  const { registry, scope, workflowProposals, nonces, readTokens, writeSkin, snapshotFor } = ctx;
  const latestEntry = registry.get(squadId);
  if (!latestEntry?.manifest) {
    json(res, 409, cors, { ...fail("unknown squad"), nonce: nonces.mint(scope()) });
    return true;
  }
  const manifestPath = latestEntry.path;
  const current = latestEntry.manifest;
  const readDigest = manifestReadDigest(current);
  const refuseStale = async (): Promise<boolean> => {
    registry.invalidate();
    const latest = registry.get(squadId)?.manifest;
    const nonce = nonces.mint(scope());
    const body: Record<string, unknown> = { ok: false, code: "conflict", errors: [STALE_SAVE_MESSAGE], nonce };
    if (latest) {
      const snapshot = await snapshotFor({ manifest: latest, manifestPath });
      if (snapshot.configured) {
        snapshot.nonce = nonce;
        snapshot.readToken = readTokens.mint(scope());
      }
      body.snapshot = snapshot;
    }
    json(res, 409, cors, body);
    return true;
  };
  if (readDigest !== undefined && parsed.baseDigest !== readDigest) {
    return refuseStale();
  }
  const skinParsed = parseSkinDraft(parsed.skinDraft);
  if (!skinParsed.ok) {
    json(res, 422, cors, { ok: false, errors: skinParsed.errors, nonce: nonces.mint(scope()) });
    return true;
  }
  const skinDraft = skinParsed.draft;
  const status = await readSquadStatus(current);
  const provisioned = status.members.filter((m) => m.source !== "host" && m.workspaceState === "present").map((m) => m.id);
  const { skins: knownSkins } = await listSkinsForManifest(current);
  const { dashboards: knownDashboards } = await listDashboardsForManifest(current);
  const knownSkinIds = new Set(knownSkins.map((s) => s.id));
  if (skinDraft) knownSkinIds.add(skinDraft.id);
  const proposed = parsed.openshellPresets === undefined ? parsed.manifest : {
    ...current,
    sandbox: { ...current.sandbox, openshellPolicy: { ...current.sandbox.openshellPolicy, presets: parsed.openshellPresets } },
  };
  const edit = applyManifestEdit(current, proposed, provisioned, [...knownSkinIds], knownDashboards.map((d) => d.id));
  if (!edit.ok) {
    json(res, 422, cors, { ok: false, errors: edit.errors, nonce: nonces.mint(scope()) });
    return true;
  }
  if (typeof parsed.repairWorkflowPaths === "string") {
    const repair = planWorkflowPathRepair(edit.manifest, parsed.repairWorkflowPaths);
    const error = await workflowPathRepairError(current, edit.manifest, repair);
    if (error) {
      json(res, 422, cors, { ok: false, errors: [error], nonce: nonces.mint(scope()) });
      return true;
    }
    edit.manifest = repair.manifest;
  } else {
    const error = await workflowPathEditError(current, edit.manifest);
    if (error) {
      json(res, 422, cors, { ok: false, errors: [error], nonce: nonces.mint(scope()) });
      return true;
    }
  }
  if (parsed.pathRepairSource !== undefined) {
    const source = squadWorkflowSchema.safeParse(parsed.pathRepairSource);
    const workflow = source.success && edit.manifest.workflows?.find((entry) => entry.id === source.data.id);
    const error = source.success && workflow
      ? repairHandoffError(current, source.data, workflow) ??
        await workflowPathEditError({ ...current, workflows: [source.data] }, { ...edit.manifest, workflows: [workflow] })
      : "The path repair does not match a submitted workflow. Review the draft before saving.";
    if (error) {
      json(res, 422, cors, { ok: false, errors: [error], nonce: nonces.mint(scope()) });
      return true;
    }
  }
  const { findings, errors: doctorErrors } = await computeNewDoctorErrors(ctx, current, edit.manifest);
  if (doctorErrors.length) {
    const blocking = new Set(doctorErrors);
    const shown = findings.filter((finding) => finding.severity !== "error" || blocking.has(finding));
    json(res, 422, cors, { ok: false, errors: formatDoctorFindings(doctorErrors), findings: shown, nonce: nonces.mint(scope()) });
    return true;
  }
  let syncModel;
  if (parsed.editModel !== undefined) {
    const member = listFirstClassMembers(edit.manifest).find((candidate) => candidate.id === parsed.editMember);
    try {
      if (!member || parsed.editModel !== (member.model ?? "")) throw new Error("Review the selected member model again.");
      syncModel = await prepareMemberModels(current, edit.manifest, [member.id], {
        hostConfig: ctx.deps.readHostConfig?.() ?? ctx.deps.hostConfig,
        registry,
        mutateConfig: ctx.deps.mutateConfig ?? mutateConfigFile,
        catalog: (agentId) => listHostModelsFull(ctx.run, { agentId, callGateway: ctx.directGateway }),
      });
    } catch (error) {
      json(res, 422, cors, { ok: false, errors: [formatErrorMessage(error)], nonce: nonces.mint(scope()) });
      return true;
    }
  }
  const proposalCheck = await checkApprovedProposal(ctx, current, edit.manifest, parsed, skinDraft);
  if (!proposalCheck.ok) {
    json(res, proposalCheck.status, cors, { ok: false, errors: proposalCheck.errors, nonce: nonces.mint(scope()) });
    return true;
  }
  const { workflowId, proposalId, edited, cleanupOnly } = proposalCheck;
  let rollbackSkin: (() => Promise<void>) | undefined;
  if (skinDraft) {
    try {
      rollbackSkin = await writeSkin(resolveSkinsUserDir(current), skinDraft);
    } catch (error) {
      return answerFailure(res, cors, ctx.warn, "The skin was not saved", error, { nonce: nonces.mint(scope()) });
    }
  }
  try {
    if (!cleanupOnly) await writeSquadManifestEdit(ctx, manifestPath, current, edit.manifest, readDigest);
  } catch (error) {
    await rollbackSkin?.().catch(() => {});
    if (error instanceof ManifestConflictError) return refuseStale();
    if (error instanceof WorkflowEditError) {
      json(res, 409, cors, { ok: false, errors: [error.message], nonce: nonces.mint(scope()) });
      return true;
    }
    return answerFailure(res, cors, ctx.warn, "The squad was not saved", error, { nonce: nonces.mint(scope()) });
  }
  if (!cleanupOnly) {
    await ensureSquadWorkflowDirs(edit.manifest).catch(() => undefined);
  }
  let modelError;
  if (!cleanupOnly && syncModel) {
    try { await syncModel(); }
    catch (error) { modelError = formatErrorMessage(error); }
  }
  registry.invalidate();
  ctx.expireWorkshop(edit.manifest.id);
  ctx.expireLive(edit.manifest);
  ctx.expireLibrary(edit.manifest);
  ctx.expireCatalog();
  if (workflowId && proposalId && edited) {
    const onDisk = await readSquadManifest(manifestPath).catch(() => undefined);
    if (cleanupOnly && (!onDisk || !isDeepStrictEqual(current, onDisk) || (readDigest && manifestReadDigest(onDisk) !== readDigest))) {
      return refuseStale();
    }
    const saved = onDisk?.workflows?.find((workflow) => workflow.id === workflowId);
    if (!saved || workflowRevision(saved) !== workflowRevision(edited) ||
        !await workflowProposals.remove(current.id, workflowId, { proposalId, saved }).catch(() => false)) {
      json(res, 409, cors, { ok: false, errors: ["Manifest written. The proposal could not be verified. Refresh before retrying."], nonce: nonces.mint(scope()) });
      return true;
    }
  }
  const identityErrors = cleanupOnly ? [] : [
    ...await syncStandingIdentity(ctx, current, edit.manifest, provisioned, parsed.editMember),
    ...await syncBackingIdentities(ctx, current, edit.manifest, parsed.editMember),
  ];
  const snapshot = await snapshotFor({
    manifest: cleanupOnly ? current : edit.manifest,
    manifestDigest: cleanupOnly ? readDigest : savedManifestDigest(edit.manifest),
    manifestPath, doctor: findings,
  });
  const nonce = nonces.mint(scope());
  if (snapshot.configured) {
    snapshot.nonce = nonce;
    snapshot.readToken = readTokens.mint(scope());
  }
  if (modelError) {
    json(res, 502, cors, { ok: false, code: "model-sync", nonce, snapshot, errors: ["Squad saved. OpenClaw model update failed.", modelError, ...identityErrors] });
  } else if (identityErrors.length) {
    json(res, 502, cors, { ok: false, code: "identity-sync", nonce, snapshot, errors: ["Squad saved. Retry the save to sync identities with OpenClaw.", ...identityErrors] });
  } else {
    json(res, 200, cors, { ok: true, nonce, snapshot });
  }
  return true;
}

export function createManifestPostHandler(ctx: PanelRouteContext): RouteHandler {
  const { deps, registry, scope, nonces, squadWriteMutex } = ctx;
  return async (req, res) => {
    const post = await readPanelPost<ManifestPostBody>(req, res, MAX_EDIT_BODY_BYTES);
    if (!post) return true;
    const { cors, body: parsed } = post;
    if (deps.runtimeProfile === "preview") {
      json(res, 422, cors, { ok: false, errors: ["Preview: nothing is changed."] });
      return true;
    }
    const bodyNonce = typeof parsed.nonce === "string" ? parsed.nonce : undefined;
    if (!bodyNonce || !nonces.peek(scope(), bodyNonce)) return denyNonce(res, cors);
    const entry = typeof parsed.squad === "string" ? registry.get(parsed.squad) : undefined;
    if (!entry?.manifest) {
      json(res, 409, cors, fail("unknown squad"));
      return true;
    }
    nonces.consume(scope(), bodyNonce);
    return squadWriteMutex.runExclusive(entry.id, async () => {
      try {
        return await saveSquadEdit(ctx, res, cors, entry.id, parsed);
      } catch (error) {
        return answerFailure(res, cors, ctx.warn, "The squad changes were not saved", error, { nonce: nonces.mint(scope()) });
      }
    });
  };
}
