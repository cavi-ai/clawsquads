import { ACP_ID_RE as ACP_ID_PATTERN, RUNTIME_CONTROL_CHAR_RE as CONTROL_CHAR_PATTERN } from "../manifest/runtime-schema.js";
import type { SquadEphemeral, SquadSpecialist } from "../manifest/squad-manifest.js";

export function requiresBackingIsolation(profile: SquadEphemeral): boolean {
  return profile.isolation !== "runtime" &&
    (profile.isolation === "backing" || profile.memory === "private" || profile.openshellPolicy !== undefined);
}

export function hasProfileToolPolicy(profile: Pick<SquadEphemeral, "tools">): boolean {
  return Boolean(profile.tools?.allow?.length || profile.tools?.deny?.length || profile.tools?.rules?.length);
}

const ACP_ID_RE = ACP_ID_PATTERN;
const RUNTIME_CONTROL_CHAR_RE = CONTROL_CHAR_PATTERN;

/** Applies the visible runtime fields while retaining an ACP working directory set in the manifest. */
export function applyMemberRuntime(target: SquadSpecialist, fields: Record<string, string>): string | undefined {
  if (fields.runtimeType === undefined) return;
  if (fields.runtimeType === "native") {
    if (target.runtime?.type === "acp") delete target.runtime;
    return;
  }
  if (fields.runtimeType !== "acp") return "Choose either Native or ACP for the member runtime.";
  const agent = (fields.acpAgent ?? "").trim();
  const backend = (fields.acpBackend ?? "").trim();
  const model = (fields.acpModel ?? "").trim();
  if (!agent) return "Enter an ACP agent id.";
  if (!ACP_ID_RE.test(agent)) return "Use letters, digits, dots, dashes or underscores for the ACP agent id.";
  if (backend && !ACP_ID_RE.test(backend)) return "Use letters, digits, dots, dashes or underscores for the ACP backend.";
  if (model.length > 160 || RUNTIME_CONTROL_CHAR_RE.test(model)) {
    return "Enter an ACP model name of up to 160 characters without control characters.";
  }
  const cwd = target.runtime?.acp?.cwd;
  const swarm = fields.acpSwarm === "1";
  target.runtime = {
    type: "acp",
    acp: { agent, ...(backend ? { backend } : {}), ...(model ? { model } : {}), ...(cwd ? { cwd } : {}), ...(swarm ? { swarm } : {}) },
  };
}

export const MEMBER_RUNTIME_RULES = {
  constants: { ACP_ID_RE, RUNTIME_CONTROL_CHAR_RE },
  functions: [applyMemberRuntime, requiresBackingIsolation, hasProfileToolPolicy],
};
