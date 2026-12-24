// Squad suggestions for the Workshop: host agents filling open roles, idle members, unbounded
// director toolsets, homogeneous ephemeral models, and pending audit findings.
import type { LedgerWorkflowGrade } from "../ledger/ports/workflow-grades.js";
import { listFirstClassMembers, listWorkflows, type SquadManifest } from "../manifest/squad-manifest.js";
import { openRoleSlots, skillForSlot, type SkillsByMember, type SpecialistSlot } from "../workflow/workflow-patterns.js";

export const SQUAD_ITEM_PREFIX = "squad:";
export const IDLE_DAYS = 14;
const DAY_MS = 86_400_000;
const STEPS_SHOWN = 6;
const DIRECTOR_ROLE_RE = /\b(director|lead|orchestrator|manager|producer|coordinator|head|chief)\b/i;

export type HostAgentSkills = { id: string; name?: string; skills: readonly string[] };

export type SquadSuggestionKind =
  | "host-agent-fit"
  | "idle-member"
  | "broad-lead-tools"
  | "model-assignment"
  | "audit-model-change"
  | "audit-skill-patch";

export type SquadAuditSuggestionRef = {
  gradeId: string;
  suggestionId: string;
  workflow: string;
  runNumber: number;
  target: string;
  skillName?: string;
  recommendedModel?: string;
};

export type SquadSuggestion = {
  /** The same for the same finding on every call, so a discarded suggestion stays discarded. */
  id: string;
  kind: SquadSuggestionKind;
  title: string;
  why: string[];
  /** What the finding rests on: skill names, run times, profile settings, or audit runs. */
  evidence: string[];
  /** host-agent-fit: the host agent to add and the role it would fill. */
  agent?: { id: string; slot: SpecialistSlot; skill: string };
  /** idle-member / broad-lead-tools / member-targeted audit items: the member id. */
  member?: { id: string; lastRunAt?: number };
  /** broad-lead-tools / model-assignment: affected member or ephemeral ids. */
  targets?: string[];
  /** model-assignment / audit-model-change: recommended model id when known. */
  recommendedModel?: string;
  /** audit-skill-patch: skill name linked into host Skill Workshop undo/history. */
  skillName?: string;
  /** audit-model-change / audit-skill-patch: source ledger grade and suggestion metadata. */
  audit?: SquadAuditSuggestionRef;
};

export type SquadSuggestInput = {
  manifest: SquadManifest;
  /** Skill names by member id. */
  skills?: SkillsByMember;
  /** Agents on the host that are not in the squad, each with its skills. */
  hostAgents?: readonly HostAgentSkills[];
  /** When each member's last recorded run ended, in ms; absent for a member with none. */
  lastRunAt?: Readonly<Record<string, number>>;
  /** When each member was first recorded, in ms. */
  knownSince?: Readonly<Record<string, number>>;
  /** Recent workflow grades whose pending model_change and skill_patch items surface here. */
  grades?: readonly LedgerWorkflowGrade[];
  /** Available catalog model keys; used to confirm alternative models exist. */
  availableModels?: readonly string[];
  now: number;
};

export const isSquadSuggestionId = (id: string): boolean => id.startsWith(SQUAD_ITEM_PREFIX);

const names = (list: readonly { name: string }[]): string => list.map((entry) => entry.name).join("; ");
const day = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** One host agent per role slot no member fills: the first by id with a skill named for the slot. */
function hostAgentFits(input: SquadSuggestInput): SquadSuggestion[] {
  const inSquad = new Set(listFirstClassMembers(input.manifest).map((member) => member.id));
  const agents = [...(input.hostAgents ?? [])].filter((agent) => !inSquad.has(agent.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const offered = new Set<string>();
  return openRoleSlots(input.manifest, input.skills ?? {}).flatMap((open): SquadSuggestion[] => {
    const fit = agents.flatMap((agent) => {
      const skill = offered.has(agent.id) ? undefined : skillForSlot(open.slot, agent.skills);
      return skill ? [{ agent, skill }] : [];
    })[0];
    if (!fit) return [];
    offered.add(fit.agent.id);
    const label = fit.agent.name && fit.agent.name !== fit.agent.id ? `${fit.agent.name} (${fit.agent.id})` : fit.agent.id;
    const needs = open.workflows.filter((workflow) => workflow.required);
    const shares = open.workflows.filter((workflow) => !workflow.required);
    return [
      {
        id: `${SQUAD_ITEM_PREFIX}host-agent-fit:${open.slot}:${fit.agent.id}`,
        kind: "host-agent-fit",
        title: `Add ${label} as the squad's ${open.slot}`,
        why: [
          `No member of the squad fills the ${open.slot} role.`,
          `${label} is an agent on this host with the skill ${fit.skill}, which fits ${open.slot} steps.`,
          ...(needs.length ? [`Workflows that need a ${open.slot}: ${names(needs)}.`] : []),
          ...(shares.length ? [`Workflows where the coordinator takes the ${open.slot} steps until then: ${names(shares)}.`] : []),
        ],
        evidence: [`skill ${fit.skill} (${fit.agent.id})`],
        agent: { id: fit.agent.id, slot: open.slot, skill: fit.skill },
      },
    ];
  });
}

/**
 * A specialist whose last recorded run is more than IDLE_DAYS old, or that has none since it was
 * first recorded more than IDLE_DAYS ago, while another member has run inside that time.
 */
function idleMembers(input: SquadSuggestInput): SquadSuggestion[] {
  const { manifest, now } = input;
  const last = input.lastRunAt ?? {};
  const since = now - IDLE_DAYS * DAY_MS;
  const members = listFirstClassMembers(manifest);
  return members.slice(1).flatMap((member): SquadSuggestion[] => {
    const lastRunAt = last[member.id];
    const known = input.knownSince?.[member.id];
    if (lastRunAt === undefined ? known === undefined || known >= since : lastRunAt >= since) return [];
    if (!members.some((other) => other.id !== member.id && (last[other.id] ?? 0) >= since)) return [];
    const steps = listWorkflows(manifest).flatMap((workflow) =>
      workflow.steps.filter((step) => step.runner === member.id).map((step) => `${workflow.id}/${step.id}`),
    );
    const days = lastRunAt === undefined ? undefined : Math.floor((now - lastRunAt) / DAY_MS);
    return [
      {
        id: `${SQUAD_ITEM_PREFIX}idle-member:${member.id}`,
        kind: "idle-member",
        title: days === undefined ? `${member.id} has no recorded run` : `${member.id} has not run in ${days} days`,
        why: [
          lastRunAt === undefined
            ? `No run of ${member.id} is recorded since it was first seen on ${day(known!)}; other members have run in the last ${IDLE_DAYS} days.`
            : `Its last recorded run ended on ${day(lastRunAt)}; other members have run in the last ${IDLE_DAYS} days.`,
          steps.length
            ? `It is the runner of ${steps.length} workflow ${steps.length === 1 ? "step" : "steps"}: ${steps.slice(0, STEPS_SHOWN).join(", ")}${steps.length > STEPS_SHOWN ? ", and more" : ""}.`
            : `No workflow step names ${member.id} as its runner.`,
          "Give it a workflow step, or remove it from the squad.",
        ],
        evidence: [lastRunAt === undefined ? `first seen ${new Date(known!).toISOString()}, no run since` : `last run ${new Date(lastRunAt).toISOString()}`],
        member: { id: member.id, ...(lastRunAt !== undefined ? { lastRunAt } : {}) },
      },
    ];
  });
}

/**
 * Self-contained check: coordinator or director/lead specialist omitting `tools.allow` while the
 * squad declares ephemerals carries unnecessary tool-schema overhead.
 */
function broadLeadTools(input: SquadSuggestInput): SquadSuggestion[] {
  const { manifest } = input;
  if (!manifest.ephemerals.length) return [];
  const members = listFirstClassMembers(manifest);
  return members.flatMap((member, index): SquadSuggestion[] => {
    const isCoordinator = index === 0;
    const isDirectorRole = DIRECTOR_ROLE_RE.test(member.role ?? "");
    const delegates = "delegates" in member && Array.isArray(member.delegates) && member.delegates.length > 0;
    if (!isCoordinator && !isDirectorRole && !delegates) return [];
    if (member.tools?.allow?.length) return [];
    const roleLabel = isCoordinator ? "coordinator" : member.role ?? "director";
    return [
      {
        id: `${SQUAD_ITEM_PREFIX}broad-lead-tools:${member.id}`,
        kind: "broad-lead-tools",
        title: `Narrow ${member.id}'s tool allowlist`,
        why: [
          `${member.id} (${roleLabel}) omits tools.allow while this squad declares ${manifest.ephemerals.length} ephemeral ${manifest.ephemerals.length === 1 ? "profile" : "profiles"}.`,
          "Without an explicit allowlist, the lead carries the full host tool surface on every turn instead of delegating scoped tool work to ephemerals.",
          "Set a lean tools.allow list (read, write, edit, memory_search, memory_get, sessions_spawn, sessions_list, sessions_history).",
        ],
        evidence: [`${member.id} omits tools.allow`, `${manifest.ephemerals.length} ephemeral profile(s)`],
        member: { id: member.id },
        targets: [member.id],
      },
    ];
  });
}

/**
 * Flags homogeneous ephemeral models when >= 2 ephemerals omit an explicit `model` or share one
 * explicit model while alternatives exist in the available model catalog.
 */
function homogeneousModels(input: SquadSuggestInput): SquadSuggestion[] {
  const { manifest } = input;
  if (manifest.ephemerals.length < 2) return [];
  const unset = manifest.ephemerals.filter((entry) => !entry.model?.trim());
  const explicit = manifest.ephemerals.filter((entry) => entry.model?.trim());
  if (unset.length >= 2) {
    const ids = unset.map((entry) => entry.id);
    return [
      {
        id: `${SQUAD_ITEM_PREFIX}model-assignment:${manifest.id}`,
        kind: "model-assignment",
        title: `Assign explicit models to ${ids.length} ephemerals`,
        why: [
          `${ids.length} ephemeral profiles omit an explicit model and fall back to the same default model: ${ids.join(", ")}.`,
          "Match each ephemeral's model tier to its task (fast/low-cost for utility work, stronger reasoning for analysis/code, multimodal for media).",
        ],
        evidence: ids.map((id) => `${id}: model unset`),
        targets: ids,
      },
    ];
  }
  const explicitModels = new Set(explicit.map((entry) => entry.model!.trim()));
  if (unset.length === 0 && explicit.length >= 2 && explicitModels.size === 1) {
    const sharedModel = [...explicitModels][0]!;
    const alternatives = (input.availableModels ?? []).filter((model) => model.trim() && model.trim() !== sharedModel);
    if (!alternatives.length) return [];
    const ids = explicit.map((entry) => entry.id);
    return [
      {
        id: `${SQUAD_ITEM_PREFIX}model-assignment:${manifest.id}`,
        kind: "model-assignment",
        title: `Review shared model across ${ids.length} ephemerals`,
        why: [
          `All ${ids.length} ephemeral profiles are pinned to ${sharedModel} while ${alternatives.length} alternative ${alternatives.length === 1 ? "model is" : "models are"} available.`,
          "Assign lighter models to utility/packaging profiles and keep stronger models for complex steps.",
        ],
        evidence: [`shared model ${sharedModel}`, `${alternatives.length} alternative(s) available`],
        targets: ids,
      },
    ];
  }
  return [];
}

/** Routes pending `model_change` and `skill_patch` items from recent grades into Workshop. */
function auditSuggestions(input: SquadSuggestInput): SquadSuggestion[] {
  const memberIds = new Set(listFirstClassMembers(input.manifest).map((member) => member.id));
  const sorted = [...(input.grades ?? [])].sort((a, b) => b.scoredAt - a.scoredAt || b.runNumber - a.runNumber);
  const seen = new Set<string>();
  const out: SquadSuggestion[] = [];
  for (const grade of sorted) {
    if (grade.squad !== input.manifest.id) continue;
    for (const suggestion of grade.suggestions) {
      if (suggestion.kind !== "model_change" && suggestion.kind !== "skill_patch") continue;
      const key = JSON.stringify([grade.workflow, suggestion.kind, suggestion.target, suggestion.skillName, suggestion.recommendedModel]);
      if (seen.has(key)) continue;
      seen.add(key);
      if (suggestion.status !== "pending") continue;
      const isModel = suggestion.kind === "model_change";
      const kind: SquadSuggestionKind = isModel ? "audit-model-change" : "audit-skill-patch";
      out.push({
        id: `${SQUAD_ITEM_PREFIX}${kind}:${grade.id}:${suggestion.id}`,
        kind,
        title: suggestion.summary,
        why: [
          suggestion.rationale,
          `From workflow audit of ${grade.workflow} run #${grade.runNumber} (score ${grade.overallScore}).`,
          ...(isModel && suggestion.recommendedModel
            ? [`Recommended model: ${suggestion.recommendedModel}.`]
            : []),
          ...(!isModel && suggestion.skillName
            ? [`Linked skill: ${suggestion.skillName} (review and undo/history via host Skill Workshop).`]
            : []),
        ],
        evidence: [
          `workflow ${grade.workflow} run #${grade.runNumber}`,
          ...(suggestion.recommendedModel ? [`model ${suggestion.recommendedModel}`] : []),
          ...(suggestion.skillName ? [`skill ${suggestion.skillName}`] : []),
        ],
        ...(memberIds.has(suggestion.target) ? { member: { id: suggestion.target } } : {}),
        ...(suggestion.recommendedModel ? { recommendedModel: suggestion.recommendedModel } : {}),
        ...(suggestion.skillName ? { skillName: suggestion.skillName } : {}),
        audit: {
          gradeId: grade.id,
          suggestionId: suggestion.id,
          workflow: grade.workflow,
          runNumber: grade.runNumber,
          target: suggestion.target,
          ...(suggestion.skillName ? { skillName: suggestion.skillName } : {}),
          ...(suggestion.recommendedModel ? { recommendedModel: suggestion.recommendedModel } : {}),
        },
      });
    }
  }
  return out;
}

/**
 * The squad suggestions for one squad: host agents that fit an open role, idle members,
 * unbounded director toolsets, homogeneous ephemeral models, and pending audit suggestions.
 */
export function suggestSquadChanges(input: SquadSuggestInput): SquadSuggestion[] {
  return [
    ...hostAgentFits(input),
    ...idleMembers(input),
    ...broadLeadTools(input),
    ...homogeneousModels(input),
    ...auditSuggestions(input),
  ];
}
