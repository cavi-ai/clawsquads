import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { ServerResponse } from "node:http";
import { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation";
import { listDirectories } from "../../host/dir-listing.js";
import { type INFERENCE_ACTIONS, isInferenceAction, runInferenceAction } from "../inference/inference.js";
import { createSquad } from "../../squad/lifecycle/create-squad.js";
import { savedManifestDigest } from "../../manifest/manifest-write.js";
import { browseDir, runProposerGrant, runSquadProposalAction, runSystemAgentSetup, SQUAD_PROPOSAL_ACTIONS } from "../panel/panel-actions.js";
import { liveSwapRefusal } from "../../host/gateway-active-work.js";
import { handlerError } from "../../values.js";
import { answerFailure, denyNonce, json } from "./http-helpers.js";
import type { PanelActionBody, PanelActionReply, PanelRouteContext } from "./types.js";

// browse-dir is a read-only folder listing for the Browse buttons: it needs a live page nonce
// (peeked, not spent, so a page can list several folders on one nonce) but no squad, so the
// CREATE form can browse before a squad exists. It changes nothing, so it returns no snapshot.
// A refusal or a missing folder is an ordinary answer ({ ok: false }, HTTP 200), not a protocol
// error: live validation lists typed paths, and a 4xx would log a console error per blur.
async function answerBrowseDir(ctx: PanelRouteContext, parsed: PanelActionBody, res: ServerResponse, cors: Record<string, string>): Promise<true> {
  const { deps, nonces, scope } = ctx;
  if (typeof parsed.nonce !== "string" || !nonces.peek(scope(), parsed.nonce)) {
    return denyNonce(res, cors);
  }
  try {
    const listing = await browseDir(deps.listDir ?? listDirectories, parsed.args);
    json(res, 200, cors, listing);
  } catch (error) {
    answerFailure(res, cors, ctx.warn, "The folder was not listed", error);
  }
  return true;
}

// Library / squads folder / office inference needs no squad either. The status read is read-only
// (nonce peeked, like browse-dir); the three writes spend the nonce, name the config key they set
// in their reply, and mint a fresh one so the panel can keep going.
async function answerInferenceAction(ctx: PanelRouteContext, parsed: PanelActionBody, action: (typeof INFERENCE_ACTIONS)[number], res: ServerResponse, cors: Record<string, string>): Promise<true> {
  const { nonces, scope, inferenceDeps, resetLibraryCache } = ctx;
  const readOnly = action === "inference-status" || action === "gguf-search" || action === "models-recheck";
  const ok =
    typeof parsed.nonce === "string" &&
    (readOnly ? nonces.peek(scope(), parsed.nonce) : nonces.consume(scope(), parsed.nonce));
  if (!ok) {
    return denyNonce(res, cors);
  }
  try {
    const result = await runInferenceAction(inferenceDeps(typeof parsed.squad === "string" ? parsed.squad : undefined), action, parsed.args);
    if (!readOnly) resetLibraryCache();
    if (!result.ok) {
      json(res, readOnly ? 200 : 422, cors, { ok: false, errors: result.errors, ...(readOnly ? {} : { nonce: nonces.mint(scope()) }) });
      return true;
    }
    json(res, 200, cors, { ...result, ...(readOnly ? {} : { nonce: nonces.mint(scope()) }) });
  } catch (error) {
    answerFailure(res, cors, ctx.warn, "The inference action did not finish", error, readOnly ? {} : { nonce: nonces.mint(scope()) });
  }
  return true;
}

// create-squad names no existing squad — it makes one — so it is checked, and spends its
// nonce, before the handler's "unknown squad" lookup rather than after it.
async function answerCreateSquad(ctx: PanelRouteContext, parsed: PanelActionBody, res: ServerResponse, cors: Record<string, string>): Promise<true> {
  const { deps, run, registry, nonces, scope, lastSquad, stamp, snapshotFor } = ctx;
  if (typeof parsed.nonce !== "string" || !nonces.consume(scope(), parsed.nonce)) {
    return denyNonce(res, cors);
  }
  try {
    const created = await createSquad({ registry, run, hostConfig: deps.readHostConfig?.() ?? deps.hostConfig }, parsed.args);
    if (!created.ok) {
      json(res, 422, cors, { ok: false, errors: created.errors, findings: created.findings, nonce: nonces.mint(scope()) });
      return true;
    }
    // The create reply carries the new squad's snapshot, so the tab never fetches it through
    // `?snapshot=1&squad=`: record the pick here or a reload opens on the previous squad.
    await lastSquad.write(created.manifest.id);
    const snapshot = stamp(
      await snapshotFor({ manifest: created.manifest, manifestDigest: savedManifestDigest(created.manifest), manifestPath: created.manifestPath }),
    );
    json(res, 200, cors, { ok: true, findings: created.findings, nonce: snapshot.nonce, snapshot });
  } catch (error) {
    answerFailure(res, cors, ctx.warn, "The squad was not created", error, { nonce: nonces.mint(scope()) });
  }
  return true;
}

// squad-proposal-approve / -reject name a proposal, not a squad, so they too run before the squad lookup.
async function answerSquadProposal(ctx: PanelRouteContext, parsed: PanelActionBody, proposalAction: string, res: ServerResponse, cors: Record<string, string>): Promise<true> {
  const { deps, run, registry, nonces, scope, squadProposalStore, squadUp, ownRootRequests, lastSquad, stamp, snapshotFor, jobs } = ctx;
  if (typeof parsed.nonce !== "string" || !nonces.consume(scope(), parsed.nonce)) {
    return denyNonce(res, cors);
  }
  const executeProposal = async (): Promise<PanelActionReply> => {
    const result = await runSquadProposalAction(
      {
        proposals: squadProposalStore,
        proposalOutcome: deps.proposalOutcome,
        callGateway: ctx.directGateway,
        openclawWorkboard: deps.host?.workboard,
        registry,
        run,
        squadUp,
        liveSwapRefusal: () => liveSwapRefusal(run, ownRootRequests()),
        hostConfig: deps.readHostConfig ?? (() => deps.hostConfig),
      },
      proposalAction,
      parsed.args,
    );
    if (!result.ok) {
      return { status: 422, body: { ok: false, errors: result.errors, reviewRequired: result.reviewRequired, nonce: nonces.mint(scope()) } };
    }
    const createdEntry = typeof result.squad === "string" ? registry.get(result.squad) : undefined;
    const createdManifest = createdEntry?.manifest;
    if (!createdEntry || !createdManifest) {
      return { status: 200, body: { ...result, nonce: nonces.mint(scope()) } };
    }
    await lastSquad.write(createdManifest.id);
    const snapshot = stamp(
      await snapshotFor({ manifest: createdManifest, manifestPath: createdEntry.path }),
    );
    return { status: 200, body: { ...result, nonce: snapshot.nonce, snapshot } };
  };
  try {
    if (parsed.async === true && proposalAction === "squad-proposal-approve") {
      const proposalArgs = (parsed.args && typeof parsed.args === "object" ? parsed.args : {}) as { id?: unknown };
      const started = jobs.start(scope(), JSON.stringify([proposalAction, proposalArgs]), proposalAction, parsed.args, async () => {
        try {
          const { status, body } = await executeProposal();
          if (status === 200) return { ok: true, result: body };
          const errors = Array.isArray(body.errors) ? (body.errors as unknown[]).map(String) : [];
          return { ok: false, errors: errors.length ? errors : ["refused"], result: body };
        } catch (error) {
          ctx.warn(`clawsquads: The proposal was not handled: ${formatErrorMessage(error)}`);
          return { ok: false, errors: [handlerError("The proposal was not handled", error)], result: { nonce: nonces.mint(scope()) } };
        }
      });
      json(res, 202, cors, { ok: true, jobId: started.job.id, existing: started.existing, startedAt: started.job.startedAt, nonce: nonces.mint(scope()) });
      return true;
    }
    const { status, body } = await executeProposal();
    json(res, status, cors, body);
  } catch (error) {
    answerFailure(res, cors, ctx.warn, "The proposal was not handled", error, { nonce: nonces.mint(scope()) });
  }
  return true;
}

// proposer-grant and system-agent-setup name an agent, so they run before the squad lookup too.
async function answerAgentSetup(ctx: PanelRouteContext, parsed: PanelActionBody, res: ServerResponse, cors: Record<string, string>): Promise<true> {
  const { deps, run, nonces, scope, ownRootRequests, expireCatalog } = ctx;
  if (typeof parsed.nonce !== "string" || !nonces.consume(scope(), parsed.nonce)) {
    return denyNonce(res, cors);
  }
  try {
    const agentDeps = {
      run,
      mutateConfig: deps.mutateConfig ?? mutateConfigFile,
      liveSwapRefusal: () => liveSwapRefusal(run, ownRootRequests()),
      readHostConfig: deps.readHostConfig ?? (() => deps.hostConfig),
    };
    const result = parsed.action === "proposer-grant" ? await runProposerGrant(agentDeps, parsed.args) : await runSystemAgentSetup(agentDeps);
    if (result.ok) expireCatalog();
    json(res, result.ok ? 200 : 422, cors, { ...result, nonce: nonces.mint(scope()) });
  } catch (error) {
    answerFailure(res, cors, ctx.warn, "The agent was not set up", error, { nonce: nonces.mint(scope()) });
  }
  return true;
}

/** Answers an action that names no existing squad; false when the action is not one of those. */
export async function answerSquadlessAction(ctx: PanelRouteContext, parsed: PanelActionBody, res: ServerResponse, cors: Record<string, string>): Promise<boolean> {
  if (parsed.action === "browse-dir") {
    return answerBrowseDir(ctx, parsed, res, cors);
  }
  if (isInferenceAction(parsed.action)) {
    return answerInferenceAction(ctx, parsed, parsed.action, res, cors);
  }
  if (parsed.action === "create-squad") {
    return answerCreateSquad(ctx, parsed, res, cors);
  }
  if (typeof parsed.action === "string" && SQUAD_PROPOSAL_ACTIONS.has(parsed.action)) {
    return answerSquadProposal(ctx, parsed, parsed.action, res, cors);
  }
  if (parsed.action === "proposer-grant" || parsed.action === "system-agent-setup") {
    return answerAgentSetup(ctx, parsed, res, cors);
  }
  return false;
}
