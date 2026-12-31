import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { resolveMemberAvatar } from "../../src/control-ui/identity/identity-avatar.js";
import { listFirstClassMembers, parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { addBackingAgents, applyBackingConfig, listEphemeralBackings } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { instantiatePreset, loadPreset } from "../../src/templates/presets.js";
import { resolveBundledPortrait } from "../../src/templates/bundled-portraits.js";
import { privateStudio } from "../helpers/private-studio.js";

async function instantiate(name: string, root = "/squads/demo", coordinator?: string) {
  const result = parseSquadManifest(instantiatePreset(await loadPreset(name), {
    squadId: "demo",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator,
  }));
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

const files = { readFile: fs.readFile, stat: fs.stat, hostIdentity: () => undefined };

describe("bundled portraits", () => {
  it("serves a WebP for every continuing preset identity and stages standing agent files", async () => {
    const presets = [
      "engineering-studio", "guarded-crew", "knowledge-lab", "librarian",
      "marketing-growth", "media-production", "media-studio", "starter-squad",
    ];
    for (const preset of presets) {
      const manifest = await instantiate(preset);
      const ids = [...listFirstClassMembers(manifest), ...manifest.ephemerals].map(({ id }) => id);
      const portraits = await Promise.all(ids.map((memberId) =>
        resolveMemberAvatar({ manifest, manifestPath: "/squads/demo/squad.json", memberId }, files)));
      expect(portraits).toHaveLength(ids.length);
      for (const portrait of portraits) {
        expect(portrait).toMatchObject({ kind: "bytes", mime: "image/webp" });
      }
      for (const action of buildSquadPlan(manifest).actions) {
        if (action.kind === "agent") expect(action).toMatchObject({
          identity: { avatar: "avatars/avatar.webp" },
          avatarFile: { workspacePath: "avatars/avatar.webp" },
        });
      }
    }
  });

  it("uses host custom avatars before defaults and leaves an attached coordinator unassigned", async () => {
    const manifest = await instantiate("media-studio", "/squads/demo", "existing");
    expect(manifest.coordinator).toMatchObject({ id: "existing", source: "host" });
    expect(manifest.coordinator.identity).toBeUndefined();
    const url = "https://example.test/custom.webp";
    const found = await resolveMemberAvatar(
      { manifest, manifestPath: "/squads/demo/squad.json", memberId: "demo-video" },
      { ...files, hostIdentity: () => ({ avatar: { kind: "remote", url } }) },
    );
    expect(found).toEqual({ kind: "url", url });
  });

  it("seeds a backed profile portrait and preserves an existing host avatar", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cs-portraits-"));
    try {
      const parsed = parseSquadManifest(instantiatePreset(await privateStudio(), {
        squadId: "demo", sharedDir: path.join(root, "shared"), privateRoot: path.join(root, "private"),
      }));
      if (!parsed.ok) throw new Error(parsed.errors.join("; "));
      const manifest = parsed.manifest;
      const backing = listEphemeralBackings(manifest).find(({ ephemeralId }) => ephemeralId === "demo-sound-notes")!;
      const run = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
      expect(await addBackingAgents(run, [backing], async () => [])).toEqual({ created: [backing.agentId], existing: [] });
      const shipped = resolveBundledPortrait("stock-avatar:sound-notes")!;
      const entry: { workspace: string; identity?: { avatar: string } } = { workspace: backing.workspace };
      const draft = { agents: { entries: { [backing.agentId]: entry } } };
      applyBackingConfig(draft, [backing], { sandbox: manifest.sandbox });
      expect(entry.identity?.avatar).toBe("clawsquads-portrait.webp");
      expect(await fs.readFile(path.join(backing.workspace, entry.identity!.avatar))).toEqual(await fs.readFile(shipped));
      entry.identity!.avatar = "operator.webp";
      applyBackingConfig(draft, [backing], { sandbox: manifest.sandbox });
      expect(entry.identity?.avatar).toBe("operator.webp");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("rejects traversal in a profile portrait reference", async () => {
    const manifest = await instantiate("media-production");
    manifest.ephemerals[0]!.identity = { avatar: "stock-avatar:../../other.webp" };
    expect(parseSquadManifest(manifest).ok).toBe(false);
  });
});
