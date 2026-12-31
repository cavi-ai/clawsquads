import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

import { CLIP_PATH, createClipHandler } from "../../src/clip/route.js";
import { ClipDocumentTooLargeError, writeClip } from "../../src/clip/storage.js";
import {
  canonicalizeClipUrl,
  detectClipSourceKind,
  sanitizeClipMarkdown,
  suggestClipRouting,
} from "../../src/clip/sanitize-and-route.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), "clip-routing-"));
  roots.push(root);
  return root;
}

async function post(handler: ReturnType<typeof createClipHandler>, body: unknown) {
  const out = { status: 0, body: "" };
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: "POST",
    url: CLIP_PATH,
    headers: {},
  });
  await handler(
    req as never,
    { writeHead(s: number) { out.status = s; return this; }, end(c?: string) { out.body = c ?? ""; return this; } } as never,
  );
  return { status: out.status, json: JSON.parse(out.body) as Record<string, unknown> };
}

function makeSquad(input: {
  id: string;
  name: string;
  sharedDir: string;
  coordinator: { id: string; role: string; identity?: { name: string } };
  specialists?: Array<{ id: string; role: string; domain?: string; identity?: { name: string } }>;
  ephemerals?: Array<{ id: string; purpose: string; domain?: string }>;
}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: input.id,
    name: input.name,
    sharedDir: input.sharedDir,
    privateRoot: path.join(input.sharedDir, "..", "private"),
    coordinator: input.coordinator,
    specialists: input.specialists ?? [],
    ephemerals: input.ephemerals ?? [],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("clip sanitize-and-route helpers", () => {
  it("canonicalizes X, YouTube, Spotify, and tracking query parameters", () => {
    expect(canonicalizeClipUrl("https://twitter.com/alice/status/12345?s=20&t=abc&utm_source=ios")).toBe(
      "https://x.com/alice/status/12345",
    );
    expect(canonicalizeClipUrl("https://youtu.be/DemoClip001?si=track123&t=42")).toBe(
      "https://www.youtube.com/watch?t=42&v=DemoClip001",
    );
    expect(canonicalizeClipUrl("https://open.spotify.com/track/ExampleTrack01?si=xyz999&utm_medium=share")).toBe(
      "https://open.spotify.com/track/ExampleTrack01",
    );
    expect(canonicalizeClipUrl("https://example.com/article?b=2&utm_campaign=fall&fbclid=zzz&a=1")).toBe(
      "https://example.com/article?a=1&b=2",
    );
  });

  it("keeps functional parameters and the order of repeated values", () => {
    expect(canonicalizeClipUrl("https://example.com/settings?feature=export&sort=priority&sort=date&si=west&utm_source=demo")).toBe(
      "https://example.com/settings?feature=export&si=west&sort=priority&sort=date",
    );
  });

  it("detects clip source kinds", () => {
    expect(detectClipSourceKind("https://x.com/a/status/1")).toBe("x");
    expect(detectClipSourceKind("https://mobile.twitter.com/a/status/1")).toBe("x");
    expect(detectClipSourceKind("https://youtu.be/abc123")).toBe("youtube");
    expect(detectClipSourceKind("https://open.spotify.com/episode/xyz")).toBe("spotify");
    expect(detectClipSourceKind("https://github.com/org/repo")).toBe("github");
    expect(detectClipSourceKind("https://arxiv.org/abs/2501.00001")).toBe("arxiv");
    expect(detectClipSourceKind("https://www.reddit.com/r/programming")).toBe("reddit");
    expect(detectClipSourceKind("https://example.com/blog")).toBe("web");
  });

  it("strips zero-width/bidi characters and neutralizes unsafe markdown links including nested parens", () => {
    const raw = "Hello\u200B\u202E world [click](javascript:alert(1)) [nested](javascript:alert(foo(1))) [svg](data:image/svg+xml,<svg/>) [enc](&#106;avascript%3Aalert(1)) [bad](data:text/html,<script>) [ok](https://example.com) [wiki](https://en.wikipedia.org/wiki/Foo_(bar_(baz)))";
    expect(sanitizeClipMarkdown(raw)).toBe(
      "Hello world [click](blocked-unsafe-url) [nested](blocked-unsafe-url) [svg](blocked-unsafe-url) [enc](blocked-unsafe-url) [bad](blocked-unsafe-url) [ok](https://example.com) [wiki](https://en.wikipedia.org/wiki/Foo_(bar_(baz)))",
    );
  });

  it("preserves a long sequence of unmatched links and still sanitizes the links that close", () => {
    const malformed = "[broken](ordinary(text) ".repeat(30_000);
    expect(sanitizeClipMarkdown(malformed + "[click](javascript:alert(1))"))
      .toBe(malformed + "[click](blocked-unsafe-url)");
  });

  it("routes through the dedicated librarian squad while suggesting the matching domain lead", () => {
    const root = tempRoot();
    const librarianSquad = makeSquad({
      id: "library",
      name: "Team Librarian",
      sharedDir: path.join(root, "library", "shared"),
      coordinator: { id: "sage", role: "librarian", identity: { name: "Sage" } },
    });
    const mediaSquad = makeSquad({
      id: "media",
      name: "Media Studio",
      sharedDir: path.join(root, "media", "shared"),
      coordinator: { id: "director", role: "media lead" },
      specialists: [
        { id: "composer", role: "music director", domain: "music" },
        { id: "editor", role: "video director", domain: "video" },
      ],
    });
    const engSquad = makeSquad({
      id: "engineering",
      name: "Engineering Studio",
      sharedDir: path.join(root, "eng", "shared"),
      coordinator: { id: "tech-lead", role: "tech lead" },
      specialists: [{ id: "builder", role: "software builder", domain: "delivery" }],
    });

    const plan = suggestClipRouting([engSquad, mediaSquad, librarianSquad], {
      title: "Drum synthesis and music arrangement breakdown",
      url: "https://www.youtube.com/watch?v=abc",
      tags: ["music", "audio"],
      markdown: "Deep dive on music stems and mixing.",
      sourceKind: "youtube",
    });
    expect(plan).toMatchObject({
      ingestSquadId: "library",
      routedViaLibrarian: true,
      suggestedTarget: { squadId: "media", leadId: "composer", domain: "music" },
    });

    const noLib = suggestClipRouting([engSquad, mediaSquad], {
      title: "Software delivery workflow notes",
      url: "https://github.com/org/repo",
      tags: ["delivery"],
      markdown: "CI notes.",
      sourceKind: "github",
    });
    expect(noLib).toMatchObject({
      ingestSquadId: "engineering",
      routedViaLibrarian: false,
      suggestedTarget: { squadId: "engineering", leadId: "builder", domain: "delivery" },
    });
  });
});

describe("clip route auto-routing and canonical dedup", () => {
  it("routes squad:auto to the librarian, sanitizes markdown, adds routing hint, and dedupes tracking variants", async () => {
    const root = tempRoot();
    const library = makeSquad({
      id: "library",
      name: "Team Librarian",
      sharedDir: path.join(root, "library", "shared"),
      coordinator: { id: "sage", role: "librarian" },
    });
    const media = makeSquad({
      id: "media",
      name: "Media Studio",
      sharedDir: path.join(root, "media", "shared"),
      coordinator: { id: "director", role: "media lead" },
      specialists: [{ id: "composer", role: "music director", domain: "music" }],
    });
    const registry = createStaticRegistry([
      { id: "library", path: path.join(root, "library", "squad.json"), manifest: library },
      { id: "media", path: path.join(root, "media", "squad.json"), manifest: media },
    ]);
    const assigned: Array<{ member: string; title: string; notes: string }> = [];
    const handler = createClipHandler({
      registry,
      now: () => new Date("2026-12-23T12:00:00Z"),
      assign: async (_m, member, title, notes) => {
        assigned.push({ member, title, notes });
        return { ok: true, cardId: "card-99" };
      },
    });
    const first = await post(handler, {
      squad: "auto",
      url: "https://twitter.com/producer/status/42?s=20&t=abc",
      title: "Music arrangement thread",
      tags: ["music"],
      markdown: "Great chord tips\u200B [bad](javascript:alert(1))",
    });
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({
      ok: true,
      sourceKind: "x",
      canonicalUrl: "https://x.com/producer/status/42",
      routedSquad: "library",
      suggestedTarget: { squadId: "media", leadId: "composer", domain: "music" },
      card: { id: "card-99", member: "sage" },
    });
    expect(assigned[0]?.notes).toContain("Source kind: x");
    expect(assigned[0]?.notes).toContain("Suggested domain lead: media/composer (music)");
    const saved = readFileSync(String(first.json.path), "utf8");
    expect(saved).toContain('url: "https://x.com/producer/status/42"');
    expect(saved).toContain('sourceKind: "x"');
    expect(saved).toContain("[bad](blocked-unsafe-url)");
    expect(saved).not.toContain("\u200B");

    const dup = await post(handler, {
      squad: "auto",
      url: "https://x.com/producer/status/42?utm_source=web",
      title: "Music arrangement thread",
      tags: ["music"],
      markdown: "Great chord tips\u200B [bad](javascript:alert(1))",
    });
    expect(dup.status).toBe(200);
    expect(dup.json).toEqual({ ok: true, existing: true, path: first.json.path, relPath: first.json.relPath });
    expect(assigned).toHaveLength(1);
  });

  it("preserves an existing squad named auto and deduplicates a saved clip with an unnormalized address", async () => {
    const root = tempRoot();
    const auto = makeSquad({ id: "auto", name: "Automation", sharedDir: path.join(root, "auto"), coordinator: { id: "maintainer", role: "builder" } });
    const library = makeSquad({ id: "library", name: "Library", sharedDir: path.join(root, "library"), coordinator: { id: "sage", role: "Librarian" } });
    const registry = createStaticRegistry([
      { id: "auto", path: path.join(root, "auto.json"), manifest: auto },
      { id: "library", path: path.join(root, "library.json"), manifest: library },
    ]);
    const handler = createClipHandler({ registry, assign: async () => ({ ok: true, cardId: "card-99" }) });
    const clip = { squad: "auto", title: "Automation policy", markdown: "Draft policy", tags: [], media: [], files: [], ingest: false };
    const prior = await writeClip(auto.sharedDir, { ...clip, url: "https://example.com/policy?utm_source=old" }, new Date());
    const duplicate = await post(handler, { ...clip, url: "https://example.com/policy?utm_source=new" });
    expect(duplicate.json).toEqual({ ok: true, existing: true, path: prior.path, relPath: prior.relPath });
    const newClip = await post(handler, { ...clip, url: "https://example.com/another-policy" });
    expect(newClip.json).toMatchObject({ ok: true, routedSquad: "auto" });
    const routed = await post(handler, { ...clip, autoRoute: true, url: "https://example.com/routed-policy", ingest: true });
    expect(routed.json).toMatchObject({ ok: true, routedSquad: "library", card: { member: "sage" } });
  });

  it("answers a save that throws 500 with one plain sentence, and logs the message", async () => {
    const root = tempRoot();
    const blocker = path.join(root, "blocker");
    writeFileSync(blocker, "");
    const squad = makeSquad({ id: "notes", name: "Notes", sharedDir: path.join(blocker, "shared"), coordinator: { id: "sage", role: "Librarian" } });
    const logged: string[] = [];
    const handler = createClipHandler({
      registry: createStaticRegistry([{ id: "notes", path: path.join(root, "notes.json"), manifest: squad }]),
      assign: async () => ({ ok: true, cardId: "card-1" }),
      warn: (message) => logged.push(message),
    });
    const answer = await post(handler, { squad: "notes", title: "Policy", url: "https://example.com/policy", markdown: "Draft", tags: [], media: [], files: [], ingest: false });
    expect(answer.status).toBe(500);
    expect(answer.json).toEqual({ ok: false, errors: ["The clip was not saved: a file or folder it needs is missing. The gateway log has the detail."] });
    expect(logged).toEqual([expect.stringContaining(blocker)]);
  });

  it("throws ClipDocumentTooLargeError from writeClip and answers 413 on oversized documents", async () => {
    const root = tempRoot();
    const sharedDir = path.join(root, "shared");
    await expect(writeClip(sharedDir, {
      squad: "notes",
      url: "https://example.com/huge",
      title: "Huge clip",
      markdown: "a".repeat(4 * 1024 * 1024 + 128),
      tags: [],
      media: [],
      files: [],
      ingest: false,
    }, new Date("2026-12-23T12:00:00Z"))).rejects.toBeInstanceOf(ClipDocumentTooLargeError);

    const squad = makeSquad({ id: "notes", name: "Notes", sharedDir, coordinator: { id: "sage", role: "Librarian" } });
    const handler = createClipHandler({
      registry: createStaticRegistry([{ id: "notes", path: path.join(root, "notes.json"), manifest: squad }]),
      assign: async () => ({ ok: true, cardId: "card-1" }),
    });
    // Build a clip body where markdown + serialized YAML tags/selection exceed CLIP_READER_MAX_BYTES (4 MB).
    const body = {
      squad: "notes",
      url: "https://example.com/huge-route",
      title: "Huge route clip",
      markdown: "x".repeat(1_000_000),
      selection: "y".repeat(1_000_000),
      tags: Array.from({ length: 1 }, () => "z".repeat(10)),
      media: Array.from({ length: 1000 }, (_, i) => ({ url: `https://example.com/${i}/${"m".repeat(2500)}`, kind: "image" })),
      files: [],
      ingest: false,
    };
    const answer = await post(handler, body);
    expect(answer.status).toBe(413);
    expect(answer.json).toEqual({ ok: false, errors: ["clip document is larger than 4 MB"] });
  });
});
