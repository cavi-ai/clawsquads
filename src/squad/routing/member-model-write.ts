import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { availableLocalModel, configuredModel, setAgentPrimary, type ModelFact } from "../../host/catalog/model-catalog.js";
import { listHostAgentsFromConfig } from "../../host/host-roster.js";
import { agentEntry } from "../../host/host-sandbox.js";
import { resolveMemberWorkspace } from "../../host/member/member-folder.js";
import { listFirstClassMembers, type SquadFirstClassMember, type SquadManifest } from "../../manifest/squad-manifest.js";
import { assertUniqueAgentClaims, doctorContextFrom, type SquadRegistry } from "../squad-registry.js";
import { enforceLocalRoutes, managedModelKeys } from "./model-routing.js";

type ModelWrite = {
  hostConfig: unknown;
  registry?: SquadRegistry;
  catalog: (id: string) => Promise<readonly ModelFact[]>;
  mutateConfig?: (params: { mutate: (draft: Record<string, unknown>) => void }) => Promise<unknown>;
};

function assertOwnedMember(
  manifest: SquadManifest, member: SquadFirstClassMember, config: unknown,
  entry: Record<string, unknown>, registry?: SquadRegistry,
): void {
  const { id, source, template } = member;
  const workspace = typeof entry.workspace === "string" && entry.workspace.trim()
    ? entry.workspace
    : registry && listHostAgentsFromConfig(config)?.find(agent => agent.id.trim().toLowerCase() === id)?.workspace;
  if (workspace && path.resolve(workspace) === resolveMemberWorkspace(manifest, id)) return;
  if (source === "template" && template && registry && doctorContextFrom(registry, manifest.id).registeredTemplates?.[id] === template) return;
  if (source === "agent" && !registry && entry.workspace === undefined) return;
  throw new Error(`OpenClaw agent ${id} is not owned by squad ${manifest.id}.`);
}

/** Validate explicit selections before saving. Commit only those selections after the manifest write succeeds. */
export async function prepareMemberModels(
  before: SquadManifest, after: SquadManifest, selected: readonly string[], deps: ModelWrite,
) {
  const previous = new Map(listFirstClassMembers(before).map(member => [member.id, member]));
  const { hostConfig, mutateConfig, registry } = deps;
  const strict = after.modelRouting === "local-only";
  const changes: Array<{ member: SquadFirstClassMember; original: unknown; workspace: unknown }> = [];
  for (const member of listFirstClassMembers(after)) {
    const { id, source, model } = member;
    if (!selected.includes(id)) continue;
    const prior = previous.get(id);
    if (!prior || prior.source !== source || source === "host") throw new Error(`Cannot change the OpenClaw model for ${id}.`);
    const entry = agentEntry(hostConfig, id);
    if (!entry || configuredModel(entry.model) === model) continue;
    assertOwnedMember(after, member, hostConfig, entry, registry);
    const change = { member, original: structuredClone(entry.model), workspace: entry.workspace };
    if (model) {
      const catalog = await deps.catalog(id);
      for (const key of strict ? managedModelKeys(after, id, model) : [model]) {
        const row = catalog.find(candidate => candidate.key === key);
        if (!row?.available || (strict && !availableLocalModel(row))) {
          throw new Error(`Model ${key} is unavailable for ${id}${strict ? " with local-only routing" : ""}.`);
        }
      }
    } else if (strict) {
      throw new Error(`Local only requires an explicit model for ${id}.`);
    }
    changes.push(change);
  }
  if (!changes.length) return;
  if (!mutateConfig) throw new Error("OpenClaw model updates are unavailable.");
  if (registry) assertUniqueAgentClaims(after, registry);
  return async () => {
    await mutateConfig({ mutate: draft => {
      if (registry) assertUniqueAgentClaims(after, registry);
      const targets = changes.map(change => {
        const { member } = change;
        const { id, model } = member;
        const entry = agentEntry(draft, id);
        if (!entry || entry.workspace !== change.workspace || !isDeepStrictEqual(entry.model, change.original)) {
          throw new Error(`The OpenClaw settings for ${id} changed. Review its model again.`);
        }
        assertOwnedMember(after, member, draft, entry, registry);
        return { id, model, entry };
      });
      if (strict) {
        enforceLocalRoutes(draft, after, new Set(targets.map(target => target.id)));
      } else {
        for (const { entry, model } of targets) setAgentPrimary(entry, model);
      }
    } });
  };
}
