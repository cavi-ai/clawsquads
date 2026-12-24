// Runs the library commands: reads the host's Knowledge config, applies a plan through the host's
// config mutation, writes the squad's LIBRARY.md and gives each member a card to read it.

import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import path from "node:path";

import { commandErrorMessage, type ClawCommandRunner } from "../runners/claws-add-runner.js";
import { parseJsonOutput } from "../cli/cli-output.js";
import { cliWorkboardPort } from "../host/host-port.js";
import { liveSwapRefusal } from "../host/gateway-active-work.js";
import { seedFile } from "../squad/lifecycle/squad-apply.js";
import { acpDispatchIssue } from "../squad/member-runtime.js";
import type { SquadManifest } from "../manifest/squad-manifest.js";
import { buildSquadCardSpec } from "../workboard/card-spec.js";
import { createSquadCard } from "../workboard/workboard-runner.js";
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
import { failureText } from "../values.js";

export const LIBRARY_CARD_TITLE = "Read the squad library guide";
export const LIBRARY_FILE = "LIBRARY.md";

type MutateConfig = (params: { mutate: (draft: Record<string, unknown>) => void }) => Promise<unknown>;

function parseValue(output: string): unknown {
  try {
    return JSON.parse(output.trim());
  } catch {
    // Log lines around the JSON: read it from the first brace.
    return parseJsonOutput(output);
  }
}

async function readKey(run: ClawCommandRunner, key: string): Promise<unknown> {
  const result = await run(["config", "get", key, "--json"]);
  if (result.code !== 0) {
    const stream = result.stdout.trim() ? result.stdout : result.stderr;
    const parsed = parseJsonOutput<{ ok?: boolean; error?: { message?: unknown } }>(stream);
    if (parsed?.ok === false && typeof parsed.error?.message === "string" && /valid but unset/i.test(parsed.error.message)) {
      return undefined;
    }
    throw new Error(commandErrorMessage(result));
  }
  return parseValue(result.stdout.trim() ? result.stdout : result.stderr);
}

/** The three host keys the library touches, read through `config get`. */
export async function readHostLibraryConfig(run: ClawCommandRunner): Promise<HostLibraryConfig> {
  const [slot, enabled, stores] = await Promise.all([
    readKey(run, "plugins.slots.memory"),
    readKey(run, "plugins.entries.knowledge.enabled"),
    readKey(run, "plugins.entries.knowledge.config.stores"),
  ]);
  return {
    plugins: {
      ...(typeof slot === "string" ? { slots: { memory: slot } } : {}),
      entries: {
        knowledge: {
          ...(typeof enabled === "boolean" ? { enabled } : {}),
          ...(stores && typeof stores === "object" && !Array.isArray(stores)
            ? { config: { stores: stores as LibraryStores } }
            : {}),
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
  if (!hostConfig || typeof hostConfig !== "object" || Array.isArray(hostConfig)) return null;
  const plugins = (hostConfig as Record<string, unknown>).plugins;
  if (!plugins || typeof plugins !== "object" || Array.isArray(plugins)) return null;
  const pluginsObj = plugins as Record<string, unknown>;
  const slots = pluginsObj.slots && typeof pluginsObj.slots === "object" && !Array.isArray(pluginsObj.slots)
    ? (pluginsObj.slots as Record<string, unknown>)
    : undefined;
  const entries = pluginsObj.entries && typeof pluginsObj.entries === "object" && !Array.isArray(pluginsObj.entries)
    ? (pluginsObj.entries as Record<string, unknown>)
    : undefined;
  const knowledge = entries?.knowledge && typeof entries.knowledge === "object" && !Array.isArray(entries.knowledge)
    ? (entries.knowledge as Record<string, unknown>)
    : undefined;
  const kConfig = knowledge?.config && typeof knowledge.config === "object" && !Array.isArray(knowledge.config)
    ? (knowledge.config as Record<string, unknown>)
    : undefined;
  const slot = slots?.memory;
  const enabled = knowledge?.enabled;
  const stores = kConfig?.stores;
  return {
    plugins: {
      ...(typeof slot === "string" ? { slots: { memory: slot } } : {}),
      entries: {
        knowledge: {
          ...(typeof enabled === "boolean" ? { enabled } : {}),
          ...(stores && typeof stores === "object" && !Array.isArray(stores)
            ? { config: { stores: stores as LibraryStores } }
            : {}),
        },
      },
    },
  };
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
    `This guide lives at ${manifest.sharedMount}/${LIBRARY_FILE}. Edit it to fit how the squad works; setup never overwrites an edited copy.`,
    "",
  ].join("\n");
}

type CardRow = { id?: unknown; title?: unknown; agentId?: unknown; agent?: unknown; status?: unknown; archived?: unknown; archivedAt?: unknown };

async function listBoardCards(run: ClawCommandRunner, boardId: string): Promise<CardRow[]> {
  const listed = await cliWorkboardPort(run).listCards(boardId, { includeArchived: true });
  if (!listed.ok) throw new Error(failureText(listed));
  return listed.value;
}

function isOpenCard(row: CardRow): boolean {
  return row.status !== "done" && !row.archived && !row.archivedAt;
}

export type LibraryCards = {
  created: { member: string; cardId: string }[];
  reused: { member: string; cardId: string }[];
  failed: { member: string; error: string }[];
};

export async function pingMembers(manifest: SquadManifest, run: ClawCommandRunner, hostConfig?: unknown): Promise<LibraryCards> {
  const out: LibraryCards = { created: [], reused: [], failed: [] };
  const members = libraryMembers(manifest);
  let existing: CardRow[];
  try {
    existing = await listBoardCards(run, manifest.id);
  } catch (error) {
    const message = `could not read the board: ${formatErrorMessage(error)}`;
    out.failed.push(...members.map((member) => ({ member, error: message })));
    return out;
  }
  for (const member of members) {
    const open = existing.find(
      (row) => row.title === LIBRARY_CARD_TITLE && (row.agentId ?? row.agent) === member && isOpenCard(row),
    );
    if (open) {
      out.reused.push({ member, cardId: String(open.id ?? "") });
      continue;
    }
    const issue = await acpDispatchIssue(manifest, [member], hostConfig, "config");
    if (issue) {
      out.failed.push({ member, error: issue });
      continue;
    }
    const built = buildSquadCardSpec({
      manifest,
      member,
      task: LIBRARY_CARD_TITLE,
      notes: `Read ${manifest.sharedMount}/${LIBRARY_FILE}: how this squad searches, remembers and promotes facts in its library.`,
    });
    if (!built.ok) {
      out.failed.push({ member, error: failureText(built) });
      continue;
    }
    const created = await createSquadCard(built.spec, run);
    if (created.ok) out.created.push({ member, cardId: created.cardId });
    else out.failed.push({ member, error: failureText(created) });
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

export async function runLibrarySetup(input: {
  manifest: SquadManifest;
  hostConfig?: unknown;
  mode: LibraryMode;
  switchMemory?: boolean;
  noPing?: boolean;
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
  if (plan.refusals.length) return { ...base, applied: [], refusals: plan.refusals };

  const guard = input.liveSwapRefusal ?? (planSwapsPlugin(plan) ? () => liveSwapRefusal(run) : undefined);
  const refusal = await guard?.();
  if (refusal) return { ...base, applied: [], refusals: [{ code: "gateway-busy", message: refusal }] };
  if (plan.changes.length) {
    await input.mutateConfig({ mutate: (draft) => applyLibraryChanges(draft, plan.changes) });
  }

  const target = path.join(path.resolve(manifest.sharedDir), LIBRARY_FILE);
  const seeded = await seedFile(target, libraryGuideText(manifest, mode));
  return {
    ...base,
    applied: plan.changes,
    refusals: [],
    file: { path: target, state: seeded.state === "created" ? "written" : "kept" },
    ...(input.noPing ? {} : { cards: await pingMembers(manifest, run, input.hostConfig) }),
  };
}
