// Skins for the ClawSquads control-UI tab: a skin is data — one JSON file describing a color
// token palette, an optional font stack, rendering flags (pixelate, scanlines), and (v2) an
// optional geometry/layout token group (`shape`: radius, border weight, density, case, shadow,
// motion, tile style) — shipped under <packageRoot>/skins and optionally overridden per-squad
// from a user directory. The runtime (panel-app.ts's applySkin()) turns a resolved Skin into CSS
// custom properties and root classes; this module only ever reads and validates.
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import { loadJsonCatalog, type JsonCatalogDeps, type JsonCatalogSkip } from "../json-catalog.js";
import type { SquadManifest } from "./squad-manifest.js";
import { resolvePackageDir } from "../package-dir.js";

const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const colorSchema = z.string().regex(HEX_COLOR_PATTERN, "must be a #rgb, #rrggbb, or #rrggbbaa color");

/** Exactly these 13 tokens — the custom properties panel-style.ts's `:root` declares today. */
const tokensSchema = z
  .object({
    bg: colorSchema,
    bg2: colorSchema,
    ink: colorSchema,
    dim: colorSchema,
    gold: colorSchema,
    hot: colorSchema,
    cyan: colorSchema,
    lime: colorSchema,
    red: colorSchema,
    orange: colorSchema,
    shadow: colorSchema,
    tile: colorSchema,
    tile2: colorSchema,
  })
  .strict();

// A font value is embedded verbatim as `body.style.fontFamily`, never parsed as CSS, but it still
// must not be able to smuggle a resource load or a rule terminator through that assignment.
const FONT_FORBIDDEN_PATTERN = /url\s*\(|@import|;/i;

const flagsSchema = z
  .object({
    pixelate: z.boolean().optional(),
    scanlines: z.boolean().optional(),
  })
  .strict();

// Geometry/layout tokens beside the 13-key color contract (`tokens` above). Every property is a
// closed enum, never a raw CSS string — same reason colorSchema is a hex regex and font is
// pattern-checked: a skin file is operator-writable, and an open string here would be a
// CSS/attribute injection vector. All optional, so a color-only skin (arcade, crt) parses;
// resolveSkinShape (src/tab-rules/edit-model.ts) is where the defaults live.
const shapeSchema = z
  .object({
    radius: z.enum(["0", "sm", "md", "lg"]).optional(),
    borderWidth: z.enum(["hairline", "standard", "heavy"]).optional(),
    density: z.enum(["compact", "cozy"]).optional(),
    caseStyle: z.enum(["upper", "sentence"]).optional(),
    shadowStyle: z.enum(["hard", "soft", "none"]).optional(),
    motion: z.enum(["none", "arcade"]).optional(),
    tileStyle: z.enum(["cabinet", "card"]).optional(),
  })
  .strict();

export const skinSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "ids use lower-kebab: a-z, 0-9, dashes, max 32 chars"),
    label: z.string().min(1).max(40),
    tokens: tokensSchema,
    font: z
      .string()
      .max(120)
      .refine((value) => !FONT_FORBIDDEN_PATTERN.test(value), 'font must not contain "url(", "@import", or ";"')
      .optional(),
    flags: flagsSchema.optional(),
    shape: shapeSchema.optional(),
  })
  .strict();

export type Skin = z.infer<typeof skinSchema>;
export type SkinShape = Required<z.infer<typeof shapeSchema>>;
export type SkinSkip = JsonCatalogSkip;

// Mirrors skins/openclaw.json — resolveSkin's hardcoded last resort when even the shipped skins
// directory is unreadable, so the default skin never depends on disk I/O succeeding.
export const OPENCLAW_FALLBACK: Skin = {
  id: "openclaw",
  label: "OpenClaw Native",
  tokens: {
    bg: "#0e1015", bg2: "#13151b", ink: "#f4f4f5", dim: "#8b8b94", gold: "#ff5c5c", hot: "#ff7070",
    cyan: "#14b8a6", lime: "#22c55e", red: "#f87171", orange: "#f59e0b", shadow: "#000000", tile: "#191c24", tile2: "#1f2330",
  },
  font: '"Instrument Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  flags: { pixelate: false, scanlines: false },
  shape: { radius: "md", borderWidth: "hairline", density: "cozy", caseStyle: "sentence", shadowStyle: "soft", motion: "none", tileStyle: "card" },
};

/** Decoupled semantic token defaults for KPI metrics, disclosures, and accents across themes.
 * Keeps neutral counts and positive savings distinct from brand/danger accents (e.g. OpenClaw red). */
export const SEMANTIC_TOKEN_DEFAULTS = {
  dark: {
    metricGood: "#22c55e",
    metricWarn: "#f59e0b",
    metricBad: "#f87171",
    metricNeutral: "var(--ink)",
    link: "color-mix(in srgb, var(--ink) 82%, var(--cyan))",
  },
  light: {
    metricGood: "#15803d",
    metricWarn: "#b45309",
    metricBad: "#b91c1c",
    metricNeutral: "var(--ink)",
    link: "color-mix(in srgb, var(--ink) 86%, #0f766e)",
  },
} as const;

export { resolveSkinShape } from "../tab-rules/edit-model.js";

/** <packageRoot>/skins, the folder of skins the plugin ships. */
export function resolveSkinsShippedDir(startDir?: string): string {
  return resolvePackageDir("skins", startDir);
}

/** `ui.skinsDir` if the manifest names one, else `<privateRoot>/.clawsquads/skins` — may not exist. */
export function resolveSkinsUserDir(manifest: SquadManifest): string {
  return manifest.ui?.skinsDir ?? path.join(manifest.privateRoot, ".clawsquads", "skins");
}

export type ListSkinsDeps = JsonCatalogDeps;

/** Lists every valid skin from the shipped dir, then the user dir (which overrides by id). Never
 * throws: a missing directory, invalid JSON, or a schema failure is recorded in `skipped` instead. */
export async function listSkins(deps: ListSkinsDeps): Promise<{ skins: Skin[]; shipped: Skin[]; skipped: SkinSkip[] }> {
  const { entries, shipped, skipped } = await loadJsonCatalog(skinSchema, deps);
  return { skins: entries, shipped, skipped };
}

/** `listSkins` wired to the real filesystem and this manifest's shipped/user directories. */
export async function listSkinsForManifest(
  manifest: SquadManifest | null,
  io: { readDir?: (dir: string) => Promise<string[]>; readFile?: (path: string) => Promise<string> } = {},
) {
  return listSkins({
    shippedDir: resolveSkinsShippedDir(),
    ...(manifest ? { userDir: resolveSkinsUserDir(manifest) } : {}),
    readDir: io.readDir ?? ((dir) => fs.readdir(dir)),
    readFile: io.readFile ?? ((file) => fs.readFile(file, "utf8")),
  });
}

/** The skin matching `id`, else the "openclaw" skin among `skins` (the native default look;
 * campfire, modern, arcade and crt stay selectable), else a hardcoded openclaw fallback. */
export function resolveSkin(skins: readonly Skin[], id: string | undefined): Skin {
  if (id) {
    const found = skins.find((skin) => skin.id === id);
    if (found) return found;
  }
  return skins.find((skin) => skin.id === "openclaw") ?? OPENCLAW_FALLBACK;
}
