import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import type { HostModelFull } from "../../host/catalog/model-catalog.js";
import { modelRoutingSchema, PRIVATE_MEMORY_TOOLS, type ModelRouting } from "../../manifest/squad-manifest.js";
import { recommendRoleModel, roleModelInputs } from "./member-model.js";

export const planRolesSchema = Type.Array(Type.Object({
  id: Type.String({ minLength: 1, maxLength: 48, pattern: "^[a-z0-9][a-z0-9-]*$" }),
  role: Type.String({ minLength: 1, maxLength: 120, pattern: "\\S", description: "Role title, including required inputs such as audio or images." }),
  ownsDeliverables: Type.Optional(Type.Boolean({ description: "Owns delivery of a Workboard card." })),
  directChat: Type.Optional(Type.Boolean({ description: "Needs a directly addressable agent." })),
  delegates: Type.Optional(Type.Boolean({ description: "Must assign work to other agents." })),
  needsMemory: Type.Optional(Type.Boolean({ description: "Needs private notes across sessions." })),
}, { additionalProperties: false }), {
  minItems: 1, maxItems: 32, description: "Analyze proposed roles before submitting a squad. Omit the coordinator.",
});

type Role = Static<typeof planRolesSchema>[number];

/** Validate before asking the host for a catalog or using an optional online lookup. */
export function parsePlanRoles(roles: unknown, modelRouting: unknown) {
  const mode = modelRoutingSchema.safeParse(modelRouting === undefined ? "current" : modelRouting);
  if (!mode.success) throw new Error("Choose current, prefer-local or local-only for modelRouting.");
  if (roles === undefined) return { roles: [], mode: mode.data };
  if (!Check(planRolesSchema, roles)) {
    throw new Error("Provide 1–32 roles with lower-kebab ids up to 48 characters, titles up to 120 characters and boolean flags.");
  }
  if (new Set(roles.map((role) => role.id)).size !== roles.length) throw new Error("Give each proposed role a distinct id.");
  return { roles, mode: mode.data };
}

function roleTier(role: Role) {
  const duties = [
    ...(role.ownsDeliverables ? ["own Workboard cards"] : []),
    ...(role.directChat ? ["receive direct messages"] : []),
    ...(role.delegates ? ["delegate work"] : []),
  ];
  if (duties.length) return { tier: "specialist" as const, reason: "A standing member can " + duties.join(" and ") + "." };
  if (role.needsMemory) {
    return {
      tier: "hybrid" as const, reason: "Keep private notes across runs under one standing owner.",
      ownerRequired: true, memory: "private" as const, requiredTools: [...PRIVATE_MEMORY_TOOLS],
    };
  }
  return { tier: "ephemeral" as const, reason: "The task can finish in a single delegated run." };
}

/** Advice for new roles. Never change host agent routing or infer modality support from model names. */
export function planRoleMatrix(roles: readonly Role[], catalog: readonly (HostModelFull & { isDefault?: boolean })[], mode: ModelRouting) {
  return roles.map((entry) => {
    const role = { id: entry.id, role: entry.role.trim() };
    const recommendation = recommendRoleModel(role, catalog, mode);
    const inputs = roleModelInputs(role);
    return {
      ...role, ...roleTier(entry), inputs,
      model: recommendation?.key ?? null,
      modelWhy: recommendation?.reason ?? `No verified ${inputs.join(" + ")} input match under ${mode} routing. Check the OpenClaw catalog.`,
    };
  });
}
