// Pure helpers for the clip route: validation, names and the clip document.

import { createHash } from "node:crypto";
import path from "node:path";
import {
  canonicalizeClipUrl,
  detectClipSourceKind,
  sanitizeClipMarkdown,
  type ClipSourceKind,
} from "./sanitize-and-route.js";
import { kebab, type Failure } from "../values.js";

export const CLIP_MAX_MARKDOWN_BYTES = 1_048_576;
export const CLIP_MAX_FILES = 10;
export const CLIP_MAX_FILE_BYTES = 10 * 1_048_576;
export const CLIP_MAX_TAGS = 20;
export const CLIP_MAX_TAG_CHARS = 40;
export const CLIP_MEDIA_KINDS = ["image", "audio", "video", "file"] as const;
export type ClipMediaKind = (typeof CLIP_MEDIA_KINDS)[number];

export type ClipMedia = { url: string; kind: ClipMediaKind; name?: string };
export type ClipFile = { name: string; mime: string; data: Buffer };
type ClipText = { markdown: string; selection?: string };
export type Clip = {
  squad: string;
  url: string;
  sourceKind?: ClipSourceKind;
  title: string;
  markdown: string;
  selection?: string;
  /** Incoming text before normalization, used to match an existing saved clip. */
  legacyText?: ClipText;
  tags: string[];
  media: ClipMedia[];
  files: ClipFile[];
  ingest: boolean;
};

export type ClipParse = { ok: true; clip: Clip } | (Failure & { status: 400 | 413 });

const fail = (status: 400 | 413, message: string): ClipParse => ({ ok: false, status, errors: [message] });
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** Reduces an uploaded name to a safe base name, or undefined when it would leave the media directory. */
export function safeFileName(raw: string): string | undefined {
  const text = raw.trim();
  if (!text || text.includes("\0")) return undefined;
  const parts = text.split(/[\\/]+/);
  if (parts.includes("..") || text.startsWith("/") || /^[A-Za-z]:/.test(text)) return undefined;
  const base = (parts[parts.length - 1] ?? "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "").slice(0, 120);
  return base && base !== "_" ? base : undefined;
}

export function slugify(title: string): string {
  const slug = kebab(title.normalize("NFKD").replace(/[\u{300}-\u{36f}]/gu, ""))
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug || "clip";
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    // Not a URL.
    return false;
  }
}

function decodedLength(b64: string): number {
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - pad;
}

/** A file's `base64` is base64 text, or the decoded bytes when the body was read as a stream. */
export function parseClipBody(input: unknown): ClipParse {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail(400, "body must be a JSON object");
  const body = input as Record<string, unknown>;
  const text = (key: string): string | undefined => (typeof body[key] === "string" ? (body[key] as string) : undefined);
  const squad = text("squad")?.trim();
  if (!squad) return fail(400, "squad is required");
  const rawUrl = text("url")?.trim();
  if (!rawUrl || !isHttpUrl(rawUrl)) return fail(400, "url must be an http or https URL");
  const url = canonicalizeClipUrl(rawUrl);
  const sourceKind = detectClipSourceKind(url);
  const title = text("title")?.trim();
  if (!title) return fail(400, "title is required");
  const rawMarkdown = text("markdown");
  if (rawMarkdown === undefined) return fail(400, "markdown is required");
  if (Buffer.byteLength(rawMarkdown, "utf8") > CLIP_MAX_MARKDOWN_BYTES) return fail(413, "markdown is over the 1 MB limit");
  const markdown = sanitizeClipMarkdown(rawMarkdown);
  if (body.selection !== undefined && typeof body.selection !== "string") return fail(400, "selection must be a string");
  const rawSelection = (body.selection as string | undefined)?.trim() || undefined;
  if (rawSelection && Buffer.byteLength(rawSelection, "utf8") > CLIP_MAX_MARKDOWN_BYTES) return fail(413, "selection is over the 1 MB limit");
  const selection = rawSelection ? sanitizeClipMarkdown(rawSelection) : undefined;

  const tags: string[] = [];
  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags)) return fail(400, "tags must be an array");
    if (body.tags.length > CLIP_MAX_TAGS) return fail(400, `tags allows at most ${CLIP_MAX_TAGS} tags`);
    for (const tag of body.tags) {
      if (typeof tag !== "string") return fail(400, "tags must be strings");
      const clean = tag.trim();
      if (clean.length > CLIP_MAX_TAG_CHARS) return fail(400, `tags entries allow at most ${CLIP_MAX_TAG_CHARS} characters`);
      if (clean && !tags.includes(clean)) tags.push(clean);
    }
  }

  const media: ClipMedia[] = [];
  if (body.media !== undefined) {
    if (!Array.isArray(body.media)) return fail(400, "media must be an array");
    for (const [index, entry] of body.media.entries()) {
      const item = entry as Record<string, unknown> | null;
      if (!item || typeof item.url !== "string" || !isHttpUrl(item.url)) return fail(400, `media[${index}].url must be an http or https URL`);
      if (!(CLIP_MEDIA_KINDS as readonly string[]).includes(item.kind as string)) return fail(400, `media[${index}].kind must be one of ${CLIP_MEDIA_KINDS.join(", ")}`);
      media.push({ url: item.url, kind: item.kind as ClipMediaKind, ...(typeof item.name === "string" && item.name ? { name: item.name } : {}) });
    }
  }

  const files: ClipFile[] = [];
  if (body.files !== undefined) {
    if (!Array.isArray(body.files)) return fail(400, "files must be an array");
    if (body.files.length > CLIP_MAX_FILES) return fail(413, `files allows at most ${CLIP_MAX_FILES} files`);
    const used = new Set<string>();
    for (const [index, entry] of body.files.entries()) {
      const item = entry as Record<string, unknown> | null;
      const sent = item?.base64;
      if (!item || typeof item.name !== "string" || (typeof sent !== "string" && !Buffer.isBuffer(sent))) return fail(400, `files[${index}] needs name and base64`);
      const name = safeFileName(item.name);
      if (!name) return fail(400, `files[${index}].name is not a safe file name`);
      if ((typeof sent === "string" ? decodedLength(sent) : sent.length) > CLIP_MAX_FILE_BYTES) return fail(413, `files[${index}] is over the 10 MB limit`);
      if (typeof sent === "string" && !BASE64_RE.test(sent)) return fail(400, `files[${index}].base64 is not valid base64`);
      const data = typeof sent === "string" ? Buffer.from(sent, "base64") : sent;
      let unique = name;
      for (let n = 2; used.has(unique); n += 1) unique = `${path.parse(name).name}-${n}${path.extname(name)}`;
      used.add(unique);
      files.push({ name: unique, mime: typeof item.mime === "string" ? item.mime : "application/octet-stream", data });
    }
  }
  const legacyText = markdown !== rawMarkdown || selection !== rawSelection
    ? { markdown: rawMarkdown, ...(rawSelection ? { selection: rawSelection } : {}) }
    : undefined;
  return { ok: true, clip: { squad, url, sourceKind, title, markdown, ...(selection ? { selection } : {}), ...(legacyText ? { legacyText } : {}), tags, media, files, ingest: body.ingest !== false } };
}

/** The same page, text, media links and attachments hash the same, whatever the title and tags. */
export function clipHash(clip: Clip): string {
  return clipHasher(clip)();
}

/** Reuses attachment digests while comparing the incoming clip to saved notes. */
export function clipHasher(clip: Clip): (url?: string, text?: ClipText, format?: "legacy") => string {
  const files = clip.files.map((f) => `${f.name}:${createHash("sha256").update(f.data).digest("hex")}`);
  const media = clip.media.map((item) => item.url.trim());
  return (url = clip.url, { markdown, selection } = clip, format) =>
    createHash("sha256").update(JSON.stringify({
      url, markdown, selection: selection ?? "", files,
      ...(media.length && format !== "legacy" ? { media } : {}),
    })).digest("hex");
}
