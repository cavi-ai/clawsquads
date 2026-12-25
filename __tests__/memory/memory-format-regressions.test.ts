// Regressions carried over from the implementation this store was ported from. Each one is a bug
// that was found and fixed once already; without these the port could silently reintroduce it.

import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  detectDrift,
  parseFacts,
  serializeFacts,
  SquadMemoryStore,
} from "../../src/memory";
import { roots, stores, tempRoot, newStore } from "../helpers/memory-store-fixture.js";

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

describe("fact text that looks like metadata", () => {
  it("keeps a fact whose own text contains a metadata comment", () => {
    const text = 'the trailer format is <!-- clawsquads:{"id":"x"} --> and it is hidden';
    const raw = serializeFacts(
      [{ id: "abc", text, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }],
      {},
    );
    const parsed = parseFacts(raw);
    expect(parsed).toHaveLength(1);
    // The greedy prefix must bind to the LAST trailer, so the fact survives whole.
    expect(parsed[0]?.text).toBe(text);
    expect(parsed[0]?.id).toBe("abc");
  });

  it("adopts the whole bullet when the metadata is malformed rather than dropping it", () => {
    const parsed = parseFacts("- a fact worth keeping <!-- clawsquads:{not json} -->\n");
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.text).toContain("a fact worth keeping");
    expect(parsed[0]?.adopted).toBe(true);
  });

  it("collapses multiline fact text into one valid bullet without shredding or triggering drift", async () => {
    const { store, baseDir } = await newStore();
    const multiline = "Release checklist:\n- Run typecheck\n- Verify smoke tests\nNote: keep green";
    const first = await store.remember({ text: multiline, scope: {} });
    const second = await store.remember({ text: "Follow-up durable fact", scope: {} });
    const file = path.join(baseDir, "shared.md");
    const raw = await fs.readFile(file, "utf8");
    expect(await detectDrift(file, raw)).toEqual({ drifted: false });
    const parsed = parseFacts(raw);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.text).toBe("Release checklist: - Run typecheck - Verify smoke tests Note: keep green");
    expect(parsed[1]?.text).toBe(second.text);
    expect(await store.forget(first.id)).toBe(true);
  });

  it("preserves distinct existing facts and their ids when remembering or forgetting another fact", async () => {
    const { store, baseDir } = await newStore();
    const file = path.join(baseDir, "shared.md");
    await fs.mkdir(baseDir, { recursive: true });
    await fs.writeFile(file, [
      "# Memory: squad", "",
      '- Release  checklist <!-- clawsquads:{"id":"spaced"} -->',
      '- Release checklist <!-- clawsquads:{"id":"single"} -->',
      '- Release\tchecklist <!-- clawsquads:{"id":"tabbed"} -->', "",
    ].join("\n"));

    const added = await store.remember({ text: "Unrelated fact" });
    expect(await store.get("spaced")).toMatchObject({ text: "Release  checklist" });
    expect(await store.forget(added.id)).toBe(true);
    expect(parseFacts(await fs.readFile(file, "utf8")).map(({ id, text }) => ({ id, text }))).toEqual([
      { id: "spaced", text: "Release  checklist" },
      { id: "single", text: "Release checklist" },
      { id: "tabbed", text: "Release\tchecklist" },
    ]);
  });
});

describe("bullet parsing", () => {
  it("parses an indented bullet", () => {
    const parsed = parseFacts("  - indented but still a fact\n");
    expect(parsed.map((fact) => fact.text)).toEqual(["indented but still a fact"]);
  });

  it("preserves order while removing duplicates", () => {
    const parsed = parseFacts("- first\n- second\n- first\n- third\n");
    expect(parsed.map((fact) => fact.text)).toEqual(["first", "second", "third"]);
  });

  it("prefers the metadata-bearing copy of a duplicated fact, keeping first position", () => {
    const parsed = parseFacts(
      '- shared fact\n- other\n- shared fact <!-- clawsquads:{"id":"keep-me"} -->\n',
    );
    expect(parsed.map((fact) => fact.text)).toEqual(["shared fact", "other"]);
    expect(parsed[0]?.id).toBe("keep-me");
    expect(parsed[0]?.adopted).toBe(false);
  });

  it("deduplicates bullets that differ only in surrounding whitespace", () => {
    const parsed = parseFacts("- fact one\n-    fact one   \n- fact two\n");
    expect(parsed.map((fact) => fact.text)).toEqual(["fact one", "fact two"]);
  });

  it("keeps facts that differ only in case as distinct, since dedup is case-sensitive", () => {
    const parsed = parseFacts("- Fact\n- fact\n");
    expect(parsed.map((fact) => fact.text)).toEqual(["Fact", "fact"]);
  });
});

describe("serialization", () => {
  it("omits empty tags and source from the trailer", () => {
    const raw = serializeFacts(
      [
        {
          id: "abc",
          text: "plain fact",
          tags: [],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      {},
    );
    expect(raw).not.toContain("tags");
    expect(raw).not.toContain("source");
  });
});

describe("drift", () => {
  it("tolerates markdown subheadings", async () => {
    const root = await tempRoot();
    const file = path.join(root, "shared.md");
    const raw = "# Memory: squad\n\n## A section\n\n- a fact\n";
    await fs.writeFile(file, raw);
    expect(await detectDrift(file, raw)).toEqual({ drifted: false });
  });

  it("writes a backup snapshot before refusing a write", async () => {
    const { store, baseDir } = await newStore();
    const file = path.join(baseDir, "shared.md");
    await fs.mkdir(baseDir, { recursive: true });
    await fs.writeFile(file, "# Memory: squad\n\nprose that must not be lost\n");

    await expect(store.remember({ text: "new", scope: {} })).rejects.toMatchObject({
      name: "MemoryDriftError",
    });

    const backups = (await fs.readdir(baseDir)).filter((name) => name.includes(".bak."));
    expect(backups).toHaveLength(1);
    expect(await fs.readFile(path.join(baseDir, backups[0]!), "utf8")).toContain(
      "prose that must not be lost",
    );
  });
});

describe("remember preserves prior metadata", () => {
  it("keeps tags and source when the same fact is stored again without them", async () => {
    const { store } = await newStore();
    await store.remember({
      text: "deploys go out Thursday",
      scope: {},
      tags: ["process"],
      source: "run-42",
    });
    const second = await store.remember({ text: "deploys go out Thursday", scope: {} });

    expect(second.tags).toEqual(["process"]);
    expect(second.source).toBe("run-42");
  });

  it("carries tags and source through an index rebuild", async () => {
    const { store, baseDir } = await newStore();
    await store.remember({
      text: "rollback takes four minutes",
      scope: {},
      tags: ["ops", "timing"],
      source: "incident-7",
    });
    store.close();

    const rebuilt = new SquadMemoryStore({ baseDir });
    stores.push(rebuilt);
    const [hit] = await rebuilt.recall({ query: "rollback", scope: {} });
    expect(hit?.fact.tags).toEqual(["ops", "timing"]);
    expect(hit?.fact.source).toBe("incident-7");
  });
});

describe("store construction", () => {
  it("refuses a missing base directory instead of guessing one", () => {
    expect(() => new SquadMemoryStore({ baseDir: "" })).toThrow(/baseDir is required/);
    expect(() => new SquadMemoryStore({ baseDir: "   " })).toThrow(/baseDir is required/);
  });
});
