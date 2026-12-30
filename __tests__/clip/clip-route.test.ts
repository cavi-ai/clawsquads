import { mkdtempSync, readFileSync, existsSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { root } from "openclaw/plugin-sdk/security-runtime";

import { parseClipBody } from "../../src/clip/markdown.js";
import { CLIP_MAX_BODY_BYTES, CLIP_PATH } from "../../src/clip/route.js";
import { saveClip, writeClip } from "../../src/clip/storage.js";
import { memoryMemberFolder } from "../../src/host/member/member-folder-memory.js";
import { registerControlUiPanel } from "../../src/control-ui/register.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

function manifest(id: string, sharedDir: string, specialists: Array<Record<string, unknown>>): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1, id, name: `Squad ${id}`, sharedDir, privateRoot: path.join(sharedDir, "..", "private"),
    coordinator: { id: `${id}-lead`, role: "planner" }, specialists,
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

function setup(opts: { workboard?: boolean } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "clip-route-"));
  const withLib = manifest("with-lib", path.join(root, "lib", "shared"), [{ id: "wl-books", role: "librarian" }, { id: "wl-ops", domain: "ops" }]);
  const noLib = manifest("no-lib", path.join(root, "nolib", "shared"), [{ id: "nl-ops", domain: "ops" }]);
  const registry = createStaticRegistry([
    { id: "with-lib", path: path.join(root, "lib", "squad.json"), manifest: withLib },
    { id: "no-lib", path: path.join(root, "nolib", "squad.json"), manifest: noLib },
  ]);
  const calls: string[][] = [];
  const run: ClawCommandRunner = async (args) => {
    calls.push(args);
    if (args[0] === "workboard" && args[1] === "list") return { code: 0, stdout: '{"cards":[]}', stderr: "" };
    if (args[0] === "gateway" && args[2] === "workboard.cards.create") {
      return opts.workboard === false
        ? { code: 1, stdout: "", stderr: "unknown method: workboard.cards.create" }
        : { code: 0, stdout: JSON.stringify({ card: { id: "card-77" } }), stderr: "" };
    }
    return { code: 0, stdout: JSON.stringify({ board: { id: "b" } }), stderr: "" };
  };
  const routes: Array<{ path: string; auth: string; handler: (req: unknown, res: unknown) => Promise<unknown> }> = [];
  const api = {
    registerHttpRoute: (r: (typeof routes)[number]) => routes.push(r),
    on: () => {},
    session: { controls: { registerControlUiDescriptor: () => {} } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  registerControlUiPanel(api, {
    registry, run, ledger: openLedger(":memory:"), prewarm: false,
    lastSquadPath: path.join(root, "last.json"), workflowProposalsDir: path.join(root, "proposals"),
  });
  const route = routes.find((r) => r.path === CLIP_PATH)!;
  async function call(method: string, url: string, body?: unknown) {
    const out = { status: 0, body: "" };
    const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
    await route.handler(
      Object.assign(Readable.from(text ? [Buffer.from(text)] : []), { method, url, headers: {} }),
      { writeHead(s: number) { out.status = s; return this; }, end(c?: string) { out.body = c ?? ""; return this; } },
    );
    return { status: out.status, json: out.body ? JSON.parse(out.body) : null };
  }
  return { root, withLib, noLib, route, call, calls };
}

const base = { squad: "with-lib", url: "https://example.com/post", title: "A Post: Part 1", markdown: "# Heading\n\nBody text." };
const png = Buffer.from([137, 80, 78, 71]).toString("base64");

describe("clip route", () => {
  it("registers behind gateway authentication", () => {
    expect(setup().route.auth).toBe("gateway");
  });

  it("writes the clip with front matter, selection blockquote and saved media", async () => {
    const s = setup();
    const r = await s.call("POST", CLIP_PATH, {
      ...base, selection: "chosen line\nsecond", tags: ["web", "research"],
      media: [{ url: "https://example.com/a.png", kind: "image", name: "a.png" }, { url: "https://example.com/v.mp4", kind: "video" }],
      files: [{ name: "a.png", mime: "image/png", base64: png }],
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, mediaSaved: 1 });
    const file: string = r.json.path;
    expect(r.json.relPath).toBe("clips/" + path.basename(file));
    expect(file).toMatch(/clips[\\/]\d{4}-\d{2}-\d{2}-a-post-part-1\.md$/);
    const text = readFileSync(file, "utf8");
    expect(text).toContain('url: "https://example.com/post"');
    expect(text).toContain('title: "A Post: Part 1"');
    expect(text).toContain('tags: ["web", "research"]');
    expect(text).toMatch(/clippedAt: "\d{4}-\d{2}-\d{2}T/);
    expect(text).toContain("> chosen line\n> second");
    expect(text).toContain("# Heading");
    const slug = path.basename(file, ".md");
    // Flat lists only: every media link, then every saved file. The video was not uploaded, so it stays a link.
    expect(text).toContain('media: ["https://example.com/a.png", "https://example.com/v.mp4"]');
    expect(text).toContain(`mediaFiles: ["media/${slug}/a.png"]`);
    expect(text).toContain(`\n![a.png](media/${slug}/a.png)\n`);
    const mediaFile = path.join(path.dirname(file), "media", slug, "a.png");
    expect(readFileSync(mediaFile).toString("base64")).toBe(png);
    expect(readdirSync(path.dirname(file)).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("returns the existing clip for the same url and content and writes nothing", async () => {
    const s = setup();
    const first = await s.call("POST", CLIP_PATH, base);
    const before = s.calls.length;
    const again = await s.call("POST", CLIP_PATH, base);
    expect(again.json).toEqual({ ok: true, existing: true, path: first.json.path, relPath: first.json.relPath });
    expect(s.calls.length).toBe(before);
    expect(readdirSync(path.dirname(first.json.path)).filter((n) => n.endsWith(".md"))).toHaveLength(1);
    const changed = await s.call("POST", CLIP_PATH, { ...base, markdown: "different" });
    expect(changed.json.path).not.toBe(first.json.path);
  });

  it("saves a newly selected media link and deduplicates the same note after rebuilding the index", async () => {
    const s = setup();
    const first = await s.call("POST", CLIP_PATH, { ...base, ingest: false });
    const body = { ...base, ingest: false, media: [{ url: "https://example.com/diagram.png", kind: "image" }] };
    const second = await s.call("POST", CLIP_PATH, body);
    expect(second.status).toBe(200);
    expect(second.json.path).not.toBe(first.json.path);
    const saved = readFileSync(second.json.path, "utf8");
    expect(saved).toContain('media: ["https://example.com/diagram.png"]');
    expect((await s.call("POST", CLIP_PATH, body)).json).toMatchObject({ existing: true, path: second.json.path });

    rmSync(path.join(path.dirname(second.json.path), ".index.json"));
    expect((await s.call("POST", CLIP_PATH, body)).json).toMatchObject({ existing: true, path: second.json.path });
  });

  it("queues a clip saved without ingest when the same page is submitted with ingest enabled", async () => {
    const s = setup();
    const saved = await s.call("POST", CLIP_PATH, { ...base, ingest: false });
    const content = readFileSync(saved.json.path, "utf8");
    const queued = await s.call("POST", CLIP_PATH, base);
    expect(queued.json).toMatchObject({ ok: true, existing: true, path: saved.json.path, card: { id: "card-77" } });
    expect((await s.call("POST", CLIP_PATH, base)).json.card).toBeUndefined();
    expect(readFileSync(saved.json.path, "utf8")).toBe(content);
    expect(s.calls.filter((args) => args[2] === "workboard.cards.create")).toHaveLength(1);
  });

  it("refuses each limit naming the field", async () => {
    const s = setup();
    const big = await s.call("POST", CLIP_PATH, { ...base, markdown: "x".repeat(1_048_577) });
    expect(big.status).toBe(413);
    expect(big.json.errors[0]).toContain("markdown");
    const many = await s.call("POST", CLIP_PATH, { ...base, files: Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.txt`, mime: "text/plain", base64: "AA==" })) });
    expect(many.status).toBe(413);
    expect(many.json.errors[0]).toContain("files");
    const huge = await s.call("POST", CLIP_PATH, { ...base, files: [{ name: "big.bin", mime: "x/y", base64: Buffer.alloc(10 * 1_048_576 + 1).toString("base64") }] });
    expect(huge.status).toBe(413);
    expect(huge.json.errors[0]).toContain("files[0]");
    const tags = await s.call("POST", CLIP_PATH, { ...base, tags: Array.from({ length: 21 }, (_, i) => `t${i}`) });
    expect(tags.status).toBe(400);
    expect(tags.json.errors[0]).toContain("tags");
    const longTag = await s.call("POST", CLIP_PATH, { ...base, tags: ["x".repeat(41)] });
    expect(longTag.status).toBe(400);
    const scheme = await s.call("POST", CLIP_PATH, { ...base, url: "file:///etc/passwd" });
    expect(scheme.status).toBe(400);
    expect(scheme.json.errors[0]).toContain("url");
    expect(existsSync(path.join(s.withLib.sharedDir, "clips"))).toBe(false);
  });

  it("refuses a traversal file name and writes nothing", async () => {
    const s = setup();
    for (const name of ["../../evil.sh", "a/../../b.png", "/etc/passwd"]) {
      const r = await s.call("POST", CLIP_PATH, { ...base, files: [{ name, mime: "x/y", base64: "AA==" }] });
      expect(r.status).toBe(400);
      expect(r.json.errors[0]).toContain("files[0].name");
    }
    expect(existsSync(path.join(s.withLib.sharedDir, "clips"))).toBe(false);
    const ok = await s.call("POST", CLIP_PATH, { ...base, files: [{ name: "dir/inner pic.png", mime: "image/png", base64: "AA==" }] });
    expect(ok.status).toBe(200);
    expect(readdirSync(path.join(path.dirname(ok.json.path), "media", path.basename(ok.json.path, ".md")))).toEqual(["inner_pic.png"]);
  });

  it("answers 404 for an unknown squad", async () => {
    const s = setup();
    const r = await s.call("POST", CLIP_PATH, { ...base, squad: "nope" });
    expect(r.status).toBe(404);
  });

  it("creates the ingest card for the librarian, else the coordinator, with the mounted path", async () => {
    const s = setup();
    const lib = await s.call("POST", CLIP_PATH, base);
    expect(lib.json.card).toEqual({ id: "card-77", member: "wl-books" });
    const create = s.calls.find((c) => c[0] === "gateway" && c[2] === "workboard.cards.create")!;
    const params = JSON.parse(create[4]!) as { title: string; agentId: string; notes: string };
    expect(params.title).toBe("Ingest clip: A Post: Part 1");
    expect(params.agentId).toBe("wl-books");
    expect(params.notes).toContain(`/squad/clips/${path.basename(lib.json.path)}`);
    const coord = await s.call("POST", CLIP_PATH, { ...base, squad: "no-lib" });
    expect(coord.json.card).toEqual({ id: "card-77", member: "no-lib-lead" });
    const skipped = await s.call("POST", CLIP_PATH, { ...base, url: "https://example.com/other", ingest: false });
    expect(skipped.json.card).toBeNull();
  });

  it("still saves when Workboard is disabled", async () => {
    const s = setup({ workboard: false });
    const r = await s.call("POST", CLIP_PATH, base);
    expect(r.status).toBe(200);
    expect(r.json.card).toBeNull();
    expect(r.json.cardReason).toContain("workboard");
    expect(existsSync(r.json.path)).toBe(true);
  });

  it("lists squads for the picker", async () => {
    const s = setup();
    const r = await s.call("GET", `${CLIP_PATH}?squads=1`);
    expect(r.json).toEqual([{ id: "no-lib", name: "Squad no-lib" }, { id: "with-lib", name: "Squad with-lib" }]);
  });
});

describe("clip index", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const clip = (n: number) => {
    const parsed = parseClipBody({ squad: "s", url: `https://example.com/post-${n}`, title: `Post ${n}`, markdown: `Body ${n}` });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    return parsed.clip;
  };
  const sharedDir = () => path.join(mkdtempSync(path.join(os.tmpdir(), "clip-index-")), "shared");
  const indexOf = (shared: string) =>
    JSON.parse(readFileSync(path.join(shared, "clips", ".index.json"), "utf8")) as { clips: Record<string, { url: string; hash: string }> };

  it("finds a duplicate among many clips by reading the index and the one matching clip", async () => {
    const shared = sharedDir();
    for (let n = 0; n < 12; n += 1) await writeClip(shared, clip(n), now);
    expect(Object.keys(indexOf(shared).clips)).toHaveLength(12);

    const reads: string[] = [];
    const counting: typeof root = async (dir, options) => {
      const real = await root(dir, options);
      return new Proxy(real, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target) as unknown;
          if (typeof value !== "function") return value;
          if (prop !== "readText") return value.bind(target);
          return (rel: string, ...rest: unknown[]) => {
            reads.push(rel);
            return (value as (...args: unknown[]) => unknown).call(target, rel, ...rest);
          };
        },
      });
    };
    const again = await writeClip(shared, clip(7), now, counting);
    expect(again.existing).toBe(true);
    expect(reads).toEqual(["clips/.index.json", again.relPath]);
  }, 30_000);

  it("saves a clip and finds its duplicate in a folder held in memory", async () => {
    const folder = memoryMemberFolder("/squad/shared");
    const open = async () => folder;
    const first = await writeClip("/squad/shared", clip(1), now, open);
    expect(first.existing).toBe(false);
    expect(await writeClip("/squad/shared", clip(1), now, open)).toMatchObject({ existing: true, relPath: first.relPath });
    expect([...folder.files.keys()].sort()).toEqual(["clips/.index.json", first.relPath].sort());
    expect(existsSync("/squad/shared")).toBe(false);
  });

  it("canonicalizes url and sanitizes markdown and selection in saveClip", async () => {
    const shared = sharedDir();
    const squadManifest = manifest("clip-norm", shared, [{ id: "cn-lib", role: "librarian" }]);
    const parsed = parseClipBody({
      squad: "clip-norm",
      url: "https://twitter.com/user/status/123?utm_source=x&s=20&fbclid=abc",
      title: "Unsafe Clip",
      markdown: "Click [evil](javascript:alert(1))\u200B here",
      selection: "Sel [bad](data:text/html,<script>alert(1)</script>)\u202E",
      ingest: true,
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const notes: string[] = [];
    const res = await saveClip(
      squadManifest,
      parsed.clip,
      now,
      async (_m, _member, _task, note) => {
        notes.push(note);
        return { ok: true, cardId: "card-1" };
      },
    );
    const saved = readFileSync(res.path, "utf8");
    expect(saved).toContain('url: "https://x.com/user/status/123"');
    expect(saved).not.toContain("utm_source");
    expect(saved).not.toContain("\u200B");
    expect(saved).not.toContain("\u202E");
    expect(saved).toContain("[evil](blocked-unsafe-url)");
    expect(saved).toContain("[bad](blocked-unsafe-url)");
    expect(notes[0]).toContain("Source: https://x.com/user/status/123");
  });

  it("rebuilds a missing index from the clip files and still finds the duplicate", async () => {
    const shared = sharedDir();
    const first = await writeClip(shared, clip(1), now);
    await writeClip(shared, clip(2), now);
    rmSync(path.join(shared, "clips", ".index.json"));
    expect(await writeClip(shared, clip(1), now)).toMatchObject({ existing: true, relPath: first.relPath });
    expect(Object.keys(indexOf(shared).clips).sort()).toEqual(readdirSync(path.join(shared, "clips")).filter((n) => n.endsWith(".md")).sort());
  });

  it("does not take an edited clip for the one it was", async () => {
    const shared = sharedDir();
    const first = await writeClip(shared, clip(1), now);
    const text = readFileSync(first.path, "utf8");
    writeFileSync(first.path, text.replace(/\nhash: "[^"]*"\n/, '\nhash: "edited"\n'));
    const again = await writeClip(shared, clip(1), now);
    expect(again.existing).toBe(false);
    expect(again.relPath).not.toBe(first.relPath);
  });

  it("finds an equivalent clip after a file is replaced at an indexed path", async () => {
    const shared = sharedDir();
    const first = await writeClip(shared, clip(1), now);
    const second = await writeClip(shared, clip(2), now);
    rmSync(first.path);
    renameSync(second.path, first.path);
    expect(await writeClip(shared, clip(2), now)).toMatchObject({ existing: true, relPath: first.relPath });
  });
});

describe("clip route body limit", () => {
  it("refuses a file over the limit at the limit, whatever follows it", async () => {
    const s = setup();
    const whole = JSON.stringify({ ...base, files: [{ name: "big.bin", mime: "x/y", base64: "A".repeat(14 * 1_048_576) }] });
    const r = await s.call("POST", CLIP_PATH, whole.slice(0, -8) + " and then text that is not JSON");
    expect(r.status).toBe(413);
    expect(r.json.errors[0]).toContain("files[0]");
    expect(existsSync(path.join(s.withLib.sharedDir, "clips"))).toBe(false);
  });

  it("answers a file over the limit on a real connection, and saves a file sent the same way", async () => {
    const s = setup();
    const server = createServer((req: IncomingMessage, res: ServerResponse) => void s.route.handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${CLIP_PATH}`;
      const post = (bytes: Buffer) => fetch(url, { method: "POST", body: JSON.stringify({ ...base, files: [{ name: "sent.bin", mime: "x/y", base64: bytes.toString("base64") }] }) });
      const over = await post(Buffer.alloc(11 * 1_048_576));
      expect(over.status).toBe(413);
      expect(((await over.json()) as { errors: string[] }).errors[0]).toContain("files[0]");
      const bytes = Buffer.from(Array.from({ length: 300_001 }, (_, i) => i % 251));
      const saved = (await (await post(bytes)).json()) as { ok: boolean; path: string; mediaSaved: number };
      expect(saved).toMatchObject({ ok: true, mediaSaved: 1 });
      expect(readFileSync(path.join(path.dirname(saved.path), "media", path.basename(saved.path, ".md"), "sent.bin")).equals(bytes)).toBe(true);

      const chunk = Buffer.alloc(1_048_576, 0x20);
      const pieces = Readable.from(Array.from({ length: Math.floor(CLIP_MAX_BODY_BYTES / chunk.length) + 1 }, () => chunk));
      const oversized = await new Promise<number>((resolve, reject) => {
        const outgoing = request(url, { method: "POST", headers: { "transfer-encoding": "chunked" } }, (response) => {
          pieces.destroy();
          response.resume();
          response.once("end", () => resolve(response.statusCode!));
          response.once("error", reject);
        });
        outgoing.once("error", reject);
        pieces.pipe(outgoing);
      });
      expect(oversized).toBe(413);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("refuses a body declared over the size limit without reading it and disables keep-alive", async () => {
    const s = setup();
    let read = false;
    const out = { status: 0, body: "" };
    const res = {
      shouldKeepAlive: true,
      writeHead(status: number) { out.status = status; return this; },
      end(chunk?: string) { out.body = chunk ?? ""; return this; },
    };
    await s.route.handler(
      {
        method: "POST",
        url: CLIP_PATH,
        headers: { "content-length": String(CLIP_MAX_BODY_BYTES + 1) },
        [Symbol.asyncIterator]: async function* () {
          read = true;
          yield Buffer.from("{}");
        },
      },
      res,
    );
    expect(out.status).toBe(413);
    expect(res.shouldKeepAlive).toBe(false);
    expect(read).toBe(false);
  });
});
