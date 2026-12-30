import os from "node:os";

import type { PluginHookSkillChangedEvent, PluginHookSkillContext } from "../../../api.js";
import type { HostAgent } from "../../host/host-roster.js";
import type { ModelLocality } from "../../ledger/report.js";
import { invalidateBoardRead } from "../../host/host-port.js";
import { boardPortFor } from "../../workboard/adapters/index.js";
import { listHostAgentsFromConfig } from "../../host/host-roster.js";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import { nativeAgentIds } from "../../squad/squad-registry.js";
import { manifestReadDigest } from "../../manifest/squad-manifest-file.js";
import { resolveMemberWorkspace } from "../../host/member/member-folder.js";
import { reviewQueue } from "../../workboard/review-queue.js";
import { createWorkflowApplier } from "../../workflow/workflow-apply.js";
import { listWorkshop, type WorkshopDeps } from "../../workshop/workshop.js";
import { createWorkshopStore, resolveWorkshopDir } from "../../workshop/workshop-store.js";
import { buildCatalog, createCatalogCache, createHostModelsCache } from "../data/catalog.js";
import { loadCatalogModels, readConfigDefaults } from "../../host/catalog/host-catalog.js";
import { createWorkshopCache, WORKSHOP_TTL_MS } from "../data/views/workshop-view.js";
import { buildLiveData, createLiveDataCache, expireGuard } from "../data/live-data.js";
import { buildLibrarySnapshot, createLibraryCache, LIBRARY_TTL_MS } from "../library/library-data.js";
import { listDashboardsForManifest } from "../panel/dashboards.js";
import { buildDashboardSnapshot } from "../panel/panel-data.js";
import { createSwrCache } from "../data/stores/swr-cache.js";
import { CATALOG_TTL_MS, HOST_MODELS_TTL_MS, LIVE_TTL_MS } from "./constants.js";
import type { PanelWiring } from "./panel-wiring.js";
import type { ControlUiPanelDeps } from "./types.js";

const LIVE_EXTRAS_TTL_MS = 30_000;

function createWorkshopViews(wiring: PanelWiring, deps: ControlUiPanelDeps) {
  const { run, host, ledger, directGateway, readAgentSkills, workflowProposals, writeManifest } = wiring;
  const workshop: WorkshopDeps = {
    registry: deps.registry,
    sources: {
      run, ledger, activity: ledger, callGateway: directGateway, readHostConfig: wiring.readHostConfig, readAgentSkills, listAgents: host.listAgents,
      squadAgents: () => deps.registry.list().flatMap((entry) => (entry.manifest ? nativeAgentIds(entry.manifest) : [])),
    },
    proposals: workflowProposals,
    store: createWorkshopStore(deps.workshopDir ?? resolveWorkshopDir({ ledgerPath: deps.ledgerPath })),
    readHostConfig: wiring.readHostConfig,
    apply: deps.applyWorkflow ?? createWorkflowApplier({
      registry: deps.registry,
      run,
      write: writeManifest,
      workboardFor: (manifest) => boardPortFor(manifest, {
        run, callGateway: directGateway, hostConfig: wiring.readHostConfig(), openclawWorkboard: deps.host?.workboard, readOnly: true,
      }),
      readHostConfig: wiring.readHostConfig,
    }),
    actor: "tab",
    onMutated: (squadId) => workshopCache.expire(squadId),
  };
  const workshopCache = createWorkshopCache(WORKSHOP_TTL_MS, (manifest) => listWorkshop(workshop, manifest));
  const expireWorkshop = workshopCache.expire;
  return { workshop, workshopCache, expireWorkshop };
}

function createLiveViews(wiring: PanelWiring, deps: ControlUiPanelDeps, checkSources: (manifest: SquadManifest | null) => void, modelLocality: () => ModelLocality | undefined) {
  const { run, host, directGateway, readHostConfig, ledger, sampler, getVoices } = wiring;
  const liveCache = deps.getLive
    ? undefined
    : createLiveDataCache(LIVE_TTL_MS, (manifest) =>
      buildLiveData(
        manifest,
        Object.fromEntries(listFirstClassMembers(manifest).map((m) => [m.id, resolveMemberWorkspace(manifest, m.id)])),
        {
          run,
          workboard: boardPortFor(manifest, {
            run, callGateway: directGateway, hostConfig: readHostConfig(), openclawWorkboard: deps.host?.workboard,
            ledger, squadForMember: (id) => deps.registry.byMember(id)?.manifest, readOnly: true,
          }),
          onBoardRead: deps.onBoardRead,
          readHostAgents: host.listAgents,
          readLibraryConfig: host.libraryConfig,
          autoStamp: false,
          ledger: { store: ledger, sampler },
          modelLocality: modelLocality(),
          manifestPath: deps.registry.get(manifest.id)?.path,
          readWorkflowApprovals: (squad) => (ledger.unavailable ? [] : ledger.listWorkflowApprovals({ squad })),
          readReviews: (squad) => (ledger.unavailable ? [] : reviewQueue(ledger.listCardBranches({ squad }))),
          hostConfig: readHostConfig,
          ...(deps.probeImage ? { probeImage: deps.probeImage } : {}),
          ...(deps.probeOpenShell ? { probeOpenShell: deps.probeOpenShell } : {}),
          ...(deps.readGuard ? { readGuard: deps.readGuard } : {}),
        },
      ),
    );
  const readLive = deps.getLive ?? liveCache!;
  const getLive = (manifest: SquadManifest, fresh = false) => {
    checkSources(manifest);
    return fresh && liveCache ? liveCache.getFresh(manifest) : readLive(manifest);
  };
  const expireBoard = (manifest: SquadManifest): void => {
    if (wiring.directGateway) invalidateBoardRead(wiring.directGateway, manifest.id);
    readLive.expire?.(manifest);
  };
  const expireLive = (manifest: SquadManifest): void => {
    liveExtrasCache.expire(manifest.id);
    expireBoard(manifest);
  };
  // A host member's workspace comes from the live roster the cache already holds (prewarmed at
  // gateway start). A page load never starts a live build: before the first one, host members read
  // as unknown.
  const hostAgentsFor =
    (manifest: SquadManifest) =>
    async (): Promise<HostAgent[]> => {
      checkSources(manifest);
      const live = liveCache?.peekFresh(manifest);
      if (!live) throw new Error("host roster not loaded yet");
      if (!live.gateway.ok) throw new Error(live.gateway.reason);
      return Object.entries(live.gateway.data)
        .filter(([, entry]) => entry.known)
        .map(([id, entry]) => ({ id, ...(entry.workspace ? { workspace: entry.workspace } : {}), ...(entry.model ? { model: entry.model } : {}) }));
    };
  const extrasManifests = new Map<string, SquadManifest>();
  const liveExtrasCache = createSwrCache(
    LIVE_EXTRAS_TTL_MS,
    async (id) => {
      const manifest = extrasManifests.get(id)!;
      const [{ dashboards: defs }, dashboardSnapshot, voices] = await Promise.all([
        listDashboardsForManifest(manifest),
        buildDashboardSnapshot(manifest, deps.memoryDir),
        getVoices(manifest),
      ]);
      dashboardSnapshot.voices = voices;
      return { defs, dashboardSnapshot, voices };
    },
    Date.now,
    undefined,
    LIVE_EXTRAS_TTL_MS,
  );
  const getLiveExtras = (manifest: SquadManifest) => {
    checkSources(manifest);
    extrasManifests.set(manifest.id, manifest);
    return liveExtrasCache.get(manifest.id);
  };
  return { liveCache, readLive, getLive, expireBoard, expireLive, hostAgentsFor, getLiveExtras };
}

function createLibraryViews(wiring: PanelWiring, deps: ControlUiPanelDeps, checkSources: (manifest: SquadManifest | null) => void) {
  const { readWiki } = wiring;
  const newLibraryCache = () =>
    createLibraryCache(LIBRARY_TTL_MS, (manifest, obsidian) => buildLibrarySnapshot({ manifest, obsidian, memoryDir: deps.memoryDir, readWiki }));
  let libraryCache = newLibraryCache();
  const getLibrary = (manifest: SquadManifest) => {
    checkSources(manifest);
    return (deps.getLibrary ?? libraryCache)(manifest);
  };
  const expireLibrary = (manifest: SquadManifest): void => { libraryCache.expire(manifest); };
  return { getLibrary, expireLibrary, resetLibraryCache: () => { libraryCache = newLibraryCache(); } };
}

function createCatalogViews(wiring: PanelWiring, deps: ControlUiPanelDeps, checkSources: (manifest: SquadManifest | null) => void) {
  const { run, directGateway, readHostConfig, registry, items, presets, archetypes, readAgentSkills } = wiring;
  // Built for the whole install, not one squad: the ADD wizard's host agents/models/skills exist
  // before any squad does, so the cache key is the viewed squad's id, "" when none is configured.
  // OpenClaw owns the prepared catalog. Join concurrent requests, keeping only the assembled picker.
  const modelSource = () => {
    // A report needs only the last known endpoint locations. Never refresh the picker on a poll
    // or reuse this snapshot for routing. Reset it with the host source on config changes.
    let locality: ModelLocality | undefined;
    const cache = createHostModelsCache(directGateway ? 0 : HOST_MODELS_TTL_MS, async () => {
      const config = readHostConfig();
      const defaults = readConfigDefaults(config);
      const agents = listHostAgentsFromConfig(config);
      const models = await loadCatalogModels(run, defaults ? Promise.resolve(defaults.modelDefaults) : undefined, undefined, {
        callGateway: directGateway, fallbackAgentId: agents?.find((a) => a.isDefault)?.id ?? agents?.[0]?.id,
      });
      locality = new Map(models.map(({ key, local }) => [key, local]));
      return models;
    });
    return { ...cache, locality: () => locality };
  };
  let hostModels = modelSource();
  const catalogCache = createCatalogCache(CATALOG_TTL_MS, async (key) => {
    const entry = key ? registry.get(key) : undefined;
    const catalogManifest = entry?.manifest ?? null;
    const squadMembers: Record<string, string[]> = {};
    for (const e of registry.list()) {
      if (e.manifest) squadMembers[e.id] = listFirstClassMembers(e.manifest).map((m) => m.id);
    }
    return buildCatalog(
      {
        manifest: catalogManifest,
        squads: items(),
        squadMembers,
        squadsDir: registry.squadsDir,
        home: os.homedir(),
        presets: await presets(),
      },
      { run, archetypes, models: () => hostModels.get(), readHostConfig, readAgentSkills },
    );
  });
  const expireCatalog = catalogCache.expireAll;
  let catalogRoster: string | undefined;
  const getCatalog = (manifest: SquadManifest | null) => {
    checkSources(manifest);
    const roster = JSON.stringify(registry.list().map((e) => [e.id, e.path, e.manifest && (manifestReadDigest(e.manifest) ?? e.manifest)]));
    if (catalogRoster !== roster) {
      catalogRoster = roster;
      expireCatalog();
    }
    return deps.getCatalog ? deps.getCatalog(manifest) : catalogCache.get(manifest?.id ?? "");
  };
  return {
    getCatalog,
    expireCatalog,
    resetHostModels: () => { hostModels = modelSource(); },
    peekHostModels: () => hostModels.peek(),
    modelLocality: () => hostModels.locality(),
    refreshHostModels: () => hostModels.refresh(),
  };
}

/** The cached views the panel reads, and the checks that expire them when their sources change. */
export function createPanelViews(wiring: PanelWiring, deps: ControlUiPanelDeps) {
  const { registry, agentSkillsCache, readHostConfig } = wiring;
  const { workshop, workshopCache, expireWorkshop } = createWorkshopViews(wiring, deps);
  const { getCatalog, expireCatalog, resetHostModels, peekHostModels, refreshHostModels, modelLocality } = createCatalogViews(wiring, deps, checkSources);
  const { liveCache, readLive, getLive, expireBoard, expireLive, hostAgentsFor, getLiveExtras } = createLiveViews(wiring, deps, checkSources, modelLocality);
  const { getLibrary, expireLibrary, resetLibraryCache } = createLibraryViews(wiring, deps, checkSources);
  const expireAgentSkills = (agentId: string): void => {
    agentSkillsCache.expire(agentId);
    expireCatalog();
    for (const entry of registry.list()) {
      if (entry.manifest && listFirstClassMembers(entry.manifest).some((member) => member.id === agentId)) expireWorkshop(entry.id);
    }
  };
  const invalidateSkillViews = (event: PluginHookSkillChangedEvent, hookCtx: PluginHookSkillContext): void => {
    const source = (event.after ?? event.before)?.source;
    if (hookCtx.agentId && source === "openclaw-workspace") {
      expireAgentSkills(hookCtx.agentId);
    } else {
      agentSkillsCache.expireAll();
      expireCatalog();
      for (const entry of registry.list()) expireWorkshop(entry.id);
    }
  };

  // The registry also observes CLI edits. Invalidate derived views before a cache hit, including
  // when the gateway swaps its runtime config without touching a squad's manifest.
  let configSnapshot = readHostConfig();
  const sources = new Map<string, string | SquadManifest>();
  function checkSources(manifest: SquadManifest | null) {
    const config = readHostConfig();
    if (configSnapshot !== config) {
      configSnapshot = config;
      agentSkillsCache.expireAll();
      resetHostModels();
      expireCatalog();
      for (const entry of registry.list()) if (entry.manifest) invalidateViews(entry.manifest);
    }
    if (!manifest) return;
    const digest = manifestReadDigest(manifest) ?? manifest;
    const previous = sources.get(manifest.id);
    sources.set(manifest.id, digest);
    if (previous && previous !== digest) invalidateViews(manifest);
  }
  function invalidateViews(manifest: SquadManifest) {
    expireLive(manifest);
    expireLibrary(manifest);
    expireWorkshop(manifest.id);
    if (deps.readGuard) expireGuard(deps.readGuard, manifest.id);
  }
  const getWorkshop = (manifest: SquadManifest, refresh?: boolean) => {
    checkSources(manifest);
    return workshopCache.get(manifest, refresh);
  };
  return {
    workshop,
    expireWorkshop,
    getWorkshop,
    liveCache,
    readLive,
    getLive,
    expireLive,
    expireBoard,
    hostAgentsFor,
    getLiveExtras,
    getLibrary,
    expireLibrary,
    resetLibraryCache,
    getCatalog,
    expireCatalog,
    peekHostModels,
    modelLocality,
    refreshHostModels,
    expireAgentSkills,
    invalidateSkillViews,
    checkSources,
  };
}

export type PanelViews = ReturnType<typeof createPanelViews>;
