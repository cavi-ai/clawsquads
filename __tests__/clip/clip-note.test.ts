import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { parseClipBody, type Clip } from "../../src/clip/markdown.js";
import { buildClipDocument, clipSummary, readClipNote } from "../../src/clip/note.js";
import { saveClip } from "../../src/clip/storage.js";
import { buildLibrarySnapshot, readSharedFile } from "../../src/control-ui/library/library-data.js";
import { readObsidianLibraryPage } from "../../src/control-ui/library/obsidian-library.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { parseObsidianNoteMeta } from "../../src/memory/adapters/obsidian-vault-adapter.js";

const tmpRoots: string[] = [];

async function makeTmp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clip-note-"));
  tmpRoots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tmpRoots.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function librarianSquad(root: string, memory?: Record<string, unknown>): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "library",
    name: "Team Library",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "sage", role: "librarian" },
    ...(memory ? { memory } : {}),
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

function clipOf(body: Record<string, unknown>): Clip {
  const parsed = parseClipBody({ squad: "library", ...body });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.clip;
}

/** A note as the Obsidian Web Clipper's default template writes it. */
const clipperNote = [
  "---",
  'title: "Mixing vocals: a \\"dry\\" chain"',
  'source: "https://mix.example.com/vocals?ref=home"',
  "author:",
  '  - "[[Dana Reyes]]"',
  "published: 2026-11-30",
  "created: 2026-12-20",
  'description: "How to keep a vocal forward."',
  "tags:",
  '  - "clippings"',
  '  - "audio"',
  "---",
  "",
  "## Chain",
  "",
  "Compress before the de-esser.",
  "",
].join("\n");

describe("clip note", () => {
  it("writes flat front matter and embeds every saved file under the text", () => {
    const clip = clipOf({
      url: "https://example.com/post",
      title: "A Post",
      markdown: "Body text.",
      tags: ["web"],
      media: [{ url: "https://example.com/a.png", kind: "image", name: "a.png" }, { url: "https://example.com/v.mp4", kind: "video" }],
      files: [
        { name: "a.png", mime: "application/octet-stream", base64: "AAAA" },
        { name: "notes.txt", mime: "text/plain", base64: "AAAA" },
      ],
    });
    const doc = buildClipDocument(clip, "2026-12-23T10:00:00.000Z", "h1", "media/2026-12-23-a-post");
    const head = doc.slice(0, doc.indexOf("\n---\n", 4));
    expect(head.split("\n").slice(1).every((line) => /^[A-Za-z]+: /.test(line))).toBe(true);
    expect(head).toContain('media: ["https://example.com/a.png", "https://example.com/v.mp4"]');
    expect(head).toContain('mediaFiles: ["media/2026-12-23-a-post/a.png", "media/2026-12-23-a-post/notes.txt"]');
    expect(doc.endsWith("Body text.\n\n![a.png](media/2026-12-23-a-post/a.png)\n\n[notes.txt](media/2026-12-23-a-post/notes.txt)\n")).toBe(true);
  });

  it("reads back what it wrote, with quotes, a backslash and a colon in the title", () => {
    const clip = clipOf({ url: "https://example.com/post", title: 'Benchmarks: "quoted" \\ more', markdown: "Body text.", selection: "picked", tags: ["web", "research"] });
    const note = readClipNote(buildClipDocument(clip, "2026-12-23T10:00:00.000Z", "h1", "media/x"));
    expect(note).toEqual({
      title: 'Benchmarks: "quoted" \\ more',
      source: "https://example.com/post",
      created: "2026-12-23T10:00:00.000Z",
      tags: ["web", "research"],
      hash: "h1",
      author: [],
      body: "> picked\n\nBody text.\n",
    });
    expect(clipSummary(note!).saved).toBe(true);
  });

  it("reads an Obsidian Web Clipper note as the same clip", () => {
    const note = readClipNote(clipperNote.replace(/\n/g, "\r\n"));
    expect(note).toEqual({
      title: 'Mixing vocals: a "dry" chain',
      source: "https://mix.example.com/vocals?ref=home",
      created: "2026-12-20",
      tags: ["clippings", "audio"],
      author: ["Dana Reyes"],
      published: "2026-11-30",
      description: "How to keep a vocal forward.",
      body: "## Chain\n\nCompress before the de-esser.\n",
    });
    expect(clipSummary(note!).saved).toBe(false);
  });

  it("is not a clip without an http or https source", () => {
    expect(readClipNote("# Plain note\n")).toBeUndefined();
    expect(readClipNote('---\ntitle: "T"\ntags: [a]\n---\n\nBody')).toBeUndefined();
    expect(readClipNote('---\nurl: "javascript:alert(1)"\n---\n\nBody')).toBeUndefined();
    expect(readClipNote('---\nsource: "[[Some Page]]"\n---\n\nBody')).toBeUndefined();
  });

  it("keeps listed tags and recognizes a linked author on a note with an external hash", () => {
    const note = readClipNote('---\nurl: invalid\nsource: "https://example.com/note"\nauthor: "[[Dana Reyes]]"\ntags: ["release notes", "#research"]\nhash: external\n---\n\nBody');
    expect(note).toMatchObject({ source: "https://example.com/note", author: ["Dana Reyes"], tags: ["release notes", "research"] });
    expect(note?.hash).toBeUndefined();
  });
});

describe("clips in the LIBRARY", () => {
  const noWiki = async () => ({ ok: false as const, reason: "off", errorSummary: "off", ms: 0 });

  it("lists a saved clip and a clipper note with what each says of itself, and counts their tags", async () => {
    const manifest = librarianSquad(await makeTmp());
    const cards: string[] = [];
    const saved = await saveClip(
      manifest,
      clipOf({ url: "https://example.com/guide?utm_source=x", title: "Team Library Guide", markdown: "# Notes\n\nKeep citations.", tags: ["research", "audio"] }),
      new Date("2026-12-22T15:00:00.000Z"),
      async (_squad, member) => { cards.push(member); return { ok: true, cardId: "card-1" }; },
    );
    expect(saved.card).toEqual({ id: "card-1", member: "sage" });
    await fs.writeFile(path.join(manifest.sharedDir, "clips", "Mixing vocals.md"), clipperNote, "utf8");
    await fs.writeFile(path.join(manifest.sharedDir, "clips", "scratch.md"), "# Scratch\n", "utf8");

    const snapshot = await buildLibrarySnapshot({ manifest, readWiki: noWiki });
    const rows = Object.fromEntries(snapshot.shared.files.filter((file) => file.name.startsWith("clips/")).map((file) => [file.name, file.clip]));
    expect(rows).toEqual({
      "clips/2026-12-22-team-library-guide.md": { title: "Team Library Guide", source: "https://example.com/guide", created: "2026-12-22T15:00:00.000Z", tags: ["research", "audio"], saved: true },
      "clips/Mixing vocals.md": { title: 'Mixing vocals: a "dry" chain', source: "https://mix.example.com/vocals?ref=home", created: "2026-12-20", tags: ["clippings", "audio"], saved: false },
      "clips/scratch.md": undefined,
    });
    expect(snapshot.shared.clips).toEqual({ shown: 3, total: 3 });
    expect(snapshot.tags).toEqual([{ tag: "audio", count: 2 }, { tag: "clippings", count: 1 }, { tag: "research", count: 1 }]);
    expect(cards).toEqual(["sage"]);
  });

  it("opens a clip as its text with the front matter read, and any other note under clips/ as it is", async () => {
    const manifest = librarianSquad(await makeTmp());
    await fs.mkdir(path.join(manifest.sharedDir, "clips"), { recursive: true });
    await fs.writeFile(path.join(manifest.sharedDir, "clips", "Mixing vocals.md"), clipperNote, "utf8");
    await fs.writeFile(path.join(manifest.sharedDir, "clips", "scratch.md"), "---\nowner: me\n---\n\n# Scratch\n", "utf8");

    expect(await readSharedFile(manifest.sharedDir, "clips/Mixing vocals.md")).toEqual({
      ok: true,
      name: "clips/Mixing vocals.md",
      body: "## Chain\n\nCompress before the de-esser.\n",
      clip: { title: 'Mixing vocals: a "dry" chain', source: "https://mix.example.com/vocals?ref=home", created: "2026-12-20", tags: ["clippings", "audio"], saved: false },
    });
    expect(await readSharedFile(manifest.sharedDir, "clips/scratch.md")).toEqual({ ok: true, name: "clips/scratch.md", body: "---\nowner: me\n---\n\n# Scratch\n" });
  });

  it("saves a clipper note sent from the reader as one squad clip with one ingest card", async () => {
    const manifest = librarianSquad(await makeTmp());
    await fs.mkdir(path.join(manifest.sharedDir, "clips"), { recursive: true });
    await fs.writeFile(path.join(manifest.sharedDir, "clips", "Mixing vocals.md"), clipperNote, "utf8");
    const read = await readSharedFile(manifest.sharedDir, "clips/Mixing vocals.md");
    if (!read.ok || !read.clip) throw new Error("the clipper note did not read as a clip");
    const cards: string[] = [];
    const send = () => saveClip(
      manifest,
      clipOf({ url: read.clip!.source, title: read.clip!.title, tags: read.clip!.tags, markdown: read.body }),
      new Date("2026-12-23T09:00:00.000Z"),
      async (_squad, member, task) => { cards.push(member + ": " + task); return { ok: true, cardId: "card-2" }; },
    );
    const first = await send();
    expect(first).toMatchObject({ existing: false, relPath: "clips/2026-12-23-mixing-vocals-a-dry-chain.md", card: { id: "card-2", member: "sage" } });
    expect((await send()).existing).toBe(true);
    expect(cards).toEqual(['sage: Ingest clip: Mixing vocals: a "dry" chain']);
    const stored = await readSharedFile(manifest.sharedDir, first.relPath);
    expect(stored).toMatchObject({ ok: true, body: "## Chain\n\nCompress before the de-esser.\n", clip: { saved: true, tags: ["clippings", "audio"] } });
  });
});

describe("Obsidian vault notes", () => {
  it("reads a quoted title and every tag form through the shared front-matter parser", () => {
    expect(parseObsidianNoteMeta('---\ntitle: "Benchmarks: \\"quoted\\" & more"\ntags: [beta, "#alpha"]\n---\n\nSee [[Other]].', "file")).toEqual({
      title: 'Benchmarks: "quoted" & more', tags: ["alpha", "beta"], links: ["Other"],
    });
    expect(parseObsidianNoteMeta("---\ntags:\n  - b\n  - '#a'\n---\n\n# Heading\n", "file")).toEqual({ title: "Heading", tags: ["a", "b"], links: [] });
    expect(parseObsidianNoteMeta("---\ntags: b, a c\n---\n\nText", "file")).toEqual({ title: "file", tags: ["a", "b", "c"], links: [] });
  });

  it("opens a clipped vault note with its clip read", async () => {
    const vault = await makeTmp();
    await fs.mkdir(path.join(vault, "Clippings"), { recursive: true });
    await fs.writeFile(path.join(vault, "Clippings", "Mixing vocals.md"), clipperNote, "utf8");
    const manifest = librarianSquad(await makeTmp(), { adapter: "obsidian-vault", vaultPath: vault });
    const page = await readObsidianLibraryPage(manifest, "Clippings/Mixing vocals.md");
    expect(page).toMatchObject({
      ok: true,
      clip: { title: 'Mixing vocals: a "dry" chain', source: "https://mix.example.com/vocals?ref=home", created: "2026-12-20", tags: ["clippings", "audio"], saved: false },
    });
  });
});
