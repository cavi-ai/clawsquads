// `clawsquads up`: the whole path from a manifest to a running squad, in one idempotent command.
//
// Write the shared files -> create each member that is not installed yet -> write the per-member
// config back -> report what is installed. Creating a member shells out to the host CLI, so
// that side is injected (`addAgent`, `addTemplate`) and this orchestration stays pure and testable.
//
// Idempotent by construction: a member the host roster already knows is skipped, so a re-run after a
// partial install only finishes the rest. A failure stops at the failing member and names who is
// already installed, rather than pressing on and leaving a half-built squad that reads as success.
//
// - `agent` (the default): `agents add`. A workspace the host has forgotten (its config writer once
//   dropped the agent entry) is adopted as is, because the host only seeds missing bootstrap files.
// - `template`: `templates add` on the member's Template source. The host picks the workspace and
//   Add is one-way, so there is nothing to adopt: a registered member is skipped, a missing one added.
// - `host`: never created. It is verified against the roster: registered is `attached`, and anything
//   else stops the run, since this plugin has no path to create or fix a host agent itself.

import type { BackingAgentsResult } from "../../profiles/ephemeral/ephemeral-backing.js";
import type { SquadStatus } from "../health/squad-status.js";
import { failureText, type Failure } from "../../values.js";

export type AddAgentInput = {
  id: string;
  workspace: string;
  /** The workspace exists but the host has no agent: re-register it over the files already there. */
  adoptExistingWorkspace?: boolean;
};

/** Creates one `agent` member with `agents add`. Injected so the orchestration needs no subprocess. */
export type AddAgent = (input: AddAgentInput) => Promise<AddMemberOutcome>;

export type AddMemberOutcome = { ok: true } | Failure;

export type AddTemplateInput = {
  id: string;
  /** Absolute package directory or a ClawHub reference such as `@publisher/slug`. */
  source: string;
};

/** Creates one `template` member with `templates add`. Injected so the orchestration needs no subprocess. */
export type AddTemplate = (input: AddTemplateInput) => Promise<AddMemberOutcome>;

export type RunUpDeps = {
  /** Write the squad's shared directory and files. Idempotent — re-writing an existing tree is fine. */
  ensureFiles: () => Promise<void>;
  /** Current on-disk state: which members have a workspace (are installed) and which do not. */
  readStatus: () => Promise<SquadStatus>;
  /** Create one `agent` member with `agents add`. */
  addAgent: AddAgent;
  /** Create one `template` member with `templates add`. */
  addTemplate: AddTemplate;
  /** Applies the manifest identity to a registered template member, including one left by a retry. */
  syncTemplateIdentity?: (id: string) => Promise<AddMemberOutcome>;
  /** Create the backing agent of each tool-scoped ephemeral the roster lacks (ephemeral-backing.ts). */
  addBackingAgents?: () => Promise<BackingAgentsResult>;
  /** Apply the shared-mount config patch to the host config; returns the member ids written. */
  writeback?: () => Promise<string[]>;
  /** Ids whose per-member config is NOT in the host config after writeback; runs only when writeback did. */
  verifyWritten?: (ids: string[]) => Promise<string[]>;
  /** Writes `<sharedDir>/pipelines/<workflowId>.lobster` for every manifest workflow,
   * overwriting an existing file — the manifest is the source of truth, never the file on disk.
   * Returns the workflow ids written and the ones refused. Skipped when this is omitted. */
  writePipelines?: () => Promise<PipelinesResult>;
  /** Writes OpenShell YAML policies into the plugin state directory and points the host at the baseline. */
  writePolicies?: () => Promise<string[]>;
  /** Materializes manifest-declared `skills` and `persona` (`PERSONA.md`) into member and backing
   * workspaces. Never writes plugin-managed `clawsquads-member` skills or `AGENTS.md`/`IDENTITY.md`
   * sections. Skipped when omitted or a member failed to install. */
  writeMemberSkills?: () => Promise<MemberSkillsResult>;
};

export type MemberSkillsResult = {
  /** Member and backing agent ids whose declared skills or `PERSONA.md` were created, updated, or removed. */
  written: string[];
  /** Members or backings whose declared skills or `PERSONA.md` could not be materialized, with why. */
  skipped: { id: string; reason: string }[];
};

export type PipelinesResult = {
  /** Workflow ids whose pipeline file was written. */
  written: string[];
  /** Workflows whose file was refused, with why (a symlink or hardlink in the shared folder). */
  skipped: { id: string; reason: string }[];
};

export type UpResult = {
  /** Members whose `agents add` or `templates add` ran and succeeded this run. */
  installed: string[];
  /** Members already installed and therefore left untouched. */
  skipped: string[];
  /** Members whose workspace existed with no host agent, re-added with `adoptExistingWorkspace`. */
  adopted: string[];
  /** `source: "host"` members the host roster already registers. Never created. */
  attached: string[];
  /** Set when a member's install failed; the run stopped here. */
  failed?: { id: string; error: string };
  /** Backing agents of tool-scoped ephemerals created this run. */
  backingCreated: string[];
  /** Member ids whose config was written back. Empty when writeback was skipped. */
  written: string[];
  /** Ids `verifyWritten` reports as still missing from the host config after writeback. */
  unwritten: string[];
  /** Workflow ids whose `.lobster` pipeline file was (re)written this run. Empty when
   * writePipelines was skipped, or the squad declares no workflows. */
  pipelinesWritten: string[];
  /** Workflows whose pipeline file was not written, with why. */
  pipelinesSkipped: { id: string; reason: string }[];
  /** Policy file paths written for OpenShell squads. Present when `writePolicies` ran and wrote files. */
  policiesWritten?: string[];
  /** Member and backing agent ids whose declared skills or `PERSONA.md` were written this run. */
  skillsWritten: string[];
  /** Members or backings whose declared skills or `PERSONA.md` were skipped, with why. */
  skillsSkipped: { id: string; reason: string }[];
  /** Whether every member is now installed (nothing missing, nothing failed). */
  installedComplete: boolean;
  /** Members with no workspace on disk after the run — what still stands between here and "up". */
  missing: string[];
  /** Members with a workspace but no host agent after the run — the run did not finish adopting them. */
  orphaned: string[];
  /** Set when the host roster could not be read: every member was treated as known and no orphan was looked for. */
  rosterError?: string;
};

export async function runUp(deps: RunUpDeps): Promise<UpResult> {
  await deps.ensureFiles();
  const status = await deps.readStatus();

  const installed: string[] = [];
  const skipped: string[] = [];
  const adopted: string[] = [];
  const attached: string[] = [];
  let failed: { id: string; error: string } | undefined;

  for (const member of status.members) {
    if (member.source === "host") {
      // This plugin never creates or removes a host-source member: it only checks the roster
      // already has it, then lets writeback carry its config patch same as any other member.
      if (member.agentState === "registered") {
        attached.push(member.id);
      } else if (member.agentState === "missing") {
        failed = { id: member.id, error: `host agent "${member.id}" is not in the roster (agents list)` };
        break;
      } else {
        failed = { id: member.id, error: status.rosterError ?? "host roster unavailable" };
        break;
      }
      continue;
    }
    if (member.source === "template") {
      if (member.agentState === "unknown") {
        failed = { id: member.id, error: status.rosterError ?? "host roster unavailable" };
        break;
      }
      if (member.agentState === "registered") {
        skipped.push(member.id);
      } else {
        const outcome = await deps.addTemplate({ id: member.id, source: member.templateSource ?? "" });
        if (!outcome.ok) {
          failed = { id: member.id, error: failureText(outcome) };
          break;
        }
        installed.push(member.id);
      }
      const identity = await deps.syncTemplateIdentity?.(member.id);
      if (identity?.ok === false) {
        failed = { id: member.id, error: failureText(identity) };
        break;
      }
      continue;
    }
    const install = (adoptExistingWorkspace?: true) =>
      deps.addAgent({ id: member.id, workspace: member.workspace, ...(adoptExistingWorkspace ? { adoptExistingWorkspace } : {}) });
    if (member.workspaceState === "present") {
      if (member.agentState !== "missing") {
        skipped.push(member.id);
        continue;
      }
      // The workspace survived but the host's config writer dropped the agent entry: re-add,
      // telling the installer the workspace is there on purpose.
      const outcome = await install(true);
      if (outcome.ok) {
        adopted.push(member.id);
      } else {
        failed = { id: member.id, error: failureText(outcome) };
        break;
      }
      continue;
    }
    const outcome = await install();
    if (outcome.ok) {
      installed.push(member.id);
    } else {
      failed = { id: member.id, error: failureText(outcome) };
      break;
    }
  }

  // After every member, before writeback: the patch names each backing agent in the members' allowlists.
  let backingCreated: string[] = [];
  if (!failed && deps.addBackingAgents) {
    const backing = await deps.addBackingAgents();
    backingCreated = backing.created;
    if (backing.failed) failed = backing.failed;
  }

  // A partially-installed squad is never written back: the config would claim members that do not exist.
  let written: string[] = [];
  if (!failed && deps.writeback) {
    written = await deps.writeback();
  }

  // The host's config writer can silently drop what it was just told to write (the defect this
  // guards against): re-read the host config after writeback rather than trusting the write call's
  // own exit status.
  const unwritten =
    !failed && written.length > 0 && deps.verifyWritten ? await deps.verifyWritten(written) : [];

  // Same gate as writeback: a partially-installed squad gets no pipeline file either, since a
  // pipeline step names a member that may not exist yet.
  const verifiedConfig = !failed && unwritten.length === 0;
  const pipelines = verifiedConfig && deps.writePipelines ? await deps.writePipelines() : { written: [], skipped: [] };
  const policiesWritten = !failed && deps.writePolicies ? await deps.writePolicies() : [];

  // Same gate again: a member that failed to install has no workspace to write the skill into.
  const memberSkills =
    verifiedConfig && deps.writeMemberSkills ? await deps.writeMemberSkills() : { written: [], skipped: [] };

  // "Up" is observed, not inferred: re-read the disk (and roster) after installing, so an add
  // that exited 0 without leaving a workspace, or without the host registering the agent, is
  // reported as incomplete rather than claimed as success.
  const verified = failed ? status : await deps.readStatus();
  const missing = verified.members
    .filter((member) => member.workspaceState !== "present")
    .map((member) => member.id);
  const orphaned = verified.orphaned;
  const installedComplete =
    !failed && missing.length === 0 && orphaned.length === 0 && unwritten.length === 0;

  return {
    installed,
    skipped,
    adopted,
    attached,
    ...(failed ? { failed } : {}),
    backingCreated,
    written,
    unwritten,
    pipelinesWritten: pipelines.written,
    pipelinesSkipped: pipelines.skipped,
    ...(policiesWritten.length ? { policiesWritten } : {}),
    skillsWritten: memberSkills.written,
    skillsSkipped: memberSkills.skipped,
    installedComplete,
    missing,
    orphaned,
    ...(verified.rosterError ? { rosterError: verified.rosterError } : {}),
  };
}
