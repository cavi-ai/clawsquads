// Prompt builder for asking a squad's coordinator to design and save a custom ClawSquads skin JSON.
import path from "node:path";
import type { SquadManifest } from "../../manifest/squad-manifest.js";
import { OPENCLAW_FALLBACK, resolveSkinsUserDir } from "../../manifest/skins.js";
import { kebab } from "../../values.js";

export type RestyleVibePreset = {
  id: string;
  label: string;
  prompt: string;
};

export const RESTYLE_VIBE_PRESETS: readonly RestyleVibePreset[] = [
  {
    id: "openclaw-native",
    label: "OpenClaw Native",
    prompt: "Clean dark neutral OpenClaw aesthetic with crisp hairline borders, soft shadows, sentence case, and calm teal/coral accents.",
  },
  {
    id: "midnight-studio",
    label: "Midnight Studio",
    prompt: "Deep slate-navy post-production grading suite with restrained amber highlights, crisp tabular contrast, and soft cards.",
  },
  {
    id: "warm-editorial",
    label: "Warm Editorial",
    prompt: "Soft charcoal-espresso workspace with muted cream ink, terracotta primary accent, cozy density, and subtle hairline borders.",
  },
  {
    id: "cyber-terminal",
    label: "Cyber Terminal",
    prompt: "High-contrast obsidian terminal look with emerald/cyan accents, monospace headings, subtle scanlines, and compact density.",
  },
  {
    id: "cozy-campfire",
    label: "Cozy Campfire",
    prompt: "Warm dusk cabin palette with glowing ember gold, moss green success states, rounded cards, and relaxed cozy spacing.",
  },
];

export const MAX_RESTYLE_PROMPT_CHARS = 1200;

function slugifyId(text: string): string {
  const cleaned = kebab(text);
  return (cleaned.slice(0, 28) || "custom-skin").replace(/-+$/g, "");
}

/** Builds a self-contained prompt instructing an agent to author and save a valid skin JSON file. */
export function buildSkinRestylePrompt(
  manifest: SquadManifest,
  vibe: string,
  options?: { skinId?: string; label?: string },
): string {
  const trimmedVibe = vibe.trim() || RESTYLE_VIBE_PRESETS[0]!.prompt;
  const skinId = (options?.skinId && /^[a-z0-9][a-z0-9-]{0,31}$/.test(options.skinId))
    ? options.skinId
    : slugifyId(trimmedVibe.split(/[.,;:\n]/)[0] ?? "custom-skin");
  const label = (options?.label?.trim() || trimmedVibe.split(/[.,;:\n]/)[0]?.trim() || "Custom Skin").slice(0, 40);
  const skinsDir = resolveSkinsUserDir(manifest);
  const targetFile = path.join(skinsDir, `${skinId}.json`);

  return [
    `Create a custom ClawSquads UI skin for squad "${manifest.name || manifest.id}" (${manifest.id}).`,
    "",
    `Creative direction: ${trimmedVibe}`,
    "",
    `Save the validated JSON file to: ${targetFile}`,
    "Use this exact schema (strict keys, #rgb/#rrggbb/#rrggbbaa hex colors only):",
    JSON.stringify(
      { ...OPENCLAW_FALLBACK, id: skinId, label },
      null,
      2,
    ),
    "",
    "Allowed enum values for `shape`:",
    '- radius: "0" | "sm" | "md" | "lg"',
    '- borderWidth: "hairline" | "standard" | "heavy"',
    '- density: "compact" | "cozy"',
    '- caseStyle: "upper" | "sentence"',
    '- shadowStyle: "hard" | "soft" | "none"',
    '- motion: "none" | "arcade"',
    '- tileStyle: "cabinet" | "card"',
    "",
    "Rules:",
    '- Maintain accessible WCAG AA contrast between `ink`/`dim` and `bg`/`tile`/`tile2`.',
    '- `font` must not contain `url(`, `@import`, or `;`.',
    '- Keep all 13 token keys present.',
    `- After saving ${targetFile}, reply with the saved path and explain the palette choices. The operator can activate it in Squad Settings -> Look (or import the JSON via Customize…).`,
  ].join("\n");
}
