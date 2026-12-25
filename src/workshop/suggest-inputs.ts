// Gathers what suggestWorkflows reads for one squad: member skills, project facts, the board's cards
// and the ledger's review decisions. A source that cannot be read is left out and named in `notes`.
import { runTasksWithConcurrency } from "openclaw/plugin-sdk/concurrency-runtime";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { listAgentSkills, loadCatalogModels, type CatalogSkills } from "../host/catalog/host-catalog.js";
import { availableLocalModel } from "../host/catalog/model-catalog.js";
import type { AgentRunPort, LedgerStatus, StampPort } from "../ledger/ledger-types.js";
import type { ReviewOutcomePort } from "../ledger/ports/review-outcomes.js";
import type { WorkflowGradePort } from "../ledger/ports/workflow-grades.js";
import type { Ledger } from "../ledger/store.js";
import { listHostAgents, type HostAgent } from "../host/host-roster.js";
import { listFirstClassMembers, listProjects, type SquadManifest } from "../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import { isOwnedBackingWorkspace, listEphemeralBackings } from "../profiles/ephemeral/ephemeral-backing.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { parentIds } from "../workboard/card-links.js";
import { openRoleSlots, type SkillsByMember } from "../workflow/workflow-patterns.js";
import { boardPortFor } from "../workboard/adapters/index.js";
import { readBoardCards, workflowCardLinks, type WorkflowBoardCard } from "../workflow/workflow-run.js";
import { readProjectsFacts } from "./project-facts.js";
import type { HostAgentSkills, SquadSuggestInput } from "./squad-suggest.js";
import type { SuggestCard, SuggestInput } from "./suggest.js";
import { failureText } from "../values.js";

export type SuggestSources = {
  run: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
  readHostConfig?: () => unknown;
  readAgentSkills?: (agentId: string) => Promise<CatalogSkills>;
  /** The host's agents; read through the CLI when absent. */
  listAgents?: () => Promise<HostAgent[]>;
  ledger?: ReviewOutcomePort & LedgerStatus;
  /** Workflow grade history, read directly or from `ledger` when it implements `WorkflowGradePort`. */
  grades?: WorkflowGradePort;
  /** Run and stamp history, which the squad suggestions read. */
  activity?: AgentRunPort & StampPort;
  /** The first-class members of every squad on this host; none of them is offered to another squad. */
  squadAgents?: () => Iterable<string>;
  readProjects?: typeof readProjectsFacts;
};

export type GatheredSuggestInput = SuggestInput & { notes: string[] };

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const message = (error: unknown): string => formatErrorMessage(error);

/** `skills/review/SKILL.md` and `skills/review` both name the skill `review`. */
export function skillNameOfRef(ref: string): string {
  const parts = ref
    .replace(/\\/g, "/")
    .replace(/\/?SKILL\.md$/i, "")
    .split("/")
    .filter(Boolean);
  return parts.at(-1) ?? ref;
}

/** The squad board's cards as the suggestion rules read them. */
export function suggestCardsFromBoard(squadId: string, cards: readonly WorkflowBoardCard[]): SuggestCard[] {
  const links = workflowCardLinks(squadId, cards);
  return cards.flatMap((card): SuggestCard[] => {
    if (typeof card.id !== "string") return [];
    const parents = parentIds(card as Parameters<typeof parentIds>[0]);
    const link = links.get(card.id);
    return [
      {
        id: card.id,
        title: typeof card.title === "string" ? card.title : "",
        ...(typeof card.agentId === "string" ? { member: card.agentId } : {}),
        status: typeof card.status === "string" ? card.status : "",
        ...(parents ? { parents } : {}),
        ...(typeof card.completedAt === "number" ? { completedAt: card.completedAt } : {}),
        ...(link ? { link } : {}),
      },
    ];
  });
}

const SKILL_READ_CONCURRENCY = 4;

export async function gatherSuggestInput(sources: SuggestSources, manifest: SquadManifest): Promise<GatheredSuggestInput> {
  const notes: string[] = [];
  const skills: Record<string, string[]> = {};
  const memberSkills = runTasksWithConcurrency({
    limit: SKILL_READ_CONCURRENCY,
    throwOnError: true,
    tasks: listFirstClassMembers(manifest).map((member) => async () => {
      const declared = (member.skills ?? []).map(skillNameOfRef);
      let installed: string[] = [];
      try {
        installed = (await (sources.readAgentSkills ?? ((id) => listAgentSkills(sources.run, id, sources.callGateway)))(member.id)).list
          .filter((skill) => skill.eligible && skill.source === "openclaw-workspace")
          .map((skill) => skill.name);
      } catch (error) {
        notes.push(oneLine(`skills of ${member.id} were not read: ${message(error)}`));
      }
      skills[member.id] = [...new Set([...declared, ...installed])];
    }),
  });
  const [board, projectFacts, skillsResult] = await Promise.allSettled([
    readBoardCards(sources.run, manifest.id, sources.callGateway, {
      share: true,
      board: boardPortFor(manifest, { run: sources.run, callGateway: sources.callGateway, hostConfig: sources.readHostConfig?.() }),
    }).then((result) => {
      if (!result.ok) throw new Error(failureText(result));
      return suggestCardsFromBoard(manifest.id, result.cards);
    }),
    (sources.readProjects ?? readProjectsFacts)(listProjects(manifest)),
    memberSkills,
  ]);
  if (skillsResult.status === "rejected") throw skillsResult.reason;
  if (board.status === "rejected") notes.push(oneLine(`board ${manifest.id} was not read: ${message(board.reason)}`));
  const projects = projectFacts.status === "fulfilled" ? projectFacts.value : [];
  if (projectFacts.status === "rejected") notes.push(oneLine(`project files were not read: ${message(projectFacts.reason)}`));
  for (const project of projects) {
    for (const error of project.readErrors ?? []) notes.push(oneLine(`project ${project.id} was not fully read: ${error}`));
  }
  let reviews: ReturnType<Ledger["listReviewOutcomes"]> = [];
  try {
    reviews = sources.ledger?.listReviewOutcomes({ squad: manifest.id }) ?? [];
    if (sources.ledger?.unavailable) notes.push(oneLine(`review history was not read: ${sources.ledger.unavailable}`));
  } catch (error) {
    notes.push(oneLine(`review history was not read: ${message(error)}`));
  }
  return {
    manifest,
    skills,
    projects,
    cards: board.status === "fulfilled" ? board.value : [],
    reviews,
    notes: notes.sort(),
  };
}

export type GatheredSquadInput = Omit<SquadSuggestInput, "manifest" | "skills"> & { notes: string[] };

export function asWorkflowGradePort(value: unknown): WorkflowGradePort | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Partial<Record<keyof WorkflowGradePort, unknown>>;
  if (typeof candidate.listWorkflowGrades !== "function" || typeof candidate.setGradeSuggestionStatus !== "function") {
    return undefined;
  }
  return value as WorkflowGradePort;
}

function gatherWorkshopGrades(sources: SuggestSources, squad: string): { grades: ReturnType<WorkflowGradePort["listWorkflowGrades"]>; notes: string[] } {
  const gradePort = sources.grades ?? asWorkflowGradePort(sources.ledger);
  try {
    return { grades: gradePort?.listWorkflowGrades({ squad, limit: 20 }) ?? [], notes: [] };
  } catch (error) {
    return { grades: [], notes: [oneLine(`workflow grades were not read: ${message(error)}`)] };
  }
}

function hostRoster(sources: SuggestSources): Promise<HostAgent[]> {
  return sources.listAgents ? sources.listAgents() : listHostAgents(sources.run);
}

export async function gatherWorkshopAuditInput(sources: SuggestSources, manifest: SquadManifest, skills: SkillsByMember) {
  const { grades, notes } = gatherWorkshopGrades(sources, manifest.id);
  if (openRoleSlots(manifest, skills).length) {
    try {
      await hostRoster(sources);
    } catch (error) {
      notes.push(oneLine(`host agents were not read: ${message(error)}`));
    }
  }
  return { grades, notes };
}

/**
 * What the squad suggestions read beyond the workflow inputs: the host's other agents with their
 * skills, read only when the squad has a role nobody fills, and when each member last ran and was
 * first recorded.
 */
export async function gatherSquadInput(sources: SuggestSources, manifest: SquadManifest, skills: SkillsByMember, now: number): Promise<GatheredSquadInput> {
  const notes: string[] = [];
  const members = listFirstClassMembers(manifest);
  // The agents the Existing-agent form offers: none in a squad, none that backs an ephemeral.
  const taken = new Set([
    ...members.map((member) => member.id),
    ...manifest.ephemerals.map((ephemeral) => ephemeral.id),
    ...listEphemeralBackings(manifest).map((backing) => backing.agentId),
    ...(sources.squadAgents?.() ?? []),
  ]);
  let hostAgents: HostAgentSkills[] = [];
  if (openRoleSlots(manifest, skills).length) {
    try {
      const others = (await hostRoster(sources))
        .filter((agent) => !taken.has(agent.id) && !isOwnedBackingWorkspace(agent.id, agent.workspace))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      hostAgents = (await runTasksWithConcurrency({
        limit: SKILL_READ_CONCURRENCY,
        throwOnError: true,
        tasks: others.map((agent) => async (): Promise<HostAgentSkills> => {
          const named = agent.identityName ? { name: agent.identityName } : {};
          try {
            const read = await (sources.readAgentSkills ?? ((id) => listAgentSkills(sources.run, id, sources.callGateway)))(agent.id);
            return { id: agent.id, ...named, skills: read.list.filter((skill) => skill.eligible && skill.source === "openclaw-workspace").map((skill) => skill.name) };
          } catch (error) {
            notes.push(oneLine(`skills of host agent ${agent.id} were not read: ${message(error)}`));
            return { id: agent.id, ...named, skills: [] };
          }
        }),
      })).results;
    } catch (error) {
      notes.push(oneLine(`host agents were not read: ${message(error)}`));
    }
  }
  const lastRunAt: Record<string, number> = {};
  const knownSince: Record<string, number> = {};
  try {
    const usage = sources.activity?.usageByMember(0, { members: members.map((member) => member.id) }) ?? {};
    for (const member of members) {
      const last = usage[member.id]?.lastActivityAt;
      if (last !== undefined) lastRunAt[member.id] = last;
      const stamps = sources.activity?.listStamps(member.id) ?? [];
      if (stamps.length) knownSince[member.id] = Math.min(...stamps.map((stamp) => stamp.at));
    }
  } catch (error) {
    notes.push(oneLine(`run history was not read: ${message(error)}`));
  }
  const { grades, notes: gradeNotes } = gatherWorkshopGrades(sources, manifest.id);
  notes.push(...gradeNotes);
  let availableModels: string[] | undefined;
  const sharedModel = manifest.ephemerals[0]?.model?.trim();
  if (sharedModel && manifest.ephemerals.length >= 2 && manifest.ephemerals.every((profile) => profile.model?.trim() === sharedModel)) {
    try {
      const options = { ...(sources.callGateway ? { callGateway: sources.callGateway } : {}) };
      const catalog = await loadCatalogModels(sources.run, Promise.resolve(undefined), manifest.coordinator.id, options);
      availableModels = catalog
        .filter((model) => manifest.modelRouting === "local-only" ? availableLocalModel(model) : model.available === true)
        .map((model) => model.key);
    } catch (error) {
      notes.push(oneLine(`available models were not read: ${message(error)}`));
    }
  }
  return {
    hostAgents,
    lastRunAt,
    knownSince,
    grades,
    ...(availableModels ? { availableModels } : {}),
    now,
    notes,
  };
}
