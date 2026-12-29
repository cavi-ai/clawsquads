// Panel actions for the Member Matrix model advisor:
// - `model-suggest`: read-only recommendations computed against the panel's model catalog.
// - `model-suggest-apply`: atomic batch manifest update through the history-keeping writer, validating
//   every requested model against the host catalog (and local-only rules) before writing anything.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { availableLocalModel } from "../../../host/catalog/model-catalog.js";
import { savedManifestDigest, writeManifestAtomic } from "../../../manifest/manifest-write.js";
import { manifestReadDigest } from "../../../manifest/squad-manifest-file.js";
import { parseSquadManifest, type SquadManifest } from "../../../manifest/squad-manifest.js";
import { recommendSquadModels } from "../../../squad/routing/model-advisor.js";
import { prepareMemberModels } from "../../../squad/routing/member-model-write.js";
import { recordOrEmpty } from "../../../values.js";
import type { PanelActionDeps, PanelActionResult } from "../../../actions/types.js";

async function readModels(deps: Pick<PanelActionDeps, "readModelCatalog">, agentId?: string) {
  if (!deps.readModelCatalog) throw new Error("The host model catalog is unavailable.");
  return deps.readModelCatalog(agentId);
}

function humanizeId(id: string, squadId: string): string {
  const prefix = `${squadId}-`;
  const trimmed = id.startsWith(prefix) ? id.slice(prefix.length) : id;
  return trimmed.replace(/[-_]+/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function displayLabelFor(manifest: SquadManifest, id: string): string {
  const entry = [manifest.coordinator, ...manifest.specialists, ...manifest.ephemerals].find((m) => m.id === id);
  const name = entry?.identity && "name" in entry.identity ? entry.identity.name?.trim() : undefined;
  return name || humanizeId(id, manifest.id);
}

/** Read-only: compute role-matched model suggestions from the cached host catalog. */
export async function runModelSuggest(
  deps: Pick<PanelActionDeps, "readModelCatalog" | "readHostConfig">,
  manifest: SquadManifest,
): Promise<PanelActionResult> {
  let models: Awaited<ReturnType<typeof readModels>>;
  try {
    models = await readModels(deps);
  } catch (error) {
    return { ok: false, errors: [`Could not read configured models: ${formatErrorMessage(error)}`] };
  }
  const advice = recommendSquadModels(manifest, models, deps.readHostConfig?.());
  return {
    ok: true,
    homogeneousDefault: advice.homogeneousDefault,
    ...(advice.defaultModel ? { defaultModel: advice.defaultModel } : {}),
    suggestions: advice.suggestions.map((suggestion) => ({
      ...suggestion,
      label: displayLabelFor(manifest, suggestion.id),
    })),
    baseDigest: manifestReadDigest(manifest) ?? savedManifestDigest(manifest),
  };
}

type ModelUpdate = { id: string; model: string };

function parseUpdates(raw: unknown): { ok: true; updates: ModelUpdate[] } | { ok: false; errors: string[] } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, errors: ["Select at least one model suggestion to apply."] };
  }
  const updates: ModelUpdate[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const rec = recordOrEmpty(item);
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const model = typeof rec.model === "string" ? rec.model.trim() : "";
    if (!id || !model) {
      return { ok: false, errors: ["Each model update must include a member and a model key."] };
    }
    if (seen.has(id)) {
      return { ok: false, errors: [`Duplicate update for member ${id}.`] };
    }
    seen.add(id);
    updates.push({ id, model });
  }
  return { ok: true, updates };
}

/** Validates every requested update against the manifest and cached catalog, then writes atomically with history. */
export async function runModelSuggestApply(
  deps: Pick<PanelActionDeps, "readModelCatalog" | "manifestPath" | "writeManifest" | "approvalVia" | "readHostConfig" | "mutateConfig" | "registry">,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const parsedUpdates = parseUpdates(args.updates);
  if (!parsedUpdates.ok) return parsedUpdates;
  const baseDigest = manifestReadDigest(manifest) ?? savedManifestDigest(manifest);
  if (args.baseDigest !== baseDigest) {
    return { ok: false, errors: ["This squad changed. Ask for model suggestions again."] };
  }
  let catalog: Awaited<ReturnType<typeof readModels>>;
  try {
    catalog = await readModels(deps);
  } catch (error) {
    return { ok: false, errors: [`Could not verify models against the host catalog: ${formatErrorMessage(error)}`] };
  }
  const byKey = new Map(catalog.map((row) => [row.key, row]));
  const strictLocal = manifest.modelRouting === "local-only";
  const draft = structuredClone(manifest);
  const errors: string[] = [];

  for (const update of parsedUpdates.updates) {
    const row = byKey.get(update.model);
    if (!row || row.available !== true) {
      errors.push(`Model ${update.model} is not available in the host catalog.`);
      continue;
    }
    if (strictLocal && !availableLocalModel(row)) {
      errors.push(`Model ${update.model} is not a verified local model for local-only routing.`);
      continue;
    }
    const target = [draft.coordinator, ...draft.specialists, ...draft.ephemerals].find((m) => m.id === update.id);
    if (!target) {
      errors.push(`Unknown squad member ${update.id}.`);
      continue;
    }
    if ("source" in target && target.source === "host") {
      errors.push(`${displayLabelFor(manifest, update.id)} keeps its OpenClaw model and cannot be updated here.`);
      continue;
    }
    target.model = update.model;
  }

  if (errors.length) return { ok: false, errors };
  const parsedManifest = parseSquadManifest(draft);
  if (!parsedManifest.ok) return { ok: false, errors: parsedManifest.errors };

  const write = deps.writeManifest ?? writeManifestAtomic;
  let sync;
  try {
    sync = await prepareMemberModels(manifest, parsedManifest.manifest, parsedUpdates.updates.map(update => update.id), {
      hostConfig: deps.readHostConfig?.(), registry: deps.registry, mutateConfig: deps.mutateConfig,
      catalog: id => readModels(deps, id),
    });
    await write(deps.manifestPath, parsedManifest.manifest, {
      actor: deps.approvalVia ?? "tab",
      baseDigest,
      summary: `model suggestions (${parsedUpdates.updates.map((u) => u.id).join(", ")})`,
    });
  } catch (error) {
    return { ok: false, errors: [`Could not save model updates: ${formatErrorMessage(error)}`] };
  }
  try {
    await sync?.();
  } catch (error) {
    return { ok: false, errors: [`Squad saved. OpenClaw model update failed: ${formatErrorMessage(error)}`] };
  }
  return { ok: true, applied: parsedUpdates.updates, updatedCount: parsedUpdates.updates.length };
}
