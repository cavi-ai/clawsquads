// Vendor-agnostic squad model advisor. Ranks only models actually present in the host's catalog,
// respects modelRouting (local-only, prefer-local, current), detects homogeneous default-model
// fallbacks across ephemerals, and balances provider diversity when capabilities are close.
import { availableLocalModel, type ModelFact } from "../../host/catalog/model-catalog.js";
import { agentEntry } from "../../host/host-sandbox.js";
import type { ModelRouting, SquadManifest } from "../../manifest/squad-manifest.js";
import { explainMemberModel } from "./member-model.js";

export type ModelTier = "coordinator" | "specialist" | "ephemeral";
export type ModelConfidence = "high" | "medium" | "low";

export type AdvisorCatalogModel = Pick<ModelFact, "key"> & {
  name?: string;
  available?: boolean | null;
  local?: boolean | null;
  tags?: readonly string[];
  input?: string;
  contextWindow?: number;
};

export type ModelSuggestion = {
  id: string;
  tier: ModelTier;
  currentModel?: string;
  suggestedModel: string;
  rationale: string;
  confidence: ModelConfidence;
};

export type SquadModelAdvice = {
  homogeneousDefault: boolean;
  defaultModel?: string;
  suggestions: ModelSuggestion[];
};

type RoleArchetype =
  | "director"
  | "media-audio"
  | "media-visual"
  | "code-review"
  | "creative-writing"
  | "fast-utility"
  | "general";

type RoleTarget = {
  id: string;
  tier: ModelTier;
  currentModel?: string;
  explicitModel?: string;
  archetype: RoleArchetype;
  requiredInputs: string[];
};

type CandidateInfo = {
  row: AdvisorCatalogModel;
  vendor: string;
  inputs: Set<string>;
  reasoning: number;
  creative: number;
  code: number;
  fast: number;
  heavy: number;
  contextScore: number;
};

const AUDIO_RE = /\b(audio|music|song|stem|sound|voice|speech|tts|podcast|mix|master|vocal|transcrib\w*|transcription)\b/i;
const VISUAL_RE = /\b(video|visuals?|images?|photos?|vision|screenshots?|frames?|storyboard|scenes?|animat\w*|3d|render|edit|cut|film|footage|pictures?)\b/i;
const CODE_RE = /\b(code|coding|coder|engineer\w*|dev|build|test|debug|refactor|review\w*|audit|security|qa|lint|backend|frontend|api|infra|devops|patch|pr|bug|ci)\b/i;
const CREATIVE_RE = /\b(writ\w*|creative|script|lyrics?|story|copy|hooks?|captions?|editorial|narrative|tone|blog|draft|content|comedy|poem|voiceover)\b/i;
const FAST_RE = /\b(packag\w*|release|metadata|provenance|caption|summar\w*|triage|classif\w*|tag|label|format|checklist|notes|packet|index|ingest|utility|quick|fast|light|router|intake)\b/i;
const DIRECTOR_RE = /\b(director|orchestrat\w*|lead|producer|coordinator|architect|planner|manager|showrunner)\b/i;

const REASONING_TOKEN_RE = /(?:^|[\s/:._-])(opus|pro|ultra|max|reasoning|think|thinking|r1|o1|o3|o4|gpt-5|large|70b|72b|120b|405b|frontier)(?:$|[\s/:._-])/i;
const BALANCED_TOKEN_RE = /(?:^|[\s/:._-])(sonnet|gpt-4o|gpt-5|gemini|pro|large|plus|creative|command|chat|balanced|mid|24b|27b|32b|34b)(?:$|[\s/:._-])/i;
const CODE_TOKEN_RE = /(?:^|[\s/:._-])(coder|codex|code|devstral|sonnet|gpt-5|o3|o4|deepseek|qwen.*coder|reasoning|pro)(?:$|[\s/:._-])/i;
const FAST_TOKEN_RE = /(?:^|[\s/:._-])(flash|haiku|mini|nano|lite|micro|small|fast|turbo|instant|air|cheap|low[- ]?cost|3b|4b|7b|8b|9b|12b|14b)(?:$|[\s/:._-])/i;
const HEAVY_TOKEN_RE = /(?:^|[\s/:._-])(opus|ultra|max|o1|o3-pro|405b|heavy|flagship)(?:$|[\s/:._-])/i;

function vendorOf(key: string): string {
  const slash = key.indexOf("/");
  return slash > 0 ? key.slice(0, slash).toLowerCase() : key.toLowerCase();
}

function parseInputs(input?: string): Set<string> {
  if (!input) return new Set();
  const parts = input.toLowerCase().split(/[+,\s;/]+/).filter(Boolean);
  return new Set(parts);
}

function classifyArchetype(tier: ModelTier, description: string, thinking?: string): { archetype: RoleArchetype; requiredInputs: string[] } {
  const requiredInputs = ["text"];
  if (AUDIO_RE.test(description)) requiredInputs.push("audio");
  if (VISUAL_RE.test(description)) {
    if (/\b(video|footage|movies?|films?|animat\w*|scenes?|motion|cut|edit)\b/i.test(description)) requiredInputs.push("video");
    if (/\b(images?|photos?|screenshots?|vision|visuals?|pictures?|frames?|storyboard)\b/i.test(description)) requiredInputs.push("image");
  }
  if (tier === "coordinator" || DIRECTOR_RE.test(description)) {
    return { archetype: "director", requiredInputs };
  }
  if (AUDIO_RE.test(description)) return { archetype: "media-audio", requiredInputs };
  if (VISUAL_RE.test(description)) return { archetype: "media-visual", requiredInputs };
  if (CODE_RE.test(description)) return { archetype: "code-review", requiredInputs };
  if (thinking === "low" || FAST_RE.test(description)) return { archetype: "fast-utility", requiredInputs };
  if (CREATIVE_RE.test(description)) return { archetype: "creative-writing", requiredInputs };
  return { archetype: "general", requiredInputs };
}

function buildCandidate(row: AdvisorCatalogModel): CandidateInfo {
  const tags = (row.tags ?? []).join(" ");
  const haystack = `${row.key} ${row.name ?? ""} ${tags}`.toLowerCase();
  const ctx = typeof row.contextWindow === "number" && Number.isFinite(row.contextWindow) ? row.contextWindow : 0;
  const contextScore = ctx >= 200_000 ? 14 : ctx >= 128_000 ? 10 : ctx >= 64_000 ? 6 : ctx >= 32_000 ? 3 : 0;
  const hasReasoningTag = (row.tags ?? []).some((t) => /reason|think|flagship|frontier|high/i.test(t));
  const hasFastTag = (row.tags ?? []).some((t) => /fast|cheap|low|utility|small|light|economy/i.test(t));
  const hasCodeTag = (row.tags ?? []).some((t) => /code|coding|dev/i.test(t));
  const hasCreativeTag = (row.tags ?? []).some((t) => /creative|writ|chat/i.test(t));

  const reasoning = (REASONING_TOKEN_RE.test(haystack) ? 34 : 0) + (hasReasoningTag ? 14 : 0);
  const creative = (BALANCED_TOKEN_RE.test(haystack) ? 26 : 0) + (hasCreativeTag ? 14 : 0);
  const code = (CODE_TOKEN_RE.test(haystack) ? 32 : 0) + (hasCodeTag ? 14 : 0);
  const fast = (FAST_TOKEN_RE.test(haystack) ? 34 : 0) + (hasFastTag ? 14 : 0);
  const heavy = HEAVY_TOKEN_RE.test(haystack) ? 20 : 0;
  return {
    row,
    vendor: vendorOf(row.key),
    inputs: parseInputs(row.input),
    reasoning,
    creative,
    code,
    fast,
    heavy,
    contextScore,
  };
}

function eligibleCatalog(catalogModels: readonly AdvisorCatalogModel[], routing: ModelRouting): CandidateInfo[] {
  const seen = new Set<string>();
  const out: CandidateInfo[] = [];
  for (const row of catalogModels) {
    if (!row?.key || seen.has(row.key)) continue;
    if (row.available !== true) continue;
    if (routing === "local-only" && !availableLocalModel({ key: row.key, available: row.available ?? null, local: row.local ?? null })) {
      continue;
    }
    seen.add(row.key);
    out.push(buildCandidate(row));
  }
  return out;
}

function scoreCandidate(
  candidate: CandidateInfo,
  target: RoleTarget,
  routing: ModelRouting,
  vendorCounts: ReadonlyMap<string, number>,
  modelCounts: ReadonlyMap<string, number>,
  totalVendors: number,
): { score: number; matchedInputs: string[] } {
  let score = 0;
  const matchedInputs: string[] = [];

  for (const req of target.requiredInputs) {
    if (req === "text") continue;
    if (candidate.inputs.has(req)) {
      score += req === "audio" || req === "video" ? 42 : 28;
      matchedInputs.push(req);
    } else if (candidate.inputs.size > 0) {
      // Explicit input list omits the required modality.
      score -= 10;
    }
  }

  switch (target.archetype) {
    case "director":
      score += candidate.reasoning + candidate.contextScore - Math.round(candidate.fast * 0.4);
      break;
    case "media-audio":
      score += candidate.reasoning * 0.5 + candidate.creative * 0.5 + candidate.contextScore * 0.6;
      break;
    case "media-visual":
      score += candidate.reasoning * 0.5 + candidate.creative * 0.5 + candidate.contextScore * 0.6;
      break;
    case "code-review":
      score += candidate.code + candidate.reasoning * 0.4 + candidate.contextScore * 0.8 - Math.round(candidate.fast * 0.25);
      break;
    case "creative-writing":
      score += candidate.creative + candidate.reasoning * 0.35 + candidate.contextScore * 0.4 - Math.round(candidate.fast * 0.15);
      break;
    case "fast-utility":
      score += candidate.fast - candidate.heavy + Math.round(candidate.contextScore * 0.2);
      break;
    case "general":
      score += candidate.creative * 0.5 + candidate.reasoning * 0.4 + candidate.contextScore * 0.5;
      break;
  }

  if (routing === "prefer-local") {
    if (candidate.row.local === true) score += 24;
  }

  // Soft diversity nudges prevent single-vendor lock-in and default-model stamping when scores are close.
  const sameModelCount = modelCounts.get(candidate.row.key) ?? 0;
  if (sameModelCount > 0 && target.tier === "ephemeral") {
    score -= Math.min(18, sameModelCount * 6);
  }
  const sameVendorCount = vendorCounts.get(candidate.vendor) ?? 0;
  if (totalVendors > 1 && sameVendorCount > 0) {
    score -= Math.min(12, sameVendorCount * 4);
  }

  return { score, matchedInputs };
}

function buildRationale(
  target: RoleTarget,
  candidate: CandidateInfo,
  matchedInputs: string[],
  routing: ModelRouting,
  homogeneousDefault: boolean,
  isFallback: boolean,
): string {
  const parts: string[] = [];
  if (routing === "local-only") {
    parts.push("verified local model matching local-only routing");
  } else if (routing === "prefer-local" && candidate.row.local === true) {
    parts.push("local model preferred by squad routing");
  }

  if (matchedInputs.length > 0) {
    parts.push(`native ${matchedInputs.join(" + ")} input fit`);
  }

  switch (target.archetype) {
    case "director":
      parts.push(candidate.reasoning > 0 ? "strong reasoning fit for coordination and delegation" : "best available coordination model");
      break;
    case "media-audio":
      parts.push(matchedInputs.length ? "suited for audio and voice lanes" : "balanced model for audio lane work");
      break;
    case "media-visual":
      parts.push(matchedInputs.length ? "suited for visual and video lanes" : "balanced model for visual lane work");
      break;
    case "code-review":
      parts.push(candidate.code > 0 ? "strong coding and review capability" : "best available model for code and review");
      break;
    case "creative-writing":
      parts.push(candidate.creative > 0 ? "balanced creative writing fit" : "best available model for writing and scripts");
      break;
    case "fast-utility":
      parts.push(candidate.fast > 0 ? "fast-model fit for utility and packaging" : "best available model for utility and packaging");
      break;
    case "general":
      parts.push("balanced general-purpose fit");
      break;
  }

  if (target.tier === "ephemeral" && homogeneousDefault && isFallback) {
    parts.push("breaks shared default fallback");
  }
  const sentence = parts.join("; ");
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}

function confidenceFor(
  bestScore: number,
  secondScore: number | undefined,
  matchedInputs: string[],
  candidateCount: number,
  homogeneousDefault: boolean,
  target: RoleTarget,
  candidate: CandidateInfo,
): ModelConfidence {
  if (candidateCount <= 1) return "low";
  if (matchedInputs.length > 0) return "high";
  const margin = secondScore === undefined ? bestScore : bestScore - secondScore;
  if (target.archetype === "fast-utility" && candidate.fast > 0 && margin >= 6) return "high";
  if (target.archetype === "director" && candidate.reasoning > 0 && margin >= 6) return "high";
  if (target.archetype === "code-review" && candidate.code > 0 && margin >= 6) return "high";
  if (margin >= 10 || homogeneousDefault) return "medium";
  return margin >= 3 ? "medium" : "low";
}

function detectHomogeneity(targets: readonly RoleTarget[]): { homogeneousDefault: boolean; defaultModel?: string } {
  const fallbackCounts = new Map<string, number>();
  for (const { tier, explicitModel, currentModel } of targets) {
    if (tier !== "ephemeral" || explicitModel || !currentModel) continue;
    fallbackCounts.set(currentModel, (fallbackCounts.get(currentModel) ?? 0) + 1);
  }
  const shared = [...fallbackCounts].sort((a, b) => b[1] - a[1])[0];
  return shared && shared[1] >= 2 ? { homogeneousDefault: true, defaultModel: shared[0] } : { homogeneousDefault: false };
}

function buildTargets(manifest: SquadManifest, hostConfig: unknown): RoleTarget[] {
  const targets: RoleTarget[] = [];
  const pushMember = (member: { id: string; source?: string; role?: string; domain?: string; model?: string; thinking?: string }, tier: ModelTier) => {
    // Host-attached agents keep their OpenClaw model; suggesting manifest overrides would break verifyModelRoutes.
    if (member.source === "host") return;
    const description = [member.id, member.role, member.domain].filter(Boolean).join(" ").replace(/[-_]/g, " ");
    const { archetype, requiredInputs } = classifyArchetype(tier, description, member.thinking);
    const currentModel = explainMemberModel(manifest, member.id, hostConfig, { preview: !agentEntry(hostConfig, member.id) }).model;
    targets.push({ id: member.id, tier, currentModel, explicitModel: member.model, archetype, requiredInputs });
  };
  pushMember(manifest.coordinator, "coordinator");
  for (const specialist of manifest.specialists) pushMember(specialist, "specialist");
  for (const eph of manifest.ephemerals) {
    const description = [eph.id, eph.purpose].filter(Boolean).join(" ").replace(/[-_]/g, " ");
    const { archetype, requiredInputs } = classifyArchetype("ephemeral", description, eph.thinking);
    const currentModel = explainMemberModel(manifest, eph.id, hostConfig, { preview: true }).model;
    targets.push({ id: eph.id, tier: "ephemeral", currentModel, explicitModel: eph.model, archetype, requiredInputs });
  }
  return targets;
}

/**
 * Computes vendor-agnostic role-matched model suggestions using only models available in `catalogModels`.
 * Detects when multiple ephemerals share or fall back to one default model and respects `manifest.modelRouting`.
 */
export function recommendSquadModels(
  manifest: SquadManifest,
  catalogModels: readonly AdvisorCatalogModel[],
  hostConfig?: unknown,
): SquadModelAdvice {
  const routing: ModelRouting = manifest.modelRouting ?? "current";
  const candidates = eligibleCatalog(catalogModels, routing);
  const targets = buildTargets(manifest, hostConfig);
  const { homogeneousDefault, defaultModel } = detectHomogeneity(targets);
  if (!candidates.length) {
    return { homogeneousDefault, ...(defaultModel ? { defaultModel } : {}), suggestions: [] };
  }
  const totalVendors = new Set(candidates.map((c) => c.vendor)).size;
  const vendorCounts = new Map<string, number>();
  const modelCounts = new Map<string, number>();
  const suggestions: ModelSuggestion[] = [];

  for (const target of targets) {
    const scored = candidates
      .map((candidate) => ({ candidate, ...scoreCandidate(candidate, target, routing, vendorCounts, modelCounts, totalVendors) }))
      .sort((a, b) => b.score - a.score || a.candidate.row.key.localeCompare(b.candidate.row.key));
    const best = scored[0]!;
    const second = scored[1];
    vendorCounts.set(best.candidate.vendor, (vendorCounts.get(best.candidate.vendor) ?? 0) + 1);
    modelCounts.set(best.candidate.row.key, (modelCounts.get(best.candidate.row.key) ?? 0) + 1);

    if (target.explicitModel === best.candidate.row.key || target.currentModel === best.candidate.row.key) continue;

    const isSharedFallback = !target.explicitModel && target.currentModel === defaultModel;
    suggestions.push({
      id: target.id,
      tier: target.tier,
      ...(target.currentModel ? { currentModel: target.currentModel } : {}),
      suggestedModel: best.candidate.row.key,
      rationale: buildRationale(target, best.candidate, best.matchedInputs, routing, homogeneousDefault, isSharedFallback),
      confidence: confidenceFor(best.score, second?.score, best.matchedInputs, candidates.length, homogeneousDefault, target, best.candidate),
    });
  }

  return { homogeneousDefault, ...(defaultModel ? { defaultModel } : {}), suggestions };
}
