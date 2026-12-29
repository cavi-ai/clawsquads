import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  factsFilePath,
  indexPath,
  MemoryDriftError,
  MemoryScopeDeniedError,
  SquadMemoryStore,
  parseFacts,
  serializeFacts,
} from "../../src/memory";
import { roots, stores, newStore } from "../helpers/memory-store-fixture.js";

afterEach(async () => {
  while (stores.length) {
    stores.pop()?.close();
  }
  while (roots.length) {
    const root = roots.pop();
    if (root) {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});

describe("scope file layout", () => {
  it("gives each scope its own file, including a member with no domain", () => {
    expect(factsFilePath("/base")).toBe(path.join("/base", "shared.md"));
    expect(factsFilePath("/base", { member: "member-one" })).toBe(
      path.join("/base", "members", "member-one.md"),
    );
    expect(factsFilePath("/base", { domain: "delivery" })).toBe(
      path.join("/base", "domains", "delivery", "shared.md"),
    );
    expect(factsFilePath("/base", { domain: "delivery", member: "member-two" })).toBe(
      path.join("/base", "domains", "delivery", "members", "member-two.md"),
    );
  });

  it("refuses a scope segment that is not a safe filename", () => {
    expect(() => factsFilePath("/base", { member: "../escape" })).toThrow(/invalid member/);
    expect(() => factsFilePath("/base", { domain: "Delivery Ops" })).toThrow(/invalid domain/);
  });

  it("keeps the index out of the way as a dotfile", () => {
    expect(path.basename(indexPath("/base"))).toBe(".index.sqlite");
  });
});

describe("fact format", () => {
  it("round-trips a fact through the file", () => {
    const raw = serializeFacts(
      [
        {
          id: "abc123",
          text: "deploys go out on Thursdays",
          tags: ["process"],
          source: "run-42",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        },
      ],
      { domain: "delivery" },
    );
    expect(raw).toContain("# Memory: delivery");

    const parsed = parseFacts(raw);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      id: "abc123",
      text: "deploys go out on Thursdays",
      tags: ["process"],
      source: "run-42",
      adopted: false,
    });
  });

  it("adopts a bullet a human typed straight into the file", () => {
    const parsed = parseFacts("# Memory: squad\n\n- someone wrote this by hand\n");
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.adopted).toBe(true);
    expect(parsed[0]?.id).toBeUndefined();
  });
});

describe("remember", () => {
  it("writes a readable markdown file", async () => {
    const { store, baseDir } = await newStore();
    await store.remember({ text: "the shared root is mounted at /squad", scope: {} });

    const raw = await fs.readFile(path.join(baseDir, "shared.md"), "utf8");
    expect(raw).toContain("- the shared root is mounted at /squad");
    expect(raw).toContain("# Memory: squad");
  });

  it("is idempotent by content and scope", async () => {
    const { store, baseDir } = await newStore();
    const first = await store.remember({ text: "same fact", scope: { member: "member-one" } });
    const second = await store.remember({ text: "same fact", scope: { member: "member-one" } });

    expect(second.id).toBe(first.id);
    expect(second.createdAt).toBe(first.createdAt);

    const raw = await fs.readFile(path.join(baseDir, "members", "member-one.md"), "utf8");
    expect(raw.match(/^- /gm)).toHaveLength(1);
  });

  it("separates the same text stored in two scopes", async () => {
    const { store } = await newStore();
    const mine = await store.remember({ text: "same text", scope: { member: "member-one" } });
    const theirs = await store.remember({ text: "same text", scope: { member: "member-two" } });
    expect(mine.id).not.toBe(theirs.id);
  });

  it("refuses to overwrite a file something else wrote out of format", async () => {
    const { store, baseDir } = await newStore();
    const file = path.join(baseDir, "shared.md");
    await fs.mkdir(baseDir, { recursive: true });
    await fs.writeFile(file, "# Memory: squad\n\nprose nobody should lose\n");

    await expect(store.remember({ text: "new fact", scope: {} })).rejects.toBeInstanceOf(
      MemoryDriftError,
    );
    expect(await fs.readFile(file, "utf8")).toContain("prose nobody should lose");
  });
});

describe("recall", () => {
  async function seeded() {
    const made = await newStore();
    await made.store.remember({ text: "squad standup is at ten", scope: {} });
    await made.store.remember({ text: "delivery owns the release train", scope: { domain: "delivery" } });
    await made.store.remember({
      text: "delivery secret handshake",
      scope: { domain: "delivery", member: "member-two" },
    });
    await made.store.remember({ text: "coordinator private note", scope: { member: "member-one" } });
    return made;
  }

  it("finds a fact by keyword", async () => {
    const { store } = await seeded();
    const hits = await store.recall({ query: "standup", scope: {} });
    expect(hits.map((hit) => hit.fact.text)).toEqual(["squad standup is at ten"]);
  });

  it("never shows one member another member's facts", async () => {
    const { store } = await seeded();
    const hits = await store.recall({
      query: "secret OR private",
      scope: { member: "member-one" },
    });
    const texts = hits.map((hit) => hit.fact.text);
    expect(texts).toContain("coordinator private note");
    expect(texts).not.toContain("delivery secret handshake");
  });

  it("shows a member its own facts, its domain's, and the squad's", async () => {
    const { store } = await seeded();
    const hits = await store.recall({
      query: "squad OR delivery",
      scope: { domain: "delivery", member: "member-two" },
      limit: 50,
    });
    const texts = hits.map((hit) => hit.fact.text);
    expect(texts).toContain("squad standup is at ten");
    expect(texts).toContain("delivery owns the release train");
    expect(texts).toContain("delivery secret handshake");
    expect(texts).not.toContain("coordinator private note");
  });

  it("does not leak members into a bare domain read", async () => {
    const { store } = await seeded();
    const hits = await store.recall({ query: "delivery", scope: { domain: "delivery" }, limit: 50 });
    const texts = hits.map((hit) => hit.fact.text);
    expect(texts).toContain("delivery owns the release train");
    expect(texts).not.toContain("delivery secret handshake");
  });

  it("never shows a member another domain's shared facts", async () => {
    const { store } = await newStore();
    await store.remember({ text: "delivery owns the release train", scope: { domain: "delivery" } });
    await store.remember({ text: "research owns the model eval", scope: { domain: "research" } });
    const hits = await store.recall({
      query: "owns",
      scope: { domain: "delivery", member: "member-two" },
      limit: 50,
    });
    const texts = hits.map((hit) => hit.fact.text);
    expect(texts).toContain("delivery owns the release train");
    expect(texts).not.toContain("research owns the model eval");
  });

  it("treats an agent query as text, not as FTS5 syntax", async () => {
    const { store } = await seeded();
    // Asserting only that the call resolves would pass on an empty result. The point is that the
    // real words still match despite a stray quote.
    const hits = await store.recall({ query: 'release "train', scope: {}, limit: 50 });
    expect(hits.map((hit) => hit.fact.text)).toContain("delivery owns the release train");
  });

  it("does not error on column and prefix operators in a query", async () => {
    const { store } = await seeded();
    // A term that matches nothing is a legitimate empty result; the point is that it does not throw.
    await expect(store.recall({ query: "release -x: ^foo", scope: {} })).resolves.toBeInstanceOf(
      Array,
    );
  });

  it("still honours a deliberate OR between terms", async () => {
    const { store } = await seeded();
    const texts = (
      await store.recall({ query: "standup OR handshake", scope: {}, limit: 50 })
    ).map((hit) => hit.fact.text);
    expect(texts).toContain("squad standup is at ten");
    expect(texts).toContain("delivery secret handshake");
  });

  it("does not throw on an operator-only query", async () => {
    const { store } = await seeded();
    // A bare FTS5 operator with no operands is a MATCH syntax error. escapeFts5 keeps operators
    // between real terms (the test above) but must neutralise a query that is nothing but operators.
    for (const query of ["OR", "NEAR", "and not", "AND OR NOT"]) {
      await expect(store.recall({ query, scope: {} })).resolves.toBeInstanceOf(Array);
    }
  });

  it("does not throw on a query that is only a prefix star or punctuation", async () => {
    const { store } = await seeded();
    for (const query of ["*", "**", "()", ":", "café ☕"]) {
      await expect(store.recall({ query, scope: {} })).resolves.toBeInstanceOf(Array);
    }
  });

  it("returns nothing for an empty query", async () => {
    const { store } = await seeded();
    expect(await store.recall({ query: "   ", scope: {} })).toEqual([]);
  });
});

describe("the index is disposable", () => {
  it("keeps a copied bullet with duplicated metadata independently searchable", async () => {
    const { store, baseDir } = await newStore();
    const first = await store.remember({ text: "first bullet", scope: {} });
    const file = factsFilePath(baseDir);
    const raw = await fs.readFile(file, "utf8");
    await fs.writeFile(file, raw.replace("first bullet", "second bullet") + raw);
    const hits = await store.recall({ query: "bullet", scope: {} });
    expect(hits.map((hit) => hit.fact.text).sort()).toEqual(["first bullet", "second bullet"]);
    expect(await store.forget(first.id)).toBe(true);
    expect((await store.recall({ query: "bullet", scope: {} })).map((hit) => hit.fact.text)).toEqual(["second bullet"]);
  });

  it("reconciles hand edits before marking a tool write indexed", async () => {
    const { store, baseDir } = await newStore();
    const removed = await store.remember({ text: "stale fact", scope: {} });
    await fs.writeFile(factsFilePath(baseDir), "- hand edited fact\n");
    await store.remember({ text: "second fact", scope: {} });
    const hits = await store.recall({ query: "fact", scope: {} });
    expect(hits.map((hit) => hit.fact.text).sort()).toEqual(["hand edited fact", "second fact"]);
    expect(await store.get(removed.id)).toBeUndefined();
  });

  it("forgets deleted scope files and picks up backdated replacements", async () => {
    const { store, baseDir } = await newStore();
    const scope = { member: "member-one" };
    const old = await store.remember({ text: "old value", scope });
    const file = factsFilePath(baseDir, scope);
    await fs.writeFile(file, "- new value\n");
    await fs.utimes(file, new Date(0), new Date(0));
    expect(await store.get(old.id)).toBeUndefined();
    const hits = await store.recall({ query: "value", scope });
    expect(hits.map((hit) => hit.fact.text)).toEqual(["new value"]);
    await fs.unlink(file);
    expect(await store.recall({ query: "value", scope: {} })).toEqual([]);
  });

  it("keeps both contributions from independent writers on one tree", async () => {
    const { store, baseDir } = await newStore();
    const peer = new SquadMemoryStore({ baseDir });
    stores.push(peer);
    await Promise.all([
      store.remember({ text: "first writer", scope: {} }),
      peer.remember({ text: "second writer", scope: {} }),
    ]);
    for (const reader of [store, peer]) {
      const hits = await reader.recall({ query: "writer", scope: {} });
      expect(hits.map((hit) => hit.fact.text).sort()).toEqual(["first writer", "second writer"]);
    }
  });

  it("rebuilds from the markdown after the index is deleted", async () => {
    const { store, baseDir } = await newStore();
    await store.remember({ text: "survives an index wipe", scope: {} });
    store.close();

    await fs.rm(indexPath(baseDir), { force: true });

    const rebuilt = new SquadMemoryStore({ baseDir });
    stores.push(rebuilt);
    const hits = await rebuilt.recall({ query: "survives", scope: {} });
    expect(hits.map((hit) => hit.fact.text)).toEqual(["survives an index wipe"]);
  });

  it("picks up a fact a human appended to the file by hand", async () => {
    const { store, baseDir } = await newStore();
    await store.remember({ text: "written by a tool", scope: {} });

    const file = path.join(baseDir, "shared.md");
    await fs.appendFile(file, "- written by a human\n");
    // mtime resolution is coarse enough that a same-millisecond append can look unchanged.
    const future = new Date(Date.now() + 2_000);
    await fs.utimes(file, future, future);

    const hits = await store.recall({ query: "written", scope: {}, limit: 10 });
    expect(hits.map((hit) => hit.fact.text).sort()).toEqual([
      "written by a human",
      "written by a tool",
    ]);
  });
});

describe("get", () => {
  it("round-trips a fact by id", async () => {
    const { store } = await newStore();
    const fact = await store.remember({ text: "the shared root is mounted at /squad", scope: {} });
    expect(await store.get(fact.id)).toEqual(fact);
  });

  it("returns undefined for an id that is not there", async () => {
    const { store } = await newStore();
    expect(await store.get("missing")).toBeUndefined();
  });

  it("refreshes the edited source file for a known id and falls back to full refresh for an unknown id", async () => {
    const { store, baseDir } = await newStore();
    const shared = await store.remember({ text: "initial shared fact", scope: {} });
    await store.remember({ text: "member one note", scope: { member: "member-one" } });

    const sharedFile = path.join(baseDir, "shared.md");
    const updatedRaw = (await fs.readFile(sharedFile, "utf8")).replace("initial shared fact", "edited shared fact");
    await fs.writeFile(sharedFile, updatedRaw, "utf8");
    const future = new Date(Date.now() + 2_000);
    await fs.utimes(sharedFile, future, future);

    const refreshed = await store.get(shared.id);
    expect(refreshed?.text).toBe("edited shared fact");

    // Append a new human bullet in a different file; get("missing") must still trigger fallback cleanly.
    const memberFile = path.join(baseDir, "members", "member-two.md");
    await fs.mkdir(path.dirname(memberFile), { recursive: true });
    await fs.writeFile(memberFile, "# Memory: member-two\n\n- externally added fact\n", "utf8");
    expect(await store.get("missing")).toBeUndefined();
    const hits = await store.recall({ query: "externally", scope: { member: "member-two" }, limit: 5 });
    expect(hits.map((h) => h.fact.text)).toEqual(["externally added fact"]);
  });
});

describe("forget", () => {
  it("removes a fact from the file and the index", async () => {
    const { store, baseDir } = await newStore();
    const fact = await store.remember({ text: "temporary note", scope: {} });

    expect(await store.forget(fact.id)).toBe(true);
    expect(await fs.readFile(path.join(baseDir, "shared.md"), "utf8")).not.toContain(
      "temporary note",
    );
    expect(await store.recall({ query: "temporary", scope: {} })).toEqual([]);
  });

  it("reports false for an id that is not there", async () => {
    const { store } = await newStore();
    expect(await store.forget("0123456789abcdef")).toBe(false);
  });

  it("refuses to delete outside the caller's scopes", async () => {
    const { store } = await newStore();
    const theirs = await store.remember({ text: "not yours", scope: { member: "member-two" } });

    await expect(
      store.forget(theirs.id, { allowedScopes: [{ member: "member-one" }, {}] }),
    ).rejects.toBeInstanceOf(MemoryScopeDeniedError);
    expect(await store.recall({ query: "yours", scope: { member: "member-two" } })).toHaveLength(1);
  });

  it("allows a member to retract a squad-shared fact", async () => {
    const { store } = await newStore();
    const shared = await store.remember({ text: "shared and retractable", scope: {} });
    expect(await store.forget(shared.id, { allowedScopes: [{ member: "member-one" }, {}] })).toBe(
      true,
    );
  });
});
