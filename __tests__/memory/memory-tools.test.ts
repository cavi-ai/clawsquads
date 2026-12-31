import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { createSquadMemoryStoreResolver, registerSquadMemoryTools } from "../../src/memory/memory-tools.js";
import { SquadMemoryStore } from "../../src/memory";
import { runRemoveSquad } from "../../src/actions/squad-actions.js";
import type { PanelActionDeps } from "../../src/actions/types.js";
import { disbandSquad } from "../../src/squad/lifecycle/squad-disband.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { text, type Tool, type ToolFactory, type ToolResult } from "../helpers/tool-types.js";

/** Minimal stand-in for the host: the tools only ever call registerTool. */
function fakeApi(): { api: OpenClawPluginApi; tools: Map<string, ToolFactory | Tool> } {
  const tools = new Map<string, ToolFactory | Tool>();
  const api = {
    registerTool(definition: ToolFactory | Tool, opts: { name: string }) {
      tools.set(opts.name, definition);
    },
  } as unknown as OpenClawPluginApi;
  return { api, tools };
}

function isMember(squad: SquadManifest, agentId: string): boolean {
  return squad.coordinator.id === agentId || squad.specialists.some((specialist) => specialist.id === agentId);
}

function manifest(privateRoot: string): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: path.join(privateRoot, "..", "shared"),
    privateRoot,
    coordinator: { id: "member-one", role: "planner" },
    specialists: [{ id: "member-two", role: "builder", domain: "delivery" }],
    ephemerals: [{ id: "scout", purpose: "read-only survey" }],
  });
  if (!result.ok) {
    throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  }
  return result.manifest;
}

let root: string;
let tools: Map<string, ToolFactory | Tool>;
let squad: SquadManifest | null;
const opened: SquadMemoryStore[] = [];

function router() {
  return {
    squadFor: (agentId?: string) => (agentId && squad && isMember(squad, agentId) ? squad : null),
    squadIds: () => (squad ? [squad.id] : []),
  };
}

async function call(
  name: string,
  params: Record<string, unknown>,
  agentId?: string,
): Promise<ToolResult> {
  const def = tools.get(name);
  if (!def) {
    throw new Error(`tool ${name} was never registered`);
  }
  const tool = typeof def === "function" ? def({ agentId }) : def;
  return tool.execute("test-call", params);
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-tools-")));
  squad = manifest(path.join(root, "private"));
  const fake = fakeApi();
  tools = fake.tools;
  registerSquadMemoryTools(fake.api, {
    router: router(),
    createStore: (baseDir) => {
      const store = new SquadMemoryStore({ baseDir });
      opened.push(store);
      return store;
    },
  });
});

afterEach(async () => {
  while (opened.length) {
    opened.pop()?.close();
  }
  await fs.rm(root, { recursive: true, force: true });
});

describe("registration", () => {
  it("registers exactly the three memory tools", () => {
    expect([...tools.keys()].sort()).toEqual([
      "squad_memory_forget",
      "squad_memory_recall",
      "squad_memory_store",
    ]);
  });
});

describe("squad_memory_store", () => {
  it("writes to the caller's own scope by default", async () => {
    const result = await call("squad_memory_store", { text: "member-two prefers small diffs" }, "member-two");
    expect(result.details.ok).toBe(true);
    expect(result.details.scope).toEqual({ domain: "delivery", member: "member-two" });
    expect(text(result)).toContain("delivery/member-two");

    const file = path.join(
      root,
      "private",
      ".memory",
      "domains",
      "delivery",
      "members",
      "member-two.md",
    );
    expect(await fs.readFile(file, "utf8")).toContain("member-two prefers small diffs");
  });

  it("refuses a write when the host does not name the caller", async () => {
    const result = await call("squad_memory_store", { text: "anything" });
    expect(result.details.ok).toBe(false);
    expect(text(result)).toContain("the host did not identify you");
  });

  it("writes squad-wide when asked", async () => {
    const result = await call("squad_memory_store", {
      text: "the release train leaves Thursday",
      shared: true,
    }, "member-two");
    expect(result.details.scope).toEqual({});
    expect(await fs.readFile(path.join(root, "private", ".memory", "shared.md"), "utf8")).toContain(
      "release train",
    );
  });

  it("refuses an ephemeral (no squad has it as a standing member) and writes nothing", async () => {
    const result = await call("squad_memory_store", { text: "fleeting" }, "scout");
    expect(result.details.ok).toBe(false);
    expect(text(result)).toContain("not a member of any squad");
    await expect(fs.readdir(path.join(root, "private", ".memory"))).rejects.toThrow();
  });

  it("refuses a domainShared write from a member with no domain", async () => {
    const result = await call("squad_memory_store", { text: "nope", domainShared: true }, "member-one");
    expect(result.details.ok).toBe(false);
    expect(text(result)).toContain("declares no domain");
  });

  it("says so plainly when no squad is configured", async () => {
    squad = null;
    const result = await call("squad_memory_store", { text: "anything" }, "member-one");
    expect(result.details.ok).toBe(false);
    expect(text(result)).toContain("not a member of any squad");
  });
});

describe("squad_memory_recall", () => {
  it("includes canonical results for the identified caller and keeps shared and domain searches local", async () => {
    squad!.memory = { adapter: "test-corpus" };
    const fake = fakeApi();
    const store = new SquadMemoryStore({ baseDir: path.join(root, "facts") });
    opened.push(store);
    const searchCanonical = vi.fn(async () => [{ corpus: "native", path: "memory/sample.md", score: 1, snippet: "A native fact." }]);
    registerSquadMemoryTools(fake.api, {
      router: router(),
      storeFor: () => store,
      canonicalRecall: { adapterId: "test-corpus", search: searchCanonical },
    });
    tools = fake.tools;
    expect(text(await call("squad_memory_recall", { query: "fact" }, "member-two"))).toContain("A native fact.");
    expect(searchCanonical).toHaveBeenCalledWith(expect.objectContaining({ agentId: "member-two" }), undefined, "fact", 20);
    expect(text(await call("squad_memory_recall", { query: "fact", shared: true }, "member-two"))).not.toContain("A native fact.");
    expect(text(await call("squad_memory_recall", { query: "fact", domainShared: true }, "member-two"))).not.toContain("A native fact.");
    expect(searchCanonical).toHaveBeenCalledTimes(1);
  });

  it("returns squad and own facts, but not a teammate's", async () => {
    await call("squad_memory_store", { text: "squad ships on Thursday", shared: true }, "member-one");
    await call("squad_memory_store", { text: "member-two private habit" }, "member-two");
    await call("squad_memory_store", { text: "member-one private habit" }, "member-one");

    const result = await call("squad_memory_recall", { query: "Thursday OR habit", limit: 20 }, "member-one");
    const body = text(result);
    expect(body).toMatch(/^- \[[^\]\s]+\] squad ships on Thursday$/m);
    expect(body).toContain("member-one private habit");
    expect(body).not.toContain("member-two private habit");
  });

  it("keeps a shared recall to squad-wide facts: no member's own, not even the caller's", async () => {
    await call("squad_memory_store", { text: "squad ships on Thursday", shared: true }, "member-one");
    await call("squad_memory_store", { text: "member-two private habit" }, "member-two");
    await call("squad_memory_store", { text: "member-one private habit" }, "member-one");
    const result = await call("squad_memory_recall", { query: "Thursday OR habit", shared: true, limit: 20 }, "member-one");
    expect((result.details.hits as Array<{ text: string }>).map((hit) => hit.text)).toEqual(["squad ships on Thursday"]);
  });

  it("reports an empty result instead of pretending to fail", async () => {
    const result = await call("squad_memory_recall", { query: "nothing here" }, "member-one");
    expect(result.details.ok).toBe(true);
    expect(result.details.hits).toEqual([]);
    expect(text(result)).toContain("Nothing in");
  });
});

describe("parameter plumbing", () => {
  it("carries tags and source through to the stored fact", async () => {
    await call("squad_memory_store", {
      text: "rollback takes four minutes",
      shared: true,
      tags: ["ops", "timing"],
      source: "incident-7",
    }, "member-one");
    const result = await call("squad_memory_recall", { query: "rollback" }, "member-one");
    const [hit] = result.details.hits as Array<{ tags?: string[]; source?: string }>;
    expect(hit?.tags).toEqual(["ops", "timing"]);
    expect(hit?.source).toBe("incident-7");
  });

  it("honours the recall limit", async () => {
    for (const word of ["alpha", "beta", "gamma"]) {
      await call("squad_memory_store", {
        text: `shared marker ${word}`,
        shared: true,
      }, "member-one");
    }
    const result = await call("squad_memory_recall", { query: "marker", limit: 2 }, "member-one");
    expect((result.details.hits as unknown[]).length).toBe(2);
  });
});

describe("default store", () => {
  it("works with no injected store, writing under the resolved memory directory", async () => {
    // Every other test injects createStore, so the real default path and its per-directory cache
    // would otherwise never execute.
    const fake = fakeApi();
    registerSquadMemoryTools(fake.api, { router: router() });
    const def = fake.tools.get("squad_memory_store")!;
    const store = typeof def === "function" ? def({ agentId: "member-one" }) : def;
    const file = path.join(root, "private", ".memory", "shared.md");

    const first = await store.execute("test-call", {
      text: "written by the default store",
      shared: true,
    });
    expect(first.details.ok).toBe(true);
    expect(await fs.readFile(file, "utf8")).toContain("written by the default store");

    // A second call exercises the cached-store branch rather than reopening the index.
    const second = await store.execute("test-call", {
      text: "second fact",
      shared: true,
    });
    expect(second.details.ok).toBe(true);
    const raw = await fs.readFile(file, "utf8");
    expect(raw).toContain("second fact");
    expect(raw.match(/^- /gm)).toHaveLength(2);
  });
});

describe("squad_memory_forget", () => {
  it("removes the caller's own fact", async () => {
    const stored = await call("squad_memory_store", { text: "temporary" }, "member-one");
    const result = await call("squad_memory_forget", { id: stored.details.id as string }, "member-one");
    expect(result.details.removed).toBe(true);
  });

  it("refuses to remove another member's fact", async () => {
    const stored = await call("squad_memory_store", { text: "theirs alone" }, "member-two");
    const result = await call("squad_memory_forget", { id: stored.details.id as string }, "member-one");
    expect(result.details.removed).toBe(false);
    expect(result.details.code).toBe("scope-denied");
    expect(text(result)).toContain("another member's memory");
  });

  it("requires the host to name the caller", async () => {
    const result = await call("squad_memory_forget", { id: "0123456789abcdef" });
    expect(result.details.removed).toBe(false);
    expect(text(result)).toContain("the host did not identify you");
  });
});

describe("routing by caller", () => {
  it("routes by the caller's squad and refuses an agent param that disagrees", async () => {
    const stored = await call("squad_memory_store", { text: "fact one", agentId: "member-two" }, "member-one");
    expect(stored.details).toMatchObject({ ok: false });
    expect(stored.content[0]!.text).toContain('you are "member-one"');
    const own = await call("squad_memory_store", { text: "fact one" }, "member-one");
    expect(own.details).toMatchObject({ ok: true });
    const none = await call("squad_memory_recall", { query: "fact" }, "stranger");
    expect(none.details).toMatchObject({ ok: false, hits: [] });
    expect(none.content[0]!.text).toContain('"stranger" is not a member of any squad');
  });
});

describe("a caller the host does not identify", () => {
  it("writes nothing and reads squad-wide memory only, whatever member id it claims", async () => {
    await call("squad_memory_store", { text: "member-two private habit" }, "member-two");
    for (const scope of [{}, { domainShared: true }, { shared: true }]) {
      const write = await call("squad_memory_store", { text: "planted", agentId: "member-two", ...scope });
      expect(write.details.ok).toBe(false);
      expect(text(write)).toContain("did not identify you");
    }
    const read = await call("squad_memory_recall", { query: "habit", agentId: "member-two" });
    expect(read.details).toMatchObject({ ok: false, hits: [] });
    const shared = await call("squad_memory_recall", { query: "planted", agentId: "member-two", shared: true });
    expect(shared.details).toMatchObject({ ok: true, hits: [] });
  });

  it("removes no fact, not even a squad-wide one", async () => {
    const wide = await call("squad_memory_store", { text: "for everyone", shared: true }, "member-two");
    const kept = await call("squad_memory_forget", { id: wide.details.id as string, agentId: "member-two" });
    expect(kept.details.removed).toBe(false);
    expect(text(kept)).toContain("did not identify you");
    const removed = await call("squad_memory_forget", { id: wide.details.id as string }, "member-two");
    expect(removed.details.removed).toBe(true);
  });
});

describe("noise filtering and OpenClaw canonical recall alignment", () => {
  it("refuses transient BLOCKER_V1/card dumps while allowing durable escalation rules", async () => {
    const dump = await call("squad_memory_store", {
      text: "BLOCKER_V1\ncardId: c61bdd68\nsession: agent:nova:main\nstatus: BLOCKED\nTried:\n- Option A: fix it",
      shared: true,
      tags: ["blocker"],
    }, "member-one");
    expect(dump.details.ok).toBe(false);
    expect(text(dump)).toContain("Workboard card");

    const statusLog = await call("squad_memory_store", {
      text: "cardId: abc123 session: agent:nova:subagent:xyz failed once",
      shared: true,
    }, "member-one");
    expect(statusLog.details.ok).toBe(false);

    const statusField = await call("squad_memory_store", { text: "status: BLOCKED", shared: true }, "member-one");
    expect(statusField.details.ok).toBe(false);

    const rule = await call("squad_memory_store", {
      text: "Escalate blockers promptly to the coordinator and continue unblocked work.",
      shared: true,
      tags: ["blocker"],
    }, "member-one");
    expect(rule.details.ok).toBe(true);
    for (const durableRule of [
      "If Workboard reports status: BLOCKED, notify the coordinator within five minutes.",
      "Use BLOCKER_V1 when escalating production blockers.",
    ]) {
      const result = await call("squad_memory_store", { text: durableRule, shared: true }, "member-one");
      expect(result.details.ok).toBe(true);
    }
  });

  it("bridges OpenClaw canonical recall on the default knowledge adapter without noisy unavailable warnings", async () => {
    const fake = fakeApi();
    const store = new SquadMemoryStore({ baseDir: path.join(root, "private") });
    opened.push(store);
    const search = vi.fn(async () => [{
      corpus: "memory-core",
      path: "MEMORY.md",
      snippet: "Ship weekly on Thursdays",
      score: 0.9,
      source: "memory",
    }]);
    registerSquadMemoryTools(fake.api, {
      router: router(),
      storeFor: () => store,
      canonicalRecall: {
        adapterId: "openclaw-canonical",
        adapterIds: ["knowledge", "openclaw-canonical"],
        search,
      },
    });
    const recallFactory = fake.tools.get("squad_memory_recall") as ToolFactory;
    const recall = recallFactory({ agentId: "member-one" });
    const local = await store.remember({ text: "Thursdays release check" });
    const hit = await recall.execute("call-1", { query: "Thursdays" });
    expect(search).toHaveBeenCalledTimes(1);
    expect(text(hit)).toContain(`[${local.id}] Thursdays release check`);
    expect(text(hit)).toContain("External memory (read-only): Ship weekly on Thursdays");
    expect(text(hit)).not.toContain("[MEMORY.md]");
    expect(hit.details.hits).toMatchObject([
      { id: local.id, scope: {} },
      { readOnly: true, sourceId: "MEMORY.md", text: "Ship weekly on Thursdays" },
    ]);
    const [, external] = hit.details.hits as Array<Record<string, unknown>>;
    expect(external).not.toHaveProperty("id");
    expect(external).not.toHaveProperty("scope");

    search.mockResolvedValueOnce(undefined as unknown as []);
    const offline = await recall.execute("call-2", { query: "nothing" });
    expect(text(offline)).not.toContain("Canonical memory is unavailable.");
  });

  it("searches a configured obsidian-vault adapter in squad_memory_recall including local-only and shared recalls", async () => {
    const vaultDir = path.join(root, "vault");
    await fs.mkdir(vaultDir, { recursive: true });
    await fs.writeFile(
      path.join(vaultDir, "release-notes.md"),
      "---\ntitle: Release Checklist\ntags: [ops]\n---\n\nAlways verify checksums before publishing.\n",
      "utf8",
    );
    squad!.memory = { adapter: "obsidian-vault", vaultPath: vaultDir };
    squad!.modelRouting = "local-only";
    const fake = fakeApi();
    const store = new SquadMemoryStore({ baseDir: path.join(root, "obsidian-facts") });
    opened.push(store);
    registerSquadMemoryTools(fake.api, { router: router(), storeFor: () => store });
    tools = fake.tools;

    const hit = await call("squad_memory_recall", { query: "checksums" }, "member-one");
    expect(hit.details.ok).toBe(true);
    expect(text(hit)).toContain("External memory (read-only): Always verify checksums before publishing.");
    expect(hit.details.hits).toMatchObject([
      { readOnly: true, sourceId: "release-notes.md", source: "obsidian-vault" },
    ]);

    const sharedHit = await call("squad_memory_recall", { query: "checksums", shared: true, agentId: "member-one" });
    expect(sharedHit.details.ok).toBe(true);
    expect(text(sharedHit)).toContain("verify checksums");

    const domainOnly = await call("squad_memory_recall", { query: "checksums", domainShared: true }, "member-two");
    expect(domainOnly.details.hits).toEqual([]);
  });
});

describe("store cache eviction on disband", () => {
  function squadManifestFor(baseDir: string, id: string): SquadManifest {
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id,
      sharedDir: path.join(baseDir, "shared"),
      privateRoot: path.join(baseDir, "private"),
      coordinator: { id: `${id}-lead`, role: "planner" },
      specialists: [{ id: `${id}-worker`, role: "builder", domain: "delivery" }],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    return parsed.manifest;
  }

  it("closeFor(manifest) closes and evicts only that squad's cached store handle", async () => {
    const alpha = squadManifestFor(path.join(root, "alpha"), "alpha");
    const beta = squadManifestFor(path.join(root, "beta"), "beta");
    const storeFor = createSquadMemoryStoreResolver({
      createStore: (baseDir) => {
        const store = new SquadMemoryStore({ baseDir });
        opened.push(store);
        return store;
      },
    });

    const alphaStore1 = storeFor(alpha) as SquadMemoryStore;
    const betaStore1 = storeFor(beta) as SquadMemoryStore;
    await alphaStore1.remember({ text: "alpha persistent fact", scope: {} });
    await betaStore1.remember({ text: "beta persistent fact", scope: {} });
    expect((await alphaStore1.recall({ query: "alpha", scope: {} })).length).toBe(1);
    expect((await betaStore1.recall({ query: "beta", scope: {} })).length).toBe(1);

    const closeAlpha = vi.spyOn(alphaStore1, "close");
    const closeBeta = vi.spyOn(betaStore1, "close");

    expect(storeFor(alpha)).toBe(alphaStore1);
    expect(storeFor(beta)).toBe(betaStore1);

    storeFor.closeFor?.(alpha);

    expect(closeAlpha).toHaveBeenCalledTimes(1);
    expect(closeBeta).not.toHaveBeenCalled();
    expect(storeFor(beta)).toBe(betaStore1);
    expect((await betaStore1.recall({ query: "beta", scope: {} })).length).toBe(1);

    const alphaStore2 = storeFor(alpha) as SquadMemoryStore;
    expect(alphaStore2).not.toBe(alphaStore1);
    expect((await alphaStore2.recall({ query: "alpha", scope: {} })).length).toBe(1);
  });

  it("disbandSquad and runRemoveSquad invoke closeMemoryStore before returning", async () => {
    const squadsDir = path.join(root, "squads");
    const alphaDir = path.join(squadsDir, "alpha");
    const betaDir = path.join(squadsDir, "beta");
    const alpha = squadManifestFor(alphaDir, "alpha");
    const beta = squadManifestFor(betaDir, "beta");
    await fs.mkdir(alphaDir, { recursive: true });
    await fs.mkdir(betaDir, { recursive: true });
    const alphaManifestPath = path.join(alphaDir, "squad.json");
    const betaManifestPath = path.join(betaDir, "squad.json");
    await fs.writeFile(alphaManifestPath, JSON.stringify(alpha));
    await fs.writeFile(betaManifestPath, JSON.stringify(beta));

    const storeFor = createSquadMemoryStoreResolver({
      createStore: (baseDir) => {
        const store = new SquadMemoryStore({ baseDir });
        opened.push(store);
        return store;
      },
    });
    const alphaStore = storeFor(alpha) as SquadMemoryStore;
    const betaStore = storeFor(beta) as SquadMemoryStore;
    await alphaStore.remember({ text: "alpha before disband", scope: {} });
    await betaStore.remember({ text: "beta stays open", scope: {} });
    await alphaStore.recall({ query: "alpha", scope: {} });
    await betaStore.recall({ query: "beta", scope: {} });

    const events: string[] = [];
    const origAlphaClose = alphaStore.close.bind(alphaStore);
    vi.spyOn(alphaStore, "close").mockImplementation(() => {
      events.push("alpha-store-closed");
      origAlphaClose();
    });
    const closeBeta = vi.spyOn(betaStore, "close");

    const run = async (args: string[]) => {
      if (args[0] === "automations" && args[1] === "list") return { code: 0, stdout: '{"jobs":[]}', stderr: "" };
      if (args[0] === "agents" && args[1] === "list") return { code: 0, stdout: "[]", stderr: "" };
      return { code: 1, stdout: "", stderr: "unhandled" };
    };

    const closedManifests: string[] = [];
    const disbandResult = await disbandSquad(
      {
        run,
        closeMemoryStore: (m) => {
          events.push(`disband-close:${m.id}`);
          closedManifests.push(m.id);
          storeFor.closeFor?.(m);
        },
      },
      alpha,
      await fs.realpath(alphaDir),
    );
    expect(disbandResult.agents).toEqual(["alpha-lead", "alpha-worker"]);
    expect(closedManifests).toEqual(["alpha"]);
    expect(events).toEqual(["disband-close:alpha", "alpha-store-closed"]);
    expect(closeBeta).not.toHaveBeenCalled();

    const betaStore2 = storeFor(beta) as SquadMemoryStore;
    expect(betaStore2).toBe(betaStore);

    const registry = createSquadRegistry({ squadsDir });
    const removeResult = await runRemoveSquad(
      {
        run,
        registry,
        manifestPath: betaManifestPath,
        closeMemoryStore: (m) => {
          closedManifests.push(m.id);
          storeFor.closeFor?.(m);
        },
      } as unknown as PanelActionDeps,
      beta,
      { confirm: true },
    );
    expect(removeResult.ok).toBe(true);
    expect(closedManifests).toEqual(["alpha", "beta"]);
    expect(closeBeta).toHaveBeenCalledTimes(1);
  });
});
