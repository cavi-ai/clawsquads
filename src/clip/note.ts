// The clip note: the Markdown file a clip is saved as, and the one reader for it. The reader also
// takes a note the Obsidian Web Clipper wrote (source, created, author, published, description).

import { frontmatterList, frontmatterTags, parseFrontmatter } from "../library/wiki-vault.js";
import { isHttpUrl, safeFileName, type Clip, type ClipFile } from "./markdown.js";

export type ClipNote = {
  /** Empty when the note names none. */
  title: string;
  /** The http or https address the note was clipped from. */
  source: string;
  /** When it was clipped, as the note states it: a date or a timestamp. Empty when absent. */
  created: string;
  tags: string[];
  media?: string[];
  /** Present only on a note the squad's own clip writer saved. */
  hash?: string;
  author: string[];
  published?: string;
  description?: string;
  /** The note without its front matter. */
  body: string;
};

/** What a list or a reader shows of a clip note. `saved` is false for a note the squad's clip writer did not save. */
export type ClipSummary = { title: string; source: string; created: string; tags: string[]; saved: boolean };

export function clipSummary(note: ClipNote): ClipSummary {
  return { title: note.title, source: note.source, created: note.created, tags: note.tags, saved: note.hash !== undefined };
}

/** Reads a clip note, or returns undefined for a document that names no http or https source. */
export function readClipNote(document: string): ClipNote | undefined {
  const { data, body } = parseFrontmatter(document.replace(/\r\n/g, "\n"));
  const text = (key: string): string | undefined => {
    const value = data[key];
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  };
  const url = text("url");
  const clippedAt = text("clippedAt");
  const source = url && isHttpUrl(url) ? url : text("source");
  if (!source || !isHttpUrl(source)) return undefined;
  const hash = clippedAt && source === url ? text("hash") : undefined;
  const published = text("published");
  const description = text("description");
  const media = frontmatterList(data.media);
  return {
    title: text("title") ?? "",
    source,
    created: clippedAt ?? text("created") ?? "",
    tags: frontmatterTags(data.tags),
    ...(media.length ? { media } : {}),
    ...(hash ? { hash } : {}),
    author: frontmatterList(data.author).map((name) => name.replace(/^\[\[|\]\]$/g, "").trim()).filter(Boolean),
    ...(published ? { published } : {}),
    ...(description ? { description } : {}),
    body: body.replace(/^\n+/, ""),
  };
}

function isImage(clip: Clip, file: ClipFile): boolean {
  return file.mime.startsWith("image/") ||
    clip.media.some((m) => m.kind === "image" && m.name !== undefined && safeFileName(m.name) === file.name);
}

/** Front matter holds flat values only, so Obsidian shows each one as a property. Every saved file is embedded under the text. */
export function buildClipDocument(clip: Clip, clippedAt: string, hash: string, mediaDir: string): string {
  const q = (s: string) => JSON.stringify(s);
  const list = (key: string, items: string[]) => `${key}: [${items.map(q).join(", ")}]`;
  const saved = clip.files.map((file) => ({ file, path: `${mediaDir}/${file.name}` }));
  const lines = ["---", `url: ${q(clip.url)}`, `title: ${q(clip.title)}`, `clippedAt: ${q(clippedAt)}`, `hash: ${q(hash)}`];
  if (clip.sourceKind) lines.push(`sourceKind: ${q(clip.sourceKind)}`);
  lines.push(list("tags", clip.tags), list("media", clip.media.map((m) => m.url)));
  if (saved.length) lines.push(list("mediaFiles", saved.map((entry) => entry.path)));
  lines.push("---", "");
  if (clip.selection) lines.push(...clip.selection.split(/\r?\n/).map((l) => (l ? `> ${l}` : ">")), "");
  lines.push(clip.markdown.trimEnd(), "");
  for (const { file, path } of saved) lines.push(`${isImage(clip, file) ? "!" : ""}[${file.name}](${path})`, "");
  return lines.join("\n");
}
