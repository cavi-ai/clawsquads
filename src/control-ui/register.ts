// Wires the ClawSquads control-UI tab into the host: a gateway HTTP route that serves the panel,
// and a "tab" control-UI descriptor that points the sidebar at it. The Control UI renders the
// descriptor's path in a sandboxed frame, so the plugin owns the panel's content end to end.
//
// The same gateway-authenticated route serves four shapes: a plain GET returns the HTML shell with
// the initial snapshot embedded, `?live=1` returns just the live-data JSON the page polls for
// gateway roster, Workboard cards, and usage, `?avatar=<memberId>` streams one member's avatar
// bytes, and `?library=1[&page=<vault-relative path>]` returns the LIBRARY view's snapshot (memory
// scopes, shared files, the squad's wiki slice, the orbital layout) or one wiki page's body — the
// frame re-fetches these without a full reload.

import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs/promises";

import type { OpenClawPluginApi } from "../../api.js";
import type { PanelActionDeps } from "../actions/types.js";
import type { CardDecision } from "../workboard/card-outcome.js";
import { SQUAD_NOTICE_TYPE, SQUAD_NOTICE_VIEW_VERSION } from "../workboard/notice-format.js";
import { CLIP_PATH, createClipHandler } from "../clip/route.js";
import { listHostAgentsFromConfig } from "../host/host-roster.js";
import type { BlockedAllow } from "../host/openshell/openshell-ask.js";
import { listFirstClassMembers, type SquadManifest } from "../manifest/squad-manifest.js";
import { buildDoctorContext, syncDoctorFields } from "../squad/health/squad-doctor.js";
import { doctorContextFrom } from "../squad/squad-registry.js";
import { SKILLS_TTL_MS } from "./data/catalog.js";
import { WORKSHOP_TTL_MS } from "./data/views/workshop-view.js";
import type { InferenceDeps } from "./inference/inference.js";
import { LIBRARY_TTL_MS } from "./library/library-data.js";
import type { ReviewGate } from "../notifications.js";
import { createActionPostHandler } from "./register/action-handler.js";
import { lastAssistantAnswer } from "./register/card-detail.js";
import {
  ASYNC_PANEL_ACTIONS,
  CATALOG_TTL_MS,
  LIVE_TTL_MS,
  MAX_EDIT_BODY_BYTES,
  PANEL_ACTION_PATH,
  PANEL_MANIFEST_PATH,
  PANEL_PATH,
  READ_TOKEN_MAX_PER_KEY,
  READ_TOKEN_TTL_MS,
} from "./register/constants.js";
import { createPanelGetHandler } from "./register/get-handler.js";
import { registerSquadGatewayMethods, type SquadGatewayMethodDeps } from "./gateway-methods.js";
import { runBoardWrite } from "./gateway-board-actions.js";
import { runGuardAllow } from "./guard-allow.js";
import { readCorsFor } from "./register/http-helpers.js";
import { fail, handlerError } from "../values.js";
import { createSnapshotFor } from "./register/panel-request.js";
import { createManifestPostHandler } from "./register/manifest-handler.js";
import { createPanelReaders } from "./register/panel-readers.js";
import { createPanelViews, type PanelViews } from "./register/panel-views.js";
import { createPanelAccess, createPanelWiring, type PanelWiring } from "./register/panel-wiring.js";
import type { ControlUiPanelDeps, PanelRouteContext } from "./register/types.js";

export {
  ASYNC_PANEL_ACTIONS,
  CATALOG_TTL_MS,
  lastAssistantAnswer,
  LIBRARY_TTL_MS,
  LIVE_TTL_MS,
  MAX_EDIT_BODY_BYTES,
  PANEL_ACTION_PATH,
  PANEL_MANIFEST_PATH,
  PANEL_PATH,
  READ_TOKEN_MAX_PER_KEY,
  READ_TOKEN_TTL_MS,
  SKILLS_TTL_MS,
  syncDoctorFields,
  WORKSHOP_TTL_MS,
};
export type { ControlUiPanelDeps };

function inferenceDepsFor(wiring: PanelWiring, views: PanelViews, deps: ControlUiPanelDeps, ownRootRequests: () => number) {
  const { run, mkdir, setWikiHostConfig } = wiring;
  const { refreshHostModels, expireCatalog } = views;
  return (squadId?: string): InferenceDeps => ({
    run,
    callGateway: wiring.directGateway,
    recheckModels: async () => {
      const result = await refreshHostModels();
      expireCatalog();
      return result;
    },
    dirState: async (p) => {
      try {
        return (await fs.stat(p)).isDirectory() ? "dir" : "file";
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === "ENOENT") return "missing";
        throw error;
      }
    },
    mkdir,
    runningSquadsDir: deps.registry.squadsDir,
    ownRootRequests,
    memberIds: () => {
      const manifest = squadId ? deps.registry.get(squadId)?.manifest : undefined;
      return manifest ? listFirstClassMembers(manifest).map((m) => m.id) : [];
    },
    onWikiConfig: (config) => {
      setWikiHostConfig(config);
    },
  });
}

function createPanelRouteRegistrar(api: OpenClawPluginApi) {
  // Only the request carrying a write can be discounted. Other tabs count as active work,
  // and detached jobs can outlive the HTTP request whose async context they inherit.
  const currentRequest = new AsyncLocalStorage<{ active: boolean }>();
  const registerPanelRoute = (route: Parameters<typeof api.registerHttpRoute>[0]): void => {
    const handler = route.handler;
    api.registerHttpRoute({
      ...route,
      handler: async (...args: Parameters<typeof handler>) => {
        const request = { active: true };
        try {
          return await currentRequest.run(request, () => handler(...args));
        } catch (error) {
          // Keep failures readable in the panel, including when it runs in a cross-origin frame.
          const [req, res] = args;
          if (res.headersSent) throw error;
          api.logger?.error?.(`clawsquads panel ${req.method ?? "GET"} ${route.path} failed: ${formatErrorMessage(error)}`);
          res.writeHead(500, { ...readCorsFor(req), "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
          res.end(JSON.stringify(fail(handlerError("The panel could not answer", error))));
          return true;
        } finally {
          request.active = false;
        }
      },
    });
  };
  return { registerPanelRoute, ownRootRequests: () => currentRequest.getStore()?.active ? 1 : 0 };
}

function followSessionTranscripts(api: OpenClawPluginApi, panelGet: ReturnType<typeof createPanelGetHandler>): void {
  if (api.registrationMode === "full" && api.runtime.events?.onSessionTranscriptUpdate) {
    let unsubscribe: (() => void) | undefined;
    api.on("gateway_start", () => {
      unsubscribe?.();
      unsubscribe = api.runtime.events.onSessionTranscriptUpdate((event) =>
        panelGet.invalidateAnswers(event.target?.sessionKey ?? event.sessionKey));
    });
    api.on("gateway_stop", () => {
      unsubscribe?.();
      unsubscribe = undefined;
      panelGet.invalidateAnswers();
    });
  }
}

// The first open of the tab waits seconds on the live and catalog builds. Build them for the
// squad the page will open on once the gateway is serving: at registration the host is still
// booting (each build is several host CLI calls that slow the boot and see no gateway). The
// builds run one after the other (the host CLI is slower when calls overlap), live first.
// The hook returns at once; failures are swallowed and logged once.
function prewarmPanel(
  api: OpenClawPluginApi,
  views: Pick<ReturnType<typeof createPanelAccess>, "select"> & Pick<PanelWiring, "lastSquad"> & Pick<PanelViews, "getLive" | "getCatalog">,
): void {
  const { select, lastSquad, getLive, getCatalog } = views;
  api.on("gateway_start", () => {
    void (async () => {
      const remembered = select(await lastSquad.read());
      const target = (remembered.entry ?? select(null).entry)?.manifest;
      if (!target) {
        api.logger?.info?.("clawsquads: panel prewarm skipped (no squad configured)");
        return;
      }
      const t0 = Date.now();
      await getLive(target);
      const t1 = Date.now();
      await getCatalog(target);
      api.logger?.info?.(`clawsquads: panel prewarm ${target.id}: live ${t1 - t0}ms, catalog ${Date.now() - t1}ms`);
    })().catch((error: unknown) => {
      api.logger?.warn?.(`clawsquads: panel prewarm failed: ${formatErrorMessage(error)}`);
    });
  });
}

function registerPanelDescriptors(api: OpenClawPluginApi): void {
  api.session.controls.registerControlUiDescriptor({
    id: "clawsquads",
    surface: "tab",
    label: "ClawSquads",
    group: "control",
    path: PANEL_PATH,
    // "users" is one of the host's known sidebar icon names (ui/src/components/icons.ts); an
    // unknown name would just fall back to a generic icon, so this squad-of-agents tab claims it.
    icon: "users",
  });
  api.session.controls.registerControlUiDescriptor({
    id: "squad-overview",
    surface: "widget",
    label: "Squad overview",
    requiredScopes: ["operator.read"],
  });
  api.session.controls.registerControlUiDescriptor({
    id: "workflow-dag",
    surface: "widget",
    label: "Workflow DAG",
    requiredScopes: ["operator.read"],
  });
  api.session.controls.registerControlUiDescriptor({
    id: SQUAD_NOTICE_TYPE,
    surface: "inline",
    version: SQUAD_NOTICE_VIEW_VERSION,
    label: "Squad update",
    requiredScopes: ["operator.read"],
  });
}

export function registerControlUiPanel(api: OpenClawPluginApi, deps: ControlUiPanelDeps) {
  const wiring = createPanelWiring(api, deps);
  const { run, callGateway, directGateway, readAgentSkills, readHostConfig, ledger, lastSquad, camp, workflowProposals } = wiring;
  const { archetypes, nonces, jobs, squadUp, readTokens, writeManifest, writeSkin, mkdir, hostIdentity, resolveAvatar } = wiring;
  const { identitySet, createCard, createLinkedCard, upsertBoardAction, readPage, registry, scope, items, squadProposalStore } = wiring;
  const { presets, nativeVoiceSetup, getVoices, squadWriteMutex, workflowRunFlight } = wiring;
  const { select, reasonFor, readAllowed, stamp } = createPanelAccess(wiring, deps);
  const views = createPanelViews(wiring, deps);
  const { workshop, expireWorkshop, getWorkshop, liveCache, getLive, expireLive, hostAgentsFor, getLiveExtras } = views;
  const { getLibrary, expireLibrary, resetLibraryCache, getCatalog, expireCatalog, peekHostModels } = views;
  const { expireAgentSkills, invalidateSkillViews, checkSources } = views;
  const { doctorFor, workflowProposalsFor, skillChangesFor, workflowGradesFor } = createPanelReaders(wiring, deps);
  const { registerPanelRoute, ownRootRequests } = createPanelRouteRegistrar(api);
  const inferenceDeps = inferenceDepsFor(wiring, views, deps, ownRootRequests);

  const ctx: PanelRouteContext = {
    warn: (message) => api.logger?.warn?.(message),
    deps,
    run,
    registry,
    scope,
    items,
    squadProposalStore,
    workflowProposals,
    workshop,
    workshopMode: deps.workshopMode ?? "propose",
    getWorkshop,
    expireWorkshop,
    readAgentSkills,
    expireAgentSkills,
    directGateway,
    lastSquad,
    camp,
    nonces,
    readTokens,
    jobs,
    squadUp,
    ledger,
    writeManifest,
    writeSkin,
    mkdir,
    resolveAvatar,
    identitySet,
    createCard,
    createLinkedCard,
    upsertBoardAction,
    getLive,
    expireLive,
    expireBoard: views.expireBoard,
    getLiveExtras,
    callGateway,
    getCatalog,
    modelLocality: () => {
      checkSources(null);
      return views.modelLocality();
    },
    expireCatalog,
    getLibrary,
    expireLibrary,
    resetLibraryCache,
    readPage,
    inferenceDeps,
    doctorFor,
    saveDoctor: async (id, refreshModels) => {
      const hostConfig = readHostConfig();
      const hostAgents = listHostAgentsFromConfig(hostConfig) ?? undefined;
      const cached = refreshModels ? undefined : peekHostModels();
      const modelsFull = cached?.ok && cached.data.length ? cached.data.map(({ key, available, local }) => ({ key, available, local })) : undefined;
      const hostContext = await buildDoctorContext(run, {
        ...doctorContextFrom(registry, id), hostConfig, hostAgents, callGateway: directGateway,
        preparedOnly: !refreshModels,
        ...(modelsFull ? { modelsFull, models: modelsFull.map(({ key, available }) => ({ key, available })) } : {}),
      });
      return (manifest) => doctorFor(manifest, { hostContext });
    },
    workflowProposalsFor,
    select,
    reasonFor,
    readAllowed,
    stamp,
    nativeVoiceSetup,
    getVoices,
    hostIdentity,
    snapshotFor: createSnapshotFor({ deps, registry, items, archetypes, hostIdentity, presets, hostAgentsFor, doctorFor, skillChangesFor, workflowGradesFor, workflowProposalsFor, getVoices, readHostConfig }),
    ownRootRequests,
    squadWriteMutex,
    workflowRunFlight,
  };

  const panelGet = createPanelGetHandler(ctx);
  followSessionTranscripts(api, panelGet);
  registerPanelRoute({
    path: PANEL_PATH,
    auth: "gateway",
    match: "exact",
    handler: panelGet,
  });

  registerPanelRoute({
    path: PANEL_MANIFEST_PATH,
    auth: "plugin",
    match: "exact",
    handler: createManifestPostHandler(ctx),
  });

  registerPanelRoute({
    path: PANEL_ACTION_PATH,
    auth: "plugin",
    match: "exact",
    handler: createActionPostHandler(ctx),
  });

  if (deps.prewarm !== false) prewarmPanel(api, { select, lastSquad, getLive, getCatalog });

  const gatewayDeps: SquadGatewayMethodDeps = {
    readHostConfig, registry: deps.registry, ledger, workflowProposals, run,
    getLive: (manifest) => getLive(manifest, true),
    callGateway: directGateway, squadWriteMutex, checkBoard: deps.checkBoard,
    workboardSessionBoard: deps.workboardSessionBoard,
    ...(liveCache ? { getLiveCached: (manifest: SquadManifest) => {
      checkSources(manifest);
      return liveCache.peekFresh(manifest);
    } } : {}),
    expireLive: views.expireBoard, createCard, createLinkedCard, upsertBoard: upsertBoardAction, identitySet, memoryDir: deps.memoryDir,
  };
  // ClawClip: the extension's bearer token is checked by the gateway before this handler runs.
  api.registerHttpRoute({
    path: CLIP_PATH,
    auth: "gateway",
    match: "exact",
    handler: createClipHandler({
      registry: deps.registry,
      warn: (message) => api.logger?.warn?.(message),
      onWritten: (manifest) => expireLibrary(manifest),
      assign: async (manifest, member, task, notes, idempotencyKey, reconcile) => {
        const result = await runBoardWrite(gatewayDeps, manifest, "assign", { member, task, notes, labels: ["clip"] },
          { clipIngest: { idempotencyKey, reconcile } });
        return result.ok ? { ok: true, cardId: String(result.cardId) } : fail(...result.errors);
      },
    }),
  });

  registerSquadGatewayMethods(api, gatewayDeps);

  registerPanelDescriptors(api);
  return {
    invalidateSkillViews, expireLive: views.expireBoard,
    decideCard: (manifest: SquadManifest, decision: CardDecision, authorize: () => Promise<boolean>) =>
      runBoardWrite(gatewayDeps, manifest, decision.action, {
        cardId: decision.cardId, expectedUpdatedAt: decision.updatedAt,
      }, {}, authorize),
    approveGate: (manifest: SquadManifest, gate: ReviewGate) =>
      runBoardWrite(gatewayDeps, manifest, "workflow-approve", "runId" in gate
        ? { workflowId: gate.workflowId, stepId: gate.stepId, runId: gate.runId }
        : gate, { approvalVia: "prompt" }),
    denyGate: (manifest: SquadManifest, gate: ReviewGate) =>
      runBoardWrite(gatewayDeps, manifest, "workflow-approve", "runId" in gate
        ? { workflowId: gate.workflowId, stepId: gate.stepId, runId: gate.runId, approved: false, cancel: true }
        : { ...gate, approved: false, cancel: true }, { approvalVia: "prompt" }),
    approveWorkflow: (
      manifest: SquadManifest,
      args: Record<string, unknown>,
      authorizeAssignment?: NonNullable<PanelActionDeps["authorizeAssignment"]>,
    ) =>
      runBoardWrite(gatewayDeps, manifest, "workflow-approve", args,
        authorizeAssignment ? { authorizeAssignment } : {}),
    startWorkflow: (manifest: SquadManifest, workflowId: string, authorizeAssignment: NonNullable<PanelActionDeps["authorizeAssignment"]>) =>
      runBoardWrite(gatewayDeps, manifest, "workflow-start", { workflowId }, { authorizeAssignment }),
    allowBlocked: (manifest: SquadManifest, args: BlockedAllow) =>
      runGuardAllow({ ...gatewayDeps, writeManifest, readGuard: deps.readGuard, enforcement: deps.enforcement }, manifest, args),
  };
}
