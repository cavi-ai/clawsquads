// Resolves the bytes (or URL) behind a squad member's avatar for the panel's `?avatar=` route.
//
// The gateway's own `/avatar/<id>` route needs control-UI auth the plugin frame does not carry, so
// the plugin resolves and serves the bytes itself. Two sources, tried in order: the manifest's own
// `identity.avatar` (an operator-authored cosmetic field, already refused a ".." segment at parse
// time — this still re-checks the resolved path defensively), then the host's own resolution
// (host-identity.ts: config roster, then the workspace IDENTITY.md), whose local files the host has
// already confined to the agent's workspace. Packaged portraits provide defaults for stock templates
// and preset members, including profiles whose identities are independent of their backing agent.
import { realpathSync } from "node:fs";
import path from "node:path";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import { backingAgentId, hasEphemeralBacking } from "../../profiles/ephemeral/ephemeral-backing.js";
import { resolveBundledPortrait, stockTemplatePortrait } from "../../templates/bundled-portraits.js";

/** Local avatar files render inline only from this extension set — the same set the host uses. */
const AVATAR_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
const MAX_BASE64_CHARS = Math.ceil(AVATAR_MAX_BYTES / 3) * 4;

const DATA_URI_RE = /^data:([a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+);base64,([\s\S]*)$/;

/** The host resolver's avatar answer for one agent, `none` omitted. */
export type HostAvatar =
  | { kind: "local"; filePath: string }
  | { kind: "remote"; url: string }
  | { kind: "data"; url: string };

export type HostMemberIdentity = { avatar?: HostAvatar; emoji?: string; name?: string };

export type IdentityAvatarDeps = {
  readFile(path: string): Promise<Buffer>;
  stat(path: string): Promise<{ size: number }>;
  hostIdentity(memberId: string): HostMemberIdentity | undefined;
};

export type AvatarResolution =
  | { kind: "bytes"; mime: string; body: Buffer }
  | { kind: "url"; url: string }
  | { kind: "none"; reason: string };

export type ResolveMemberAvatarParams = { manifest: SquadManifest; manifestPath: string; memberId: string };

/** Thrown for any id that is neither a first-class member nor an ephemeral of the squad. */
export class UnknownAvatarMemberError extends Error {
  constructor(public readonly memberId: string) {
    super(`unknown member id ${JSON.stringify(memberId)}`);
    this.name = "UnknownAvatarMemberError";
  }
}

/** True when `target` is `root` itself or a descendant of it. */
function isWithinDir(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function extensionMime(filePath: string): string | undefined {
  return AVATAR_MIME_BY_EXT[path.extname(filePath).toLowerCase()];
}

type AvatarSource =
  | { kind: "data"; value: string }
  | { kind: "url"; url: string }
  | { kind: "file"; path: string; withinBoundary: boolean }
  | { kind: "none" };

/** Explicit manifest avatars win. Bundled portraits are defaults after any host avatar. */
function locateAvatarSource(
  { manifest, manifestPath, memberId }: ResolveMemberAvatarParams,
  hostIdentity: IdentityAvatarDeps["hostIdentity"],
): AvatarSource {
  const member = listFirstClassMembers(manifest).find((item) => item.id === memberId);
  const profile = member ? undefined : manifest.ephemerals.find((item) => item.id === memberId);
  if (!member && !profile) throw new UnknownAvatarMemberError(memberId);
  const manifestAvatar = (member ?? profile)?.identity?.avatar;
  const portrait = manifestAvatar ?? (member?.source === "template" ? stockTemplatePortrait(member.template) : undefined);
  const bundled = portrait ? resolveBundledPortrait(portrait) : undefined;
  if (manifestAvatar !== undefined && !bundled) {
    if (manifestAvatar.startsWith("data:")) return { kind: "data", value: manifestAvatar };
    if (/^https:\/\//i.test(manifestAvatar)) return { kind: "url", url: manifestAvatar };
    const manifestDir = path.resolve(path.dirname(manifestPath));
    const resolved = path.isAbsolute(manifestAvatar) ? path.resolve(manifestAvatar) : path.resolve(manifestDir, manifestAvatar);
    let withinBoundary = isWithinDir(manifestDir, resolved);
    if (withinBoundary) {
      try {
        const realRoot = realpathSync(manifestDir);
        const realTarget = realpathSync(resolved);
        withinBoundary = isWithinDir(realRoot, realTarget);
        if (withinBoundary) return { kind: "file", path: realTarget, withinBoundary: true };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") withinBoundary = false;
      }
    }
    return { kind: "file", path: resolved, withinBoundary };
  }

  const hostId = bundled && profile && hasEphemeralBacking(profile)
    ? backingAgentId(manifest.id, profile.id)
    : memberId;
  const host = hostIdentity(hostId)?.avatar;
  if (host === undefined) return bundled ? { kind: "file", path: bundled, withinBoundary: true } : { kind: "none" };
  if (host.kind === "data") return { kind: "data", value: host.url };
  if (host.kind === "remote") return { kind: "url", url: host.url };
  // The host resolver already confined this file to the agent's own workspace.
  return { kind: "file", path: host.filePath, withinBoundary: true };
}

function decodeDataUri(value: string): AvatarResolution {
  const match = DATA_URI_RE.exec(value);
  if (!match) return { kind: "none", reason: "unreadable" };
  // The manifest schema already limits data URIs to images; host config does not, and the bytes are
  // served under the panel route, so anything that is not an image is refused here as well.
  const mime = match[1]!.toLowerCase();
  if (!mime.startsWith("image/")) return { kind: "none", reason: "unsupported-mime" };
  const raw = match[2]!;
  let nonWs = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11) continue;
    nonWs += 1;
    if (nonWs > MAX_BASE64_CHARS) return { kind: "none", reason: "too-large" };
  }
  const body = Buffer.from(raw, "base64");
  if (body.length > AVATAR_MAX_BYTES) return { kind: "none", reason: "too-large" };
  return { kind: "bytes", mime, body };
}

async function readLocalFile(deps: Pick<IdentityAvatarDeps, "readFile" | "stat">, filePath: string): Promise<AvatarResolution> {
  const mime = extensionMime(filePath);
  if (!mime) return { kind: "none", reason: "unsupported-extension" };
  let size: number;
  try {
    size = (await deps.stat(filePath)).size;
  } catch {
    return { kind: "none", reason: "unreadable" };
  }
  if (size > AVATAR_MAX_BYTES) return { kind: "none", reason: "too-large" };
  try {
    return { kind: "bytes", mime, body: await deps.readFile(filePath) };
  } catch {
    return { kind: "none", reason: "unreadable" };
  }
}

async function localFileExists(deps: Pick<IdentityAvatarDeps, "stat">, filePath: string): Promise<boolean> {
  if (!extensionMime(filePath)) return false;
  try {
    const { size } = await deps.stat(filePath);
    return size > 0 && size <= AVATAR_MAX_BYTES;
  } catch {
    // No such file: the member has no avatar.
    return false;
  }
}

/** Resolves one member's avatar to bytes, a URL to hand the page, or a reason it has none. */
export async function resolveMemberAvatar(params: ResolveMemberAvatarParams, deps: IdentityAvatarDeps): Promise<AvatarResolution> {
  const source = locateAvatarSource(params, deps.hostIdentity);
  switch (source.kind) {
    case "none":
      return { kind: "none", reason: "no-avatar" };
    case "data":
      return decodeDataUri(source.value);
    case "url":
      return { kind: "url", url: source.url };
    case "file":
      if (!source.withinBoundary) return { kind: "none", reason: "outside-directory" };
      return readLocalFile(deps, source.path);
  }
}

/**
 * The cheap existence check the snapshot uses for `hasAvatar`: same resolution order and boundary
 * checks as `resolveMemberAvatar`, but a local file is only `stat`'d, never read.
 */
export async function memberHasAvatar(
  params: ResolveMemberAvatarParams,
  deps: Pick<IdentityAvatarDeps, "stat" | "hostIdentity">,
): Promise<boolean> {
  let source: AvatarSource;
  try {
    source = locateAvatarSource(params, deps.hostIdentity);
  } catch {
    // The id names no member, so there is no avatar.
    return false;
  }
  switch (source.kind) {
    case "none":
      return false;
    case "data":
    case "url":
      return true;
    case "file":
      return source.withinBoundary && localFileExists(deps, source.path);
  }
}
