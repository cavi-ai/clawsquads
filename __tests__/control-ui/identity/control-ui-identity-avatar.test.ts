import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  UnknownAvatarMemberError,
  memberHasAvatar,
  resolveMemberAvatar,
  type HostMemberIdentity,
  type IdentityAvatarDeps,
} from "../../../src/control-ui/identity/identity-avatar.js";
import { createPanelGetHandler } from "../../../src/control-ui/register/get-handler.js";
import type { PanelRouteContext } from "../../../src/control-ui/register/types.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";

function manifest(): SquadManifest {
  const r = parseSquadManifest({
    schemaVersion: 1,
    id: "delivery-team",
    sharedDir: "/s/shared",
    privateRoot: "/priv",
    coordinator: { id: "atlas" },
    specialists: [{ id: "vale", domain: "delivery" }],
    ephemerals: [{ id: "scout", purpose: "p" }],
  });
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.manifest;
}

function deps(overrides: Partial<IdentityAvatarDeps> & { hostIdentity?: (id: string) => HostMemberIdentity | undefined } = {}): IdentityAvatarDeps {
  return {
    readFile: async () => {
      throw new Error("readFile must not be called");
    },
    stat: async () => {
      throw new Error("stat must not be called");
    },
    hostIdentity: () => undefined,
    ...overrides,
  };
}

describe("resolveMemberAvatar", () => {
  it("decodes a manifest data URI, mime from the URI", async () => {
    const m = manifest();
    m.coordinator.identity = { avatar: "data:image/png;base64,aGVsbG8=" };
    const result = await resolveMemberAvatar({ manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" }, deps());
    expect(result).toEqual({ kind: "bytes", mime: "image/png", body: Buffer.from("hello") });
  });

  it("reads a manifest-relative file, resolved against dirname(manifestPath)", async () => {
    const m = manifest();
    m.coordinator.identity = { avatar: "atlas.png" };
    const seen: string[] = [];
    const result = await resolveMemberAvatar(
      { manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" },
      deps({
        stat: async (p) => { seen.push(p); return { size: 5 }; },
        readFile: async (p) => { seen.push(p); return Buffer.from("PNGDATA"); },
      }),
    );
    expect(result).toEqual({ kind: "bytes", mime: "image/png", body: Buffer.from("PNGDATA") });
    expect(seen).toEqual(["/s/atlas.png", "/s/atlas.png"]);
  });

  it("reads the host-resolved local file as-is, never re-resolving it against privateRoot", async () => {
    const m = manifest();
    const seen: string[] = [];
    const result = await resolveMemberAvatar(
      { manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" },
      deps({
        hostIdentity: (id) => (id === "atlas" ? { avatar: { kind: "local", filePath: "/host/ws/atlas/pic.webp" } } : undefined),
        stat: async (p) => { seen.push(p); return { size: 5 }; },
        readFile: async (p) => { seen.push(p); return Buffer.from("WEBPDATA"); },
      }),
    );
    expect(result).toEqual({ kind: "bytes", mime: "image/webp", body: Buffer.from("WEBPDATA") });
    expect(seen).toEqual(["/host/ws/atlas/pic.webp", "/host/ws/atlas/pic.webp"]);
  });

  it("manifest avatar wins over the host resolver", async () => {
    const m = manifest();
    m.coordinator.identity = { avatar: "data:image/png;base64,aGVsbG8=" };
    const result = await resolveMemberAvatar(
      { manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" },
      deps({ hostIdentity: () => ({ avatar: { kind: "remote", url: "http://h/x.png" } }) }),
    );
    expect(result).toEqual({ kind: "bytes", mime: "image/png", body: Buffer.from("hello") });
  });

  it("an ephemeral gets the host avatar when its id is a host agent, and none otherwise", async () => {
    const m = manifest();
    const host = (id: string): HostMemberIdentity | undefined =>
      id === "scout" ? { avatar: { kind: "remote", url: "http://h/scout.png" } } : undefined;
    expect(await resolveMemberAvatar({ manifest: m, manifestPath: "/s/squad.json", memberId: "scout" }, deps({ hostIdentity: host })))
      .toEqual({ kind: "url", url: "http://h/scout.png" });
    expect(await memberHasAvatar({ manifest: m, manifestPath: "/s/squad.json", memberId: "scout" }, { stat: deps().stat, hostIdentity: host })).toBe(true);
    expect(await resolveMemberAvatar({ manifest: m, manifestPath: "/s/squad.json", memberId: "scout" }, deps()))
      .toEqual({ kind: "none", reason: "no-avatar" });
  });

  it("passes a remote host avatar straight through as a url", async () => {
    const m = manifest();
    const result = await resolveMemberAvatar(
      { manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" },
      deps({ hostIdentity: () => ({ avatar: { kind: "remote", url: "https://cdn.example.com/x.png" } }) }),
    );
    expect(result).toEqual({ kind: "url", url: "https://cdn.example.com/x.png" });
  });

  it("refuses an unsupported extension without reading the file", async () => {
    const m = manifest();
    m.coordinator.identity = { avatar: "avatar.txt" };
    const result = await resolveMemberAvatar({ manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" }, deps());
    expect(result).toEqual({ kind: "none", reason: "unsupported-extension" });
  });

  it("refuses a file over 2 MiB using the stat size, never allocating the bytes", async () => {
    const m = manifest();
    m.coordinator.identity = { avatar: "big.png" };
    let read = false;
    const result = await resolveMemberAvatar(
      { manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" },
      deps({
        stat: async () => ({ size: 2 * 1024 * 1024 + 1 }),
        readFile: async () => { read = true; return Buffer.alloc(0); },
      }),
    );
    expect(result).toEqual({ kind: "none", reason: "too-large" });
    expect(read).toBe(false);
  });

  it("refuses a manifest avatar path that resolves outside the manifest directory", async () => {
    const m = manifest();
    // Bypasses the manifest schema's own ".." refusal to prove the resolver defends itself too.
    m.coordinator.identity = { avatar: "../outside.png" };
    const result = await resolveMemberAvatar({ manifest: m, manifestPath: "/s/nested/squad.json", memberId: "atlas" }, deps());
    expect(result).toEqual({ kind: "none", reason: "outside-directory" });
  });

  it("throws a typed error for an id that is neither a member nor an ephemeral", async () => {
    const m = manifest();
    await expect(resolveMemberAvatar({ manifest: m, manifestPath: "/s/squad.json", memberId: "ghost" }, deps()))
      .rejects.toBeInstanceOf(UnknownAvatarMemberError);
  });

  it("reports no-avatar when neither the manifest nor host config has one", async () => {
    const m = manifest();
    const result = await resolveMemberAvatar({ manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" }, deps());
    expect(result).toEqual({ kind: "none", reason: "no-avatar" });
  });
});

describe("memberHasAvatar", () => {
  it("is true for a data URI or url source without any stat call", async () => {
    const m = manifest();
    m.coordinator.identity = { avatar: "data:image/png;base64,aGVsbG8=" };
    expect(await memberHasAvatar({ manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" }, deps())).toBe(true);
  });

  it("stats (never reads) a local file to decide presence", async () => {
    const m = manifest();
    m.coordinator.identity = { avatar: "atlas.png" };
    expect(
      await memberHasAvatar(
        { manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" },
        { stat: async () => ({ size: 5 }), hostIdentity: () => undefined },
      ),
    ).toBe(true);
    expect(
      await memberHasAvatar(
        { manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" },
        { stat: async () => { throw new Error("missing"); }, hostIdentity: () => undefined },
      ),
    ).toBe(false);
  });

  it("is false when nothing is configured", async () => {
    const m = manifest();
    expect(
      await memberHasAvatar({ manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" }, { stat: deps().stat, hostIdentity: () => undefined }),
    ).toBe(false);
  });
});

describe("resolveMemberAvatar host-config boundaries", () => {
  it("refuses a host data URI that is not an image", async () => {
    const m = manifest();
    const result = await resolveMemberAvatar(
      { manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" },
      deps({ hostIdentity: () => ({ avatar: { kind: "data", url: "data:text/html;base64,PHNjcmlwdD4=" } }) }),
    );
    expect(result).toEqual({ kind: "none", reason: "unsupported-mime" });
  });

  it("refuses a host local file with an unsupported extension without reading it", async () => {
    const m = manifest();
    const result = await resolveMemberAvatar(
      { manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" },
      deps({ hostIdentity: () => ({ avatar: { kind: "local", filePath: "/host/ws/atlas/notes.txt" } }) }),
    );
    expect(result).toEqual({ kind: "none", reason: "unsupported-extension" });
  });

  it("refuses a data URI whose decoded bytes exceed AVATAR_MAX_BYTES", async () => {
    const m = manifest();
    const oversized = `data:image/png;base64,${Buffer.alloc(2 * 1024 * 1024 + 1).toString("base64")}`;
    m.coordinator.identity = { avatar: oversized };
    expect(await resolveMemberAvatar({ manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" }, deps()))
      .toEqual({ kind: "none", reason: "too-large" });
    const overRaw = `data:image/png;base64,${"A".repeat(2 * 1024 * 1024 * 2)}`;
    m.coordinator.identity = { avatar: overRaw };
    expect(await resolveMemberAvatar({ manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" }, deps()))
      .toEqual({ kind: "none", reason: "too-large" });
  });

  it("rejects absolute manifest avatar paths outside manifestDir and symlinks escaping manifestDir", async () => {
    const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-avatar-")));
    const manifestDir = path.join(base, "squad");
    const outsideDir = path.join(base, "outside");
    try {
      await fs.mkdir(manifestDir, { recursive: true });
      await fs.mkdir(outsideDir, { recursive: true });
      const outsidePng = path.join(outsideDir, "secret.png");
      await fs.writeFile(outsidePng, "SECRET");
      await fs.symlink(outsidePng, path.join(manifestDir, "escape.png"));
      const insidePng = path.join(manifestDir, "ok.png");
      await fs.writeFile(insidePng, "OKPNG");

      const m = manifest();
      const manifestPath = path.join(manifestDir, "squad.json");
      const realDeps = deps({ stat: (p) => fs.stat(p), readFile: (p) => fs.readFile(p) });

      m.coordinator.identity = { avatar: outsidePng };
      expect(await resolveMemberAvatar({ manifest: m, manifestPath, memberId: "atlas" }, realDeps))
        .toEqual({ kind: "none", reason: "outside-directory" });

      m.coordinator.identity = { avatar: "escape.png" };
      expect(await resolveMemberAvatar({ manifest: m, manifestPath, memberId: "atlas" }, realDeps))
        .toEqual({ kind: "none", reason: "outside-directory" });
      expect(await memberHasAvatar({ manifest: m, manifestPath, memberId: "atlas" }, realDeps)).toBe(false);

      m.coordinator.identity = { avatar: insidePng };
      expect(await resolveMemberAvatar({ manifest: m, manifestPath, memberId: "atlas" }, realDeps))
        .toEqual({ kind: "bytes", mime: "image/png", body: Buffer.from("OKPNG") });
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it("resolves manifest https:// avatar URLs directly including extensionless query URLs", async () => {
    const m = manifest();
    const url = "https://cdn.example.com/avatar?id=atlas&size=256";
    m.coordinator.identity = { avatar: url };
    const noHost = deps({ hostIdentity: () => undefined });
    expect(await memberHasAvatar({ manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" }, noHost)).toBe(true);
    expect(await resolveMemberAvatar({ manifest: m, manifestPath: "/s/squad.json", memberId: "atlas" }, noHost))
      .toEqual({ kind: "url", url });
  });
});

describe("handleAvatarGet security headers", () => {
  async function fetchAvatarHeaders(mime: string, body: Buffer) {
    const m = manifest();
    const ctx = {
      select: () => ({ entry: { id: m.id, path: "/s/squad.json", manifest: m }, unknown: false }),
      reasonFor: () => undefined,
      readAllowed: () => true,
      readToken: "tok",
      resolveAvatar: async () => ({ kind: "bytes" as const, mime, body }),
    } as unknown as PanelRouteContext;
    const handler = createPanelGetHandler(ctx);
    let headers: Record<string, string> = {};
    let status = 0;
    const res = {
      writeHead(code: number, h: Record<string, string>) {
        status = code;
        headers = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
      },
      end() {},
    };
    await handler({ url: "/plugins/clawsquads/?avatar=atlas", headers: {} } as never, res as never);
    return { status, headers };
  }

  it("sets nosniff on raster avatars and sandboxes SVG avatars as attachments", async () => {
    const png = await fetchAvatarHeaders("image/png", Buffer.from("PNG"));
    expect(png.status).toBe(200);
    expect(png.headers["x-content-type-options"]).toBe("nosniff");
    expect(png.headers["content-security-policy"]).toBeUndefined();
    expect(png.headers["content-disposition"]).toBeUndefined();

    const svg = await fetchAvatarHeaders("image/svg+xml", Buffer.from("<svg/>"));
    expect(svg.status).toBe(200);
    expect(svg.headers["x-content-type-options"]).toBe("nosniff");
    expect(svg.headers["content-security-policy"]).toBe("sandbox; default-src 'none'");
    expect(svg.headers["content-disposition"]).toBe("attachment");
  });
});
