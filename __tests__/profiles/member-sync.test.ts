import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { syncSquadMemberDocs } from "../../src/profiles/member/member-sync.js";

const parsed = parseSquadManifest({
  schemaVersion: 1,
  id: "media",
  sharedDir: "/srv/media/shared",
  privateRoot: "/srv/media/private",
  coordinator: { id: "media-lead" },
  specialists: [{ id: "arranger", role: "music director", domain: "music", source: "host" }],
});
if (!parsed.ok) throw new Error(parsed.errors.join("; "));
const manifest = parsed.manifest;

describe("syncSquadMemberDocs", () => {
  it("names a member whose docs could not be written", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-sync-"));
    try {
      // A file where the member skill folder goes makes the write fail.
      await fs.writeFile(path.join(dir, "skills"), "", "utf8");
      const { outcomes, failures } = await syncSquadMemberDocs(manifest, () => ({ agents: { entries: { arranger: { workspace: dir } } } }));
      expect(outcomes).toEqual([expect.objectContaining({ id: "arranger", skillState: "refused" })]);
      expect(failures).toContainEqual(expect.stringMatching(/^arranger: .*SKILL\.md was not written/));
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
