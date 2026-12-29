// Every folder a squad member can write to (the shared folder, a member workspace) is opened here.
// A member's sandbox can plant a link in such a folder, so no read or write through it follows a
// symlink or a hardlink.
import path from "node:path";
import { root } from "openclaw/plugin-sdk/security-runtime";

import type { SquadManifest } from "../../manifest/squad-manifest.js";

const GUARD = { symlinks: "reject", mutationSymlinks: "reject", hardlinks: "reject" } as const;

type GuardedRoot = Awaited<ReturnType<typeof root>>;

/** What the plugin reads and writes in such a folder, by path relative to it. */
export type MemberFolder = Pick<GuardedRoot, "rootDir" | "rootReal" | "readText" | "readBytes" | "write" | "list" | "stat" | "mkdir" | "remove">;

/** Opens `dir`, which must exist. `maxBytes` caps what one read returns. */
export function memberFolder(dir: string, options: { maxBytes?: number } = {}): Promise<MemberFolder & Pick<GuardedRoot, "move">> {
  return root(dir, { ...GUARD, ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}) });
}

/** Absolute private workspace for one agent member. `agents add --workspace` is pointed at this. */
export function resolveMemberWorkspace(manifest: SquadManifest, memberId: string): string {
  return path.resolve(manifest.privateRoot, memberId);
}
