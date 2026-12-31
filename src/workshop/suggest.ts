// Workflow suggestions for one squad, drawn from what the squad already has: member skills, project
// test commands, finished cards and review decisions. Pure: suggest-inputs.ts gathers the inputs.
import { createHash } from "node:crypto";
import { toolPolicy } from "openclaw/plugin-sdk/agent-harness-runtime";

import { agentEntry } from "../host/host-sandbox.js";
import {
  listFirstClassMembers,
  listProjects,
  listWorkflows,
  type SquadManifest,
  type SquadWorkflow,
  type SquadWorkflowStep,
} from "../manifest/squad-manifest.js";
import { backingAgentId, hasEphemeralBacking } from "../profiles/ephemeral/ephemeral-backing.js";
import { evaluateDirectorToolCall, evaluateLaneToolCall } from "../profiles/ephemeral/lane-runtime-enforce.js";
import {
  bindRoleSlots,
  recommendWorkflowPatterns,
  type RoleSlot,
  type SkillsByMember,
  type SlotBinding,
} from "../workflow/workflow-patterns.js";
import type { SquadRegistry } from "../squad/squad-registry.js";
import { mergeStrings } from "../squad/member-tool-policy.js";
import { validateWorkflowProposal } from "../workflow/workflow-proposals.js";
import type { ProjectFacts } from "./project-facts.js";
import { asRecord, clipText, kebab } from "../values.js";

export type SuggestionKind = "sent-back-step" | "repeated-sequence" | "project-check" | "skill-slot";

export type WorkflowSuggestion = {
  /** The same for the same finding on every call, so a discarded suggestion stays discarded. */
  id: string;
  kind: SuggestionKind;
  title: string;
  why: string[];
  /** What the finding rests on: card ids, file paths or skill names. */
  evidence: string[];
  /** The live workflow this changes; absent when the workflow is new. */
  replaces?: string;
  workflow: SquadWorkflow;
};

export type SuggestCard = {
  id: string;
  title: string;
  member?: string;
  status: string;
  parents?: string[];
  completedAt?: number;
  /** The workflow step this card ran, when a workflow created it. */
  link?: { workflow: string; run: number; step: string };
};

export type SuggestInput = {
  manifest: SquadManifest;
  /** Skill names by member id. */
  skills?: SkillsByMember;
  projects?: readonly ProjectFacts[];
  cards?: readonly SuggestCard[];
  reviews?: readonly { cardId: string; decision: string }[];
  hostConfig?: unknown;
  registry?: Pick<SquadRegistry, "byMember">;
};

export const SUGGESTIONS_MAX = 12;
/** A card sequence becomes a suggestion once it has finished this many times. */
export const REPEAT_MIN = 3;
/** A step becomes a suggestion once it has been sent back this many times. */
export const SENT_BACK_MIN = 2;
const SKILL_SLOT_MAX = 3;
const ID_MAX = 48;
const TITLE_MAX = 120;
const STEPS_MAX = 32;

type Slots = ReadonlyMap<RoleSlot, SlotBinding>;

const trimDashes = (text: string): string => text.replace(/^-+|-+$/g, "");

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const shortHash = (text: string, length: number): string => createHash("sha256").update(text).digest("hex").slice(0, length);

function slug(text: string, max: number): string {
  return trimDashes(kebab(text).slice(0, max)) || "step";
}

/** `base`, or `base-2`, `base-3` and so on when taken; the result is added to `taken`. */
function uniqueId(base: string, taken: Set<string>): string {
  let id = trimDashes(base.slice(0, ID_MAX));
  for (let n = 2; taken.has(id); n += 1) {
    const suffix = `-${n}`;
    id = `${trimDashes(base.slice(0, ID_MAX - suffix.length))}${suffix}`;
  }
  taken.add(id);
  return id;
}

/** Titles that differ only in numbers or spacing are the same task. */
function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/[0-9]+/g, "#").replace(/\s+/g, " ").trim();
}

/** The title a card takes as a workflow step. */
const stepTitle = (card: SuggestCard): string => clipText(card.title.trim(), TITLE_MAX);

/** Cards with the same member and the same step title, numbers and spacing aside, are the same task. */
const cardKey = (card: SuggestCard): string => `${card.member ?? ""}|${normalizeTitle(stepTitle(card))}`;

// ---------------------------------------------------------------------------------------------
// Suggest a review only when a different worker can perform it.

function sentBackSuggestions(
  manifest: SquadManifest,
  cards: readonly SuggestCard[],
  reviews: readonly { cardId: string; decision: string }[],
  slots: Slots,
): WorkflowSuggestion[] {
  const sentBack = new Map<string, number>();
  for (const review of reviews) {
    if (review.decision === "sent-back") sentBack.set(review.cardId, (sentBack.get(review.cardId) ?? 0) + 1);
  }
  type Tally = { workflow: string; step: string; count: number; cards: string[]; runs: Set<number> };
  const tallies = new Map<string, Tally>();
  for (const card of cards) {
    const count = sentBack.get(card.id);
    if (!card.link || !count) continue;
    const key = `${card.link.workflow}\n${card.link.step}`;
    const tally = tallies.get(key) ?? { workflow: card.link.workflow, step: card.link.step, count: 0, cards: [], runs: new Set<number>() };
    tally.count += count;
    tally.cards.push(card.id);
    tally.runs.add(card.link.run);
    tallies.set(key, tally);
  }
  const reviewer = slots.get("reviewer");
  const workflows = new Map(listWorkflows(manifest).map(workflow => [workflow.id, workflow]));
  const ordered = [...tallies.values()].sort(
    (a, b) => b.count - a.count || a.workflow.localeCompare(b.workflow) || a.step.localeCompare(b.step),
  );
  const suggestions: WorkflowSuggestion[] = [];
  for (const tally of ordered) {
    if (tally.count < SENT_BACK_MIN) continue;
    const workflow = workflows.get(tally.workflow);
    const step = workflow?.steps.find((entry) => entry.id === tally.step);
    if (!workflow || !step || workflow.steps.length >= STEPS_MAX) continue;
    if (!reviewer) {
      if (step.check || workflow.steps.some(entry => entry.needs?.includes(step.id))) continue;
      const check = clipText(`Verify "${step.title}" against the corrections on ${tally.cards.join(", ")}. Cite the result for each correction.`, 1000);
      suggestions.push({
        id: `sent-back-step:${workflow.id}:${step.id}`,
        kind: "sent-back-step",
        title: `${workflow.name ?? workflow.id}: check ${step.id} against prior corrections`,
        why: [`Step ${step.id} was sent back ${tally.count} times. ${step.runner} can verify the corrections before completing it.`],
        evidence: [...tally.cards].sort(),
        replaces: workflow.id,
        workflow: { ...workflow, steps: workflow.steps.map(entry => entry === step ? { ...step, check } : entry) },
      });
      continue;
    }
    const reviewBy = reviewer.member;
    const runsAsReviewer = (entry: SquadWorkflowStep) => entry.runner === reviewBy &&
      (entry.ephemeralMode === "context" ? undefined : entry.ephemeral) === reviewer.ephemeral;
    if (runsAsReviewer(step) || workflow.steps.some(entry => entry.needs?.includes(step.id) && runsAsReviewer(entry))) continue;
    const gateId = trimDashes(`review-${step.id}`.slice(0, ID_MAX));
    if (workflow.steps.some(entry => entry.id === gateId)) continue;
    const gate: SquadWorkflowStep = {
      id: gateId,
      title: clipText(`Review: ${step.title}`, TITLE_MAX),
      runner: reviewBy,
      ...(reviewer.ephemeral ? { ephemeral: reviewer.ephemeral } : {}),
      needs: [step.id],
      ...(step.outputs?.length ? { inputs: [...step.outputs] } : {}),
      check: clipText(step.check ?? `Check "${step.title}" against the request. Cite the evidence and identify any missing work.`, 1000),
    };
    const steps = workflow.steps.flatMap((entry): SquadWorkflowStep[] => {
      if (entry.id === step.id) return [entry, gate];
      if (!entry.needs?.includes(step.id)) return [entry];
      return [{ ...entry, needs: [...entry.needs, gateId] }];
    });
    const runs = tally.runs.size;
    suggestions.push({
      id: `sent-back-step:${workflow.id}:${step.id}`,
      kind: "sent-back-step",
      title: `${workflow.name ?? workflow.id}: add a review after ${step.id}`,
      why: [
        `Step ${step.id} was sent back ${tally.count} times across ${runs} ${runs === 1 ? "run" : "runs"}.`,
        `${reviewBy} reviews the result before the next step starts.`,
      ],
      evidence: [...tally.cards].sort(),
      replaces: workflow.id,
      workflow: { ...workflow, steps },
    });
  }
  return suggestions;
}

// ---------------------------------------------------------------------------------------------
// The same linked cards, finished several times outside any workflow, become a workflow.

type Chain = { cards: SuggestCard[]; parents: number[][]; signature: string; finishedAt: number };

/** The cards parents first, in an order set by members, titles and links and never by card ids; undefined on a parent cycle. */
function canonicalOrder(group: readonly SuggestCard[], parentsOf: (card: SuggestCard) => string[]): SuggestCard[] | undefined {
  const waves: SuggestCard[] = [];
  const reached = new Set<string>();
  while (waves.length < group.length) {
    const ready = group.filter((card) => !reached.has(card.id) && parentsOf(card).every((id) => reached.has(id)));
    if (!ready.length) return undefined;
    for (const card of ready) reached.add(card.id);
    waves.push(...ready);
  }
  const childrenOf = new Map<string, string[]>();
  for (const card of group) {
    for (const parent of parentsOf(card)) childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), card.id]);
  }
  const above = new Map<string, string>();
  for (const card of waves) {
    above.set(card.id, shortHash(`${cardKey(card)}(${parentsOf(card).map((id) => above.get(id)!).sort().join(",")})`, 16));
  }
  const below = new Map<string, string>();
  for (const card of [...waves].reverse()) {
    below.set(card.id, shortHash(`${cardKey(card)}(${(childrenOf.get(card.id) ?? []).map((id) => below.get(id)!).sort().join(",")})`, 16));
  }
  const position = new Map<string, number>();
  const ordered: SuggestCard[] = [];
  while (ordered.length < group.length) {
    const ready = group
      .filter((card) => !position.has(card.id) && parentsOf(card).every((id) => position.has(id)))
      .map((card) => ({
        card,
        rank: [
          cardKey(card),
          above.get(card.id)!,
          below.get(card.id)!,
          parentsOf(card).map((id) => String(position.get(id)!).padStart(2, "0")).sort().join(","),
        ].join("\n"),
      }))
      .sort((a, b) => compareText(a.rank, b.rank) || compareText(a.card.id, b.card.id));
    for (const { card } of ready) {
      position.set(card.id, ordered.length);
      ordered.push(card);
    }
  }
  return ordered;
}

function finishedChains(cards: readonly SuggestCard[]): Chain[] {
  const done = cards.filter((card) => card.status === "done" && !card.link && card.member !== undefined && card.title.trim() !== "");
  const byId = new Map(done.map((card) => [card.id, card]));
  const parentsOf = (card: SuggestCard): string[] => [...new Set(card.parents ?? [])].filter((id) => id !== card.id && byId.has(id));
  const root = new Map(done.map((card) => [card.id, card.id]));
  const find = (id: string): string => {
    let at = id;
    while (root.get(at) !== at) at = root.get(at)!;
    return at;
  };
  for (const card of done) {
    for (const parent of parentsOf(card)) root.set(find(card.id), find(parent));
  }
  const groups = new Map<string, SuggestCard[]>();
  for (const card of done) {
    const key = find(card.id);
    const group = groups.get(key);
    if (group) group.push(card);
    else groups.set(key, [card]);
  }
  const chains: Chain[] = [];
  for (const group of groups.values()) {
    if (group.length < 2 || group.length > STEPS_MAX) continue;
    if (group.some((card) => card.parents?.some((id) => id === card.id || !byId.has(id)))) continue;
    const ordered = canonicalOrder(group, parentsOf);
    if (!ordered) continue;
    const index = new Map(ordered.map((card, position) => [card.id, position]));
    const parents = ordered.map((card) => parentsOf(card).map((id) => index.get(id)!).sort((a, b) => a - b));
    chains.push({
      cards: ordered,
      parents,
      signature: ordered.map((card, position) => `${cardKey(card)}|${parents[position]!.join(",")}`).join("\n"),
      finishedAt: Math.max(...ordered.map((card) => card.completedAt ?? 0)),
    });
  }
  return chains;
}

const stepShape = (steps: readonly SquadWorkflowStep[]): string =>
  steps.map((step) => `${step.runner}|${normalizeTitle(step.title)}`).sort().join("\n");

function repeatedSequenceSuggestions(manifest: SquadManifest, cards: readonly SuggestCard[], taken: Set<string>): WorkflowSuggestion[] {
  const bySignature = new Map<string, Chain[]>();
  for (const chain of finishedChains(cards)) {
    const matches = bySignature.get(chain.signature);
    if (matches) matches.push(chain);
    else bySignature.set(chain.signature, [chain]);
  }
  const knownShapes = new Set(listWorkflows(manifest).map((workflow) => stepShape(workflow.steps)));
  const found: Array<{ runs: number; suggestion: WorkflowSuggestion }> = [];
  const repeated = [...bySignature.entries()]
    .filter(([, chains]) => chains.length >= REPEAT_MIN)
    .sort(([a], [b]) => compareText(a, b));
  for (const [signature, chains] of repeated) {
    const oldestFirst = [...chains].sort((a, b) => a.finishedAt - b.finishedAt || compareText(a.cards[0]!.id, b.cards[0]!.id));
    const newest = oldestFirst.at(-1)!;
    const stepIds = new Set<string>();
    const ids = newest.cards.map((card) => uniqueId(slug(normalizeTitle(stepTitle(card)), 40), stepIds));
    const steps: SquadWorkflowStep[] = newest.cards.map((card, position) => ({
      id: ids[position]!,
      title: stepTitle(card),
      runner: card.member!,
      ...(newest.parents[position]!.length ? { needs: newest.parents[position]!.map((parent) => ids[parent]!) } : {}),
    }));
    if (knownShapes.has(stepShape(steps))) continue;
    const size = steps.length;
    const workflow: SquadWorkflow = {
      id: uniqueId(`repeat-${slug(normalizeTitle(steps[0]!.title), 36)}`, taken),
      name: clipText(`${steps[0]!.title}, then ${size - 1} more`, TITLE_MAX),
      goal: `Saved from ${chains.length} finished runs of the same ${size} cards.`,
      steps,
    };
    found.push({
      runs: chains.length,
      suggestion: {
        id: `repeated-sequence:${shortHash(signature, 12)}`,
        kind: "repeated-sequence",
        title: `Save "${clipText(steps[0]!.title, 60)}" and the ${size - 1} ${size === 2 ? "card" : "cards"} after it as a workflow`,
        why: [
          `The same ${size} linked cards finished ${chains.length} times outside any workflow.`,
          `Members in order: ${steps.map((step) => step.runner).join(", ")}.`,
        ],
        evidence: oldestFirst.map((chain) => chain.cards[0]!.id),
        workflow,
      },
    });
  }
  return found.sort((a, b) => b.runs - a.runs).map((entry) => entry.suggestion);
}

// ---------------------------------------------------------------------------------------------
// A project whose folder declares a test command gets a step that runs it.

function hostAllowsExec(hostConfig: unknown, agentId: string): boolean {
  return [asRecord(hostConfig)?.tools, agentEntry(hostConfig, agentId)?.tools].every(raw => {
    const policy = asRecord(raw);
    const allow = mergeStrings(policy?.allow, []);
    const deny = mergeStrings(policy?.deny, []);
    return toolPolicy.createToolPolicyMatcher({
      allow: allow.length ? mergeStrings(allow, mergeStrings(policy?.alsoAllow, [])) : undefined,
      deny,
    })("exec");
  });
}

function projectCheckSuggestions(manifest: SquadManifest, projects: readonly ProjectFacts[], slots: Slots, taken: Set<string>, hostConfig: unknown): WorkflowSuggestion[] {
  const builder = slots.get("builder");
  if (!builder || !projects.length) return [];
  const members = listFirstClassMembers(manifest);
  const { coordinator } = manifest;
  const candidates: SlotBinding[] = [];
  const reviewer = slots.get("reviewer");
  if (reviewer) candidates.push(reviewer);
  // For a standing implementation owner, the coordinator can run the project's own acceptance command.
  if (!builder.ephemeral && coordinator.role === "coordinator") candidates.push({ member: coordinator.id });
  candidates.push(builder);
  const suggestions: WorkflowSuggestion[] = [];
  for (const facts of projects) {
    const project = listProjects(manifest).find((entry) => entry.id === facts.id);
    const command = facts.testCommand;
    if (!project || !command) continue;
    const checker = candidates.find(entry => {
      const params = { command, workdir: project.path };
      const lane = manifest.ephemerals.find(profile => profile.id === entry.ephemeral);
      const agentId = lane && hasEphemeralBacking(lane) ? backingAgentId(manifest.id, lane.id) : entry.member;
      if (!hostAllowsExec(hostConfig, agentId)) return false;
      if (entry.ephemeral) {
        return !!lane && evaluateLaneToolCall(lane, "exec", params).allowed;
      }
      const member = members.find(candidate => candidate.id === entry.member);
      return !!member && evaluateDirectorToolCall(manifest, member, "exec", params).allowed;
    });
    if (!checker) continue;
    const runCheck = { runner: checker.member, ...(checker.ephemeral ? { ephemeral: checker.ephemeral } : {}) };
    const label = project.name ?? project.id;
    const check = clipText(`${command} exits 0 in ${project.path}`, 1000);
    const title = clipText(`Run ${command}`, TITLE_MAX);
    const why = [
      `${project.path} declares a test command: ${command}.`,
      ...(facts.ciFiles.length ? [`CI is defined in ${facts.ciFiles.join(", ")}.`] : []),
    ];
    const evidence = [...(facts.testSource ? [facts.testSource] : []), ...facts.ciFiles];
    const scoped = listWorkflows(manifest).filter((workflow) => workflow.project === project.id);
    if (!scoped.length) {
      const sameOwner = checker.member === builder.member && checker.ephemeral === builder.ephemeral;
      const change: SquadWorkflowStep = {
        id: "change",
        title: clipText(`Make the change in ${label}`, TITLE_MAX),
        runner: builder.member,
        ...(builder.ephemeral ? { ephemeral: builder.ephemeral } : {}),
        ...(facts.docsDir ? { notes: `Read ${facts.docsDir}/ in the project before changing code.` } : {}),
      };
      const workflow: SquadWorkflow = {
        id: uniqueId(`${project.id.slice(0, 40)}-checked`, taken),
        name: clipText(`Change ${label} with a test check`, TITLE_MAX),
        goal: `Make one change in ${label} and prove it with the project's own tests.`,
        project: project.id,
        steps: sameOwner ? [{ ...change, check }] : [change, { id: "check", title, ...runCheck, needs: ["change"], check }],
      };
      suggestions.push({
        id: `project-check:${workflow.id}`,
        kind: "project-check",
        title: `${label}: a workflow that ends with ${command}`,
        why: [...why, `No workflow is scoped to project ${project.id} yet.`],
        evidence,
        workflow,
      });
      continue;
    }
    for (const workflow of scoped) {
      if (workflow.steps.length >= STEPS_MAX || workflow.steps.some((step) => step.check?.includes(command))) continue;
      const needed = new Set(workflow.steps.flatMap((step) => step.needs ?? []));
      const stepIds = new Set(workflow.steps.map((step) => step.id));
      const step: SquadWorkflowStep = {
        id: uniqueId("test-check", stepIds),
        title,
        ...runCheck,
        needs: workflow.steps.filter((entry) => !needed.has(entry.id)).map((entry) => entry.id),
        check,
      };
      suggestions.push({
        id: `project-check:${workflow.id}`,
        kind: "project-check",
        title: `${workflow.name ?? workflow.id}: end with ${command}`,
        why: [...why, `Workflow ${workflow.id} runs in this project and no step checks the tests.`],
        evidence,
        replaces: workflow.id,
        workflow: { ...workflow, steps: [...workflow.steps, step] },
      });
    }
  }
  return suggestions;
}

// ---------------------------------------------------------------------------------------------
// A member's skill fills a role slot no role text names.

function skillSlotSuggestions(manifest: SquadManifest, skills: SkillsByMember): WorkflowSuggestion[] {
  if (!Object.values(skills).some(names => names.length) && !manifest.ephemerals.some(lane => lane.skills?.length) &&
      !listFirstClassMembers(manifest).some(member => member.skills?.length)) return [];
  const workflowIds = new Set(listWorkflows(manifest).map((workflow) => workflow.id));
  const withoutSkills = new Set(recommendWorkflowPatterns(manifest).map((entry) => entry.patternId));
  return recommendWorkflowPatterns(manifest, skills)
    .filter((entry) => entry.skillSlots?.length && !workflowIds.has(entry.workflow.id))
    .sort((a, b) => Number(withoutSkills.has(a.patternId)) - Number(withoutSkills.has(b.patternId)))
    .slice(0, SKILL_SLOT_MAX)
    .map((entry) => {
      const bound = entry.skillSlots ?? [];
      return {
        id: `skill-slot:${entry.workflow.id}`,
        kind: "skill-slot" as const,
        title: `${entry.name}: ${bound.map((slot) => `${slot.member} as ${slot.slot}`).join(", ")}`,
        why: [
          ...bound.map((slot) => `${slot.member} has the skill ${slot.skill}, which fits the ${slot.slot} steps; no role text names a ${slot.slot}.`),
          entry.why,
        ],
        evidence: bound.map((slot) => `skill ${slot.skill} (${slot.member})`),
        workflow: entry.workflow,
      };
    });
}

/**
 * The suggestions for one squad, most pressing first: steps sent back, repeated card sequences,
 * project test checks, then skills that fill a role slot. Every workflow passes
 * validateWorkflowProposal against the manifest; one that does not is left out.
 */
export function suggestWorkflows(input: SuggestInput): WorkflowSuggestion[] {
  const { manifest } = input;
  const skills = input.skills ?? {};
  const cards = input.cards ?? [];
  const slots = bindRoleSlots(manifest, skills);
  const bySkill = skillSlotSuggestions(manifest, skills);
  const taken = new Set([...listWorkflows(manifest), ...bySkill.map((suggestion) => suggestion.workflow)].map((workflow) => workflow.id));
  const all = [
    ...sentBackSuggestions(manifest, cards, input.reviews ?? [], slots),
    ...repeatedSequenceSuggestions(manifest, cards, taken),
    ...projectCheckSuggestions(manifest, input.projects ?? [], slots, taken, input.hostConfig),
    ...bySkill,
  ];
  const seen = new Set<string>();
  const suggestions: WorkflowSuggestion[] = [];
  for (const suggestion of all) {
    if (seen.has(suggestion.id)) continue;
    seen.add(suggestion.id);
    if (!validateWorkflowProposal(manifest, suggestion.workflow, input.hostConfig, input.registry).ok) continue;
    suggestions.push(suggestion);
    if (suggestions.length === SUGGESTIONS_MAX) break;
  }
  return suggestions;
}
