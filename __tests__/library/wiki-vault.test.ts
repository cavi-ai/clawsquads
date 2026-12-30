import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  extractWikilinks,
  parseFrontmatter,
  readWikiPageBody,
  readWikiSlice,
  resolveWikiVault,
  vaultPathForAgent,
  type WikiVaultLocation,
} from "../../src/library/wiki-vault.js";

const tempDirs: string[] = [];
async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe("resolveWikiVault", () => {
  it("reports not enabled when the plugin entry is absent", () => {
    expect(resolveWikiVault({})).toEqual({ ok: false, errors: ["memory-wiki is not enabled"] });
  });

  it("reports not enabled when the plugin entry is explicitly disabled", () => {
    const host = { plugins: { entries: { "memory-wiki": { enabled: false } } } };
    expect(resolveWikiVault(host)).toEqual({ ok: false, errors: ["memory-wiki is not enabled"] });
  });

  it("expands ~ in an explicit vault.path with the injected homedir", () => {
    const host = { plugins: { entries: { "memory-wiki": { enabled: true, config: { vault: { path: "~/x" } } } } } };
    expect(resolveWikiVault(host, { homedir: "/home/tester" })).toEqual({
      ok: true,
      vaultPath: "/home/tester/x",
      scope: "global",
      mode: "isolated",
    });
  });

  it("falls back to the memory-wiki default path under the injected stateDir", () => {
    const host = { plugins: { entries: { "memory-wiki": { enabled: true, config: {} } } } };
    expect(resolveWikiVault(host, { stateDir: "/state" })).toEqual({
      ok: true,
      vaultPath: path.join("/state", "wiki", "main"),
      scope: "global",
      mode: "isolated",
    });
  });

  it("reports scope agent and drops the main segment from the default path", () => {
    const host = {
      plugins: { entries: { "memory-wiki": { enabled: true, config: { vault: { scope: "agent" } } } } },
    };
    expect(resolveWikiVault(host, { stateDir: "/state" })).toEqual({
      ok: true,
      vaultPath: path.join("/state", "wiki"),
      scope: "agent",
      mode: "isolated",
    });
  });

  it("reports a configured vaultMode", () => {
    const host = { plugins: { entries: { "memory-wiki": { enabled: true, config: { vaultMode: "bridge" } } } } };
    const result = resolveWikiVault(host, { stateDir: "/state" });
    expect(result.ok && result.mode).toBe("bridge");
  });
});

describe("vaultPathForAgent", () => {
  it("leaves the path unchanged for scope global", () => {
    const location: Extract<WikiVaultLocation, { ok: true }> = {
      ok: true,
      vaultPath: "/state/wiki/main",
      scope: "global",
      mode: "isolated",
    };
    expect(vaultPathForAgent(location, "Foo")).toBe("/state/wiki/main");
  });

  it("joins the trimmed, lowercased agent id under scope agent", () => {
    const location: Extract<WikiVaultLocation, { ok: true }> = {
      ok: true,
      vaultPath: "/state/wiki",
      scope: "agent",
      mode: "isolated",
    };
    expect(vaultPathForAgent(location, " Foo ")).toBe(path.join("/state/wiki", "foo"));
  });
});

describe("parseFrontmatter", () => {
  it("parses the real bridge-source frontmatter block", () => {
    const raw = [
      "---",
      "pageType: source",
      "id: source.bridge.support-desk-e6270270.memory-2026-07-31-1231-627ce959",
      'title: "Memory Bridge (mira): 2026-07-31-1231"',
      "sourceType: memory-bridge",
      "sourcePath: /srv/teams/support-desk/memory/2026-07-31-1231.md",
      "bridgeRelativePath: memory/2026-07-31-1231.md",
      "bridgeWorkspaceDir: /srv/teams/support-desk",
      "bridgeAgentIds:",
      "  - mira",
      "status: active",
      "updatedAt: 2026-07-31T16:31:55.020Z",
      "---",
      "",
      "# Memory Bridge (mira): 2026-07-31-1231",
      "",
      "## Bridge Source",
    ].join("\n");
    const { data, body } = parseFrontmatter(raw);
    expect(data).toEqual({
      pageType: "source",
      id: "source.bridge.support-desk-e6270270.memory-2026-07-31-1231-627ce959",
      title: "Memory Bridge (mira): 2026-07-31-1231",
      sourceType: "memory-bridge",
      sourcePath: "/srv/teams/support-desk/memory/2026-07-31-1231.md",
      bridgeRelativePath: "memory/2026-07-31-1231.md",
      bridgeWorkspaceDir: "/srv/teams/support-desk",
      bridgeAgentIds: ["mira"],
      status: "active",
      updatedAt: "2026-07-31T16:31:55.020Z",
    });
    expect(body).toBe("\n# Memory Bridge (mira): 2026-07-31-1231\n\n## Bridge Source");
  });

  it("unescapes an escaped quote inside a quoted scalar", () => {
    const raw = ['---', 'title: "Say \\"hi\\" now"', "---", "body"].join("\n");
    expect(parseFrontmatter(raw).data.title).toBe('Say "hi" now');
  });

  it("skips a nested mapping block while later flat keys still parse", () => {
    const raw = [
      "---",
      "pageType: entity",
      "claims:",
      "  primary:",
      '    text: "some claim"',
      "    confidence: 0.9",
      'title: "Entity Title"',
      "id: entity.foo",
      "---",
      "body",
    ].join("\n");
    const { data } = parseFrontmatter(raw);
    expect(data.claims).toBeUndefined();
    expect(data.title).toBe("Entity Title");
    expect(data.id).toBe("entity.foo");
    expect(data.pageType).toBe("entity");
  });

  it("parses an empty list scalar", () => {
    const raw = ["---", "aliases: []", "---", "body"].join("\n");
    expect(parseFrontmatter(raw).data.aliases).toEqual([]);
  });

  it("returns empty data and the raw body when there is no frontmatter document", () => {
    const raw = "# Just a heading\nbody text";
    expect(parseFrontmatter(raw)).toEqual({ data: {}, body: raw });
  });

  it("normalizes CRLF line endings in frontmatter and body", () => {
    const raw = "---\r\npageType: source\r\nid: source.crlf\r\nbridgeAgentIds: [mira, atlas]\r\n---\r\n# CRLF\r\nline 2\r\n";
    expect(parseFrontmatter(raw)).toEqual({
      data: { pageType: "source", id: "source.crlf", bridgeAgentIds: "[mira, atlas]" },
      body: "# CRLF\nline 2\n",
    });
  });
});

describe("extractWikilinks", () => {
  it("extracts a piped link target", () => {
    expect(extractWikilinks("see [[a/b|Label]] for more")).toEqual(["a/b"]);
  });

  it("extracts a heading-anchored link target", () => {
    expect(extractWikilinks("see [[x#h]] for more")).toEqual(["x"]);
  });

  it("dedupes repeated targets in order", () => {
    expect(extractWikilinks("[[a/b]] ... [[a/b|Again]] ... [[c/d]]")).toEqual(["a/b", "c/d"]);
  });

  it("returns an empty array when there are no links", () => {
    expect(extractWikilinks("no links in this body")).toEqual([]);
  });
});

/** Builds a small vault: sources for agents a (x2), b, c; a synthesis referencing a's first source
 * by id; an entity linking a's second source by path; an index.md in every walked folder; a report
 * page (folder excluded from the walk entirely); a hidden file; and one broken page whose
 * frontmatter opens with `---` but never closes. */
async function buildFixtureVault(root: string): Promise<void> {
  const write = async (rel: string, content: string) => {
    const full = path.join(root, ...rel.split("/"));
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, "utf8");
  };
  await write(
    "sources/a1.md",
    ["---", "pageType: source", "id: source.a1", 'title: "A1"', "bridgeAgentIds:", "  - a", "updatedAt: 2026-01-03T00:00:00.000Z", "---", "# A1", "body a1"].join("\n"),
  );
  await write(
    "sources/a2.md",
    ["---", "pageType: source", "id: source.a2", 'title: "A2"', "bridgeAgentIds:", "  - a", "updatedAt: 2026-01-01T00:00:00.000Z", "---", "# A2", "body a2"].join("\n"),
  );
  await write(
    "sources/b1.md",
    ["---", "pageType: source", "id: source.b1", 'title: "B1"', "bridgeAgentIds:", "  - b", "updatedAt: 2026-01-05T00:00:00.000Z", "---", "# B1", "body b1"].join("\n"),
  );
  await write(
    "sources/c1.md",
    ["---", "pageType: source", "id: source.c1", 'title: "C1"', "bridgeAgentIds:", "  - c", "updatedAt: 2026-01-05T00:00:00.000Z", "---", "# C1", "body c1"].join("\n"),
  );
  await write(
    "syntheses/synth1.md",
    ["---", "pageType: synthesis", "id: synthesis.synth1", 'title: "Synth 1"', "sourceIds:", "  - source.a1", "updatedAt: 2026-01-02T00:00:00.000Z", "---", "# Synth 1", "ties a1 together"].join("\n"),
  );
  await write(
    "entities/ent1.md",
    ["---", "pageType: entity", "id: entity.ent1", 'title: "Entity 1"', "updatedAt: 2026-01-04T00:00:00.000Z", "---", "# Entity 1", "See [[sources/a2]] for details."].join("\n"),
  );
  await write("sources/index.md", ["---", "pageType: source", "id: source.index", "---", "# Index"].join("\n"));
  await write("entities/index.md", ["---", "pageType: entity", "id: entity.index", "---", "# Index"].join("\n"));
  await write("concepts/index.md", ["---", "pageType: concept", "id: concept.index", "---", "# Index"].join("\n"));
  await write("syntheses/index.md", ["---", "pageType: synthesis", "id: synthesis.index", "---", "# Index"].join("\n"));
  await write("reports/report1.md", ["---", "pageType: report", "id: report.1", "bridgeAgentIds:", "  - a", "---", "# Report"].join("\n"));
  await write("sources/.hidden.md", ["---", "pageType: source", "id: source.hidden", "bridgeAgentIds:", "  - a", "---", "# Hidden"].join("\n"));
  await write("sources/broken.md", ["---", "pageType: source", "id: source.broken", "# never closes", "body text"].join("\n"));
}

describe("readWikiSlice", () => {
  it("keeps agent-matched pages plus one reference pass, excludes report/index/hidden, counts skipped and agents, sorts and caps", async () => {
    const root = await tempDir("wiki-vault-slice-");
    await buildFixtureVault(root);

    const full = await readWikiSlice(root, { agentIds: ["a"] });
    expect(full.total).toBe(4);
    expect(full.skipped).toBe(1);
    expect(full.agents).toEqual({ a: 2 });
    const paths = full.pages.map((p) => p.path).sort();
    expect(paths).toEqual(["entities/ent1.md", "sources/a1.md", "sources/a2.md", "syntheses/synth1.md"].sort());
    expect(full.pages.map((p) => p.path)).toEqual(["entities/ent1.md", "sources/a1.md", "syntheses/synth1.md", "sources/a2.md"]);

    const capped = await readWikiSlice(root, { agentIds: ["a"], cap: 2 });
    expect(capped.total).toBe(4);
    expect(capped.shown).toBe(2);
    expect(capped.pages).toHaveLength(2);
    expect(capped.pages.map((p) => p.path)).toEqual(["entities/ent1.md", "sources/a1.md"]);
  });

  it("throws when the vault directory is missing", async () => {
    const root = await tempDir("wiki-vault-missing-");
    const missing = path.join(root, "nope");
    await expect(readWikiSlice(missing, { agentIds: ["a"] })).rejects.toThrow(`vault not found: ${missing}`);
  });

  it("parses CRLF pages and inline array bridgeAgentIds/sourceIds, and skips unclosed CRLF frontmatter", async () => {
    const root = await tempDir("wiki-vault-crlf-");
    await fs.mkdir(path.join(root, "sources"), { recursive: true });
    await fs.mkdir(path.join(root, "syntheses"), { recursive: true });
    await fs.writeFile(
      path.join(root, "sources", "inline.md"),
      "---\r\npageType: source\r\nid: source.inline\r\nbridgeAgentIds: [mira, atlas]\r\n---\r\n# Inline\r\nBody\r\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(root, "syntheses", "ref.md"),
      "---\r\npageType: synthesis\r\nid: synth.ref\r\nsourceIds: [source.inline]\r\n---\r\n# Ref\r\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(root, "sources", "unclosed.md"),
      "---\r\npageType: source\r\nid: source.unclosed\r\n# never closes\r\n",
      "utf8",
    );
    const slice = await readWikiSlice(root, { agentIds: ["mira"] });
    expect(slice.skipped).toBe(1);
    expect(slice.pages.map((p) => p.id).sort()).toEqual(["source.inline", "synth.ref"]);
    expect(slice.pages.find((p) => p.id === "source.inline")?.agentIds).toEqual(["mira", "atlas"]);
    expect(slice.pages.find((p) => p.id === "synth.ref")?.sourceIds).toEqual(["source.inline"]);
  });

  it("uses an injected fs instead of the real one", async () => {
    const calls: string[] = [];
    const stat = (async (p: string) => {
      calls.push(String(p));
      return {};
    }) as unknown as typeof fs.stat;
    const readdir = (async () => []) as unknown as typeof fs.readdir;
    const result = await readWikiSlice("/fake/vault", {
      agentIds: ["a"],
      fs: { stat, readdir },
    });
    expect(calls).toEqual(["/fake/vault"]);
    expect(result).toEqual({ pages: [], total: 0, shown: 0, skipped: 0, agents: {} });
  });
});

describe("readWikiPageBody", () => {
  it("returns the body and page for a kept page, including .md-less page paths", async () => {
    const root = await tempDir("wiki-vault-body-");
    await buildFixtureVault(root);
    const result = await readWikiPageBody(root, "sources/a1.md", { agentIds: ["a"] });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.body).toBe("# A1\nbody a1");
      expect(result.page.id).toBe("source.a1");
    }
    const withoutExt = await readWikiPageBody(root, "sources/a1", { agentIds: ["a"] });
    expect(withoutExt.ok).toBe(true);
    if (withoutExt.ok) {
      expect(withoutExt.body).toBe("# A1\nbody a1");
      expect(withoutExt.page.path).toBe("sources/a1.md");
    }
  });

  it("refuses a page belonging to another agent", async () => {
    const root = await tempDir("wiki-vault-body-");
    await buildFixtureVault(root);
    const result = await readWikiPageBody(root, "sources/b1.md", { agentIds: ["a"] });
    expect(result.ok).toBe(false);
  });

  it("refuses a path containing ..", async () => {
    const root = await tempDir("wiki-vault-body-");
    await buildFixtureVault(root);
    const result = await readWikiPageBody(root, "../x", { agentIds: ["a"] });
    expect(result.ok).toBe(false);
  });

  it("refuses an absolute path", async () => {
    const root = await tempDir("wiki-vault-body-");
    await buildFixtureVault(root);
    const result = await readWikiPageBody(root, path.join(root, "sources/a1.md"), { agentIds: ["a"] });
    expect(result.ok).toBe(false);
  });

  it("refuses a symlink inside the vault pointing outside it (with or without .md)", async () => {
    const root = await tempDir("wiki-vault-body-");
    await buildFixtureVault(root);
    const outside = await tempDir("wiki-vault-outside-");
    const secret = path.join(outside, "secret.md");
    await fs.writeFile(secret, "---\npageType: source\nid: source.secret\n---\nsecret body", "utf8");
    await fs.symlink(secret, path.join(root, "sources", "escape.md"));
    expect((await readWikiPageBody(root, "sources/escape.md", { agentIds: ["a"] })).ok).toBe(false);
    expect((await readWikiPageBody(root, "sources/escape", { agentIds: ["a"] })).ok).toBe(false);
  });

  it("refuses a missing file", async () => {
    const root = await tempDir("wiki-vault-body-");
    await buildFixtureVault(root);
    const result = await readWikiPageBody(root, "sources/does-not-exist.md", { agentIds: ["a"] });
    expect(result.ok).toBe(false);
  });
});

describe("resolveWikiVault env expansion", () => {
  it("expands ${ENV_VAR} placeholders in vault.path and leaves unknown vars intact", () => {
    const cfg = {
      plugins: {
        entries: {
          "memory-wiki": {
            enabled: true,
            config: { vault: { path: "${SHARED_ROOT}/team-wiki" } },
          },
        },
      },
    };
    expect(resolveWikiVault(cfg, { env: { SHARED_ROOT: "/srv/shared" } })).toEqual({
      ok: true,
      vaultPath: "/srv/shared/team-wiki",
      scope: "global",
      mode: "isolated",
    });
    expect(resolveWikiVault(cfg, { env: {} })).toEqual({
      ok: true,
      vaultPath: "${SHARED_ROOT}/team-wiki",
      scope: "global",
      mode: "isolated",
    });
  });
});
