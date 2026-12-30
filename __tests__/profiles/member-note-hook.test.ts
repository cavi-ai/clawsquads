import { describe, expect, it, vi } from "vitest";

import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { createMemberNoteKeeper } from "../../src/profiles/member/member-note-hook.js";
import * as memberSync from "../../src/profiles/member/member-sync.js";

function testManifest(name: string) {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "sync-squad",
    name,
    sharedDir: "/tmp/sync-squad/shared",
    privateRoot: "/tmp/sync-squad/private",
    coordinator: { id: "atlas", role: "planner" },
    specialists: [{ id: "vale", domain: "delivery" }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("createMemberNoteKeeper serialization", () => {
  it("serializes concurrent doc syncs for the same agent without overlapping writes", async () => {
    let active = 0;
    let maxActive = 0;
    let current = testManifest("v1");
    let releaseFirst!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      vi.spyOn(memberSync, "syncMemberWorkspaceDocs").mockImplementation(async (_ws, manifest) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        if (manifest.name === "v1") {
          resolve();
          await new Promise<void>((done) => {
            releaseFirst = done;
          });
        }
        active -= 1;
        return { skillState: "written", notesSettled: true } as Awaited<ReturnType<typeof memberSync.syncMemberWorkspaceDocs>>;
      });
    });

    const keep = createMemberNoteKeeper({
      squadForMember: () => current,
      readHostConfig: () => ({ agents: { list: [{ id: "atlas", workspace: "/tmp/ws/atlas" }] } }),
    });

    const p1 = keep("atlas");
    await firstEntered;
    current = testManifest("v2");
    const p2 = keep("atlas");
    // Give microtasks a chance to overlap if serialization were broken.
    await Promise.resolve();
    expect(active).toBe(1);
    releaseFirst();
    await Promise.all([p1, p2]);
    expect(maxActive).toBe(1);
  });
});
