import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { registerSquadMemoryTools } from "../../src/memory/memory-tools.js";
import { SquadMemoryStore } from "../../src/memory";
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

  it("tells a caller the host did not name which parameter carries its id", async () => {
    const result = await call("squad_memory_store", { text: "anything" });
    expect(result.details.ok).toBe(false);
    expect(text(result)).toContain("If the tool takes an agentId parameter, call it again with your own agent id.");
  });

  it("writes squad-wide when asked", async () => {
    const result = await call("squad_memory_store", {
      text: "the release train leaves Thursday",
      agentId: "member-two",
      shared: true,
    });
    expect(result.details.scope).toEqual({});
    expect(await fs.readFile(path.join(root, "private", ".memory", "shared.md"), "utf8")).toContain(
      "release train",
    );
  });

  it("refuses an ephemeral (no squad has it as a standing member) and writes nothing", async () => {
    const result = await call("squad_memory_store", { text: "fleeting", agentId: "scout" });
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
    const result = await call("squad_memory_store", { text: "anything", agentId: "member-one" });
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
    await call("squad_memory_store", { text: "squad ships on Thursday", agentId: "member-one", shared: true });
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
      agentId: "member-one",
      shared: true,
      tags: ["ops", "timing"],
      source: "incident-7",
    });
    const result = await call("squad_memory_recall", { query: "rollback" }, "member-one");
    const [hit] = result.details.hits as Array<{ tags?: string[]; source?: string }>;
    expect(hit?.tags).toEqual(["ops", "timing"]);
    expect(hit?.source).toBe("incident-7");
  });

  it("honours the recall limit", async () => {
    for (const word of ["alpha", "beta", "gamma"]) {
      await call("squad_memory_store", {
        text: `shared marker ${word}`,
        agentId: "member-one",
        shared: true,
      });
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
    const store = typeof def === "function" ? def({ agentId: undefined }) : def;
    const file = path.join(root, "private", ".memory", "shared.md");

    const first = await store.execute("test-call", {
      text: "written by the default store",
      agentId: "member-one",
      shared: true,
    });
    expect(first.details.ok).toBe(true);
    expect(await fs.readFile(file, "utf8")).toContain("written by the default store");

    // A second call exercises the cached-store branch rather than reopening the index.
    const second = await store.execute("test-call", {
      text: "second fact",
      agentId: "member-one",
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

  it("requires the caller to name itself", async () => {
    const result = await call("squad_memory_forget", { id: "0123456789abcdef" });
    expect(result.details.removed).toBe(false);
    expect(text(result)).toContain("not a member of any squad");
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
  it("reaches squad-wide memory only, whatever member id it claims", async () => {
    await call("squad_memory_store", { text: "member-two private habit" }, "member-two");
    const write = await call("squad_memory_store", { text: "planted", agentId: "member-two" });
    expect(write.details.ok).toBe(false);
    expect(text(write)).toContain("did not identify you");
    const domain = await call("squad_memory_store", { text: "planted", agentId: "member-two", domainShared: true });
    expect(domain.details.ok).toBe(false);
    const read = await call("squad_memory_recall", { query: "habit", agentId: "member-two" });
    expect(read.details).toMatchObject({ ok: false, hits: [] });
    const shared = await call("squad_memory_recall", { query: "habit", agentId: "member-two", shared: true });
    expect(shared.details).toMatchObject({ ok: true, hits: [] });
  });

  it("removes a squad-wide fact but never a member's own", async () => {
    const own = await call("squad_memory_store", { text: "mine alone" }, "member-two");
    const denied = await call("squad_memory_forget", { id: own.details.id as string, agentId: "member-two" });
    expect(denied.details.removed).toBe(false);
    expect(text(denied)).toContain("did not identify you");
    const wide = await call("squad_memory_store", { text: "for everyone", agentId: "member-two", shared: true });
    const removed = await call("squad_memory_forget", { id: wide.details.id as string, agentId: "member-two" });
    expect(removed.details.removed).toBe(true);
  });
});

describe("noise filtering and OpenClaw canonical recall alignment", () => {
  it("refuses transient BLOCKER_V1/card dumps while allowing durable escalation rules", async () => {
    const dump = await call("squad_memory_store", {
      text: "BLOCKER_V1\ncardId: c61bdd68\nsession: agent:pac:main\nstatus: BLOCKED\nTried:\n- Option A: fix it",
      shared: true,
      tags: ["blocker"],
    }, "member-one");
    expect(dump.details.ok).toBe(false);
    expect(text(dump)).toContain("Workboard card");

    const statusLog = await call("squad_memory_store", {
      text: "cardId: abc123 session: agent:pac:subagent:xyz failed once",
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
});
