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
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import { readSquadManifest } from "../../manifest/squad-manifest-file.js";
import { workflowRevision } from "../../workflow/workflow-run.js";
import { writeWithWorkflowScheduleCleanup } from "../../workflow/workflow-schedules.js";
import { validateWorkflowProposal, workflowProposalId } from "../../workflow/workflow-proposals.js";
import { formatDoctorFindings, listHostModelsFull } from "../../squad/health/squad-doctor.js";
import { prepareMemberModels } from "../../squad/routing/member-model-write.js";
import { listHostAgents, listHostAgentsFromConfig } from "../../host/host-roster.js";
import { hasEphemeralBacking } from "../../profiles/ephemeral/ephemeral-backing.js";
import { syncSquadMemberDocs } from "../../profiles/member/member-sync.js";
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
    manifest.ephemerals.map(({ id, model }) => [id, model]),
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

export function createManifestPostHandler(ctx: PanelRouteContext): RouteHandler {
  const {
    registry,
    scope,
    workflowProposals,
    nonces,
    readTokens,
    writeManifest,
    writeSkin,
    saveDoctor,
    snapshotFor,
    squadWriteMutex,
  } = ctx;

  return async (req, res) => {
      const post = await readPanelPost<{ nonce?: unknown; squad?: unknown; manifest?: unknown; baseDigest?: unknown; openshellPresets?: unknown; skinDraft?: unknown; approvedWorkflow?: unknown; approvedProposalId?: unknown; editMember?: unknown; editModel?: unknown }>(req, res, MAX_EDIT_BODY_BYTES);
      if (!post) return true;
      const { cors, body: parsed } = post;
      // The nonce is checked first, by peek (not spent yet): a request with no valid nonce learns
      // nothing about which squad ids this install serves. The squad lookup runs second, and still
      // does not spend the nonce on an unknown squad — the operator can retry with the same nonce
      // once the request names a real squad — so it is consumed only on the path that uses it.
      const bodyNonce = typeof parsed.nonce === "string" ? parsed.nonce : undefined;
      if (!bodyNonce || !nonces.peek(scope(), bodyNonce)) {
        return denyNonce(res, cors);
      }
      const entry = typeof parsed.squad === "string" ? registry.get(parsed.squad) : undefined;
      if (!entry?.manifest) {
        json(res, 409, cors, fail("unknown squad"));
        return true;
      }
      nonces.consume(scope(), bodyNonce);
      // Saves for one squad run one after another, each starting from the manifest the one before it wrote.
      return squadWriteMutex.runExclusive(entry.id, async () => {
      const latestEntry = registry.get(entry.id);
      if (!latestEntry?.manifest) {
        json(res, 409, cors, { ...fail("unknown squad"), nonce: nonces.mint(scope()) });
        return true;
      }
      const manifestPath = latestEntry.path;
      const current = latestEntry.manifest;
      const readDigest = manifestReadDigest(current);
      // A save made from a stale read of the manifest is answered with the current squad.
      const refuseStale = async (): Promise<boolean> => {
        registry.invalidate();
        const latest = registry.get(entry.id)?.manifest;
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
      // A Guard save starts from the manifest on the gateway; every other save carries the page's copy.
      if (parsed.openshellPresets === undefined && readDigest !== undefined && parsed.baseDigest !== readDigest) {
        return refuseStale();
      }
      // A custom skin draft is validated here but held in memory, not written: everything that can
      // be checked without touching disk — the draft against the skin schema, then the manifest
      // edit below (with the draft's id already counted among the known skins, since disk has not
      // seen it yet) and the doctor — must pass first. Only past every gate does the skin write
      // happen, so a draft that is valid on its own but whose manifest edit gets refused leaves no
      // file behind, the same "nothing reaches disk" guarantee a structurally invalid edit already
      // has below.
      let skinDraft: Skin | undefined;
      if (parsed.skinDraft !== undefined) {
        const skinResult = skinSchema.safeParse(parsed.skinDraft);
        if (!skinResult.success) {
          const again = nonces.mint(scope());
          json(res, 422, cors, {
            ok: false,
            errors: skinResult.error.issues.map((issue) =>
              issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
            ),
            nonce: again,
          });
          return true;
        }
        skinDraft = skinResult.data;
      }
      const status = await readSquadStatus(current);
      const provisioned = status.members
        .filter((m) => m.source !== "host" && m.workspaceState === "present")
        .map((m) => m.id);
      const { skins: knownSkins } = await listSkinsForManifest(current);
      const { dashboards: knownDashboards } = await listDashboardsForManifest(current);
      // `knownSkins` is read straight off disk, which does not include `skinDraft` yet (it is not
      // written until every check below passes) — add its id by hand so `applyManifestEdit` can
      // still accept a `ui.skin` naming it in this same request.
      const knownSkinIds = new Set(knownSkins.map((s) => s.id));
      if (skinDraft) knownSkinIds.add(skinDraft.id);
      // A Guard save changes only the presets, starting from the current manifest on the gateway.
      const proposed = parsed.openshellPresets === undefined ? parsed.manifest : {
        ...current,
        sandbox: {
          ...current.sandbox,
          openshellPolicy: { ...current.sandbox.openshellPolicy, presets: parsed.openshellPresets },
        },
      };
      const edit = applyManifestEdit(current, proposed, provisioned, [...knownSkinIds], knownDashboards.map((d) => d.id));
      if (!edit.ok) {
        // A refused edit does not spend the page's capability: mint a fresh nonce so the same page
        // can retry without a reload.
        const again = nonces.mint(scope());
        json(res, 422, cors, { ok: false, errors: edit.errors, nonce: again });
        return true;
      }
      // The team method, with the host in its context: this is the one save the doctor gates on.
      // An error-severity finding refuses the write outright — nothing reaches disk — the same way
      // a structurally invalid edit above does.
      const refreshModels = !isDeepStrictEqual(modelSelection(current), modelSelection(edit.manifest));
      const doctorFor = await saveDoctor(edit.manifest.id, refreshModels);
      const findings = await doctorFor(edit.manifest);
      // Only problems the edit introduces refuse it: an error the current manifest already has
      // (same code and message, counted as a multiset) does not block a save that leaves it alone.
      const findingKey = (finding: { code: string; message: string }) => `${finding.code}|${finding.message}`;
      const inherited = new Map<string, number>();
      try {
        for (const finding of findings.some((f) => f.severity === "error") ? await doctorFor(current) : []) {
          if (finding.severity !== "error") continue;
          inherited.set(findingKey(finding), (inherited.get(findingKey(finding)) ?? 0) + 1);
        }
      } catch {
        // The doctor could not run on the current manifest, so no error counts as already there.
        inherited.clear();
      }
      const doctorErrors = findings.filter((finding) => {
        if (finding.severity !== "error") return false;
        const left = inherited.get(findingKey(finding)) ?? 0;
        if (left > 0) {
          inherited.set(findingKey(finding), left - 1);
          return false;
        }
        return true;
      });
      if (doctorErrors.length) {
        const blocking = new Set(doctorErrors);
        const shown = findings.filter((finding) => finding.severity !== "error" || blocking.has(finding));
        json(res, 422, cors, { ok: false, errors: formatDoctorFindings(doctorErrors), findings: shown, nonce: nonces.mint(scope()) });
        return true;
      }
      let syncModel;
      if (parsed.editModel !== undefined) {
        const member = listFirstClassMembers(edit.manifest).find(candidate => candidate.id === parsed.editMember);
        try {
          if (!member || parsed.editModel !== (member.model ?? "")) throw new Error("Review the selected member model again.");
          syncModel = await prepareMemberModels(current, edit.manifest, [member.id], {
            hostConfig: ctx.deps.readHostConfig?.() ?? ctx.deps.hostConfig, registry,
            mutateConfig: ctx.deps.mutateConfig ?? mutateConfigFile,
            catalog: agentId => listHostModelsFull(ctx.run, { agentId, callGateway: ctx.directGateway }),
          });
        } catch (error) {
          json(res, 422, cors, { ok: false, errors: [formatErrorMessage(error)], nonce: nonces.mint(scope()) });
          return true;
        }
      }
      const workflowId = typeof parsed.approvedWorkflow === "string" ? parsed.approvedWorkflow : undefined;
      const pending = workflowId
        ? (await workflowProposals.list(current.id)).find((entry) => entry.workflow.id === workflowId)
        : undefined;
      const proposal = pending?.audit?.proposal;
      const proposalId = pending && workflowProposalId(pending);
      const edited = workflowId ? edit.manifest.workflows?.find((workflow) => workflow.id === workflowId) : undefined;
      let cleanupOnly = false;
      if (workflowId) {
        const base = current.workflows?.find((workflow) => workflow.id === workflowId);
        const revision = base && workflowRevision(base);
        // A failed retirement can leave the approved audit revision on disk. Only finish its
        // cleanup when the request contains that exact workflow and no other changes.
        if (proposal && base && edited && revision === proposal.revision && workflowRevision(edited) === revision) {
          const workflows = edit.manifest.workflows?.map(workflow => workflow.id === workflowId ? base : workflow);
          cleanupOnly = !skinDraft && parsed.openshellPresets === undefined &&
            isDeepStrictEqual(current, { ...edit.manifest, workflows });
        }
        if (!proposalId || !edited ||
            parsed.approvedProposalId !== proposalId ||
            (proposal && !cleanupOnly && revision !== proposal.sourceRevision)) {
          json(res, 409, cors, { ok: false, errors: ["This proposal or its source workflow changed. Review the current version."], nonce: nonces.mint(scope()) });
          return true;
        }
        const checked = validateWorkflowProposal(edit.manifest, edited, ctx.deps.readHostConfig?.() ?? ctx.deps.hostConfig, ctx.registry);
        if (!checked.ok) {
          json(res, 422, cors, { ok: false, errors: checked.errors, nonce: nonces.mint(scope()) });
          return true;
        }
      }
      // Every check above passed, so the skin (when drafted) is written first, inside its own try:
      // a throw here (EACCES on the mkdir, say) returns a 5xx instead of rejecting the route, and
      // nothing is spent — the nonce was already consumed above, but the caller gets a real error
      // to retry against rather than a hung request.
      let rollbackSkin: (() => Promise<void>) | undefined;
      if (skinDraft) {
        try {
          rollbackSkin = await writeSkin(resolveSkinsUserDir(current), skinDraft);
        } catch (error) {
          return answerFailure(res, cors, ctx.warn, "The skin was not saved", error, { nonce: nonces.mint(scope()) });
        }
      }
      try {
        if (!cleanupOnly) {
          const boardContext = {
            run: ctx.run,
            callGateway: ctx.directGateway,
            hostConfig: ctx.deps.readHostConfig?.() ?? ctx.deps.hostConfig,
            openclawWorkboard: ctx.deps.host?.workboard,
          };
          const currentBoard = resolveBoardPort(current, boardContext);
          const nextAdapter = resolveBoardAdapter(edit.manifest, boardContext.hostConfig);
          if (!nextAdapter) throw new WorkflowEditError(missingBoardMessage(resolveBoardAdapterId(edit.manifest, boardContext.hostConfig)));
          if (nextAdapter.id !== currentBoard.adapterId) {
            const cards = await currentBoard.port.listCards(current.id, { includeArchived: false });
            if (!cards.ok) throw new WorkflowEditError(`Cannot verify the current board: ${failureText(cards)}`);
            if (cards.value.some((card) => asRecord(card.metadata)?.archivedAt === undefined &&
              card.status !== "done" && card.status !== "cancelled")) {
              throw new WorkflowEditError("Finish or archive the remaining cards before switching board adapters.");
            }
          }
          await writeWithWorkflowScheduleCleanup(ctx.run, current, edit.manifest, (cleanup) =>
            writeManifest(manifestPath, edit.manifest, {
              actor: "tab", workboard: currentBoard.port, ...(readDigest ? { baseDigest: readDigest } : {}), ...cleanup,
            }));
        }
      } catch (error) {
        await rollbackSkin?.().catch(() => {});
        if (error instanceof ManifestConflictError) return refuseStale();
        if (error instanceof WorkflowEditError) {
          json(res, 409, cors, { ok: false, errors: [error.message], nonce: nonces.mint(scope()) });
          return true;
        }
        return answerFailure(res, cors, ctx.warn, "The squad was not saved", error, { nonce: nonces.mint(scope()) });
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
      const docFailures = cleanupOnly ? [] : (await syncSquadMemberDocs(edit.manifest, () => ctx.deps.readHostConfig?.() ?? ctx.deps.hostConfig)).failures;
      for (const failure of docFailures) ctx.warn(`clawsquads: member docs not updated: ${failure}`);
      if (workflowId && proposalId && edited) {
        const onDisk = await readSquadManifest(manifestPath).catch(() => undefined);
        if (cleanupOnly && (!onDisk || !isDeepStrictEqual(current, onDisk) ||
            (readDigest && manifestReadDigest(onDisk) !== readDigest))) return refuseStale();
        const saved = onDisk?.workflows?.find((workflow) => workflow.id === workflowId);
        if (!saved || workflowRevision(saved) !== workflowRevision(edited) ||
            !await workflowProposals.remove(current.id, workflowId, { proposalId, saved }).catch(() => false)) {
          json(res, 409, cors, { ok: false, errors: ["Manifest written. The proposal could not be verified. Refresh before retrying."], nonce: nonces.mint(scope()) });
          return true;
        }
      }
      const identityErrors = cleanupOnly ? [] : await syncStandingIdentity(ctx, current, edit.manifest, provisioned, parsed.editMember);
      if (!cleanupOnly) {
        const previous = new Map(current.ephemerals.map((profile) => [profile.id, profile.identity]));
        for (const profile of edit.manifest.ephemerals) {
          if (!hasEphemeralBacking(profile)) continue;
          const prev = previous.get(profile.id);
          const name = profile.identity?.name !== prev?.name ? profile.identity?.name : undefined;
          const emoji = profile.identity?.emoji !== prev?.emoji ? profile.identity?.emoji : undefined;
          if (name || emoji) await syncBackingIdentity(edit.manifest, profile.id, { name, emoji }, ctx.deps.mutateConfig);
        }
      }
      // Built from the edit just applied, not a re-read through the registry: the write above
      // already put it on disk, but the snapshot the caller sees should not depend on a second
      // round-trip through the (now-invalidated) manifest cache.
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
        json(res, 502, cors, {
          ok: false, code: "model-sync", nonce, snapshot,
          errors: ["Squad saved. OpenClaw model update failed.", modelError, ...identityErrors],
        });
      } else if (identityErrors.length) {
        json(res, 502, cors, {
          ok: false, code: "identity-sync", nonce, snapshot,
          errors: ["Squad saved. Retry the save to sync identities with OpenClaw.", ...identityErrors],
        });
      } else {
        const warnings = docFailures.map((failure) => `Saved. Member docs not updated: ${failure}`);
        json(res, 200, cors, { ok: true, nonce, snapshot, ...(warnings.length ? { warnings } : {}) });
      }
      return true;
      });
  };
}
