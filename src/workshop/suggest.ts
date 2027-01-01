// Mechanical Workshop signals for one squad, drawn from observed run evidence: send-backs,
// repeated ad-hoc card sequences, project test commands, and temporary workflow paths. Pure:
// suggest-inputs.ts gathers the inputs. Signals provide evidence and a draft instruction for the
// coordinator LLM rather than fabricating boilerplate workflows directly.
import { createHash } from "node:crypto";

import {
  listFirstClassMembers,
  listProjects,
  listSharedMembers,
  listWorkflows,
  type SquadManifest,
  type SquadWorkflow,
  type SquadWorkflowStep,
} from "../manifest/squad-manifest.js";
import { authorizedSharedHome, type SquadRegistry } from "../squad/squad-registry.js";
import { workflowDirTemporaryIssue, workflowTemporaryPathIssues } from "../workflow/durable-paths.js";
import type { SkillsByMember } from "../workflow/workflow-patterns.js";
import type { ProjectFacts } from "./project-facts.js";
import { clipText } from "../values.js";

export type SuggestionKind = "sent-back-step" | "repeated-sequence" | "project-check" | "workflow-tmp-path";

export type WorkflowSuggestion = {
  /** The same for the same finding on every call, so a discarded suggestion stays discarded. */
  id: string;
  kind: SuggestionKind;
  title: string;
  why: string[];
  /** What the finding rests on: card ids, file paths, or workflow paths. */
  evidence: string[];
  /** The live workflow this signal proposes revising, when one matches. */
  targetWorkflowId?: string;
  /** The declared project id when suggesting a new project-scoped workflow. */
  project?: string;
  /** Concrete factual prompt for the coordinator LLM to draft a workflow revision or proposal. */
  draftInstruction: string;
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
/** A card sequence becomes a signal once it has finished this many times. */
export const REPEAT_MIN = 3;
/** A step becomes a signal once it has been sent back this many times. */
export const SENT_BACK_MIN = 2;
const TITLE_MAX = 120;
const STEPS_MAX = 32;
const DRAFT_INSTRUCTION_MAX = 1400;
const TITLE_STOPWORDS = new Set(["the", "and", "for", "with", "into", "from", "this", "that", "then"]);

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const shortHash = (text: string, length: number): string => createHash("sha256").update(text).digest("hex").slice(0, length);

/** Titles that differ only in numbers or spacing are the same task. */
function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/[0-9]+/g, "#").replace(/\s+/g, " ").trim();
}

function titleKeywords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !TITLE_STOPWORDS.has(token));
}

/** The title a card takes as a workflow step. */
const stepTitle = (card: SuggestCard): string => clipText(card.title.trim(), TITLE_MAX);

/** Cards with the same member and the same step title, numbers and spacing aside, are the same task. */
const cardKey = (card: SuggestCard): string => `${card.member ?? ""}|${normalizeTitle(stepTitle(card))}`;

function isAuthorizedMember(
  manifest: SquadManifest,
  memberId: string,
  registry?: Pick<SquadRegistry, "byMember">,
): boolean {
  if (listFirstClassMembers(manifest).some((member) => member.id === memberId)) return true;
  if (listSharedMembers(manifest).some((ref) => ref.id === memberId)) {
    return Boolean(authorizedSharedHome(registry, manifest, memberId));
  }
  return false;
}

function availableReviewersSummary(
  manifest: SquadManifest,
  excludeRunner: string,
  registry?: Pick<SquadRegistry, "byMember">,
): string {
  const members = [
    ...listFirstClassMembers(manifest)
      .filter((member) => member.id !== excludeRunner)
      .map((member) => `${member.id}${member.role ? ` (${member.role})` : ""}`),
    ...listSharedMembers(manifest)
      .filter((ref) => ref.id !== excludeRunner && Boolean(authorizedSharedHome(registry, manifest, ref.id)))
      .map((ref) => `${ref.id}${ref.role ? ` (${ref.role})` : ""}`),
  ];
  const lanes = manifest.ephemerals.map((lane) => `${lane.id} (lane${lane.owner ? `, owner: ${lane.owner}` : ""}${lane.role ? `, role: ${lane.role}` : ""})`);
  const parts: string[] = [];
  if (members.length) parts.push(`other standing/shared members: ${members.join(", ")}`);
  if (lanes.length) parts.push(`callable ephemeral lanes: ${lanes.join(", ")}`);
  return parts.length ? parts.join("; ") : "no separate reviewer member or lane declared";
}

// ---------------------------------------------------------------------------------------------
// 1. Steps sent back >= SENT_BACK_MIN times on an existing workflow.

function sentBackSuggestions(
  manifest: SquadManifest,
  cards: readonly SuggestCard[],
  reviews: readonly { cardId: string; decision: string }[],
  registry?: Pick<SquadRegistry, "byMember">,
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
  const workflows = new Map(listWorkflows(manifest).map((workflow) => [workflow.id, workflow]));
  const ordered = [...tallies.values()].sort(
    (a, b) => b.count - a.count || a.workflow.localeCompare(b.workflow) || a.step.localeCompare(b.step),
  );
  const suggestions: WorkflowSuggestion[] = [];
  for (const tally of ordered) {
    if (tally.count < SENT_BACK_MIN) continue;
    const workflow = workflows.get(tally.workflow);
    const step = workflow?.steps.find((entry) => entry.id === tally.step);
    if (!workflow || !step || !isAuthorizedMember(manifest, step.runner, registry)) continue;
    const runs = tally.runs.size;
    const evidence = [...tally.cards].sort();
    const candidates = availableReviewersSummary(manifest, step.runner, registry);
    const runWord = runs === 1 ? "run" : "runs";
    suggestions.push({
      id: `sent-back-step:${workflow.id}:${step.id}`,
      kind: "sent-back-step",
      title: `${workflow.name ?? workflow.id}: step ${step.id} sent back ${tally.count} times`,
      why: [
        `Step ${step.id} (${step.runner}) was sent back ${tally.count} times across ${runs} ${runWord}.`,
        `Decide whether to tighten step ${step.id}'s check/handoff or add a verification step on ${workflow.id}.`,
      ],
      evidence,
      targetWorkflowId: workflow.id,
      draftInstruction: clipText(
        `In workflow ${JSON.stringify(workflow.id)}, step ${JSON.stringify(step.id)} ("${step.title}", runner: ${step.runner}) was sent back ${tally.count} times across ${runs} ${runWord} (cards: ${evidence.join(", ")}). ` +
        `Available reviewers/lanes: ${candidates}. ` +
        `Update workflow ${JSON.stringify(workflow.id)} in place (keeping its id) either by tightening step ${JSON.stringify(step.id)}'s check/handoff instructions or by adding a targeted verification step before downstream work continues.`,
        DRAFT_INSTRUCTION_MAX,
      ),
    });
  }
  return suggestions;
}

// ---------------------------------------------------------------------------------------------
// 2. Repeated ad-hoc finished card sequences outside any workflow.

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

const stepShape = (steps: readonly Pick<SquadWorkflowStep, "runner" | "title">[]): string =>
  steps.map((step) => `${step.runner}|${normalizeTitle(step.title)}`).sort().join("\n");

function matchExistingWorkflowForChain(manifest: SquadManifest, chain: Chain): SquadWorkflow | undefined {
  const chainRunners = new Set(chain.cards.map((card) => card.member!));
  const chainKeywords = new Set(chain.cards.flatMap((card) => titleKeywords(card.title)));
  let best: { workflow: SquadWorkflow; score: number } | undefined;
  for (const workflow of listWorkflows(manifest)) {
    const wfRunners = new Set(workflow.steps.map((step) => step.runner));
    let runnerHits = 0;
    for (const runner of chainRunners) {
      if (wfRunners.has(runner)) runnerHits += 1;
    }
    const runnerOverlap = chainRunners.size > 0 ? runnerHits / chainRunners.size : 0;
    const wfKeywords = new Set([workflow.name ?? "", workflow.goal ?? "", ...workflow.steps.map((step) => step.title)].flatMap(titleKeywords));
    let keywordHits = 0;
    for (const keyword of chainKeywords) {
      if (wfKeywords.has(keyword)) keywordHits += 1;
    }
    const keywordOverlap = chainKeywords.size > 0 ? keywordHits / chainKeywords.size : 0;
    if (runnerOverlap < 0.5 && keywordOverlap < 0.5) continue;
    const score = runnerOverlap + keywordOverlap;
    if (!best || score > best.score || (score === best.score && compareText(workflow.id, best.workflow.id) < 0)) {
      best = { workflow, score };
    }
  }
  return best?.workflow;
}

function repeatedSequenceSuggestions(
  manifest: SquadManifest,
  cards: readonly SuggestCard[],
  registry?: Pick<SquadRegistry, "byMember">,
): WorkflowSuggestion[] {
  const bySignature = new Map<string, Chain[]>();
  for (const chain of finishedChains(cards)) {
    if (chain.cards.some((card) => !isAuthorizedMember(manifest, card.member!, registry))) continue;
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
    const shape = stepShape(newest.cards.map((card) => ({ runner: card.member!, title: stepTitle(card) })));
    if (knownShapes.has(shape)) continue;
    const size = newest.cards.length;
    const stepSummaries = newest.cards.map((card, position) => {
      const deps = newest.parents[position]!.length
        ? ` (after step ${newest.parents[position]!.map((p) => `#${p + 1}`).join(", ")})`
        : "";
      return `${position + 1}. "${stepTitle(card)}" by ${card.member}${deps}`;
    });
    const evidence = oldestFirst.map((chain) => chain.cards[0]!.id);
    const matched = matchExistingWorkflowForChain(manifest, newest);
    const members = newest.cards.map((card) => card.member!).join(", ");
    found.push({
      runs: chains.length,
      suggestion: matched
        ? {
            id: `repeated-sequence:${shortHash(signature, 12)}`,
            kind: "repeated-sequence",
            title: `Fold repeated ad-hoc steps into existing workflow ${matched.name ?? matched.id}`,
            why: [
              `The same ${size} linked cards finished ${chains.length} times outside any workflow.`,
              `Shares runners or topic with existing workflow ${matched.id}; fold them in instead of creating a duplicate.`,
            ],
            evidence,
            targetWorkflowId: matched.id,
            draftInstruction: clipText(
              `Fold repeated ad-hoc steps into existing workflow ${JSON.stringify(matched.id)} in place (keep its id; do not create a duplicate workflow). ` +
              `These ${size} linked cards finished ${chains.length} times outside any workflow (evidence cards: ${evidence.join(", ")}): ${stepSummaries.join("; ")}. ` +
              `Integrate or reconcile these steps with workflow ${JSON.stringify(matched.id)}'s existing steps and durable paths.`,
              DRAFT_INSTRUCTION_MAX,
            ),
          }
        : {
            id: `repeated-sequence:${shortHash(signature, 12)}`,
            kind: "repeated-sequence",
            title: `Draft workflow from ${size} repeated cards ("${clipText(stepTitle(newest.cards[0]!), 48)}")`,
            why: [
              `The same ${size} linked cards finished ${chains.length} times outside any workflow.`,
              `Members in order: ${members}.`,
            ],
            evidence,
            draftInstruction: clipText(
              `Draft a new reusable workflow for a ${size}-step sequence that finished ${chains.length} times as ad-hoc cards (evidence cards: ${evidence.join(", ")}): ${stepSummaries.join("; ")}. ` +
              `Include clear verification checks and durable workflow folder paths (never tmp or per-run/dated IDs).`,
              DRAFT_INSTRUCTION_MAX,
            ),
          },
    });
  }
  return found.sort((a, b) => b.runs - a.runs).map((entry) => entry.suggestion);
}

// ---------------------------------------------------------------------------------------------
// 3. Declared projects with a test command.

function projectCheckSuggestions(manifest: SquadManifest, projects: readonly ProjectFacts[]): WorkflowSuggestion[] {
  if (!projects.length) return [];
  const suggestions: WorkflowSuggestion[] = [];
  for (const facts of projects) {
    const project = listProjects(manifest).find((entry) => entry.id === facts.id);
    const command = facts.testCommand;
    if (!project || !command) continue;
    const label = project.name ?? project.id;
    const why = [
      `${project.path} declares a test command: ${command}.`,
      ...(facts.ciFiles.length ? [`CI is defined in ${facts.ciFiles.join(", ")}.`] : []),
    ];
    const evidence = [...(facts.testSource ? [facts.testSource] : []), ...facts.ciFiles];
    const docsHint = facts.docsDir ? ` Consult ${facts.docsDir}/ before editing.` : "";
    const scoped = listWorkflows(manifest).filter((workflow) => workflow.project === project.id);
    if (!scoped.length) {
      suggestions.push({
        id: `project-check-new:${project.id}`,
        kind: "project-check",
        title: `${label}: draft a workflow verified by ${command}`,
        why: [...why, `No workflow is scoped to project ${project.id} yet.`],
        evidence,
        project: project.id,
        draftInstruction: clipText(
          `Design a reusable workflow scoped to project ${JSON.stringify(project.id)} at ${JSON.stringify(project.path)} whose verification step runs ${JSON.stringify(command)} (evidence: ${evidence.join(", ") || project.path}).${docsHint}`,
          DRAFT_INSTRUCTION_MAX,
        ),
      });
      continue;
    }
    for (const workflow of scoped) {
      if (workflow.steps.some((step) => step.check?.includes(command))) continue;
      suggestions.push({
        id: `project-check:${workflow.id}`,
        kind: "project-check",
        title: `${workflow.name ?? workflow.id}: verify with ${command}`,
        why: [...why, `Workflow ${workflow.id} is scoped to project ${project.id} and no step checks ${command}.`],
        evidence,
        targetWorkflowId: workflow.id,
        project: project.id,
        draftInstruction: clipText(
          `Update workflow ${JSON.stringify(workflow.id)} in place (keep its id) to verify changes in project ${JSON.stringify(project.id)} (${project.path}) by running ${JSON.stringify(command)} in a step check or dedicated verification step.${docsHint}`,
          DRAFT_INSTRUCTION_MAX,
        ),
      });
    }
  }
  return suggestions;
}

// ---------------------------------------------------------------------------------------------
// 4. Saved workflows referencing temporary paths (tmp, .tmp, /tmp).

function temporaryPathSuggestions(manifest: SquadManifest): WorkflowSuggestion[] {
  const suggestions: WorkflowSuggestion[] = [];
  for (const workflow of listWorkflows(manifest)) {
    const dirIssue = workflowDirTemporaryIssue(workflow);
    const pathIssues = workflowTemporaryPathIssues(manifest, workflow);
    if (!dirIssue && !pathIssues.length) continue;
    const offendingPaths = [
      ...new Set([
        ...(dirIssue && workflow.dir ? [workflow.dir] : []),
        ...pathIssues.map((issue) => issue.value),
      ]),
    ];
    const why = [
      ...(dirIssue ? [dirIssue] : []),
      ...pathIssues.map((issue) => issue.message),
    ];
    suggestions.push({
      id: `workflow-tmp-path:${workflow.id}`,
      kind: "workflow-tmp-path",
      title: `${workflow.name ?? workflow.id}: replace temporary paths with durable folders`,
      why,
      evidence: offendingPaths,
      targetWorkflowId: workflow.id,
      draftInstruction: clipText(
        `Update workflow ${JSON.stringify(workflow.id)} in place (keep its id and step ids) to replace every temporary path (${offendingPaths.join(", ")}) with durable paths under <workflowsDir>/${workflow.id}/briefs/, <workflowsDir>/${workflow.id}/inputs/, and <workflowsDir>/${workflow.id}/runs/ (and omit or replace any temporary custom dir).`,
        DRAFT_INSTRUCTION_MAX,
      ),
    });
  }
  return suggestions;
}

/**
 * Mechanical Workshop signals for one squad, most pressing first: steps sent back, repeated ad-hoc
 * card sequences, missing project test checks, and temporary paths in saved workflows.
 */
export function suggestWorkflows(input: SuggestInput): WorkflowSuggestion[] {
  const { manifest } = input;
  const cards = input.cards ?? [];
  const all = [
    ...sentBackSuggestions(manifest, cards, input.reviews ?? [], input.registry),
    ...repeatedSequenceSuggestions(manifest, cards, input.registry),
    ...projectCheckSuggestions(manifest, input.projects ?? []),
    ...temporaryPathSuggestions(manifest),
  ];
  const seen = new Set<string>();
  const suggestions: WorkflowSuggestion[] = [];
  for (const suggestion of all) {
    if (seen.has(suggestion.id)) continue;
    seen.add(suggestion.id);
    suggestions.push(suggestion);
    if (suggestions.length === SUGGESTIONS_MAX) break;
  }
  return suggestions;
}
