// Selects an elite-tier, cross-provider impartial auditor model from the host catalog.
// Current routing retains the cross-provider policy. Local routes require a confirmed host row.
import type { CatalogModel } from "../host/catalog/host-catalog.js";
import { availableLocalModel } from "../host/catalog/model-catalog.js";
import type { ModelRouting } from "../manifest/squad-manifest.js";
import type { AuditImpartiality } from "../ledger/ports/workflow-grades.js";

export type AuditorSelection = {
  model: string;
  provider: string;
  impartiality: AuditImpartiality;
  reason: string;
};

const NON_ELITE_TOKEN_RE = /(?:^|[-_/.:])(mini|nano|flash|haiku|lite|small|tiny|fast|instant|air|scout|gemma|8b|7b|3b|1b)(?:$|[-_/.:])/i;
const FRONTIER_TIER_RE = /(?:^|[-_/.:])(opus|gpt-5|gpt-6|o3|o4|deepseek-r1|gemini-2\.5-pro|gemini-3(?:\.\d+)?-(?:pro|ultra))(?:$|[-_/.:])/i;
const HIGH_TIER_RE = /(?:^|[-_/.:])(sonnet-4|claude-4|pro|codex|max|ultra|large)(?:$|[-_/.:])/i;

export function providerOfModel(modelKey: string): string {
  const trimmed = modelKey.trim();
  const slash = trimmed.indexOf("/");
  return slash > 0 ? trimmed.slice(0, slash).toLowerCase() : "unknown";
}

export function isEliteAuditorCandidate(
  model: Pick<CatalogModel, "key" | "local" | "available">,
): boolean {
  if (model.local || !model.available || providerOfModel(model.key) === "unknown") return false;
  return !NON_ELITE_TOKEN_RE.test(model.key) && (FRONTIER_TIER_RE.test(model.key) || HIGH_TIER_RE.test(model.key));
}

export function eliteModelRank(model: Pick<CatalogModel, "key" | "contextWindow">): number {
  let score = 60;
  if (FRONTIER_TIER_RE.test(model.key)) score = 100;
  else if (HIGH_TIER_RE.test(model.key)) score = 85;
  if (typeof model.contextWindow === "number" && model.contextWindow >= 128_000) score += 5;
  return score;
}

export function selectImpartialAuditorModel(input: {
  catalog: readonly CatalogModel[];
  producingModels: readonly string[];
  explicitModel?: string;
  modelRouting?: ModelRouting;
  coordinatorModel?: string;
}): AuditorSelection | null {
  const explicit = input.explicitModel?.trim();
  if (explicit) {
    const provider = providerOfModel(explicit);
    if (provider === "unknown" || explicit.endsWith("/")) return null;
    const row = input.catalog.find((candidate) => candidate.key === explicit);
    if (input.modelRouting === "local-only" && (!availableLocalModel(row) || (input.coordinatorModel && input.coordinatorModel !== explicit))) return null;
    if (row && row.available !== true) return null;
    return {
      model: explicit,
      provider,
      impartiality: "operator-override",
      reason: "Operator-specified auditor model.",
    };
  }

  if (input.modelRouting === "local-only" || input.modelRouting === "prefer-local") {
    const local = input.catalog.filter(availableLocalModel);
    const chosen = local.find((candidate) => candidate.key === input.coordinatorModel)
      ?? (input.modelRouting === "local-only" && input.coordinatorModel ? undefined : local.find((candidate) => candidate.isDefault) ?? local[0]);
    if (chosen) return {
      model: chosen.key, provider: providerOfModel(chosen.key), impartiality: "local-isolated",
      reason: "Selected an available local model for an isolated review under the squad's inference preference.",
    };
    if (input.modelRouting === "local-only") return null;
  }

  const elite = input.catalog.filter(isEliteAuditorCandidate);
  if (!elite.length) return null;

  const sorted = [...elite].sort(
    (a, b) =>
      eliteModelRank(b) - eliteModelRank(a) ||
      (b.contextWindow ?? 0) - (a.contextWindow ?? 0) ||
      a.key.localeCompare(b.key),
  );

  const producingSet = new Set(input.producingModels.map((m) => m.trim().toLowerCase()).filter(Boolean));
  const producingProviders = new Set(
    input.producingModels.map((m) => providerOfModel(m)).filter((p) => p !== "unknown"),
  );
  const completeAttribution = input.producingModels.length > 0 &&
    input.producingModels.every((model) => providerOfModel(model) !== "unknown");

  const crossProvider = sorted.find((candidate) => !producingProviders.has(providerOfModel(candidate.key)));
  if (crossProvider) {
    const provider = providerOfModel(crossProvider.key);
    return {
      model: crossProvider.key,
      provider,
      impartiality: completeAttribution ? "cross-provider-elite" : "producer-provider-unknown",
      reason: completeAttribution
        ? `Selected elite ${provider} model outside producing providers (${[...producingProviders].join(", ")}).`
        : "The producing model's provider is missing from the ledger.",
    };
  }

  const distinctSameProvider = sorted.find((candidate) => !producingSet.has(candidate.key.toLowerCase()));
  const chosen = distinctSameProvider ?? sorted[0]!;
  return {
    model: chosen.key,
    provider: providerOfModel(chosen.key),
    impartiality: completeAttribution ? "same-provider-elite-isolated" : "producer-provider-unknown",
    reason: completeAttribution ? "The available elite models share providers with the workflow." : "The producing model's provider is missing from the ledger.",
  };
}
