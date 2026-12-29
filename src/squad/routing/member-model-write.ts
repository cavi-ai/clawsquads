import { isDeepStrictEqual } from "node:util";
import { availableLocalModel, configuredModel, setAgentPrimary, type ModelFact } from "../../host/catalog/model-catalog.js";
import { agentEntry } from "../../host/host-sandbox.js";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import { assertUniqueAgentClaims, type SquadRegistry } from "../squad-registry.js";
import { enforceLocalRoutes } from "./model-routing.js";

type ModelWrite = {
  hostConfig: unknown;
  registry?: SquadRegistry;
  catalog: (id: string) => Promise<readonly ModelFact[]>;
  mutateConfig?: (params: { mutate: (draft: Record<string, unknown>) => void }) => Promise<unknown>;
};

/** Validate explicit selections before saving. Commit only those selections after the manifest write succeeds. */
export async function prepareMemberModels(
  before: SquadManifest, after: SquadManifest, selected: readonly string[], deps: ModelWrite,
) {
  const previous = new Map(listFirstClassMembers(before).map(member => [member.id, member]));
  const changes: Array<{ id: string; model?: string; original: unknown; workspace: unknown }> = [];
  for (const { id, source, model } of listFirstClassMembers(after)) {
    if (!selected.includes(id)) continue;
    const prior = previous.get(id);
    if (!prior || prior.source !== source || source === "host") throw new Error(`Cannot change the OpenClaw model for ${id}.`);
    const entry = agentEntry(deps.hostConfig, id);
    if (!entry || configuredModel(entry.model) === model) continue;
    const change = { id, model, original: structuredClone(entry.model), workspace: entry.workspace };
    if (model) {
      const row = (await deps.catalog(id)).find(candidate => candidate.key === model);
      if (!row?.available || (after.modelRouting === "local-only" && !availableLocalModel(row))) {
        throw new Error(`Model ${model} is unavailable for ${id}.`);
      }
    } else if (after.modelRouting === "local-only") {
      throw new Error(`Local only requires an explicit model for ${id}.`);
    }
    changes.push(change);
  }
  if (!changes.length) return;
  const { mutateConfig, registry } = deps;
  if (!mutateConfig) throw new Error("OpenClaw model updates are unavailable.");
  if (registry) assertUniqueAgentClaims(after, registry);
  return async () => {
    await mutateConfig({ mutate: draft => {
      if (registry) assertUniqueAgentClaims(after, registry);
      const targets = changes.map(change => {
        const entry = agentEntry(draft, change.id);
        if (!entry || entry.workspace !== change.workspace || !isDeepStrictEqual(entry.model, change.original)) {
          throw new Error(`The OpenClaw settings for ${change.id} changed. Review its model again.`);
        }
        return { ...change, entry };
      });
      for (const { entry, model } of targets) setAgentPrimary(entry, model);
      enforceLocalRoutes(draft, after, new Set(targets.map(target => target.id)));
    } });
  };
}
