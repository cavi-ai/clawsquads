// Runs the library commands: reads the host's Knowledge config, applies a plan through the host's
// config mutation, writes the squad's LIBRARY.md and gives each member a card to read it.

import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { squadBudgetRefusal } from "../ledger/member-budget.js";
import type { Ledger } from "../ledger/store.js";
import { configGet } from "../host/catalog/host-catalog.js";
import type { WorkboardPort } from "../host/host-port.js";
import { deletedHostAgentReason, hasSharedBind } from "../host/host-sandbox.js";
import { liveSwapRefusal } from "../host/gateway-active-work.js";
import { InvalidSeedPathError, seedFile, seedFileExists } from "../squad/lifecycle/squad-apply.js";
import { acpDispatchIssue } from "../squad/member-runtime.js";
import type { SquadManifest } from "../manifest/squad-manifest.js";
import { missingBoardMessage, resolveBoardAdapter, resolveBoardAdapterId, resolveBoardPort } from "../workboard/adapters/index.js";
import type { BoardAdapterRegistry } from "../workboard/board-adapter.js";
import { buildSquadCardSpec } from "../workboard/card-spec.js";
import {
  applyLibraryChanges,
  planLibrary,
  libraryMembers,
  planSwapsPlugin,
  type HostLibraryConfig,
  type LibraryChange,
  type LibraryStores,
  type LibraryMode,
  type LibraryPlan,
  type LibraryRefusal,
} from "./knowledge-setup.js";
import { asRecord, failureText, trimmedString } from "../values.js";

export const LIBRARY_CARD_TITLE = "Read the squad library guide";
export const LIBRARY_FILE = "LIBRARY.md";

type MutateConfig = (params: { mutate: (draft: Record<string, unknown>) => void }) => Promise<unknown>;

/** The three host keys the library touches, read through `config get`. */
export async function readHostLibraryConfig(run: ClawCommandRunner): Promise<HostLibraryConfig> {
  const [slot, enabled, stores] = await Promise.all([
    configGet(run, "plugins.slots.memory"),
    configGet(run, "plugins.entries.knowledge.enabled"),
    configGet(run, "plugins.entries.knowledge.config.stores"),
  ]);
  return libraryConfigFromValues(slot, enabled, stores);
}

function libraryConfigFromValues(slot: unknown, enabled: unknown, stores: unknown): HostLibraryConfig {
  if (slot != null && typeof slot !== "string") throw new Error("Invalid plugins.slots.memory value");
  if (enabled != null && typeof enabled !== "boolean") throw new Error("Invalid plugins.entries.knowledge.enabled value");
  if (stores != null) {
    const entries = asRecord(stores);
    if (!entries) throw new Error("Invalid plugins.entries.knowledge.config.stores value");
    for (const [key, value] of Object.entries(entries)) {
      const store = asRecord(value);
      if (!Array.isArray(store?.agents) || !store.agents.every(agent => typeof agent === "string")) {
        throw new Error(`Invalid plugins.entries.knowledge.config.stores.${key}.agents value`);
      }
      if (store.label !== undefined && typeof store.label !== "string") {
        throw new Error(`Invalid plugins.entries.knowledge.config.stores.${key}.label value`);
      }
    }
  }
  return {
    plugins: {
      ...(typeof slot === "string" ? { slots: { memory: slot } } : {}),
      entries: {
        knowledge: {
          ...(typeof enabled === "boolean" ? { enabled } : {}),
          ...(stores != null ? { config: { stores: stores as LibraryStores } } : {}),
        },
      },
    },
  };
}

/**
 * In-process equivalent of `readHostLibraryConfig(run)` backed by `api.config`.
 * Returns `null` when `hostConfig` has no `plugins` object so minimal configs fall back to CLI.
 */
export function hostLibraryConfigFromConfig(hostConfig: unknown): HostLibraryConfig | null {
  const plugins = asRecord(asRecord(hostConfig)?.plugins);
  if (!plugins) return null;
  const knowledge = asRecord(asRecord(plugins.entries)?.knowledge);
  return libraryConfigFromValues(asRecord(plugins.slots)?.memory, knowledge?.enabled, asRecord(knowledge?.config)?.stores);
}

export function libraryGuideText(manifest: SquadManifest, mode: LibraryMode): string {
  const squad = manifest.name ?? manifest.id;
  const where =
    mode === "team"
      ? "Every member of this squad reads and writes one shared library. What one member saves, the others find."
      : "Each member keeps its own isolated library. Nothing one member saves is visible to another; the librarian is the route to share a fact.";
  return [
    `# ${squad} library`,
    "",
    where,
    "",
    "## Before you start a card",
    "Search first. Call knowledge_lookup for an exact name, knowledge_grep for words, knowledge_recall for a summary of what the library holds on the subject. Cite what you find in your card comment.",
    "",
    "## What to remember",
    "Remember durable facts: decisions, constraints, names, numbers, and where they came from. Call knowledge_remember with the source and the exact passage that supports the claim. Never save a guess, an opinion of yours, or a status that will be stale tomorrow.",
    "",
    "## Team library or your own notes",
    mode === "team"
      ? "The team library holds what the whole squad needs to rely on: verified facts with a source. Your own workspace notes hold drafts, scratch work and anything unverified."
      : "Your own library holds what you learn on your cards. Anything the whole squad needs goes to the librarian as a promotion request.",
    "",
    "## Ask for a promotion",
    "To put a fact where the whole squad can use it, comment on the librarian's card or assign it a card that names the fact, its source and why others need it. The librarian checks the evidence, looks for a duplicate and publishes it.",
    "",
    "## Corrections",
    "A wrong record is corrected, never deleted. Tell the librarian which record and what the source says; it uses knowledge_correct or knowledge_supersede so the history stays.",
    "",
    "## Who the librarian is",
    "The librarian is the member that runs the library: Sage, from the librarian template, when the squad has one. Files and clips go to the librarian on a card; do not publish them yourself.",
    "",
    `The squad keeps ${LIBRARY_FILE} in its shared folder. Setup preserves your edits.`,
    "",
  ].join("\n");
}

type CardRow = {
  id?: unknown; title?: unknown; agentId?: unknown; agent?: unknown; status?: unknown;
  archived?: unknown; archivedAt?: unknown;
  metadata?: { archivedAt?: unknown; automation?: { idempotencyKey?: unknown } };
};

async function listBoardCards(port: WorkboardPort, boardId: string): Promise<CardRow[]> {
  const listed = await port.listCards(boardId);
  if (!listed.ok) throw new Error(failureText(listed));
  return listed.value;
}

function isOpenCard(row: CardRow): boolean {
  return row.status !== "done" && !row.archived && !row.archivedAt && row.metadata?.archivedAt === undefined;
}

export type LibraryCards = {
  created: { member: string; cardId: string }[];
  reused: { member: string; cardId: string }[];
  failed: { member: string; error: string }[];
};

export type PingMembersOptions = {
  ledger?: Ledger;
  callGateway?: GatewayRpcCaller;
  workboard?: WorkboardPort;
  boardRegistry?: BoardAdapterRegistry;
  boardStateDir?: string;
};

export async function pingMembers(
  manifest: SquadManifest,
  run: ClawCommandRunner,
  hostConfig?: unknown,
  options?: PingMembersOptions,
): Promise<LibraryCards> {
  const out: LibraryCards = { created: [], reused: [], failed: [] };
  const members = libraryMembers(manifest);
  const { port } = resolveBoardPort(manifest, {
    run,
    callGateway: options?.callGateway,
    hostConfig,
    workboard: options?.workboard,
    boardRegistry: options?.boardRegistry,
    stateDir: options?.boardStateDir,
  });
  let existing: CardRow[];
  try {
    existing = await listBoardCards(port, manifest.id);
  } catch (error) {
    const message = `could not read the board: ${formatErrorMessage(error)}`;
    out.failed.push(...members.map((member) => ({ member, error: message })));
    return out;
  }
  // The CLI and panel can both list the same board before either creates a card.
  // Workboard keeps keys even when a card is completed, renamed or archived.
  const keys = new Set(existing.map(card => card.metadata?.automation?.idempotencyKey));
  for (const member of members) {
    const open = existing.find(
      (row) => row.title === LIBRARY_CARD_TITLE && (row.agentId ?? row.agent) === member && isOpenCard(row),
    );
    if (open) {
      const cardId = trimmedString(open.id);
      if (cardId) out.reused.push({ member, cardId });
      else out.failed.push({ member, error: "Workboard returned a guide card without an ID." });
      continue;
    }
    // Guide cards go to the squad's own members, so no home squad elsewhere sets their budget.
    const issue = deletedHostAgentReason(hostConfig, member)
      ?? squadBudgetRefusal(manifest, options?.ledger, Date.now(), member, () => undefined)
      ?? await acpDispatchIssue(manifest, [member], hostConfig, "config");
    if (issue) {
      out.failed.push({ member, error: issue });
      continue;
    }
    const mounted = manifest.sandbox.enabled && hasSharedBind(hostConfig, member, manifest);
    const prefix = `clawsquads:guide:${member}:`;
    let attempt = 1;
    while (keys.has(prefix + attempt)) attempt++;
    const built = buildSquadCardSpec({
      manifest,
      member,
      task: LIBRARY_CARD_TITLE,
      idempotencyKey: prefix + attempt,
      notes: mounted
        ? `Read ${path.posix.join(manifest.sharedMount, LIBRARY_FILE)}: how this squad searches, remembers and promotes facts in its library.`
        : `Read ${LIBRARY_FILE} in the shared folder named in your Squad context. If no folder is listed, request the guide on this card.`,
    });
    if (!built.ok) {
      out.failed.push({ member, error: failureText(built) });
      continue;
    }
    const created = await port.createCard(built.spec);
    if (!created.ok) out.failed.push({ member, error: failureText(created) });
    else if (!created.value.cardId?.trim()) out.failed.push({ member, error: "The board returned a guide card without an ID." });
    else out.created.push({ member, cardId: created.value.cardId });
  }
  return out;
}

export type LibrarySetupResult = {
  squadId: string;
  mode: LibraryMode;
  storeKey?: string;
  applied: LibraryChange[];
  refusals: LibraryRefusal[];
  file?: { path: string; state: "written" | "kept" };
  cards?: LibraryCards;
};

export async function runLibrarySetup(input: PingMembersOptions & {
  manifest: SquadManifest;
  hostConfig?: unknown;
  mode: LibraryMode;
  switchMemory?: boolean;
  noPing?: boolean;
  /** The panel confirms a previously displayed plan. CLI setup is a single operation. */
  matchesPreview?: (plan: LibraryPlan) => boolean;
  /** The panel's guard discounts the HTTP request that is still carrying this write. */
  liveSwapRefusal?: () => Promise<string | undefined>;
  run: ClawCommandRunner;
  mutateConfig: MutateConfig;
}): Promise<LibrarySetupResult> {
  const { manifest, mode, run } = input;
  const plan: LibraryPlan = planLibrary({
    manifest,
    hostConfig: await readHostLibraryConfig(run),
    mode,
    switchMemory: input.switchMemory,
  });
  const base = { squadId: plan.squadId, mode, ...(plan.storeKey ? { storeKey: plan.storeKey } : {}) };
  if (input.matchesPreview && !input.matchesPreview(plan)) {
    return { ...base, applied: [], refusals: [{ code: "config-changed", message: "The squad or library settings changed. Review the changes before continuing." }] };
  }
  if (plan.refusals.length) return { ...base, applied: [], refusals: plan.refusals };
  if (!input.noPing && !input.workboard && !resolveBoardAdapter(manifest, input.hostConfig, input.boardRegistry)) {
    const message = missingBoardMessage(resolveBoardAdapterId(manifest, input.hostConfig));
    return { ...base, applied: [], refusals: [{ code: "missing-board", message }] };
  }

  const target = path.join(path.resolve(manifest.sharedDir), LIBRARY_FILE);
  // Catch a blocked guide before changing the host. The seed checks again after the mutation.
  try {
    await seedFileExists(target);
  } catch (error) {
    if (!(error instanceof InvalidSeedPathError)) throw error;
    return { ...base, applied: [], refusals: [{ code: "invalid-guide", message: error.message }] };
  }
  if (plan.changes.length) {
    const guard = input.liveSwapRefusal ?? (planSwapsPlugin(plan) ? () => liveSwapRefusal(run) : undefined);
    const refusal = await guard?.();
    if (refusal) return { ...base, applied: [], refusals: [{ code: "gateway-busy", message: refusal }] };
    // Another writer can change the provider or store membership while the gateway is checked.
    const changed = new Error("Library settings changed during setup. Review the current settings and try again.");
    try {
      await input.mutateConfig({ mutate: (draft) => {
        const current = planLibrary({ manifest, mode, switchMemory: input.switchMemory, hostConfig: hostLibraryConfigFromConfig(draft) ?? {} });
        if (!isDeepStrictEqual(current, plan)) throw changed;
        applyLibraryChanges(draft, plan.changes);
      } });
    } catch (error) {
      if (error !== changed) throw error;
      return { ...base, applied: [], refusals: [{ code: "config-changed", message: changed.message }] };
    }
  }

  const seeded = await seedFile(target, libraryGuideText(manifest, mode));
  return {
    ...base,
    applied: plan.changes,
    refusals: [],
    file: { path: target, state: seeded.state === "created" ? "written" : "kept" },
    ...(input.noPing ? {} : { cards: await pingMembers(manifest, run, input.hostConfig, input) }),
  };
}
