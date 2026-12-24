// Pure converters turning squad MemoryFact / RecallHit records into OpenClaw canonical corpus records.
import type { SquadManifest } from "../../manifest/squad-manifest.js";
import type { CanonicalMemoryGetResult, CanonicalMemorySearchResult } from "../memory-adapter.js";
import type { MemoryFact, MemoryScope, RecallHit } from "../types.js";

function scopeLabel(scope: MemoryScope): string {
  if (scope.member !== undefined) {
    return scope.domain !== undefined ? `${scope.domain}/${scope.member}` : scope.member;
  }
  return scope.domain !== undefined ? scope.domain : "squad";
}

function titleOf(fact: MemoryFact): string {
  return fact.text.length > 80 ? fact.text.slice(0, 80) : fact.text;
}

export function factHitToCanonicalSearchResult(
  corpus: string,
  manifest: SquadManifest,
  hit: RecallHit,
  extra?: { sourceType?: string; sourcePath?: string },
): CanonicalMemorySearchResult {
  const { fact, score } = hit;
  return {
    corpus,
    path: `squad/${manifest.id}/${fact.id}`,
    kind: "fact",
    title: titleOf(fact),
    score: -score,
    snippet: fact.text,
    id: fact.id,
    source: fact.source,
    provenanceLabel: `squad memory (${scopeLabel(fact.scope)})`,
    ...(extra?.sourceType ? { sourceType: extra.sourceType } : {}),
    ...(extra?.sourcePath ? { sourcePath: extra.sourcePath } : {}),
    updatedAt: fact.updatedAt,
  };
}

export function factToCanonicalGetResult(
  corpus: string,
  manifest: SquadManifest,
  fact: MemoryFact,
  extra?: { sourceType?: string; sourcePath?: string },
): CanonicalMemoryGetResult {
  return {
    corpus,
    path: `squad/${manifest.id}/${fact.id}`,
    kind: "fact",
    title: titleOf(fact),
    content: fact.text,
    fromLine: 1,
    lineCount: fact.text.split("\n").length,
    id: fact.id,
    provenanceLabel: `squad memory (${scopeLabel(fact.scope)})`,
    ...(extra?.sourceType ? { sourceType: extra.sourceType } : {}),
    ...(extra?.sourcePath ? { sourcePath: extra.sourcePath } : {}),
    updatedAt: fact.updatedAt,
  };
}
