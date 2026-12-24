// Cohesive team art-style presets, avatar pack prompt builder, and playful name suggestions so
// squads stay elite under the hood while feeling personable and fun on the surface.
import path from "node:path";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";

export type TeamArtStyle = {
  id: string;
  label: string;
  emoji: string;
  direction: string;
  samplePalette: string;
};

export const TEAM_ART_STYLES: readonly TeamArtStyle[] = [
  {
    id: "anime",
    label: "Anime Studio",
    emoji: "✨",
    direction: "Clean cel-shaded modern anime character portraits, expressive eyes, crisp dark linework, soft rim lighting, cohesive studio backdrop.",
    samplePalette: "midnight indigo backdrop with warm coral/teal rim light",
  },
  {
    id: "aquatic",
    label: "Fish & Reef",
    emoji: "🐠",
    direction: "Charming illustrated reef fish and friendly sea creatures wearing subtle role props (headphones, visor, notebook), luminous underwater palette, matching storybook gouache texture.",
    samplePalette: "deep lagoon teal, sunlit coral, pearl highlights",
  },
  {
    id: "puppies",
    label: "Puppies & Paws",
    emoji: "🐶",
    direction: "Expressive illustrated puppies of distinct breeds reflecting each member's role, tiny role accessories, warm studio lighting, consistent painterly digital illustration style.",
    samplePalette: "warm cream, slate blue, soft amber studio glow",
  },
  {
    id: "pixel-rpg",
    label: "16-Bit RPG",
    emoji: "👾",
    direction: "Crisp 16-bit pixel-art party portraits on a clean square grid, sharp limited palette, readable silhouette at 32px and 72px, matching arcade borderless backdrop.",
    samplePalette: "deep navy sky, crisp gold, cyan, and lime accents",
  },
  {
    id: "cyber-studio",
    label: "Neon Synth",
    emoji: "🎛️",
    direction: "Stylized retro-futuristic studio portraits with sleek geometric headphones/optics, soft neon edge lighting, clean uncluttered background.",
    samplePalette: "obsidian charcoal with electric cyan and magenta accents",
  },
  {
    id: "minimal-icons",
    label: "Minimal Vector",
    emoji: "◈",
    direction: "Clean geometric flat vector emblem badges, bold single-symbol metaphor per role, balanced padding, high contrast at tiny sizes.",
    samplePalette: "slate charcoal canvas with monochrome white and one accent hue",
  },
  {
    id: "custom",
    label: "Custom Style",
    emoji: "🎨",
    direction: "Follow the operator's custom art direction identically across every member portrait so the entire team reads as one cohesive set.",
    samplePalette: "derived from the custom direction",
  },
];

export const FUN_NAME_POOLS: Record<string, readonly string[]> = {
  coordinator: ["Captain Cue", "Maestro", "Skipper", "Showrunner", "Orbit", "Conductor", "Beacon", "Tempo"],
  writer: ["Inkwell", "Quill", "Punchline", "Drafty", "Cadence", "Scribe", "Fable", "Witty"],
  editor: ["Splice", "Framecut", "Montage", "Razor", "Reel", "Timeline", "Trim", "Ripple"],
  audio: ["Bassline", "Sonar", "Reverb", "Patch", "Foley", "Synth", "Echo", "Groove"],
  visual: ["Prism", "Pixel", "Aperture", "Chroma", "Lumen", "Brush", "Canvas", "Spark"],
  research: ["Atlas", "Compass", "Index", "Scout", "Cipher", "Beacon", "Meridian", "Catalog"],
  qa: ["Hawk", "Checksum", "Verve", "Signal", "Lint", "Sentinel", "Gauge", "Proof"],
  general: ["Milo", "Nova", "Biscuit", "Pip", "Koi", "Sora", "Wren", "Ziggy", "Mochi", "Ripley"],
};

export const MAX_CUSTOM_STYLE_CHARS = 800;

export function findArtStyle(styleId: string): TeamArtStyle {
  return TEAM_ART_STYLES.find((style) => style.id === styleId) ?? TEAM_ART_STYLES[0]!;
}

/** Builds a cohesive art-direction brief to generate matching PNG portraits for an entire squad. */
export function buildTeamAvatarPackPrompt(
  manifest: SquadManifest,
  styleId: string,
  customStyleNote?: string,
): string {
  const style = findArtStyle(styleId);
  const custom = (customStyleNote ?? "").trim();
  const direction = style.id === "custom"
    ? (custom || style.direction)
    : custom
      ? `${style.direction} Extra direction: ${custom}`
      : style.direction;

  const members = listFirstClassMembers(manifest);
  const memberLines = members.map((member) => {
    const displayName = member.identity?.name || member.id;
    const emoji = member.identity?.emoji ? ` ${member.identity.emoji}` : "";
    const role = member.role || member.domain || member.tier;
    const outPath = path.join(manifest.sharedDir, "avatars", `${member.id}.png`);
    return `- **${displayName}**${emoji} (\`${member.id}\`, role: ${role}) -> \`${outPath}\``;
  });

  return [
    `Generate a cohesive matching PNG avatar pack for squad "${manifest.name || manifest.id}" (\`${manifest.id}\`).`,
    "",
    `Style preset: ${style.emoji} ${style.label}`,
    `Shared art direction: ${direction}`,
    `Suggested palette: ${style.samplePalette}`,
    "",
    "Technical specs (apply identically to every portrait so the team feels unified):",
    "- Square 512x512 PNG (keep file size under 250 KB so data-URI/avatar loading stays crisp and fast).",
    "- Centered bust/emblem with clear silhouette readable at both 32px row size and 72px card size.",
    "- Identical background tone, lighting angle, and line/rendering style across all members.",
    "- No text overlays, no watermarks, no mismatched frames.",
    "",
    "Squad roster & output paths:",
    ...memberLines,
    "",
    "After generating the PNG files, register each avatar with:",
    "`clawsquads identity set --squad " + manifest.id + " --member <id> --avatar <path-to-png>`",
  ].join("\n");
}
