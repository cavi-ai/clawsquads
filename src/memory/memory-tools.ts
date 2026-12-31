// The three memory tools a squad member gets: remember, recall, forget.
//
// Every call answers from the caller's own squad, found via `ctx.agentId`. The manifest turns that
// id into a scope: a member cannot address a scope the manifest does not give it, so "which memory
// am I writing to" is answered by squad shape rather than by whatever the model typed.

import { Type } from "typebox";

import type { OpenClawPluginApi, OpenClawPluginToolContext } from "../../api.js";
import { MemoryScopeDeniedError, resolveMemoryAdapter, resolveMemoryAdapterId } from "./index.js";
import type { CanonicalMemorySearchResult, MemoryAdapter } from "./memory-adapter.js";
import type { MemoryStore } from "./types.js";
import { mergeCanonicalRecall } from "./adapters/canonical-format.js";
import { configuredObsidianVault, searchObsidianVault } from "./adapters/obsidian-vault-adapter.js";
import type { WorkboardSessionBoardLookup } from "../host/host-port.js";
import { lookupNativeWorkboardBoard, memberSessionSquad, notAMemberMessage, resolveCaller, resolveNamedCaller, type SquadRouter } from "../squad/squad-registry.js";
import type { SquadManifest } from "../manifest/squad-manifest.js";
import {
  resolveScopeRequest,
  resolveSquadMemoryDir,
  writableScopes,
} from "../squad/squad-memory.js";
import { fail, failureText } from "../values.js";

export type SquadMemoryToolDeps = {
  /** The caller's squad, by the agent id the host reports for the tool call. */
  router: SquadRouter;
  workboardSessionBoard?: WorkboardSessionBoardLookup;
  /** Operator override for the memory tree location; one subdirectory per squad. */
  memoryDir?: string;
  /** Injected store, for tests. Defaults to a SquadMemoryStore over the resolved directory. */
  createStore?: (baseDir: string) => MemoryStore;
  /**
   * Reuse an already-built store resolver instead of one made from `memoryDir`/`createStore` —
   * e.g. the same resolver passed to the memory corpus supplement, so the two never open a second
   * SQLite handle for the same squad.
   */
  storeFor?: SquadMemoryStoreResolver;
  canonicalRecall?: {
    adapterId?: string;
    adapterIds?: readonly string[];
    search(
      ctx: OpenClawPluginToolContext, config: OpenClawPluginApi["config"], query: string, maxResults: number,
    ): Promise<CanonicalMemorySearchResult[] | undefined>;
  };
};

export type SquadMemoryStoreResolver = ((manifest: SquadManifest) => MemoryStore) & {
  closeFor?: (manifest: SquadManifest) => void;
  closeAll?: () => void;
};

/**
 * One store per resolved directory, kept across calls so the SQLite handle and its WAL are not
 * reopened on every tool invocation (or every corpus-supplement search).
 */
export function createSquadMemoryStoreResolver(deps: {
  memoryDir?: string;
  createStore?: (baseDir: string) => MemoryStore;
  readHostConfig?: () => unknown;
}): SquadMemoryStoreResolver {
  const stores = new Map<MemoryAdapter | undefined, Map<string, MemoryStore>>();
  const resolve: SquadMemoryStoreResolver = (manifest: SquadManifest): MemoryStore => {
    const baseDir = resolveSquadMemoryDir(manifest, deps.memoryDir);
    const adapter = deps.createStore ? undefined : resolveMemoryAdapter(manifest);
    let adapterStores = stores.get(adapter);
    if (!adapterStores) {
      adapterStores = new Map();
      stores.set(adapter, adapterStores);
    }
    const existing = adapterStores.get(baseDir);
    if (existing) {
      return existing;
    }
    const created = deps.createStore
      ? deps.createStore(baseDir)
      : adapter!.createStore({
          manifest,
          baseDir,
          hostConfig: deps.readHostConfig?.(),
        });
    adapterStores.set(baseDir, created);
    return created;
  };
  resolve.closeFor = (manifest: SquadManifest) => {
    const baseDir = resolveSquadMemoryDir(manifest, deps.memoryDir);
    for (const adapterStores of stores.values()) {
      const store = adapterStores.get(baseDir);
      if (store) {
        (store as MemoryStore & { close?: () => void }).close?.();
        adapterStores.delete(baseDir);
      }
    }
  };
  resolve.closeAll = () => {
    for (const adapterStores of stores.values()) {
      for (const store of adapterStores.values()) {
        (store as MemoryStore & { close?: () => void }).close?.();
      }
      adapterStores.clear();
    }
    stores.clear();
  };
  return resolve;
}

const AGENT_FIELD = Type.Optional(
  Type.String({
    description:
      "Your own agent id. It routes a recall to your squad when the host does not identify you; such a recall reaches squad-wide memory only, and writes need the host to identify you.",
  }),
);
const SHARED_FIELD = Type.Optional(
  Type.Boolean({
    description: "Use the squad-wide scope every member can read, instead of your own.",
  }),
);
const DOMAIN_SHARED_FIELD = Type.Optional(
  Type.Boolean({
    description: "Use your domain's shared scope, readable by the specialists in that domain.",
  }),
);

const TRANSIENT_NOISE_REFUSAL =
  "Transient blockers, card status logs, and session dumps belong on the Workboard card or in escalation messages, not durable squad memory.";

/** Refuse raw escalation/incident dumps while still allowing durable rules about blockers. */
export function transientMemoryNoiseReason(text: string, tags?: readonly string[]): string | undefined {
  if (/^[ \t]*(?:#{1,6}[ \t]+)?BLOCKER_V1[ \t]*:?[ \t]*$/im.test(text) ||
      /^[ \t]*(?:[-*][ \t]+)?status[ \t]*:[ \t]*BLOCKED[ \t]*$/im.test(text)) {
    return TRANSIENT_NOISE_REFUSAL;
  }
  const hasIncidentField = /^[ \t]*(?:[-*][ \t]+)?(?:cardId|session|Tried)[ \t]*:/im.test(text);
  if (hasIncidentField && /\bcardId[ \t]*:/i.test(text) && /\bsession[ \t]*:/i.test(text)) {
    return TRANSIENT_NOISE_REFUSAL;
  }
  const hasBlockerTag = tags?.some((tag) => tag.trim().toLowerCase() === "blocker") ?? false;
  if (hasBlockerTag && hasIncidentField) {
    return TRANSIENT_NOISE_REFUSAL;
  }
  return undefined;
}

function textResult(text: string, details: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text }], details };
}

/** `identified`: the host named the caller. `isGuest`: shared service card session on a consumer squad. */
type Bound = { manifest: SquadManifest; store: MemoryStore; agent: string | undefined; identified: boolean; isGuest?: boolean };
const UNIDENTIFIED = "the host did not identify you, so only squad-wide memory is available: set shared:true.";
const GUEST_SCOPE_ONLY = "in a cross-squad service card session, only the consumer squad's squad-wide scope (shared:true) is allowed.";

async function bindSquadMemory(
  router: SquadMemoryToolDeps["router"],
  storeFor: SquadMemoryStoreResolver,
  ctxAgentId: string | undefined,
  claimed: string | undefined,
  sessionKey?: string,
  workboardSessionBoard?: WorkboardSessionBoardLookup,
  requireHost = false,
): Promise<Bound | { refused: string }> {
  // A write needs the host's word for who is calling; a claimed id alone may only read squad-wide memory.
  const caller = requireHost ? resolveNamedCaller(ctxAgentId, claimed) : resolveCaller(ctxAgentId, claimed);
  if (!caller.ok) {
    return { refused: failureText(caller) };
  }
  const nativeBoard = await lookupNativeWorkboardBoard(sessionKey, workboardSessionBoard);
  const homeManifest = router.squadFor(caller.agentId);
  if (!homeManifest) {
    return { refused: notAMemberMessage(caller.agentId, router.squadIds()) };
  }
  const manifest = caller.agentId ? memberSessionSquad(homeManifest, caller.agentId, sessionKey, router, nativeBoard) : homeManifest;
  if (!manifest) return { refused: "This session is not authorized to access squad memory." };
  return { manifest, store: storeFor(manifest), agent: caller.agentId, identified: Boolean(ctxAgentId), isGuest: manifest.id !== homeManifest.id };
}

export function registerSquadMemoryTools(
  api: OpenClawPluginApi,
  deps: SquadMemoryToolDeps,
): void {
  const storeFor =
    deps.storeFor ?? createSquadMemoryStoreResolver({ memoryDir: deps.memoryDir, createStore: deps.createStore });

  api.registerTool(
    (ctx) => ({
      name: "squad_memory_store",
      label: "Squad memory: remember",
      description:
        "Save a durable fact, decision, preference, or convention into squad memory. Never store " +
        "transient blockers (BLOCKER_V1), card/session IDs, or turn logs (put those on the Workboard card). " +
        "Defaults to your own memory; set shared to put it where every member can read it, or domainShared " +
        "for your domain. Storing the same text twice updates the one fact rather than duplicating it.",
      parameters: Type.Object({
        text: Type.String({ description: "The fact to remember, stated so it reads later." }),
        agentId: AGENT_FIELD,
        shared: SHARED_FIELD,
        domainShared: DOMAIN_SHARED_FIELD,
        tags: Type.Optional(Type.Array(Type.String(), { description: "Optional labels." })),
        source: Type.Optional(
          Type.String({ description: "Where this came from — a run, a teammate, a document." }),
        ),
      }),
      async execute(_toolCallId, params) {
        const input = params as {
          text: string;
          agentId?: string;
          shared?: boolean;
          domainShared?: boolean;
          tags?: string[];
          source?: string;
        };
        const bound = await bindSquadMemory(deps.router, storeFor, ctx.agentId, input.agentId, ctx.sessionKey, deps.workboardSessionBoard, true);
        if ("refused" in bound) {
          return textResult(`Nothing was written: ${bound.refused}`, fail(bound.refused));
        }
        if (bound.isGuest && (!input.shared || input.domainShared)) {
          return textResult(`Nothing was written: ${GUEST_SCOPE_ONLY}`, fail(GUEST_SCOPE_ONLY));
        }
        const resolved = bound.isGuest
          ? { ok: true as const, scope: {}, label: "squad" }
          : resolveScopeRequest(bound.manifest, { shared: input.shared, domainShared: input.domainShared, agent: bound.agent });
        if (!resolved.ok) {
          return textResult(`Nothing was written: ${failureText(resolved)}`, resolved);
        }
        const noise = transientMemoryNoiseReason(input.text, input.tags);
        if (noise) {
          return textResult(`Nothing was written: ${noise}`, fail(noise));
        }
        const fact = await bound.store.remember({
          text: input.text,
          scope: resolved.scope,
          tags: input.tags,
          source: input.source,
        });
        return textResult(`Remembered in ${resolved.label} memory (${fact.id}).`, {
          ok: true,
          id: fact.id,
          scope: fact.scope,
          scopeLabel: resolved.label,
          createdAt: fact.createdAt,
          updatedAt: fact.updatedAt,
        });
      },
    }),
    { name: "squad_memory_store" },
  );

  api.registerTool(
    (ctx) => ({
      name: "squad_memory_recall",
      label: "Squad memory: recall",
      description:
        "Search squad memory by keyword. You always see squad-wide facts, your domain's facts, " +
        "and your own — never another member's. Set shared to search squad-wide facts only. External memory results are read-only. " +
        "Call this before asking a teammate something the squad may already know.",
      parameters: Type.Object({
        query: Type.String({ description: "Keywords to search for." }),
        agentId: AGENT_FIELD,
        shared: SHARED_FIELD,
        domainShared: DOMAIN_SHARED_FIELD,
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
      }),
      async execute(_toolCallId, params) {
        const input = params as {
          query: string;
          agentId?: string;
          shared?: boolean;
          domainShared?: boolean;
          limit?: number;
        };
        const bound = await bindSquadMemory(deps.router, storeFor, ctx.agentId, input.agentId, ctx.sessionKey, deps.workboardSessionBoard);
        if ("refused" in bound) {
          return textResult(`Nothing was searched: ${bound.refused}`, { ...fail(bound.refused), hits: [] });
        }
        if (bound.isGuest && input.domainShared) {
          return textResult(`Nothing was searched: ${GUEST_SCOPE_ONLY}`, { ...fail(GUEST_SCOPE_ONLY), hits: [] });
        }
        if (!bound.identified && !input.shared) {
          return textResult(`Nothing was searched: ${UNIDENTIFIED}`, { ...fail(UNIDENTIFIED), hits: [] });
        }
        const sharedOnly = Boolean(bound.isGuest || input.shared);
        const resolved = bound.isGuest
          ? { ok: true as const, scope: {}, label: "squad" }
          : resolveScopeRequest(bound.manifest, { shared: input.shared, domainShared: input.domainShared, agent: bound.agent });
        if (!resolved.ok) {
          return textResult(`Nothing was searched: ${failureText(resolved)}`, { ...resolved, hits: [] });
        }
        const activeAdapterId = resolveMemoryAdapterId(bound.manifest);
        const recallAdapters = deps.canonicalRecall?.adapterIds ??
          (deps.canonicalRecall?.adapterId ? [deps.canonicalRecall.adapterId] : []);
        const canonicalRecall = deps.canonicalRecall && recallAdapters.includes(activeAdapterId) &&
          bound.manifest.modelRouting !== "local-only" && bound.identified && !bound.isGuest && !input.shared && !input.domainShared
          ? deps.canonicalRecall : undefined;
        const obsidianVault = !bound.isGuest && !input.domainShared ? configuredObsidianVault(bound.manifest) : undefined;
        const limit = input.limit ?? 20;
        const [local, canonical, obsidian] = await Promise.all([
          bound.store.recall({
            query: input.query,
            scope: resolved.scope,
            ...(sharedOnly ? { sharedOnly: true } : {}),
            limit: input.limit,
          }),
          canonicalRecall?.search(ctx, api.config, input.query, limit).catch(() => undefined),
          obsidianVault ? searchObsidianVault(obsidianVault, input.query, limit).catch(() => undefined) : undefined,
        ]);
        const remote = canonical || obsidian ? [...(canonical ?? []), ...(obsidian ?? [])] : undefined;
        const hits = remote ? mergeCanonicalRecall(local, remote, limit, resolved.scope) : local;
        const text = hits.length
          ? hits.map(({ fact, readOnly }) => readOnly
              ? `- External memory (read-only): ${fact.text}`
              : `- [${fact.id}] ${fact.text}`).join("\n")
          : `Nothing in ${resolved.label} memory matches that.`;
        const warning = canonicalRecall && !canonical && bound.manifest.memory?.adapter === "openclaw-canonical"
          ? "Canonical memory is unavailable."
          : obsidianVault && !obsidian
            ? "Obsidian vault memory is unavailable."
            : undefined;
        return textResult(warning ? text + "\n" + warning : text, {
          ok: true,
          scopeLabel: resolved.label,
          ...(warning ? { warning } : {}),
          hits: hits.map(({ fact, readOnly, score }) => ({
            ...(readOnly ? { readOnly, sourceId: fact.id } : { id: fact.id, scope: fact.scope }),
            text: fact.text,
            source: fact.source,
            tags: fact.tags,
            score,
          })),
        });
      },
    }),
    { name: "squad_memory_recall" },
  );

  api.registerTool(
    (ctx) => ({
      name: "squad_memory_forget",
      label: "Squad memory: forget",
      description:
        "Remove a squad fact by its bracketed id from squad_memory_recall. External memory results are read-only. You can forget your own facts " +
        "and facts shared with your domain or the squad, but not another member's.",
      parameters: Type.Object({
        id: Type.String({ description: "Squad fact id: the value in square brackets at the start of a writable squad_memory_recall result." }),
        agentId: AGENT_FIELD,
      }),
      async execute(_toolCallId, params) {
        const { id, agentId: claimed } = params as { id: string; agentId?: string };
        const bound = await bindSquadMemory(deps.router, storeFor, ctx.agentId, claimed, ctx.sessionKey, deps.workboardSessionBoard, true);
        const kept = (reason: string, code?: "scope-denied") =>
          textResult(`Nothing was removed: ${reason}`, { ...fail(reason), removed: false, ...(code ? { code } : {}) });
        if ("refused" in bound) return kept(bound.refused);
        if (!bound.agent) return kept("the host did not identify you.");
        const memberScopes = bound.isGuest ? [{}] : writableScopes(bound.manifest, bound.agent);
        if (memberScopes.length === 0) {
          return kept(`${JSON.stringify(bound.agent)} is not a standing member of squad ${bound.manifest.id}.`);
        }
        try {
          const removed = await bound.store.forget(id, { allowedScopes: memberScopes });
          return textResult(
            removed ? `Forgot ${id}.` : `No fact ${id} in this squad's memory.`,
            { ok: true, removed },
          );
        } catch (error) {
          if (error instanceof MemoryScopeDeniedError && bound.isGuest) {
            return kept(`in a cross-squad service card session you can remove squad-wide facts only, and ${id} is not one.`, "scope-denied");
          }
          if (error instanceof MemoryScopeDeniedError) return kept(`${id} belongs to another member's memory.`, "scope-denied");
          throw error;
        }
      },
    }),
    { name: "squad_memory_forget" },
  );
}
