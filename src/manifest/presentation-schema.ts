import { z } from "zod";
import { isBundledPortrait } from "../templates/bundled-portraits.js";
import { AVATAR_MAX_CHARS } from "../tab-rules/edit-model.js";

const AVATAR_DATA_URI_PATTERN = /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,/;

/** True if any path segment (either separator) is exactly "..". */
function hasParentSegment(value: string): boolean {
  return value.split(/[\\/]/).some((segment) => segment === "..");
}

/**
 * Cosmetic identity for a first-class member: name, emoji, avatar, theme. None of it is read here —
 * `avatar` is a data URI, a bundled portrait, or a path resolved against the manifest directory.
 * A `..` segment is refused before anything can walk out of that directory.
 */
export const memberIdentitySchema = z
  .object({
    /** Display name shown in the tab. */
    name: z.string().min(1).max(80).optional(),
    /** A single emoji (or short glyph) shown next to the member. */
    emoji: z.string().min(1).max(16).optional(),
    /** A data URI, bundled portrait, or path resolved against the manifest's directory. */
    avatar: z.string().min(1).max(AVATAR_MAX_CHARS).optional(),
    /** The host identity theme (`agents.entries.<id>.identity.theme`); not the tab skin. */
    theme: z.string().min(1).max(80).optional(),
  })
  .strict()
  .superRefine((identity, ctx) => {
    if (identity.avatar === undefined) return;
    if (AVATAR_DATA_URI_PATTERN.test(identity.avatar)) return;
    if (hasParentSegment(identity.avatar)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["avatar"],
        message: 'avatar path must not contain a ".." segment',
      });
    }
  });

/** Profile identity is cosmetic. Its tool policy determines whether it has a backing workspace. */
export const ephemeralIdentitySchema = z
  .object({
    name: z.string().min(1).max(80).optional(),
    emoji: z.string().min(1).max(16).optional(),
    avatar: z.string().refine(isBundledPortrait, "expected a bundled portrait").optional(),
  })
  .strict();

/** Squad-wide tab UI settings: which skin to render, which dashboards to offer, and where. */
export const squadUiSettingsSchema = z
  .object({
    skin: z.string().min(1).max(64).optional(),
    dashboards: z.array(z.string().min(1).max(64)).max(16).optional(),
    skinsDir: z.string().min(1).optional(),
    dashboardsDir: z.string().min(1).optional(),
    /** How the tab marks a card reaching done: a silent banner, a banner plus an 8-bit fanfare, or
     * nothing at all. Absent means "banner". */
    victory: z.enum(["banner", "chiptune", "silent"]).optional(),
    /** Optional naming theme id (e.g. "hip-hop", "cyberpunk", "studio") used when suggesting personal names. */
    namingTheme: z.string().min(1).max(80).optional(),
  })
  .strict();
