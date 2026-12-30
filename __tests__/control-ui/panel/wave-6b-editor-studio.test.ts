import { describe, expect, it, vi } from "vitest";
import { buildSkinRestylePrompt } from "../../../src/control-ui/panel/restyle-template.js";
import { buildTeamAvatarPackPrompt, TEAM_ART_STYLES } from "../../../src/control-ui/identity/art-styles.js";
import { runPanelAction } from "../../../src/control-ui/panel/panel-actions.js";
import { STYLE_CHROME_AND_DRAWER } from "../../../src/control-ui/panel/panel-style/chrome-and-drawer.js";
import { STYLE_CREATE_AND_DIALOGS } from "../../../src/control-ui/panel/panel-style/create-and-dialogs.js";
import { STYLE_LIBRARY_AND_KANBAN } from "../../../src/control-ui/panel/panel-style/library-and-kanban.js";
import type { SquadManifest } from "../../../src/manifest/squad-manifest.js";

function sampleManifest(): SquadManifest {
  return {
    schemaVersion: 1,
    id: "reel-crew",
    name: "Reel Crew",
    sharedDir: "/tmp/reel/shared",
    privateRoot: "/tmp/reel/private",
    sharedMount: "/workspace/shared",
    coordinator: { id: "director", role: "director", identity: { name: "Captain Cue", emoji: "🎬" } },
    specialists: [
      { id: "writer", role: "writer", identity: { name: "Inkwell", emoji: "✍️" } },
      { id: "audio", role: "sound", identity: { name: "Bassline", emoji: "🎧" } },
    ],
    ephemerals: [{ id: "qa", purpose: "Check rhythm and loudness" }],
    sandbox: { enabled: false, backend: "docker" },
    workflows: [
      {
        id: "music-video",
        name: "Music Video",
        goal: "Produce a cohesive 60s video",
        steps: [
          { id: "concept", title: "Lock visual treatment", runner: "director" },
          { id: "script", title: "Write beat sheet", runner: "writer", needs: ["concept"] },
          { id: "mix", title: "Master audio track", runner: "audio", needs: ["script"] },
        ],
      },
    ],
  } as SquadManifest;
}

describe("Wave 6B — workflow refine, restyle template, art-style studio, and OpenClaw Native CSS", () => {
  it("replaces leaked arcade hex backgrounds and focus glows with theme CSS variables", () => {
    for (const sheet of [STYLE_CHROME_AND_DRAWER, STYLE_LIBRARY_AND_KANBAN, STYLE_CREATE_AND_DIALOGS]) {
      expect(sheet).not.toContain("#14113f");
      expect(sheet).not.toContain("rgba(255, 210, 63, 0.35)");
    }
    expect(STYLE_CHROME_AND_DRAWER).toContain("#drawer.wf-wide");
  });

  it("builds a strict skin restyle prompt containing all 13 token keys and target path", () => {
    const manifest = sampleManifest();
    const prompt = buildSkinRestylePrompt(manifest, "Midnight Studio grading suite", { skinId: "midnight-suite" });
    expect(prompt).toContain("/tmp/reel/private/.clawsquads/skins/midnight-suite.json");
    for (const token of ["bg", "bg2", "ink", "dim", "gold", "hot", "cyan", "lime", "red", "orange", "shadow", "tile", "tile2"]) {
      expect(prompt).toContain(`"${token}"`);
    }
    expect(prompt).toContain("Midnight Studio grading suite");
  });

  it("builds a cohesive team avatar pack prompt covering every style preset and standing member", () => {
    const manifest = sampleManifest();
    expect(TEAM_ART_STYLES.map((s) => s.id)).toEqual(
      expect.arrayContaining(["anime", "aquatic", "puppies", "pixel-rpg", "cyber-studio", "minimal-icons", "custom"]),
    );
    const prompt = buildTeamAvatarPackPrompt(manifest, "puppies", "matching studio headphones");
    expect(prompt).toContain("Puppies & Paws");
    expect(prompt).toContain("matching studio headphones");
    expect(prompt).toContain("Captain Cue");
    expect(prompt).toContain("Inkwell");
    expect(prompt).toContain("Bassline");
    expect(prompt).toContain("/tmp/reel/shared/avatars/director.png");
    expect(prompt).toContain("/tmp/reel/shared/avatars/audio.png");
    expect(prompt).toContain("openclaw clawsquads identity set --squad reel-crew --member <id> --avatar <data-uri-or-https-url>");
  });

  it("dispatches skin-design and avatar-pack-design cards to the coordinator and validates inputs", async () => {
    const manifest = sampleManifest();
    const assigned: Array<Record<string, unknown>> = [];
    const deps = {
      run: vi.fn(async () => ({ code: 0, stdout: JSON.stringify({ board: { id: "reel-crew" } }), stderr: "" })),
      getManifest: () => manifest,
      manifestPath: "/tmp/reel/squad.json",
      identitySet: async () => ({ ok: true as const, manifest: "written" as const, host: "skipped" as const }),
      upsertBoard: async () => ({ ok: true as const, board: { id: "reel-crew", name: "Reel Crew" } }),
      createCard: async (spec: Record<string, unknown>) => {
        assigned.push(spec);
        return { ok: true as const, cardId: `card-${assigned.length}`, card: spec };
      },
      createLinkedCard: async () => ({ ok: true as const, cardId: "c1" }),
      mkdir: async () => undefined,
      writeNewFile: async () => {},
      getLiveCards: async () => [],
    };

    const badSkin = await runPanelAction(deps, "skin-design", { vibe: "" });
    expect(badSkin.ok).toBe(false);

    const preview = await runPanelAction(deps, "skin-design", { vibe: "Warm Editorial charcoal workspace", preview: true });
    expect(preview.ok).toBe(true);
    expect(assigned).toHaveLength(0);
    const okSkin = await runPanelAction(deps, "skin-design", { vibe: "Warm Editorial charcoal workspace" });
    expect(okSkin.ok).toBe(true);
    if (okSkin.ok && preview.ok) {
      expect(okSkin.coordinatorId).toBe("director");
      expect(String(okSkin.prompt)).toContain(".clawsquads/skins");
      expect(okSkin.prompt).toBe(preview.prompt);
      expect(assigned[0]?.notes).toBe(preview.prompt);
    }

    const badAvatar = await runPanelAction(deps, "avatar-pack-design", { styleId: "custom", customStyle: "" });
    expect(badAvatar.ok).toBe(false);

    const okAvatar = await runPanelAction(deps, "avatar-pack-design", { styleId: "aquatic" });
    expect(okAvatar.ok).toBe(true);
    if (okAvatar.ok) {
      expect(String(okAvatar.prompt)).toContain("Fish & Reef");
    }
  });

  it("refines a single workflow step via coordinator proposal without mutating the manifest", async () => {
    const manifest = sampleManifest();
    const original = manifest.workflows![0]!;
    const updated = {
      ...original,
      steps: original.steps.map((s) => ({ ...s, title: s.id === "script" ? "Write rhythmic shot-by-shot beat sheet" : "Unrelated change" })),
    };
    const seenPrompts: string[] = [];
    const deps = {
      run: async (args: string[]) => {
        const msgIdx = args.indexOf("--message");
        if (msgIdx >= 0) seenPrompts.push(args[msgIdx + 1] ?? "");
        return {
          code: 0,
          stdout: JSON.stringify({ result: { payloads: [{ text: JSON.stringify(updated) }] } }),
          stderr: "",
        };
      },
      getManifest: () => manifest,
      manifestPath: "/tmp/reel/squad.json",
      identitySet: async () => ({ ok: true as const, manifest: "written" as const, host: "skipped" as const }),
      upsertBoard: async () => ({ ok: true as const, board: { id: "reel-crew", name: "Reel Crew" } }),
      createCard: async () => ({ ok: true as const, cardId: "c1" }),
      createLinkedCard: async () => ({ ok: true as const, cardId: "c1" }),
      mkdir: async () => undefined,
      writeNewFile: async () => {},
      getLiveCards: async () => [],
    };

    const badStep = await runPanelAction(deps, "workflow-refine", {
      workflow: original,
      stepId: "nonexistent",
      instruction: "Add pacing checks",
    });
    expect(badStep.ok).toBe(false);

    const refined = await runPanelAction(deps, "workflow-refine", {
      workflow: original,
      stepId: "script",
      instruction: "Make the beat sheet shot-by-shot and synced to BPM",
    });
    expect(refined.ok).toBe(true);
    if (refined.ok) {
      expect((refined.proposal as { id: string }).id).toBe("music-video");
      expect((refined.proposal as { steps: Array<{ id: string; title: string }> }).steps[1]?.title).toContain("shot-by-shot");
      expect((refined.proposal as { steps: Array<{ id: string; title: string }> }).steps[0]?.title).toBe(original.steps[0]?.title);
    }
    expect(seenPrompts.join("\n")).toContain('Focus your edit on step "script"');
    // Original manifest workflow was never mutated in place.
    expect(manifest.workflows![0]!.steps[1]!.title).toBe("Write beat sheet");
  });
});
