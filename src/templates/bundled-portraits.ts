import path from "node:path";
import { resolvePackageDir } from "../package-dir.js";
import type { PresetShape } from "./presets.js";

const STOCK_TEMPLATE_PORTRAITS = {
  coordinator: "atlas",
  builder: "brick",
  reviewer: "hawk",
  researcher: "scout",
  librarian: "sage",
} as const;

// The names are fixed package assets. No manifest value is used as a filesystem path.
const PORTRAIT_ASSETS = {
  atlas: ["templates", "coordinator/assets/avatar.webp"],
  brick: ["templates", "builder/assets/avatar.webp"],
  hawk: ["templates", "reviewer/assets/avatar.webp"],
  scout: ["templates", "researcher/assets/avatar.webp"],
  sage: ["templates", "librarian/assets/avatar.webp"],
  producer: ["presets", "portraits/producer.webp"],
  "audio-director": ["presets", "portraits/audio-director.webp"],
  mixer: ["presets", "portraits/mixer.webp"],
  "video-director": ["presets", "portraits/video-director.webp"],
  editor: ["presets", "portraits/editor.webp"],
  "sound-notes": ["presets", "portraits/sound-notes.webp"],
  "cut-notes": ["presets", "portraits/cut-notes.webp"],
} as const;

type Portrait = keyof typeof PORTRAIT_ASSETS;
const PORTRAIT_PREFIX = "stock-avatar:";

const PRESET_PORTRAITS: Partial<Record<string, Partial<Record<string, Portrait>>>> = {
  "starter-squad": { atlas: "atlas", brick: "brick", hawk: "hawk", scout: "scout" },
  "guarded-crew": { planner: "atlas", researcher: "scout", builder: "brick", reviewer: "hawk" },
  "engineering-studio": {
    lead: "atlas", builder: "brick", reviewer: "hawk", auditor: "scout", hygiene: "sage", "ui-craft": "editor",
  },
  "knowledge-lab": {
    lead: "atlas", librarian: "sage", analyst: "scout", synthesizer: "editor", "clip-triage": "cut-notes", "fact-checker": "hawk",
  },
  librarian: { librarian: "sage", "intake-elf": "scout", "routing-elf": "atlas", "tidy-elf": "cut-notes" },
  "marketing-growth": {
    lead: "producer", strategist: "atlas", copywriter: "editor", analyst: "mixer",
    "trend-scout": "scout", "seo-auditor": "hawk", "ad-variant-writer": "cut-notes",
  },
  "media-production": {
    lead: "producer", music: "audio-director", voice: "mixer", visuals: "video-director", captions: "editor", release: "atlas",
  },
  "media-studio": {
    producer: "producer", audio: "audio-director", mixer: "mixer", video: "video-director", editor: "editor",
    "sound-notes": "sound-notes", "cut-notes": "cut-notes",
  },
};

function portraitName(reference: string): Portrait | undefined {
  const name = reference.slice(PORTRAIT_PREFIX.length);
  if (reference.startsWith(PORTRAIT_PREFIX) && Object.hasOwn(PORTRAIT_ASSETS, name)) return name as Portrait;
}

export function isBundledPortrait(reference: string): boolean {
  return portraitName(reference) !== undefined;
}

export function resolveBundledPortrait(reference: string): string | undefined {
  const name = portraitName(reference);
  if (!name) return;
  const [directory, asset] = PORTRAIT_ASSETS[name];
  return path.join(resolvePackageDir(directory), asset);
}

export function stockTemplatePortrait(template: string | undefined): string | undefined {
  if (!template?.startsWith("stock:")) return;
  const id = template.slice("stock:".length);
  if (!Object.hasOwn(STOCK_TEMPLATE_PORTRAITS, id)) return;
  return PORTRAIT_PREFIX + STOCK_TEMPLATE_PORTRAITS[id as keyof typeof STOCK_TEMPLATE_PORTRAITS];
}

/** Presets name the portrait before IDs are scoped. Templates bring their own workspace asset. */
export function applyPresetPortraits(name: string, preset: PresetShape): PresetShape {
  const portraits = PRESET_PORTRAITS[name];
  if (!portraits) return preset;

  const assign = <T extends { id: string; source?: string; identity?: { avatar?: string } }>(member: T): T => {
    const portrait = portraits[member.id];
    if (!portrait || member.identity?.avatar || member.source === "template" || member.source === "host") return member;
    return { ...member, identity: { ...member.identity, avatar: PORTRAIT_PREFIX + portrait } };
  };

  return {
    ...preset,
    coordinator: assign(preset.coordinator),
    ...(preset.specialists ? { specialists: preset.specialists.map(assign) } : {}),
    ...(preset.ephemerals ? { ephemerals: preset.ephemerals.map(assign) } : {}),
  };
}
