// The on-disk record format: one markdown bullet per fact, with a trailing HTML comment carrying
// that fact's metadata.
//
// The point of the format is that the canonical store stays a file a human can open and edit. The
// bullet is the fact; the comment is bookkeeping the renderer hides. Everything needed to rebuild
// the search index lives in the file, so the index is always disposable.

import { writeFile } from "node:fs/promises";

import type { MemoryScope } from "./types.js";

export type SquadFact = {
  id: string;
  text: string;
  tags?: readonly string[];
  source?: string;
  createdAt: string;
  updatedAt: string;
};

const COMMENT_PREFIX = "clawsquads:";

function scopeHeading(scope: MemoryScope): string {
  const parts = [scope.domain, scope.member].filter((part): part is string => Boolean(part));
  return parts.length ? `# Memory: ${parts.join(" / ")}` : "# Memory: squad";
}

function metaJson(fact: SquadFact): string {
  const meta: Record<string, unknown> = { id: fact.id };
  if (fact.tags && fact.tags.length) {
    meta.tags = fact.tags;
  }
  if (fact.source) {
    meta.source = fact.source;
  }
  meta.createdAt = fact.createdAt;
  meta.updatedAt = fact.updatedAt;
  return JSON.stringify(meta);
}

/** Join lines into one Markdown bullet while preserving whitespace inside each line. */
export function normalizeFactText(raw: string): string {
  return raw.split(/[\r\n\u2028\u2029]+/).map((line) => line.trim()).filter(Boolean).join(" ");
}

export function serializeFacts(facts: readonly SquadFact[], scope: MemoryScope): string {
  const lines = [scopeHeading(scope), ""];
  for (const fact of facts) {
    lines.push(`- ${normalizeFactText(fact.text)} <!-- ${COMMENT_PREFIX}${metaJson(fact)} -->`);
  }
  return `${lines.join("\n")}\n`;
}

export type ParsedFact = {
  id?: string;
  text: string;
  tags?: readonly string[];
  source?: string;
  createdAt?: string;
  updatedAt?: string;
  /** True when the bullet carried no metadata comment — a human typed it straight into the file. */
  adopted: boolean;
};

const BULLET_LINE_RE = /^\s*- (.*)$/;
// Greedy prefix binds to the LAST trailing marker so a fact may itself mention one; the lazy brace
// keeps the JSON capture tight.
const META_TRAILER_RE = /^(.*)<!--\s*clawsquads:(\{.*?\})\s*-->\s*$/;

function splitBullet(body: string): { text: string; meta?: Record<string, unknown> } {
  const match = META_TRAILER_RE.exec(body);
  if (match) {
    try {
      return { text: match[1]!.trim(), meta: JSON.parse(match[2]!) as Record<string, unknown> };
    } catch {
      // Malformed metadata: fall through and adopt the whole bullet as plain text rather than
      // dropping a fact a member can plainly see in the file.
    }
  }
  return { text: body.trim() };
}

/**
 * Bullets → facts, order-preserving, deduplicated by visible text. A hand-typed bullet is adopted
 * as a real fact, which is the whole reason the canonical store is markdown: editing the file is a
 * supported way to teach a squad something.
 */
export function parseFacts(raw: string): ParsedFact[] {
  const indexByText = new Map<string, number>();
  const out: ParsedFact[] = [];

  for (const line of raw.split("\n")) {
    const match = BULLET_LINE_RE.exec(line);
    if (!match) {
      continue;
    }
    const { text, meta } = splitBullet(match[1]!);
    if (!text) {
      continue;
    }

    let fact: ParsedFact;
    if (meta) {
      fact = { text, adopted: false };
      if (typeof meta.id === "string") fact.id = meta.id;
      if (Array.isArray(meta.tags)) fact.tags = meta.tags as string[];
      if (typeof meta.source === "string") fact.source = meta.source;
      if (typeof meta.createdAt === "string") fact.createdAt = meta.createdAt;
      if (typeof meta.updatedAt === "string") fact.updatedAt = meta.updatedAt;
    } else {
      fact = { text, adopted: true };
    }

    const at = indexByText.get(fact.text);
    if (at === undefined) {
      indexByText.set(fact.text, out.length);
      out.push(fact);
    } else if (out[at]!.adopted && !fact.adopted) {
      // Prefer the metadata-bearing copy, but keep the position it was first seen at.
      out[at] = fact;
    }
  }
  // A copied bullet can retain another fact's metadata. Recompute both ids from
  // text and scope so either can be found and forgotten independently.
  const byId = new Map<string, ParsedFact>();
  for (const fact of out) {
    if (!fact.id) continue;
    const previous = byId.get(fact.id);
    if (!previous) byId.set(fact.id, fact);
    else {
      delete previous.id;
      delete fact.id;
    }
  }
  return out;
}

export type DriftResult = { drifted: boolean; backupPath?: string };

/**
 * A line is in-protocol if it is blank, a heading, or a `- ` bullet. Anything else means something
 * wrote the file without going through this format, and rewriting it would destroy that content —
 * so snapshot the file and let the caller refuse the write instead.
 */
export async function detectDrift(path: string, raw: string): Promise<DriftResult> {
  if (!raw.trim()) {
    return { drifted: false };
  }
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || /^#{1,6}\s/.test(trimmed) || trimmed.startsWith("- ")) {
      continue;
    }
    const backupPath = `${path}.bak.${Date.now()}`;
    await writeFile(backupPath, raw, "utf8");
    return { drifted: true, backupPath };
  }
  return { drifted: false };
}
