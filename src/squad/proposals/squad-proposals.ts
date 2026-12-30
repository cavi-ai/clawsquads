// Squad proposals: the operator's agent PROPOSES a whole squad, the operator APPROVES it in the tab.
// Nothing here creates an agent, writes a manifest or changes config; approval goes through
// create-squad and the squad-up ops (control-ui/panel-actions.ts). One JSON file per proposal under
// <squads home>/.proposals/.
import { listHostAgentsFromConfig } from "../../host/host-roster.js";
import { exactLaneModel, laneModelKey, readReservedLaneModels } from "../routing/lane-model-policy.js";
import { hasEphemeralBacking, listEphemeralBackings } from "../../profiles/ephemeral/ephemeral-backing.js";
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { atomicWrite, withWriteLock } from "../../memory/fact-file.js";
import { asRecord } from "../../values.js";
import { SQUAD_VERSION_DEFAULT, SQUAD_VERSION_PATTERN } from "../../manifest/squad-version.js";
import { buildDoctorContext, probeProjectDirs, probeWorkflowDirs, runSquadDoctor } from "../health/squad-doctor.js";
import type { DoctorContext } from "../squad-method.js";
import {
  memberVoiceSchema,
  modelRoutingSchema,
  newSquadSandbox,
  openShellPolicyConfigSchema,
  parseSquadManifest,
  profileEffortSchema,
  profilePermittedModels,
  profilePersonaSchema,
  profileThinkingSchema,
  squadHostBoundary,
  squadWorkflowSchema,
  toolArgRuleSchema,
  type SquadManifest,
} from "../../manifest/squad-manifest.js";
import { doctorContextFrom, SQUAD_MANIFEST_FILE_NAME, type SquadRegistry } from "../squad-registry.js";

export const SQUAD_PROPOSALS_MAX = 20;
export const MAX_PROPOSAL_EPHEMERALS = 32;
const PROPOSALS_DIRNAME = ".proposals";
const PROPOSAL_FILE_RE = /^(prop-[a-z0-9-]+)\.json$/;
const SQUAD_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

const short = (max: number) => z.string().min(1).max(max);
const memberSchema = z
  .object({
    id: short(48),
    name: short(80).optional(),
    emoji: short(16).optional(),
    role: short(120),
    domain: short(48).optional(),
    delegates: z.array(short(48)).min(1).max(11).optional(),
    source: z.enum(["agent", "template", "host"]).optional(),
    model: short(200).optional(),
    modelWhy: short(600).optional(),
    effort: profileEffortSchema.optional(),
    persona: profilePersonaSchema.optional(),
    template: short(500).optional(),
    tools: z
      .object({
        allow: z.array(short(120)).max(100).optional(),
        deny: z.array(short(120)).max(100).optional(),
        rules: z.array(toolArgRuleSchema).max(64).optional(),
      })
      .strict()
      .optional(),
    skills: z.array(short(300)).max(32).optional(),
    voice: memberVoiceSchema.optional(),
    openshellPolicy: openShellPolicyConfigSchema.optional(),
    why: short(400),
  })
  .strict();

export const proposalEphemeralSchema = z
  .object({
    id: short(48),
    name: short(80).optional(),
    emoji: short(16).optional(),
    role: short(120).optional(),
    purpose: short(280),
    owner: short(48).optional(),
    memory: z.literal("private").optional(),
    model: short(200).optional(),
    allowedModels: z.array(short(200)).min(1).max(16).optional(),
    modelWhy: short(600).optional(),
    thinking: profileThinkingSchema.optional(),
    effort: profileEffortSchema.optional(),
    persona: profilePersonaSchema.optional(),
    tools: z
      .object({
        allow: z.array(short(120)).max(100).optional(),
        deny: z.array(short(120)).max(100).optional(),
        rules: z.array(toolArgRuleSchema).max(64).optional(),
      })
      .strict()
      .optional(),
    skills: z.array(short(300)).max(32).optional(),
    runTimeoutSeconds: z.number().int().positive().max(86_400).optional(),
    openshellPolicy: openShellPolicyConfigSchema.optional(),
    why: short(400).optional(),
    backingWhy: short(600).optional(),
    isolation: z.enum(["runtime", "backing"]).optional(),
  })
  .strict();

export const proposalSandboxSchema = z
  .object({
    enabled: z.boolean().optional(),
    backend: z.enum(["docker", "openshell"]).optional(),
    openshellPolicy: openShellPolicyConfigSchema.optional(),
  })
  .strict();

const storedProposalInputSchema = z
  .object({
    goal: short(2000),
    squad: z
      .object({
        id: short(48),
        name: short(120),
        version: z.string().regex(SQUAD_VERSION_PATTERN).optional(),
        theme: short(80).optional(),
        modelRouting: modelRoutingSchema.optional(),
        coordinator: memberSchema,
        specialists: z.array(memberSchema).max(12),
        ephemerals: z.array(proposalEphemeralSchema).max(MAX_PROPOSAL_EPHEMERALS).optional(),
        workflows: z.array(squadWorkflowSchema).max(8).optional(),
        projects: z
          .array(z.object({ id: short(48), name: short(120).optional(), path: short(2000) }).strict())
          .max(32)
          .optional(),
        sandbox: proposalSandboxSchema.optional(),
      })
      .strict(),
  })
  .strict();

const proposalModelPairSchema = storedProposalInputSchema.superRefine(({ squad }, ctx) => {
  const checkModel = (entry: { model?: string; allowedModels?: readonly string[]; modelWhy?: string }, path: (string | number)[]) => {
    const hasAllowed = Boolean(entry.allowedModels?.length);
    if ((entry.model !== undefined || hasAllowed) && !entry.modelWhy?.trim()) {
      ctx.addIssue({ code: "custom", path: [...path, "modelWhy"], message: "explain why this model was chosen (modelWhy)" });
    }
    if ((entry.model !== undefined && !entry.model.trim()) || (entry.modelWhy !== undefined && !entry.model?.trim() && !hasAllowed)) {
      ctx.addIssue({ code: "custom", path: [...path, "model"], message: "choose the model that this rationale describes" });
    }
  };
  checkModel(squad.coordinator, ["squad", "coordinator"]);
  squad.specialists.forEach((entry, index) => checkModel(entry, ["squad", "specialists", index]));
  squad.ephemerals?.forEach((entry, index) => checkModel(entry, ["squad", "ephemerals", index]));
});

const backingWhyRequired = "describe what this profile needs to persist in its own workspace";

export const squadProposalInputSchema = proposalModelPairSchema.superRefine(({ squad }, ctx) => {
  const addIssue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  const checkMember = (member: ProposalMember, path: (string | number)[]) => {
    if (member.source !== "host" && !member.name?.trim()) {
      addIssue([...path, "name"], "every new standing member needs a display name");
    }
    if (member.source === "template" && !member.template?.trim()) {
      addIssue([...path, "template"], 'source "template" needs a template reference');
    } else if (member.source && member.source !== "template" && member.template) {
      addIssue([...path, "template"], `source "${member.source}" cannot set template`);
    }
  };
  checkMember(squad.coordinator, ["squad", "coordinator"]);
  if (squad.coordinator.delegates) addIssue(["squad", "coordinator", "delegates"], "Only specialists declare delegates.");
  squad.specialists.forEach((member, index) => checkMember(member, ["squad", "specialists", index]));
  if (squadHostBoundary(squad) === "host-attached") {
    squad.ephemerals?.forEach((profile, index) => {
      const needsBacking = Boolean(
        profile.tools?.allow?.length &&
          profile.isolation !== "runtime" &&
          (profile.isolation === "backing" || profile.memory === "private" || profile.openshellPolicy !== undefined),
      );
      if ((profile.model || profile.allowedModels?.length) && needsBacking && !profile.backingWhy?.trim()) {
        addIssue(["squad", "ephemerals", index, "backingWhy"], backingWhyRequired);
      }
    });
  }
});

const approvalSchema = squadProposalInputSchema.superRefine(({ squad }, ctx) => {
  const addIssue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  for (const [member, path] of [
    [squad.coordinator, ["squad", "coordinator"]],
    ...squad.specialists.map((member, index) => [member, ["squad", "specialists", index]] as const),
  ] as const) {
    if (member.source !== "host" && !member.why.trim()) {
      addIssue([...path, "why"], "describe the deliverable and the role of this standing member");
    }
  }
  squad.ephemerals?.forEach((profile, index) => {
    const path = ["squad", "ephemerals", index];
    if (profile.model !== undefined) {
      if (!exactLaneModel(profile.model)) addIssue([...path, "model"], "choose an explicit provider/model key for this lane");
      if (!profile.modelWhy?.trim()) addIssue([...path, "modelWhy"], "explain why this model fits this lane");
    }
    if (profile.allowedModels !== undefined) {
      const seen = new Set<string>();
      profile.allowedModels.forEach((entry, allowedIndex) => {
        if (!exactLaneModel(entry)) {
          addIssue([...path, "allowedModels", allowedIndex], "choose an explicit provider/model key for this lane");
          return;
        }
        const key = laneModelKey(entry);
        if (seen.has(key)) {
          addIssue([...path, "allowedModels", allowedIndex], `duplicate allowedModels entry ${JSON.stringify(entry)}`);
          return;
        }
        seen.add(key);
      });
      if (!profile.modelWhy?.trim()) addIssue([...path, "modelWhy"], "explain why these models fit this lane");
    }
    const needsBacking = hasEphemeralBacking(profile as SquadManifest["ephemerals"][number]);
    if (needsBacking && !profile.backingWhy?.trim() &&
        !((profile.model || profile.allowedModels?.length) && squadHostBoundary(squad) === "host-attached")) {
      addIssue([...path, "backingWhy"], backingWhyRequired);
    }
  });
});

export type ProposalMember = z.infer<typeof memberSchema>;
export type ProposalEphemeral = z.infer<typeof proposalEphemeralSchema>;
export type ProposalSquad = z.infer<typeof squadProposalInputSchema>["squad"];
export type SquadProposalStatus = "pending" | "approved" | "rejected";
export type SquadProposal = {
  id: string;
  createdAt: string;
  proposedBy: string;
  goal: string;
  squad: ProposalSquad;
  status: SquadProposalStatus;
};

export type ProposalIssue = { code: string; message: string };
export type ProposalDoctor = { errors: ProposalIssue[]; warnings: ProposalIssue[] };
export type SquadProposalView = Omit<SquadProposal, "status"> & { status: "pending"; doctor: ProposalDoctor };

// Imports preserve portable drafts; evaluateProposal revalidates them before any approval.
export function parseSquadProposalInput(raw: unknown, options: { portable?: boolean; approval?: boolean } = {}): { ok: true; goal: string; squad: ProposalSquad } | { ok: false; errors: string[] } {
  const parsed = (options.approval ? approvalSchema : options.portable ? proposalModelPairSchema : squadProposalInputSchema).safeParse(raw);
  if (parsed.success) return { ok: true, goal: parsed.data.goal, squad: parsed.data.squad };
  return { ok: false, errors: parsed.error.issues.map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message)) };
}

/** New chat requests have a native caller. Stored proposals and edits already name their team. */
export function parseChatSquadProposal(raw: unknown, callerId: string | undefined) {
  const input = asRecord(raw);
  const squad = asRecord(input?.squad);
  if (!squad || !callerId) return parseSquadProposalInput(raw);
  return parseSquadProposalInput({
    ...input,
    squad: {
      coordinator: { id: callerId, role: "coordinator", source: "host", why: "Coordinate the requested work and verify the deliverable." },
      specialists: [],
      ...squad,
    },
  });
}

function manifestMember(member: ProposalMember, theme: string | undefined, specialist: boolean): Record<string, unknown> {
  const identity = {
    ...(member.name ? { name: member.name } : {}),
    ...(member.emoji ? { emoji: member.emoji } : {}),
    ...(theme ? { theme } : {}),
  };
  const sourceField =
    member.source === "host"
      ? { source: "host" as const }
      : member.template
        ? { source: "template" as const, template: member.template }
        : {};
  return {
    id: member.id,
    role: member.role,
    ...(specialist && member.domain ? { domain: member.domain } : {}),
    ...(specialist && member.delegates ? { delegates: member.delegates } : {}),
    ...(member.model ? { model: member.model } : {}),
    ...sourceField,
    ...(Object.keys(identity).length ? { identity } : {}),
    ...(member.tools ? { tools: member.tools } : {}),
    ...(member.skills?.length ? { skills: member.skills } : {}),
    ...(member.persona ? { persona: member.persona } : {}),
    ...(member.effort ? { effort: member.effort } : {}),
    ...(member.voice ? { voice: member.voice } : {}),
    ...(member.openshellPolicy ? { openshellPolicy: member.openshellPolicy } : {}),
  };
}

export type ProposalInstall = { sharedDir: string; privateRoot: string };

function manifestEphemeral(ephemeral: ProposalEphemeral): Record<string, unknown> {
  const identity = {
    ...(ephemeral.name ? { name: ephemeral.name } : {}),
    ...(ephemeral.emoji ? { emoji: ephemeral.emoji } : {}),
  };
  return {
    id: ephemeral.id,
    ...(ephemeral.role ? { role: ephemeral.role } : {}),
    purpose: ephemeral.purpose,
    ...(Object.keys(identity).length ? { identity } : {}),
    ...(ephemeral.owner ? { owner: ephemeral.owner } : {}),
    ...(ephemeral.memory ? { memory: ephemeral.memory } : {}),
    ...(ephemeral.model ? { model: ephemeral.model } : {}),
    ...(ephemeral.allowedModels?.length ? { allowedModels: [...ephemeral.allowedModels] } : {}),
    ...(ephemeral.thinking ? { thinking: ephemeral.thinking } : {}),
    ...(ephemeral.effort ? { effort: ephemeral.effort } : {}),
    ...(ephemeral.persona ? { persona: ephemeral.persona } : {}),
    ...(ephemeral.tools ? { tools: ephemeral.tools } : {}),
    ...(ephemeral.skills ? { skills: ephemeral.skills } : {}),
    ...(ephemeral.runTimeoutSeconds !== undefined ? { runTimeoutSeconds: ephemeral.runTimeoutSeconds } : {}),
    ...(ephemeral.openshellPolicy ? { openshellPolicy: ephemeral.openshellPolicy } : {}),
    ...(ephemeral.isolation ? { isolation: ephemeral.isolation } : {}),
  };
}

/** The manifest object the proposal would create, shaped like instantiatePreset's output. */
export function proposalManifestObject(squad: ProposalSquad, install: ProposalInstall): unknown {
  return {
    schemaVersion: 1,
    version: squad.version ?? SQUAD_VERSION_DEFAULT,
    id: squad.id,
    name: squad.name,
    ...(squad.modelRouting ? { modelRouting: squad.modelRouting } : {}),
    sharedDir: path.resolve(install.sharedDir),
    privateRoot: path.resolve(install.privateRoot),
    sharedMount: "/squad",
    coordinator: manifestMember(squad.coordinator, squad.theme, false),
    specialists: squad.specialists.map((member) => manifestMember(member, squad.theme, true)),
    ephemerals: (squad.ephemerals ?? []).map(manifestEphemeral),
    ...(squad.theme ? { ui: { namingTheme: squad.theme.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || squad.theme } } : {}),
    ...(squad.workflows?.length ? { workflows: squad.workflows } : {}),
    ...(squad.projects?.length ? { projects: squad.projects } : {}),
    sandbox: newSquadSandbox(squad.sandbox),
  };
}

export function squadHomeFor(registry: Pick<SquadRegistry, "squadsDir">, squadId: string): string {
  return path.join(registry.squadsDir, squadId);
}

export function squadManifestPathFor(registry: Pick<SquadRegistry, "squadsDir">, squadId: string): string {
  return path.join(squadHomeFor(registry, squadId), SQUAD_MANIFEST_FILE_NAME);
}

export type ProposalEvaluation = ProposalDoctor & { manifest?: SquadManifest; manifestObject?: unknown; resumeSaved?: boolean };

/** The manifest the proposal would create, parsed and run through the doctor rule table. Writes nothing. */
export async function evaluateProposal(
  squad: ProposalSquad,
  deps: {
    registry: SquadRegistry;
    run?: ClawCommandRunner;
    install?: Partial<ProposalInstall>;
    hostContext?: DoctorContext;
    agentId?: string;
    hostConfig?: unknown;
    allowResume?: boolean;
    draft?: boolean;
  },
): Promise<ProposalEvaluation> {
  const input = parseSquadProposalInput({ goal: "Review", squad }, { approval: true });
  const errors: ProposalIssue[] = [];
  const warnings: ProposalIssue[] = [];
  const policyIssues = deps.draft ? warnings : errors;
  if (!input.ok) policyIssues.push(...input.errors.map((message) => ({ code: "proposal-policy", message })));
  if (!SQUAD_ID_RE.test(squad.id)) {
    return { errors: [{ code: "manifest", message: "id: ids use lower-kebab: a-z, 0-9, dashes, no leading dash" }], warnings };
  }
  const existing = deps.registry.get(squad.id);
  const home = squadHomeFor(deps.registry, squad.id);
  const manifestObject = proposalManifestObject(squad, {
    sharedDir: deps.install?.sharedDir ?? path.join(home, "shared"),
    privateRoot: deps.install?.privateRoot ?? path.join(home, "private"),
  });
  const parsed = parseSquadManifest(manifestObject);
  let resumeSaved = false;
  if (deps.allowResume && parsed.ok && existing?.path === squadManifestPathFor(deps.registry, squad.id)) {
    resumeSaved = isDeepStrictEqual(existing.manifest, parsed.manifest);
  }
  if (existing && !resumeSaved) {
    errors.push({ code: "squad-exists", message: `a squad ${JSON.stringify(squad.id)} already exists` });
  }
  if (!parsed.ok) {
    return { errors: [...errors, ...parsed.errors.map((message) => ({ code: "manifest", message }))], warnings, manifestObject };
  }
  try {
    const reserved = new Set(readReservedLaneModels().map(laneModelKey));
    for (const entry of parsed.manifest.ephemerals) {
      for (const candidate of profilePermittedModels(entry)) {
        if (exactLaneModel(candidate) && reserved.has(laneModelKey(candidate))) {
          policyIssues.push({ code: "reserved-lane-model", message: `${entry.id}: ${candidate} is reserved for non-lane use by the Gateway operator.` });
        }
      }
    }
  } catch (error) {
    policyIssues.push({ code: "reserved-lane-model", message: String(error) });
  }
  const own = doctorContextFrom(deps.registry, squad.id);
  const ctx: DoctorContext = deps.hostContext
    ? { ...deps.hostContext, ...own }
    : deps.run
      ? await buildDoctorContext(deps.run, { ...own, hostConfig: deps.hostConfig, ...(deps.agentId ? { agentId: deps.agentId } : {}) })
      : own;
  const roster = ctx.hostAgents ?? listHostAgentsFromConfig(deps.hostConfig);
  const registered = new Set(roster?.map((entry) => entry.id));
  const backings = listEphemeralBackings(parsed.manifest).filter((entry) => !registered.has(entry.agentId));
  const members = [parsed.manifest.coordinator, ...parsed.manifest.specialists];
  const persistentIds = [...members.filter((member) => member.source !== "host" && !registered.has(member.id)).map((member) => member.id),
    ...backings.map((entry) => entry.agentId)];
  if (backings.length) {
    warnings.push({ code: "persistent-backings", message: "Review and approve the exact backing agent IDs in the ClawSquads tab before creation." });
  }
  if (persistentIds.length) {
    warnings.push({
      code: "persistent-identities",
      message: `${roster ? `Picker: ${roster.length} → ${roster.length + persistentIds.length} (+${persistentIds.length})` : "Picker baseline unknown; verify the host roster"}; planned new identities: ${persistentIds.join(", ")}. Each gets a persistent workspace; private-memory profiles retain notes across runs. Attachments and prompt-only lanes add no identity.`,
    });
  }
  const projectDirs = await probeProjectDirs(parsed.manifest);
  const workflowDirs = await probeWorkflowDirs(parsed.manifest);
  const agentWorkspaceExists: Record<string, boolean> = {};
  if (ctx.hostAgents) {
    const byId = new Map(ctx.hostAgents.map((agent) => [agent.id, agent] as const));
    for (const member of [parsed.manifest.coordinator, ...parsed.manifest.specialists]) {
      if (member.source !== "host") continue;
      const ws = byId.get(member.id)?.workspace;
      if (ws) agentWorkspaceExists[member.id] = await stat(ws).then((info) => info.isDirectory(), () => false);
    }
  }
  const mergedCtx: DoctorContext = {
    ...ctx,
    projectDirs,
    workflowDirs,
    ...(Object.keys(agentWorkspaceExists).length ? { agentWorkspaceExists } : {}),
    ...(deps.hostConfig !== undefined ? { hostConfig: deps.hostConfig } : {}),
    pendingProvisioning: !resumeSaved,
  };
  for (const finding of runSquadDoctor(parsed.manifest, mergedCtx).findings) {
    const issue = { code: finding.code, message: finding.path ? `${finding.path}: ${finding.message}` : finding.message };
    (finding.severity === "error" ? errors : warnings).push(issue);
  }
  return { errors, warnings, manifest: parsed.manifest, manifestObject, resumeSaved };
}

export type SquadProposalStore = {
  /** Stores a pending proposal; an older pending one for the same squad id is replaced, and past the cap the proposer's own oldest is dropped, else the oldest. */
  put: (input: { goal: string; squad: ProposalSquad }, proposedBy: string) => Promise<SquadProposal>;
  /** Pending proposals, newest first. */
  list: () => Promise<SquadProposal[]>;
  /** A pending proposal by id. */
  get: (id: string) => Promise<SquadProposal | undefined>;
  /** Updates a pending proposal's editable goal/squad fields in place; undefined when not pending. */
  update: (id: string, input: { goal?: string; squad: ProposalSquad }) => Promise<SquadProposal | undefined>;
  /** Marks a pending proposal approved or rejected; false when it is not pending. */
  resolve: (id: string, status: "approved" | "rejected") => Promise<boolean>;
};

export function resolveSquadProposalsDir(squadsDir: string): string {
  return path.join(path.resolve(squadsDir), PROPOSALS_DIRNAME);
}

function isPendingProposal(value: unknown): value is SquadProposal {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<SquadProposal>;
  return (
    v.status === "pending" &&
    typeof v.id === "string" &&
    typeof v.createdAt === "string" &&
    typeof v.proposedBy === "string" &&
    typeof v.goal === "string" &&
    storedProposalInputSchema.safeParse({ goal: v.goal, squad: v.squad }).success
  );
}

export function createSquadProposalStore(dir: string, now: () => Date = () => new Date()): SquadProposalStore {
  const lockTarget = path.join(dir, "store");
  const fileFor = (id: string) => path.join(dir, `${id}.json`);

  const readPending = async (id: string): Promise<SquadProposal | undefined> => {
    if (!PROPOSAL_FILE_RE.test(`${id}.json`)) return undefined;
    try {
      const parsed: unknown = JSON.parse(await readFile(fileFor(id), "utf8"));
      return isPendingProposal(parsed) && parsed.id === id ? parsed : undefined;
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  };
  const list = async (): Promise<SquadProposal[]> => {
    const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const out: SquadProposal[] = [];
    for (const name of names) {
      const id = PROPOSAL_FILE_RE.exec(name)?.[1];
      if (!id) continue;
      const pending = await readPending(id);
      if (pending) out.push(pending);
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  };

  return {
    async put(input, proposedBy) {
      storedProposalInputSchema.parse({ goal: input.goal, squad: input.squad });
      await mkdir(dir, { recursive: true });
      return withWriteLock(lockTarget, async () => {
        const pending = await list();
        const retire = pending.filter((proposal) => proposal.squad.id === input.squad.id);
        const kept = pending.filter((proposal) => proposal.squad.id !== input.squad.id);
        while (kept.length >= SQUAD_PROPOSALS_MAX) {
          let drop = kept.length - 1;
          for (let index = kept.length - 1; index >= 0; index -= 1) {
            if (kept[index]!.proposedBy === proposedBy) {
              drop = index;
              break;
            }
          }
          const [dropped] = kept.splice(drop, 1);
          retire.push(dropped!);
        }
        const created = now();
        const proposal: SquadProposal = {
          id: `prop-${created.getTime().toString(36)}-${randomBytes(3).toString("hex")}`,
          createdAt: created.toISOString(),
          proposedBy,
          goal: input.goal,
          squad: input.squad,
          status: "pending",
        };
        // Never retire a pending approval until its replacement has been published.
        await atomicWrite(fileFor(proposal.id), `${JSON.stringify(proposal, null, 2)}\n`);
        for (const older of retire) {
          try {
            await unlink(fileFor(older.id));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
            await unlink(fileFor(proposal.id));
            throw error;
          }
        }
        return proposal;
      });
    },
    list,
    get: readPending,
    async update(id, input) {
      if (!PROPOSAL_FILE_RE.test(`${id}.json`)) return undefined;
      await mkdir(dir, { recursive: true });
      return withWriteLock(lockTarget, async () => {
        const proposal = await readPending(id);
        if (!proposal) return undefined;
        const next: SquadProposal = {
          ...proposal,
          ...(input.goal !== undefined ? { goal: input.goal } : {}),
          squad: input.squad,
        };
        storedProposalInputSchema.parse({ goal: next.goal, squad: next.squad });
        if (isDeepStrictEqual(next, proposal)) return proposal;
        await atomicWrite(fileFor(id), `${JSON.stringify(next, null, 2)}\n`);
        return next;
      });
    },
    async resolve(id, status) {
      if (!PROPOSAL_FILE_RE.test(`${id}.json`)) return false;
      await mkdir(dir, { recursive: true });
      return withWriteLock(lockTarget, async () => {
        const proposal = await readPending(id);
        if (!proposal) return false;
        await atomicWrite(fileFor(id), `${JSON.stringify({ ...proposal, status }, null, 2)}\n`);
        return true;
      });
    },
  };
}

/** The pending proposals as the tab lists them, each with a fresh doctor result. */
export async function viewSquadProposals(
  store: SquadProposalStore,
  deps: { registry: SquadRegistry; run?: ClawCommandRunner; hostConfig?: unknown },
): Promise<SquadProposalView[]> {
  const views: SquadProposalView[] = [];
  const pending = await store.list();
  const hostContext = deps.run && pending.length ? await buildDoctorContext(deps.run, { hostConfig: deps.hostConfig }) : undefined;
  for (const proposal of pending) {
    const { errors, warnings } = await evaluateProposal(proposal.squad, {
      registry: deps.registry,
      hostContext,
      allowResume: true,
      ...(deps.hostConfig !== undefined ? { hostConfig: deps.hostConfig } : {}),
    });
    views.push({
      id: proposal.id,
      createdAt: proposal.createdAt,
      proposedBy: proposal.proposedBy,
      goal: proposal.goal,
      squad: proposal.squad,
      doctor: { errors, warnings },
      status: "pending",
    });
  }
  return views;
}
