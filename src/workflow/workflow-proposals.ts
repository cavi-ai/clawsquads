// Workflow proposals share validation and storage across the CLI (`clawsquads workflow ...`),
// `squad_workflow_propose` agent tool and the tab:
//   - the workflow proposal schema and its clipping of over-long free text,
//   - validateWorkflowProposal: the schema plus the checks only the squad can answer (every runner
//     is a standing member, every `needs` is a step of the same proposal, no cycle),
//   - the pending store: one JSON file per squad in the plugin's own state dir, beside the ledger.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import type { ClawsquadsPluginConfig } from "../config.js";
import { resolveLedgerPath } from "../ledger/store.js";
import type { WorkflowGradePort, WorkflowSuggestionProposal } from "../ledger/ports/workflow-grades.js";
import { atomicWrite, withWriteLock } from "../memory/fact-file.js";
import {
  ephemeralSpawnIssue,
  listFirstClassMembers,
  listProjects,
  listSharedMembers,
  listWorkflows,
  squadWorkflowSchema,
  workflowContextError,
  type SquadManifest,
  type SquadWorkflow,
  type SquadWorkflowStep,
} from "../manifest/squad-manifest.js";
import { findDanglingNeeds, findWorkflowCycle } from "../squad/squad-workflow.js";
import { pathsRelated } from "../squad/method/squad-method-kit.js";
import { authorizedSharedHome, sharedWorkflowProfileError, type SquadRegistry } from "../squad/squad-registry.js";
import { workflowRevision } from "./workflow-run.js";
import { openShellHandoffIssues } from "./artifacts.js";
import { workflowDirTemporaryIssue, workflowTemporaryPathIssues } from "./durable-paths.js";
import { clipText } from "../values.js";

/** The manifest's own caps on the free-text fields of a workflow (squadWorkflowSchema). */
const WORKFLOW_NAME_MAX = 120;
const WORKFLOW_GOAL_MAX = 2000;
const STEP_TITLE_MAX = 120;
const STEP_NOTES_MAX = 2000;

/** A model's length overshoot on a free-text field is clipped, never a reason to refuse an
 * otherwise-good proposal; every other shape problem (wrong type, bad id, unknown key) still
 * reaches squadWorkflowSchema and is refused. */
export function clipWorkflowProposal(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return raw;
  }
  const workflow = { ...(raw as Record<string, unknown>) };
  if (typeof workflow.name === "string") workflow.name = clipText(workflow.name, WORKFLOW_NAME_MAX);
  if (typeof workflow.goal === "string") workflow.goal = clipText(workflow.goal, WORKFLOW_GOAL_MAX);
  if (Array.isArray(workflow.steps)) {
    workflow.steps = workflow.steps.map((step) => {
      if (!step || typeof step !== "object" || Array.isArray(step)) {
        return step;
      }
      const clipped = { ...(step as Record<string, unknown>) };
      if (typeof clipped.title === "string") clipped.title = clipText(clipped.title, STEP_TITLE_MAX);
      if (typeof clipped.notes === "string") clipped.notes = clipText(clipped.notes, STEP_NOTES_MAX);
      return clipped;
    });
  }
  return workflow;
}

/** Proposals use the manifest schema after clipping overlong free text. */
export const workflowProposalSchema = z.preprocess(clipWorkflowProposal, squadWorkflowSchema) as unknown as z.ZodType<
  z.infer<typeof squadWorkflowSchema>
>;

function stepIdAt(raw: unknown, index: number): string | undefined {
  const steps = raw && typeof raw === "object" ? (raw as { steps?: unknown }).steps : undefined;
  const step = Array.isArray(steps) ? (steps[index] as { id?: unknown } | undefined) : undefined;
  return typeof step?.id === "string" ? step.id : undefined;
}

/** A schema issue as one line that names the step id and field when the issue sits inside a step. */
function schemaIssueLine(raw: unknown, issue: z.ZodIssue): string {
  const [head, index, field] = issue.path;
  if (head === "steps" && typeof index === "number") {
    const id = stepIdAt(raw, index);
    const where = id ? `step ${JSON.stringify(id)}` : `step #${index + 1}`;
    return field !== undefined ? `${where} ${String(field)}: ${issue.message}` : `${where}: ${issue.message}`;
  }
  return issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message;
}

export type WorkflowProposalValidation = { ok: true; workflow: SquadWorkflow } | { ok: false; errors: string[] };

const COMPACT_DATE_STAMP_RE = /(?:^|[^a-z0-9])20\d{6}(?=$|[^a-z0-9])/i;
const ISO_DATE_STAMP_RE = /(?:^|[^a-z0-9])20\d{2}-\d{2}-\d{2}(?=$|[^a-z0-9])/i;
const BATCH_CONTEXT_RE = /(?:^|[^a-z0-9])(?:pipeline|run|batch|shift)(?=$|[^a-z0-9])/i;
const SHIFT_SUFFIX_RE = /(?:^|[-_\s])s\d+(?=$|[^a-z0-9])/i;
const SHIFT_WORD_RE = /(?:^|[^a-z0-9])shift[-_\s]?\d+(?=$|[^a-z0-9])/i;
const COLON_RUN_PAREN_RE = /:\s*run\s*\(/i;

/**
 * Flags ephemeral single-run, dated, or shift-stamped workflow IDs or display names.
 * Only checked when creating a new workflow ID so existing saved workflows remain editable.
 */
export function perRunWorkflowStampIssue(workflow: Pick<SquadWorkflow, "id" | "name">): string | undefined {
  const fields = [workflow.id, workflow.name ?? ""].filter(Boolean);
  const hasBatchWord = fields.some((text) => BATCH_CONTEXT_RE.test(text));
  const stamped = fields.some(
    (text) =>
      COMPACT_DATE_STAMP_RE.test(text) ||
      ISO_DATE_STAMP_RE.test(text) ||
      SHIFT_WORD_RE.test(text) ||
      COLON_RUN_PAREN_RE.test(text) ||
      (hasBatchWord && SHIFT_SUFFIX_RE.test(text)),
  );
  if (!stamped) return undefined;
  return (
    `workflow ${JSON.stringify(workflow.id)}${workflow.name ? ` (${JSON.stringify(workflow.name)})` : ""} ` +
    "uses a per-run, dated, or shift-stamped identifier; update the reusable workflow by its existing id instead and start each run with squad_workflow_run"
  );
}

const WORKFLOW_NAME_STOPWORDS = new Set(["the", "a", "an", "nonstop", "workflow", "new"]);

function normalizeWorkflowNameStem(name: string | undefined): string {
  if (!name) return "";
  return name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0 && !WORKFLOW_NAME_STOPWORDS.has(token) && !/^v\d+$/.test(token))
    .join(" ");
}

const stepBindingKey = (step: SquadWorkflowStep): string => `${step.runner}::${step.ephemeral ?? ""}`;

function isOrderedSubsequence(shorter: readonly string[], longer: readonly string[]): boolean {
  let i = 0;
  for (let j = 0; j < longer.length && i < shorter.length; j += 1) {
    if (longer[j] === shorter[i]) i += 1;
  }
  return i === shorter.length;
}

function normalizedStepTitleOverlap(a: readonly SquadWorkflowStep[], b: readonly SquadWorkflowStep[]): number {
  const normalize = (title: string) => title.toLowerCase().replace(/[0-9]+/g, "#").replace(/[^a-z0-9#\s]+/g, " ").replace(/\s+/g, " ").trim();
  const setA = new Set(a.map((step) => normalize(step.title)).filter(Boolean));
  const setB = new Set(b.map((step) => normalize(step.title)).filter(Boolean));
  if (!setA.size || !setB.size) return 0;
  let hits = 0;
  for (const title of setA) {
    if (setB.has(title)) hits += 1;
  }
  return hits / Math.min(setA.size, setB.size);
}

/**
 * Finds an existing saved workflow in the same squad/project whose name stem or step bindings
 * closely match a brand-new workflow proposal, so agents update in place instead of duplicating.
 */
export function findOverlappingSavedWorkflow(manifest: SquadManifest, candidate: SquadWorkflow): SquadWorkflow | undefined {
  const saved = listWorkflows(manifest);
  if (saved.some((workflow) => workflow.id === candidate.id)) return undefined;
  const candidateProject = candidate.project ?? "";
  const candidateStem = normalizeWorkflowNameStem(candidate.name ?? candidate.id);
  const coordId = manifest.coordinator.id;
  const isSpecialistOrEphemeral = (step: SquadWorkflowStep) => step.runner !== coordId || Boolean(step.ephemeral);
  const candBindings = new Set(candidate.steps.filter(isSpecialistOrEphemeral).map(stepBindingKey));
  const candSeq = candidate.steps.map(stepBindingKey);

  for (const existing of saved) {
    if ((existing.project ?? "") !== candidateProject) continue;
    const existingStem = normalizeWorkflowNameStem(existing.name ?? existing.id);
    if (candidateStem && existingStem && candidateStem === existingStem) return existing;
    if (candidate.steps.length < 2 || existing.steps.length < 2) continue;
    if (normalizedStepTitleOverlap(candidate.steps, existing.steps) < 0.6) continue;

    const existBindings = new Set(existing.steps.filter(isSpecialistOrEphemeral).map(stepBindingKey));
    if (candBindings.size > 0 && existBindings.size > 0) {
      let intersection = 0;
      for (const binding of candBindings) {
        if (existBindings.has(binding)) intersection += 1;
      }
      const containment = intersection / Math.min(candBindings.size, existBindings.size);
      const union = candBindings.size + existBindings.size - intersection;
      const jaccard = union > 0 ? intersection / union : 0;
      if (containment >= 0.6 || jaccard >= 0.6) return existing;
    }

    const existSeq = existing.steps.map(stepBindingKey);
    const [shorter, longer] = candSeq.length <= existSeq.length ? [candSeq, existSeq] : [existSeq, candSeq];
    if (longer.length - shorter.length <= 2 && isOrderedSubsequence(shorter, longer)) return existing;
  }
  return undefined;
}

/**
 * The one validation a workflow proposal passes before it is stored or shown for approval. Every
 * error names the step id and the field it is about.
 */
export function validateWorkflowProposal(manifest: SquadManifest, raw: unknown, hostConfig?: unknown, registry?: Pick<SquadRegistry, "byMember">, options?: { repairingPaths?: boolean }): WorkflowProposalValidation {
  const parsed = workflowProposalSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((issue) => schemaIssueLine(raw, issue)) };
  }
  const workflow = parsed.data;
  const errors: string[] = [];
  if (!listWorkflows(manifest).some((existing) => existing.id === workflow.id)) {
    const stampIssue = perRunWorkflowStampIssue(workflow);
    if (stampIssue) errors.push(stampIssue);
  }
  if (workflow.steps.length === 0) {
    errors.push("steps: a workflow needs at least one step");
  }
  const standing = new Map(listFirstClassMembers(manifest).map((member) => [member.id, member]));
  const shared = new Set(listSharedMembers(manifest).map((ref) => ref.id));
  const ephemerals = new Map(manifest.ephemerals.map((ephemeral) => [ephemeral.id, ephemeral]));
  for (const step of workflow.steps) {
    const contextError = workflowContextError(step, manifest.ephemerals);
    if (contextError) errors.push(`step ${JSON.stringify(step.id)} ephemeralMode: ${contextError}`);
    if (step.ephemeral && !ephemerals.has(step.ephemeral)) {
      errors.push(`step ${JSON.stringify(step.id)} ephemeral: ${JSON.stringify(step.ephemeral)} is not declared in squad ${manifest.id}`);
    }
    const profile = step.ephemeral ? ephemerals.get(step.ephemeral) : undefined;
    const issue = profile && ephemeralSpawnIssue(profile, standing.get(step.runner));
    if (issue) errors.push(`step ${JSON.stringify(step.id)} runner: ${issue}`);
    if (standing.has(step.runner)) {
      continue;
    }
    if (shared.has(step.runner)) {
      const profileError = sharedWorkflowProfileError(manifest, step);
      if (profileError) errors.push(profileError);
      if (!authorizedSharedHome(registry, manifest, step.runner)) {
        errors.push(`step ${JSON.stringify(step.id)} runner: ${JSON.stringify(step.runner)} is not authorized to run for squad ${manifest.id}`);
      }
      continue;
    }
    errors.push(
      ephemerals.has(step.runner)
        ? `step ${JSON.stringify(step.id)} runner: ${JSON.stringify(step.runner)} is an ephemeral profile; ephemerals cannot run a Workboard card`
        : `step ${JSON.stringify(step.id)} runner: ${JSON.stringify(step.runner)} is not a standing member of squad ${manifest.id} (members: ${[...standing.keys()].join(", ")})`,
    );
  }
  for (const { stepIndex, message } of openShellHandoffIssues(manifest, workflow, hostConfig, registry)) {
    errors.push(`step ${JSON.stringify(workflow.steps[stepIndex]!.id)}: ${message}`);
  }
  if (workflow.dir) {
    if (!path.isAbsolute(workflow.dir)) {
      errors.push(`dir: workflow ${JSON.stringify(workflow.id)} dir must be an absolute path`);
    } else if (pathsRelated(workflow.dir, manifest.privateRoot)) {
      errors.push(`dir: workflow ${JSON.stringify(workflow.id)} dir ${workflow.dir} overlaps privateRoot ${manifest.privateRoot}`);
    }
  }
  if (!options?.repairingPaths) {
    const dirIssue = workflowDirTemporaryIssue(workflow);
    if (dirIssue) errors.push(dirIssue);
    for (const issue of workflowTemporaryPathIssues(manifest, workflow)) errors.push(issue.message);
  }
  for (const dangling of findDanglingNeeds(workflow.steps)) {
    errors.push(
      `step ${JSON.stringify(dangling.stepId)} needs: ${dangling.missing.map((id) => JSON.stringify(id)).join(", ")} ${
        dangling.missing.length === 1 ? "is" : "are"
      } not a step of this proposal`,
    );
  }
  const cycle = findWorkflowCycle(workflow.steps);
  if (cycle) {
    errors.push(`step ${JSON.stringify(cycle[0])} needs: dependency cycle ${cycle.join(" -> ")}`);
  }
  if (workflow.project && !listProjects(manifest).some((project) => project.id === workflow.project)) {
    errors.push(`project: ${JSON.stringify(workflow.project)} is not in squad ${manifest.id}'s projects`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, workflow };
}

// ---------------------------------------------------------------------------------------------
// The pending store.

/** At most this many pending proposals per squad. The manifest holds at most 16 workflows, and an
 * operator reviews proposals one by one in the tab: eight is a backlog a person can clear, and a
 * ninth distinct id is refused (never an older, unreviewed proposal silently dropped) until one is
 * approved, rejected or withdrawn. A repeat id replaces its own entry and never counts twice. */
export const PENDING_PROPOSALS_MAX = 8;
/** Size limit for one stored workflow proposal, including its artifact paths and notes. */
export const PENDING_PROPOSAL_MAX_BYTES = 96 * 1024;
/** A pending file larger than this is treated as unreadable (it cannot be one this store wrote). */
const PENDING_FILE_MAX_BYTES = PENDING_PROPOSALS_MAX * PENDING_PROPOSAL_MAX_BYTES + 64 * 1024;
const SQUAD_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

type AuditSource = { gradeId: string; suggestionId: string; sourceRevision: string };

export type PendingWorkflowProposal = {
  workflow: SquadWorkflow;
  /** Saved workflow observed before a direct write failed. Null means it was a creation. */
  retryFrom?: string | null;
  audit?: { gradeId: string; suggestionId: string; proposal: WorkflowSuggestionProposal };
  /** The agent that submitted it, when the caller knew. */
  submittedBy?: string;
  /** ISO timestamp of the (latest) submission for this workflow id. */
  submittedAt: string;
};

/** Pin a pending entry across a manifest write. New submissions may reuse a workflow id. */
export function proposalDigest(entry: PendingWorkflowProposal): string {
  return createHash("sha256").update(JSON.stringify(entry)).digest("hex");
}

/** Audit entries already carry the ledger's unique ID. Pin other entries by their complete submission. */
export function workflowProposalId(entry: PendingWorkflowProposal): string {
  return entry.audit?.proposal.id ?? proposalDigest(entry);
}

export type WorkflowProposalStore = {
  /** Newest first. A missing, oversized or unparseable file reads as none. */
  list: (squadId: string) => Promise<PendingWorkflowProposal[]>;
  /** Keeps the selected proposal pending for the duration of a manifest write. */
  withPending: <T>(
    squadId: string,
    digest: string,
    write: (remove: (decision?: { saved?: SquadWorkflow }) => Promise<boolean>) => Promise<T>,
  ) => Promise<T | undefined>;
  /** Stores (or replaces, by workflow id) a proposal the caller already validated. */
  put: (
    squadId: string,
    workflow: SquadWorkflow,
    submittedBy?: string,
    source?: AuditSource | { retryFrom: string | null },
    /** For a failed direct save, replace only the observed proposal. Null requires an empty slot. */
    expectedProposalId?: string | null,
  ) => Promise<{ ok: true; entry: PendingWorkflowProposal } | { ok: false; errors: string[] }>;
  /** Test the caller's selection under the same lock that removes the entry. */
  remove: (squadId: string, workflowId: string, decision?: {
    only?: (entry: PendingWorkflowProposal) => boolean;
    proposalId?: string;
    saved?: SquadWorkflow;
    superseded?: boolean;
  }) => Promise<boolean>;
};

/** `<ledger dir>/workflow-proposals`: the plugin's own state dir, beside the ledger. */
export function resolveWorkflowProposalsDir(config: Pick<ClawsquadsPluginConfig, "ledgerPath">): string {
  return path.join(path.dirname(resolveLedgerPath({ ledgerPath: config.ledgerPath })), "workflow-proposals");
}

function isPendingEntry(value: unknown): value is PendingWorkflowProposal {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<PendingWorkflowProposal>;
  const workflow = entry.workflow as { id?: unknown } | undefined;
  const audit = entry.audit;
  return (
    (entry.retryFrom === undefined || entry.retryFrom === null || typeof entry.retryFrom === "string") &&
    (audit === undefined || (!!audit && typeof audit.gradeId === "string" && typeof audit.suggestionId === "string" &&
      typeof audit.proposal?.id === "string" && typeof audit.proposal.revision === "string" &&
      typeof audit.proposal.sourceRevision === "string")) &&
    typeof entry.submittedAt === "string" &&
    (entry.submittedBy === undefined || typeof entry.submittedBy === "string") &&
    !!workflow &&
    typeof workflow === "object" &&
    typeof workflow.id === "string"
  );
}

export function createWorkflowProposalStore(
  dir: string,
  now: () => Date = () => new Date(),
  ledger?: WorkflowGradePort,
): WorkflowProposalStore {
  const fileFor = (squadId: string): string | undefined =>
    SQUAD_ID_RE.test(squadId) ? path.join(dir, `${squadId}.json`) : undefined;

  const readEntries = async (file: string, mode: "list" | "write") => {
    try {
      if ((await stat(file)).size > PENDING_FILE_MAX_BYTES) return undefined;
      const raw = await readFile(file, "utf8");
      const parsed = JSON.parse(raw) as { pending?: unknown };
      if (!Array.isArray(parsed.pending)) return undefined;
      const entries = parsed.pending.filter(isPendingEntry);
      // The panel can show surviving entries, but a rewrite would lose the rest.
      if (mode === "write" && entries.length !== parsed.pending.length) return undefined;
      return { entries, raw };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { entries: [], raw: undefined };
      return undefined;
    }
  };

  const writeEntries = async (file: string, entries: PendingWorkflowProposal[], previous: string | undefined, confirm: () => boolean) => {
    const raw = `${JSON.stringify({ pending: entries })}\n`;
    if (Buffer.byteLength(raw) > PENDING_FILE_MAX_BYTES) return undefined;
    await atomicWrite(file, raw);
    let accepted = false;
    try {
      accepted = confirm();
      return accepted;
    } finally {
      if (!accepted) {
        if (previous === undefined) await unlink(file);
        else await atomicWrite(file, previous);
      }
    }
  };

  const byNewest = (entries: PendingWorkflowProposal[]) =>
    [...entries].sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));

  function mark(squadId: string, entry: PendingWorkflowProposal, state: "proposed" | "superseded" | "applied" | "dismissed"): boolean {
    if (!entry.audit) return true;
    const { gradeId, suggestionId, proposal } = entry.audit;
    const grade = ledger?.getWorkflowGrade(gradeId);
    if (grade?.squad !== squadId || grade.workflow !== entry.workflow.id) return false;
    return Boolean(ledger?.setGradeSuggestionStatus(gradeId, suggestionId, state, proposal));
  }

  return {
    async list(squadId) {
      const file = fileFor(squadId);
      return file ? byNewest((await readEntries(file, "list"))?.entries ?? []) : [];
    },
    async withPending(squadId, digest, write) {
      const file = fileFor(squadId);
      if (!file) return undefined;
      return withWriteLock(file, async () => {
        const current = await readEntries(file, "write");
        const matched = current?.entries.find((entry) => proposalDigest(entry) === digest);
        if (!current || !matched) return undefined;
        return write(async (decision) => {
          const latest = await readEntries(file, "write");
          const entry = latest?.entries.find((item) => item.workflow.id === matched.workflow.id && proposalDigest(item) === digest);
          if (!latest || !entry) return false;
          const kept = latest.entries.filter((item) => item !== entry);
          const confirmed = await writeEntries(file, kept, latest.raw, () => {
            if (!entry.audit) return true;
            const status = decision?.saved
              ? workflowRevision(decision.saved) === entry.audit.proposal.revision ? "applied" : "superseded"
              : "dismissed";
            return mark(squadId, entry, status);
          });
          return confirmed ?? false;
        });
      });
    },
    async put(squadId, workflow, submittedBy, source, expectedProposalId) {
      const file = fileFor(squadId);
      if (!file) return { ok: false, errors: [`squad id ${JSON.stringify(squadId)} is not a valid squad id`] };
      const entry: PendingWorkflowProposal = {
        workflow,
        ...(source && "retryFrom" in source ? { retryFrom: source.retryFrom } : source ? { audit: {
          gradeId: source.gradeId,
          suggestionId: source.suggestionId,
          proposal: { id: randomUUID(), sourceRevision: source.sourceRevision, revision: workflowRevision(workflow) },
        } } : {}),
        ...(submittedBy ? { submittedBy } : {}),
        submittedAt: now().toISOString(),
      };
      if (Buffer.byteLength(JSON.stringify(entry), "utf8") > PENDING_PROPOSAL_MAX_BYTES) {
        return { ok: false, errors: [`workflow ${JSON.stringify(workflow.id)}: proposal is larger than ${PENDING_PROPOSAL_MAX_BYTES} bytes`] };
      }
      await mkdir(dir, { recursive: true });
      return withWriteLock(file, async () => {
        const current = await readEntries(file, "write");
        if (!current) return { ok: false as const, errors: [`Cannot safely read pending workflow proposals for ${squadId}.`] };
        const { entries } = current;
        const previous = entries.find((existing) => existing.workflow.id === workflow.id);
        if (expectedProposalId !== undefined && expectedProposalId !== (previous ? workflowProposalId(previous) : null)) {
          return { ok: false as const, errors: ["The pending workflow proposal changed while saving. Review the current proposal before submitting again."] };
        }
        const others = entries.filter((existing) => existing.workflow.id !== workflow.id);
        if (others.length >= PENDING_PROPOSALS_MAX) {
          return {
            ok: false as const,
            errors: [
              `squad ${squadId} already has ${others.length} pending workflow proposals (${others
                .map((existing) => existing.workflow.id)
                .join(", ")}); the operator approves or rejects one in the tab, or \`clawsquads workflow withdraw\` removes one`,
            ],
          };
        }
        const confirmed = await writeEntries(file, [...others, entry], current.raw, () => mark(squadId, entry, "proposed"));
        if (confirmed === undefined) {
          return { ok: false as const, errors: [`Pending workflow proposals for ${squadId} exceed the file size limit.`] };
        }
        if (!confirmed) {
          return { ok: false as const, errors: ["The audited suggestion is no longer pending."] };
        }
        if (previous?.audit) mark(squadId, previous, "superseded");
        return { ok: true as const, entry };
      });
    },
    async remove(squadId, workflowId, decision) {
      const file = fileFor(squadId);
      if (!file) return false;
      return withWriteLock(file, async () => {
        const saved = await readEntries(file, "write");
        if (!saved) return false;
        const { entries } = saved;
        const current = entries.find((entry) => entry.workflow.id === workflowId);
        if (!current || (decision?.only && !decision.only(current))) return false;
        if (decision?.proposalId !== undefined && decision.proposalId !== workflowProposalId(current)) return false;
        const kept = entries.filter((existing) => existing !== current);
        const confirmed = await writeEntries(file, kept, saved.raw, () => {
          if (!current.audit) return true;
          const status = decision?.saved
            ? workflowRevision(decision.saved) === current.audit.proposal.revision ? "applied" : "superseded"
            : decision?.superseded ? "superseded" : "dismissed";
          return mark(squadId, current, status);
        });
        return confirmed ?? false;
      });
    },
  };
}

/** A pending proposal as the tab shows it: with the validation errors it has against the squad's
 * current manifest (a runner removed since it was submitted), so the tab shows the errors instead
 * of an Approve button. */
export type PendingWorkflowView = PendingWorkflowProposal & { proposalId: string; errors: string[] };

export function viewPendingProposals(manifest: SquadManifest, pending: PendingWorkflowProposal[], hostConfig?: unknown, registry?: Pick<SquadRegistry, "byMember">): PendingWorkflowView[] {
  return pending.map((entry) => {
    const checked = validateWorkflowProposal(manifest, entry.workflow, hostConfig, registry);
    return { ...entry, proposalId: workflowProposalId(entry), errors: checked.ok ? [] : checked.errors };
  });
}

function summarizeStepDiff(prev: SquadWorkflowStep, next: SquadWorkflowStep): string[] {
  const diffs: string[] = [];
  if (prev.title !== next.title) diffs.push(`title "${prev.title}" → "${next.title}"`);
  if (prev.runner !== next.runner) diffs.push(`runner ${prev.runner} → ${next.runner}`);
  const prevNeeds = (prev.needs ?? []).join(", ");
  const nextNeeds = (next.needs ?? []).join(", ");
  if (prevNeeds !== nextNeeds) diffs.push(`needs [${prevNeeds || "none"}] → [${nextNeeds || "none"}]`);
  if (prev.notes !== next.notes) diffs.push(next.notes ? "instructions updated" : "instructions removed");
  if (prev.priority !== next.priority) diffs.push(`priority ${prev.priority ?? "default"} → ${next.priority ?? "default"}`);
  if (prev.ephemeral !== next.ephemeral || prev.ephemeralMode !== next.ephemeralMode) {
    diffs.push(`profile ${describeStepProfile(prev) ?? "none"} → ${describeStepProfile(next) ?? "none"}`);
  }
  if (JSON.stringify(prev.inputs ?? []) !== JSON.stringify(next.inputs ?? [])) diffs.push(next.inputs?.length ? "inputs updated" : "inputs removed");
  if (JSON.stringify(prev.outputs ?? []) !== JSON.stringify(next.outputs ?? [])) diffs.push(next.outputs?.length ? "outputs updated" : "outputs removed");
  if (prev.check !== next.check) diffs.push(next.check ? "check updated" : "check removed");
  if ((prev.approval?.prompt ?? "") !== (next.approval?.prompt ?? "")) {
    diffs.push(next.approval ? (prev.approval ? "approval prompt updated" : "added approval gate") : "REMOVED approval gate");
  }
  return diffs;
}

function describeStepProfile(step: SquadWorkflowStep): string | undefined {
  return step.ephemeral && `${step.ephemeral} (${step.ephemeralMode ?? "delegate"})`;
}

/** Human-readable workflow change summary for native OpenClaw approvals and notices. */
export function formatWorkflowProposalDetail(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  previous?: SquadWorkflow,
  submittedBy?: string,
): string {
  const lines = [
    `${previous ? "Update" : "Create"} workflow "${workflow.name ?? workflow.id}" (${workflow.id}) in squad ${manifest.name ?? manifest.id}`,
  ];
  if (submittedBy) lines.push(`Submitted by: ${submittedBy}`);
  if (workflow.goal) lines.push(`Goal: ${workflow.goal}`);
  if (workflow.project) lines.push(`Project: ${workflow.project}`);
  if (workflow.engine) lines.push(`Engine: ${workflow.engine}`);
  if (previous) {
    const prevById = new Map(previous.steps.map((s) => [s.id, s]));
    const nextById = new Map(workflow.steps.map((s) => [s.id, s]));
    const changes: string[] = [];
    if (previous.name !== workflow.name) changes.push(workflow.name ? "Workflow name updated" : "Workflow name removed");
    if (previous.goal !== workflow.goal) changes.push(workflow.goal ? "Goal updated" : "Goal removed");
    if (previous.project !== workflow.project) changes.push(`Project ${previous.project ?? "squad-wide"} → ${workflow.project ?? "squad-wide"}`);
    if (previous.engine !== workflow.engine) changes.push(`Engine ${previous.engine ?? "default"} → ${workflow.engine ?? "default"}`);
    for (const step of workflow.steps) {
      const old = prevById.get(step.id);
      if (!old) changes.push(`+ step "${step.id}" (${step.runner}): ${step.title}`);
      else {
        const diffs = summarizeStepDiff(old, step);
        if (diffs.length) changes.push(`~ step "${step.id}": ${diffs.join("; ")}`);
      }
    }
    for (const step of previous.steps) {
      if (!nextById.has(step.id)) changes.push(`- step "${step.id}": ${step.title}`);
    }
    if (changes.length) lines.push("", "Changes:", ...changes.map((c) => `- ${c}`));
  }
  lines.push("", "Steps:");
  workflow.steps.forEach((step, idx) => {
    const tags = [
      step.needs?.length ? `after ${step.needs.join(", ")}` : undefined,
      step.inputs?.length ? `inputs: ${step.inputs.join(", ")}` : undefined,
      step.outputs?.length ? `outputs: ${step.outputs.join(", ")}` : undefined,
      step.check ? `verify: ${step.check}` : undefined,
      step.priority ? `priority: ${step.priority}` : undefined,
      step.ephemeral ? `profile: ${describeStepProfile(step)}` : undefined,
      step.approval ? `approval gate: ${step.approval.prompt}` : undefined,
    ].filter(Boolean);
    lines.push(`${idx + 1}. ${step.title} (${step.runner})${tags.length ? ` [${tags.join("; ")}]` : ""}`);
    if (step.notes) lines.push(`   Instructions: ${JSON.stringify(step.notes)}`);
  });
  return lines.join("\n");
}
