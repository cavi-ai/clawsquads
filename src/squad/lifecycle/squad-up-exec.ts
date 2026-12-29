// The one provisioning path behind `clawsquads up`: the CLI command and the tab's START SQUAD both run
// `execUp`, so there is no second way to create a squad's members.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation";

import { createAgentsAddRunner } from "../../runners/agents-add-runner.js";
import { commandErrorMessage, type ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { parseJsonOutput } from "../../cli/cli-output.js";
import { addBackingAgents } from "../../profiles/ephemeral/ephemeral-backing.js";
import { listHostAgents, type HostAgent } from "../../host/host-roster.js";
import { checkProvisioning, commitProvisioning, resolveProvisioning, verifyProvisioning } from "./squad-provisioning.js";
import { assertUniqueAgentClaims, type SquadRegistry } from "../squad-registry.js";
import { verifyModelRoutes } from "../routing/model-routing.js";
import { seedSquadDashboard } from "./dashboard-seed.js";
import { createLedgerSampler } from "../../ledger/sampler.js";
import type { Ledger } from "../../ledger/store.js";
import { renderSquadPipeline } from "../../workflow/lobster/lobster-pipeline.js";
import { writeSquadPipelineFile } from "../../workflow/pipeline-file.js";
import { writeMemberNotes } from "../../profiles/member/member-note.js";
import { renderMemberSkill, writeMemberSkill } from "../../profiles/member/member-skill.js";
import { materializeProfilePersona, materializeProfileSkills } from "../../profiles/profile-skills.js";
import { applySquadPlan } from "./squad-apply.js";
import {
  BIND_ALLOWLIST_PENDING_NOTE,
  patchHasPendingBindAllowlist,
  type SquadMemberConfigPatch,
} from "../squad-config-patch.js";
import { listFirstClassMembers, listWorkflows, type SquadManifest } from "../../manifest/squad-manifest.js";
import { resolveMemberWorkspace } from "../../host/member/member-folder.js";
import { buildSquadPlan } from "./squad-plan.js";
import { squadReadiness } from "../health/squad-readiness.js";
import { createHostAgentLister, readSquadStatus, UP_ROSTER_TIMEOUT_MS } from "../health/squad-status.js";
import { createTemplatesAddRunner } from "../../templates/templates-add-runner.js";
import { isRoleRef } from "../../manifest/role-source.js";
import type { SquadStatus } from "../health/squad-status.js";
import { runUp, type UpResult } from "./squad-up.js";
import { fail, failureText } from "../../values.js";

/** `up` and its plan read the host roster with their own bound, longer than a listing's. */
const upRoster = (run: ClawCommandRunner) => createHostAgentLister(run, { timeoutMs: UP_ROSTER_TIMEOUT_MS });

export type UpStamp = { stamped: Record<string, string> } | { stampError: string } | undefined;

export type ExecUpContext = {
  registry: SquadRegistry;
  readHostConfig: () => unknown;
  runClawCommand: ClawCommandRunner;
  mutateConfig: typeof mutateConfigFile;
  canWriteBindAllowlist: (patch: SquadMemberConfigPatch) => Promise<boolean>;
  ledger: Ledger;
  logger: { info: (msg: string) => void };
  /** The operator passed `--acknowledge-template-risk`. */
  acknowledgeTemplateRisk?: boolean;
  approvedBackings?: readonly string[];
  backingReview?: string;
};

function backingReviewDigest(provisioning: ReturnType<typeof resolveProvisioning>): string {
  const { defaultBackend, manifest, missingBackings } = provisioning;
  return createHash("sha256").update(JSON.stringify([
    defaultBackend, manifest.sandbox, missingBackings,
    manifest.ephemerals.filter((profile) => missingBackings.some((entry) => entry.ephemeralId === profile.id)),
  ])).digest("hex");
}

export async function execUp(
  manifestPath: string,
  manifest: SquadManifest,
  ctx: ExecUpContext,
): Promise<{ result: UpResult; stamp: UpStamp }> {
  let applied: Awaited<ReturnType<typeof applySquadPlan>> | undefined;
  const plan = buildSquadPlan(manifest, { manifestDir: path.dirname(manifestPath) });
  const provisioning = resolveProvisioning(manifest, plan, ctx.readHostConfig());
  if (ctx.backingReview !== undefined && ctx.backingReview !== backingReviewDigest(provisioning)) {
    throw new Error("The backing review has changed. Reopen the plan and review the exact identities again.");
  }
  // Only the trusted fully managed path owns new backing creation. Public entry points use
  // execReviewedUp; attachment to an existing host confers no such authority, even internally.
  const approved = ctx.approvedBackings ?? (provisioning.hostBoundary === "fully-managed"
    ? provisioning.backings.map((entry) => entry.agentId)
    : []);
  await checkProvisioning(provisioning, ctx.runClawCommand, ctx.registry, approved);
  const { backings, patch: mountPatch } = provisioning;
  let written: Awaited<ReturnType<typeof commitProvisioning>> | undefined;
  const result = await runUp({
    ensureFiles: async () => {
      applied = await applySquadPlan(plan);
    },
    readStatus: () =>
      readSquadStatus(manifest, {
        listHostAgentIds: upRoster(ctx.runClawCommand),
        manifestDir: path.dirname(manifestPath),
      }),
    addTemplate: createTemplatesAddRunner(ctx.runClawCommand, { acknowledgeTemplateRisk: ctx.acknowledgeTemplateRisk }),
    syncTemplateIdentity: async (id) => {
      const action = applied?.templates.find((entry) => entry.agentId === id);
      const identity = action?.identity;
      if (identity && (identity.name || identity.theme || identity.emoji || identity.avatar)) {
        const set = await ctx.runClawCommand([
          "agents", "set-identity", "--agent", id,
          ...(identity.name ? ["--name", identity.name] : []),
          ...(identity.theme ? ["--theme", identity.theme] : []),
          ...(identity.emoji ? ["--emoji", identity.emoji] : []),
          ...(identity.avatar ? ["--avatar", identity.avatar] : []),
          "--json",
        ]);
        if (set.code !== 0) {
          return fail(`setting template agent identity failed: ${commandErrorMessage(set)}`);
        }
      }
      return { ok: true };
    },
    addAgent: createAgentsAddRunner(ctx.runClawCommand, (id) =>
      applied?.agents.find((action) => action.agentId === id),
    ),
    addBackingAgents: () =>
      addBackingAgents(ctx.runClawCommand, backings, () => listHostAgents(ctx.runClawCommand), approved),
    writeback: async () => {
      if (manifest.modelRouting === "local-only") {
        await verifyModelRoutes(manifest, ctx.runClawCommand, ctx.readHostConfig());
      }
      const writeBindAllowlist = await ctx.canWriteBindAllowlist(mountPatch);
      if (patchHasPendingBindAllowlist(mountPatch) && !writeBindAllowlist) {
        ctx.logger.info(`Note: ${BIND_ALLOWLIST_PENDING_NOTE}`);
      }
      written = await commitProvisioning(provisioning, ctx.mutateConfig, writeBindAllowlist, ctx.registry);
      return written.ids;
    },
    verifyWritten: async () => verifyProvisioning(ctx.runClawCommand, written!),
    writeMemberSkills: async () => {
      // An agent member falls back to its planned workspace when the roster cannot be read; host and
      // template members, whose workspace only the roster knows, are then skipped with the reason below.
      const hostAgents = await listHostAgents(ctx.runClawCommand).catch((): HostAgent[] => []);
      const written: string[] = [];
      const skipped: { id: string; reason: string }[] = [];
      const manifestDir = path.dirname(manifestPath);
      for (const member of listFirstClassMembers(manifest)) {
        const rosterWorkspace = hostAgents.find((agent) => agent.id === member.id)?.workspace;
        let workspace =
          member.source === "agent" ? rosterWorkspace || resolveMemberWorkspace(manifest, member.id) : rosterWorkspace;
        if (!workspace) {
          skipped.push({ id: member.id, reason: "host roster reports no workspace" });
          continue;
        }
        if (member.source === "host") {
          // The roster authorizes the workspace root, including an alias to an existing directory.
          // Use the resolved root for every writer; each still rejects unsafe paths inside it.
          const resolved = await fs.realpath(workspace).catch(() => undefined);
          if (!resolved || !(await fs.stat(resolved).catch(() => undefined))?.isDirectory()) {
            skipped.push({ id: member.id, reason: "host workspace is missing, inaccessible or not a directory" });
            continue;
          }
          workspace = resolved;
        }
        const outcome = await writeMemberSkill(workspace, renderMemberSkill(manifest, member));
        let memberChanged = outcome.state === "created" || outcome.state === "updated";
        if (outcome.state === "refused") skipped.push({ id: member.id, reason: outcome.reason });
        for (const note of await writeMemberNotes(workspace, manifest, member)) {
          if (note.state === "written") memberChanged = true;
          else if (note.state === "refused") skipped.push({ id: `${member.id}:${note.file}`, reason: note.reason ?? `${note.file} was not changed` });
        }
        if (member.skills?.length) {
          const mat = await materializeProfileSkills(workspace, member.skills, { baseDir: manifestDir });
          if (mat.written.length) memberChanged = true;
          for (const s of mat.skipped) {
            skipped.push({ id: `${member.id}:${s.ref}`, reason: s.reason });
          }
        }
        const personaOutcome = await materializeProfilePersona(workspace, member.persona);
        if (personaOutcome.state === "refused") {
          skipped.push({ id: `${member.id}:persona`, reason: personaOutcome.reason });
        } else if (personaOutcome.state !== "unchanged") {
          memberChanged = true;
        }
        if (memberChanged) written.push(member.id);
      }
      for (const backing of backings) {
        const workspace = hostAgents.find((agent) => agent.id === backing.agentId)?.workspace;
        if (!workspace) {
          if (backing.skills?.length || backing.persona) {
            skipped.push({ id: backing.agentId, reason: "host roster reports no workspace" });
          }
          continue;
        }
        let backingChanged = false;
        if (backing.skills?.length) {
          const mat = await materializeProfileSkills(workspace, backing.skills, { baseDir: manifestDir });
          if (mat.written.length) backingChanged = true;
          for (const s of mat.skipped) {
            skipped.push({ id: `${backing.agentId}:${s.ref}`, reason: s.reason });
          }
        }
        const personaOutcome = await materializeProfilePersona(workspace, backing.persona);
        if (personaOutcome.state === "refused") {
          skipped.push({ id: `${backing.agentId}:persona`, reason: personaOutcome.reason });
        } else if (personaOutcome.state !== "unchanged") {
          backingChanged = true;
        }
        if (backingChanged) written.push(backing.agentId);
      }
      return { written, skipped };
    },
    writePipelines: async () => {
      const written: string[] = [];
      const skipped: { id: string; reason: string }[] = [];
      for (const workflow of listWorkflows(manifest)) {
        const file = await writeSquadPipelineFile(manifest.sharedDir, workflow.id, renderSquadPipeline(manifest, workflow));
        if (file.ok) written.push(workflow.id);
        else skipped.push({ id: workflow.id, reason: failureText(file) });
      }
      return { written, skipped };
    },
    writePolicies: async () => written?.policies ?? [],
  });

  let stamp: UpStamp;
  if (!result.failed && result.installedComplete) {
    try {
      const sampler = createLedgerSampler({
        run: ctx.runClawCommand,
        store: ctx.ledger,
        now: () => Date.now(),
        readFile: (filePath) => fs.readFile(filePath),
      });
      stamp = { stamped: await sampler.stampMembers(manifest, manifestPath) };
    } catch (error) {
      stamp = { stampError: formatErrorMessage(error) };
    }
    try {
      const seeded = await seedSquadDashboard({ manifest, run: ctx.runClawCommand });
      if (seeded.ok && seeded.placedWidgets.length > 0) {
        ctx.logger.info(
          `Dashboard: seeded tab "${seeded.tabId}" (${seeded.placedWidgets.join(", ")}) on ${seeded.sessionKey}.`,
        );
      }
    } catch {
      // Best-effort: never fail `squad up` when gateway/board is offline.
    }
  }

  return { result, stamp };
}

export type UpPlanMember = {
  id: string;
  tier: "coordinator" | "specialist";
  source: "agent" | "template" | "host";
  how: "agents add" | `templates add ${string}` | "attach";
  state: "installed" | "missing" | "orphaned";
};

export type UpPlan = {
  readiness: ReturnType<typeof squadReadiness>;
  creationPolicy?: string;
  creationImage?: string;
  members: UpPlanMember[];
  pickerDelta?: number;
  newBackings?: Array<{ id: string; workspace: string; privateMemory: boolean }>;
  backingReview?: string;
  /** Present when the squad has a template member: the host's trust warnings its Add would raise. */
  templateRisk?: { warnings: string[] };
};

/** What `up` would do for each member, read from the same status `runUp` starts from. */
export function planUpMembers(status: SquadStatus): UpPlanMember[] {
  return status.members.map((member) => {
    const how =
      member.source === "host"
        ? ("attach" as const)
        : member.source === "template"
          ? (`templates add ${member.templateSource ?? ""}` as const)
          : ("agents add" as const);
    const orphaned = member.source !== "host" && status.orphaned.includes(member.id);
    const installed =
      member.source === "host" || member.source === "template"
        ? member.agentState === "registered"
        : member.workspaceState === "present" && member.agentState !== "missing";
    return {
      id: member.id,
      tier: member.tier,
      source: member.source,
      how,
      state: orphaned ? "orphaned" : installed ? "installed" : "missing",
    };
  });
}

type TemplateDryRun = { trustWarning?: unknown; actions?: { kind?: unknown; target?: unknown; details?: { ownerAction?: unknown; riskWarning?: unknown } }[] };

/** The host's own `templates add --dry-run` trust warnings for the template members still to be added, plus one for each local Template folder: a gateway-owned Add of a local folder always raises the host's local-project warning, which a dry run does not show. */
async function templateRiskWarnings(run: ClawCommandRunner, status: SquadStatus, plan: UpPlanMember[]): Promise<string[]> {
  const warnings: string[] = [];
  for (const member of status.members) {
    const source = member.templateSource;
    if (member.source !== "template" || !source || isRoleRef(source)) continue;
    if (plan.find((entry) => entry.id === member.id)?.state === "installed") continue;
    if (await fs.stat(path.resolve(source)).then((s) => s.isDirectory(), () => false)) {
      warnings.push(`${member.id}: local Template folder ${path.resolve(source)} is not published to or scanned by ClawHub; review it before it runs`);
    }
    const preview = await run(["templates", "add", source, "--agent-id", member.id, "--dry-run", "--json"]);
    if (preview.code !== 0 && !parseJsonOutput<TemplateDryRun>(preview.stdout)) {
      warnings.push(`${member.id}: templates add --dry-run failed: ${commandErrorMessage(preview)}`);
      continue;
    }
    const parsed = parseJsonOutput<TemplateDryRun>(preview.stdout);
    if (typeof parsed?.trustWarning === "string" && parsed.trustWarning) warnings.push(`${member.id}: ${parsed.trustWarning}`);
    for (const action of parsed?.actions ?? []) {
      if (action.kind === "package" && action.details?.ownerAction === "install" && typeof action.details.riskWarning === "string" && action.details.riskWarning) {
        warnings.push(`${member.id}: ${String(action.target)}: ${action.details.riskWarning}`);
      }
    }
  }
  return warnings;
}

/** The sentence `up` stops with when its result is not a finished squad, or undefined when it is. */
export function upFailureMessage(result: UpResult): string | undefined {
  if (result.failed) {
    return `up stopped at ${result.failed.id}: ${result.failed.error} (installed: ${result.installed.join(", ") || "none"})`;
  }
  if (result.unwritten.length) {
    return `up wrote per-member config for ${result.written.length} member(s) but the host config does not carry: ${result.unwritten.join(", ")} — the host's config writer dropped the entries`;
  }
  if (result.missing.length) {
    return `up finished but ${result.missing.length} member(s) still have no workspace on disk: ${result.missing.join(", ")}`;
  }
  if (result.orphaned.length) {
    return `up finished but the host has no agent for: ${result.orphaned.join(", ")}`;
  }
  return undefined;
}

/** What the tab's START SQUAD calls: the plan without a write, and the same `execUp` the CLI runs. */
export type SquadUpOps = {
  plan(manifestPath: string, manifest: SquadManifest): Promise<UpPlan>;
  run(
    manifestPath: string,
    manifest: SquadManifest,
    options: { acknowledgeTemplateRisk: boolean; approvedBackings?: readonly string[]; backingReview?: string },
  ): Promise<{ result: UpResult; stamp: UpStamp }>;
};

export function execReviewedUp(
  manifestPath: string, manifest: SquadManifest, ctx: ExecUpContext & { approvedBackings: readonly string[] },
) {
  return execUp(manifestPath, manifest, { ...ctx, approvedBackings: ctx.approvedBackings ?? [] });
}

export function createSquadUpOps(ctx: Omit<ExecUpContext, "acknowledgeTemplateRisk" | "approvedBackings" | "backingReview">): SquadUpOps {
  return {
    async plan(manifestPath, manifest) {
      assertUniqueAgentClaims(manifest, ctx.registry);
      const provisioning = resolveProvisioning(manifest, buildSquadPlan(manifest, { manifestDir: path.dirname(manifestPath) }), ctx.readHostConfig());
      const status = await readSquadStatus(manifest, {
        listHostAgentIds: upRoster(ctx.runClawCommand),
        manifestDir: path.dirname(manifestPath),
      });
      const members = planUpMembers(status);
      const hasTemplate = status.members.some((member) => member.source === "template");
      return {
        members,
        ...(provisioning.missingBackings.length && status.members.every((entry) => entry.agentState !== "unknown") ? {
          pickerDelta: status.members.filter((entry) => entry.source !== "host" && entry.agentState === "missing").length +
            provisioning.missingBackings.length,
        } : {}),
        ...(provisioning.missingBackings.length ? {
          newBackings: provisioning.missingBackings.map((entry) => ({
            id: entry.agentId, workspace: entry.workspace, privateMemory: entry.memory === "private",
          })),
          backingReview: backingReviewDigest(provisioning),
        } : {}),
        readiness: squadReadiness(provisioning),
        ...(provisioning.baseline && !provisioning.plugin.policy ? { creationPolicy: provisioning.baseline } : {}),
        ...(provisioning.image && !provisioning.plugin.from ? { creationImage: provisioning.image } : {}),
        ...(hasTemplate ? { templateRisk: { warnings: await templateRiskWarnings(ctx.runClawCommand, status, members) } } : {}),
      };
    },
    run: (manifestPath, manifest, options) =>
      execReviewedUp(manifestPath, manifest, { ...ctx, ...options, approvedBackings: options.approvedBackings ?? [] }),
  };
}
