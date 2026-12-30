import fs from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import path from "node:path";

import type { OpenClawPluginApi } from "../../../api.js";
import { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation";
import { createBindAllowlistProbe } from "../../host/host-config-schema.js";
import { createGatewayRpcCaller } from "../../runners/gateway-rpc.js";
import { createLedgerSampler } from "../../ledger/sampler.js";
import { openLedger, resolveLedgerPath } from "../../ledger/store.js";
import type { SquadManifest } from "../../manifest/squad-manifest.js";
import { openclawCliRunner, readProfileFlag } from "../../runners/claws-add-runner.js";
import { setMemberIdentity } from "../../runners/identity-set.js";
import { patchHasPendingBindAllowlist } from "../../squad/squad-config-patch.js";
import { createSquadProposalStore, resolveSquadProposalsDir } from "../../squad/proposals/squad-proposals.js";
import type { SquadEntry } from "../../squad/squad-registry.js";
import { createSquadUpOps } from "../../squad/lifecycle/squad-up-exec.js";
import { listPresetSummaries, type PresetSummary } from "../../templates/presets.js";
import { createSquadCard, upsertBoard as upsertWorkboardBoard } from "../../workboard/workboard-runner.js";
import { createWorkflowProposalStore, resolveWorkflowProposalsDir } from "../../workflow/workflow-proposals.js";
import { listArchetypes } from "../data/archetypes.js";
import { createAgentSkillsCache, SKILLS_TTL_MS } from "../data/catalog.js";
import { createJobStore } from "../data/stores/job-store.js";
import { createCampStore } from "../data/stores/camp-store.js";
import { createLastSquadStore } from "../data/stores/last-squad.js";
import { hostPort } from "../../host/host.js";
import { createNonceStore } from "../data/stores/nonce-store.js";
import { resolveMemberAvatar } from "../identity/identity-avatar.js";
import { writeManifestAtomic, writeSkinAtomic } from "../../manifest/manifest-write.js";
import { squadListItems, type PanelSnapshot } from "../panel/panel-data.js";
import { NativeVoiceSetup } from "../../host/native-voice-setup.js";
import { loadVoiceData } from "../voice/voice-data.js";
import { READ_TOKEN_MAX_PER_KEY, READ_TOKEN_TTL_MS } from "./constants.js";
import { createKeyedMutex, createSingleFlight } from "../../util/concurrency.js";
import type { ControlUiPanelDeps } from "./types.js";
import { readPageFor, readWikiFor } from "./wiki-reader.js";

/** The stores, runners and host ports behind the panel, each the injected one or its default. */
export function createPanelWiring(api: OpenClawPluginApi, deps: ControlUiPanelDeps) {
  const run = deps.run ?? openclawCliRunner();
  const callGateway = deps.callGateway ?? createGatewayRpcCaller({ run, useDirect: deps.run === undefined });
  // On a real gateway the board's card list and agent skills use in-process calls, never new CLI processes.
  const directGateway = deps.callGateway ?? (deps.run === undefined ? callGateway : undefined);
  let wikiHostConfig: unknown = deps.hostConfig;
  const readHostConfig = deps.readHostConfig ?? (() => wikiHostConfig);
  const host = deps.host ?? hostPort(run, { callGateway: directGateway, readHostConfig });
  const agentSkillsCache = createAgentSkillsCache(SKILLS_TTL_MS, host.agentSkills);
  const readAgentSkills = agentSkillsCache.get;
  const ledger = deps.ledger ?? openLedger(resolveLedgerPath({ ledgerPath: deps.ledgerPath }));
  // One sampler for the process: its failed-card backoff and once-per-start stamp live across polls.
  const lastSquad = createLastSquadStore(
    deps.lastSquadPath ?? path.join(path.dirname(resolveLedgerPath({ ledgerPath: deps.ledgerPath })), "panel-last-squad.json"),
  );
  const camp = createCampStore(
    deps.campPath ?? path.join(path.dirname(deps.lastSquadPath ?? resolveLedgerPath({ ledgerPath: deps.ledgerPath })), "panel-camp.json"),
    (reason) => api.logger?.warn?.(`clawsquads: the camp is not saved: ${reason}`),
  );
  const workflowProposals =
    deps.workflowProposals ??
    createWorkflowProposalStore(
      deps.workflowProposalsDir ?? resolveWorkflowProposalsDir({ ledgerPath: deps.ledgerPath }),
      undefined,
      ledger,
    );
  const sampler = createLedgerSampler({ run, registry: deps.registry, store: ledger, now: Date.now, readFile: (path) => fs.readFile(path), skillFiles: host.agentSkillFiles });
  const archetypes = deps.archetypes ?? listArchetypes;
  const nonces = deps.nonces ?? createNonceStore();
  const jobs = deps.jobs ?? createJobStore();
  const acceptsBindAllowlist = deps.hostAcceptsBindAllowlist ?? createBindAllowlistProbe(run, directGateway, readHostConfig);
  const squadUp =
    deps.squadUp ??
    createSquadUpOps({
      registry: deps.registry,
      readHostConfig,
      runClawCommand: run,
      mutateConfig: deps.mutateConfig ?? mutateConfigFile,
      canWriteBindAllowlist: async (patch) =>
        patchHasPendingBindAllowlist(patch) && (await acceptsBindAllowlist()),
      ledger,
      logger: { info: (message) => api.logger?.info?.(message) },
    });
  const readTokens = deps.readTokens ?? createNonceStore({ ttlMs: READ_TOKEN_TTL_MS, max: READ_TOKEN_MAX_PER_KEY });
  const writeManifest = deps.writeManifest ?? writeManifestAtomic;
  const writeSkin = deps.writeSkin ?? writeSkinAtomic;
  const mkdir = deps.mkdir ?? ((dir: string) => fs.mkdir(dir, { recursive: true }));
  const hostIdentity = deps.hostIdentity ?? (() => undefined);
  const resolveAvatar =
    deps.resolveAvatar ??
    ((params: { manifest: SquadManifest; manifestPath: string; memberId: string }) =>
      resolveMemberAvatar(params, { readFile: fs.readFile, stat: fs.stat, hostIdentity }));
  const identitySet = deps.identitySet ?? setMemberIdentity;
  const createCard = deps.createCard ?? createSquadCard;
  const createLinkedCard = deps.createLinkedCard ?? createSquadCard;
  const upsertBoardAction = deps.upsertBoard ?? upsertWorkboardBoard;
  const readWiki = readWikiFor(readHostConfig);
  const readPage = deps.readPage ?? readPageFor(readHostConfig);
  const registry = deps.registry;
  // One capability scope per install: a page the operator loaded may read and edit any of its
  // squads; the squad a write touches is named in the body and resolved through the registry.
  const scope = () => registry.squadsDir;
  const items = () => squadListItems(registry.list());
  const squadProposalStore = deps.squadProposals ?? createSquadProposalStore(resolveSquadProposalsDir(registry.squadsDir));
  // Cached for the process: the bundled presets never change while the gateway runs, so every
  // snapshot build reuses the one read instead of re-listing and re-parsing the presets/ directory.
  let presetsCache: Promise<PresetSummary[]> | undefined;
  const presets = () => (presetsCache ??= listPresetSummaries());
  const runtimeProfile = deps.runtimeProfile ?? readProfileFlag(process.argv) ?? process.env.OPENCLAW_PROFILE ?? "default";
  const nativeVoiceSetup = deps.nativeVoiceSetup ?? new NativeVoiceSetup(run,
    deps.nativeVoiceStatePath ?? path.join(path.dirname(deps.lastSquadPath ?? resolveLedgerPath({ ledgerPath: deps.ledgerPath })), "voice-setups.json"),
    runtimeProfile, undefined, host.agentEntries, directGateway);
  const getVoices = (manifest: SquadManifest) => loadVoiceData(manifest, nativeVoiceSetup, { profile: runtimeProfile, hostConfig: deps.readHostConfig?.() ?? deps.hostConfig });
  const squadWriteMutex = deps.squadWriteMutex ?? createKeyedMutex();
  const workflowRunFlight = createSingleFlight();
  return {
    run,
    callGateway,
    directGateway,
    host,
    agentSkillsCache,
    readAgentSkills,
    readHostConfig,
    ledger,
    lastSquad,
    camp,
    workflowProposals,
    sampler,
    archetypes,
    nonces,
    jobs,
    squadUp,
    readTokens,
    writeManifest,
    writeSkin,
    mkdir,
    hostIdentity,
    resolveAvatar,
    identitySet,
    createCard,
    createLinkedCard,
    upsertBoardAction,
    readWiki,
    readPage,
    registry,
    scope,
    items,
    squadProposalStore,
    presets,
    runtimeProfile,
    nativeVoiceSetup,
    getVoices,
    squadWriteMutex,
    workflowRunFlight,
    setWikiHostConfig: (config: unknown): void => { wikiHostConfig = config; },
  };
}

export type PanelWiring = ReturnType<typeof createPanelWiring>;

/** Which squad a request names, whether it may read, and the capabilities a snapshot carries. */
export function createPanelAccess(wiring: PanelWiring, deps: ControlUiPanelDeps) {
  const { registry, scope, nonces, readTokens } = wiring;
  /** The squad a request names, or the first parsed one. `unknown` when nothing there answers to
   * that id at all; `broken` when it does, but its manifest never parsed. */
  const select = (requested: string | null): { entry?: SquadEntry; unknown?: string; broken?: SquadEntry } => {
    if (requested !== null && requested !== "") {
      const found = registry.get(requested);
      if (!found) return { unknown: requested };
      if (found.manifest === null) return { broken: found };
      return { entry: found };
    }
    const first = registry.list().find((entry) => entry.manifest !== null);
    return first ? { entry: first } : {};
  };
  /** The reason text `select()`'s result explains to the operator; `undefined` when a squad was found. */
  const reasonFor = (picked: { unknown?: string; broken?: SquadEntry }): string | undefined => {
    if (picked.unknown !== undefined) return `unknown squad ${JSON.stringify(picked.unknown)}`;
    if (picked.broken) return `squad ${JSON.stringify(picked.broken.id)} is broken: ${picked.broken.parseError}`;
    return undefined;
  };
  const readAllowed = (req: IncomingMessage, url: URL): boolean =>
    req.headers.origin === undefined || readTokens.peek(scope(), url.searchParams.get("token") ?? "");
  const stamp = (snapshot: PanelSnapshot) => {
    snapshot.nonce = nonces.mint(scope());
    if (snapshot.configured && deps.runtimeProfile === "preview") snapshot.readOnly = true;
    snapshot.readToken = readTokens.mint(scope());
    return snapshot;
  };
  return { select, reasonFor, readAllowed, stamp };
}
