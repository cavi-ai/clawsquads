// What every rule of the team method shares: the finding and context types, and the helpers the rules call.
import path from "node:path";

import type { HostAgent } from "../../host/host-roster.js";
import type { ModelFact } from "../../host/catalog/model-catalog.js";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";

export type DoctorSeverity = "error" | "warn";

export type DoctorFinding = {
  code: string;
  severity: DoctorSeverity;
  /** Dotted manifest path the finding points at (`specialists.0.domain`), or "" for the whole squad. */
  path: string;
  message: string;
  fix?: string;
};

export type DoctorContext = {
  /** The host roster. Absent skips every host rule. */
  hostAgents?: HostAgent[];
  /** `agents.entries.<id>.sandbox.mode` per host-source member. Absent skips `host-unsandboxed`. */
  hostSandboxModes?: Record<string, string>;
  /**
   * `agents.entries.<id>.subagents.allowAgents` as the host config holds it: the array when the
   * host sets one, `undefined` for an agent that sets none. Absent (the whole field) skips
   * `host-coordinator-undelegated` — an unread host is never evidence of a missing allowlist.
   */
  hostDelegation?: Record<string, string[] | undefined>;
  /** The host model catalog. Absent skips the model rules. */
  models?: Pick<ModelFact, "key" | "available">[];
  /** Extended host model catalog with `local` flags for diversity and cost-fit rules. */
  modelsFull?: ModelFact[];
  /** Agent id that authored a squad proposal, used by `proposer-excluded` and `host-agent-unrelated`. */
  proposedBy?: string;
  /** Whether the host's `plugins.entries.openshell.config.policy` file exists on disk. */
  openshellPolicyExists?: boolean;
  /** The error code when that file is there but cannot be read. It is then never reported as missing. */
  openshellPolicyUnreadable?: string;
  /** Local validation failure before the OpenShell CLI can lint the creation policy. */
  openshellCreationPolicyError?: string;
  /** Lint failure output when `plugins.entries.openshell.config.policy` fails `openshell policy lint`. */
  openshellPolicyLintError?: string;
  /** Path of the no-network policy ClawSquads writes for new sandboxes. */
  openshellBaselinePath?: string;
  /** Sessions whose member policy the gateway could not apply. */
  openshellUnapplied?: { agentId: string; sessionKey: string; error: string; at: number }[];
  /** Host agent id -> whether its workspace directory exists on disk. */
  agentWorkspaceExists?: Record<string, boolean>;
  /** A proposal's new members will be provisioned after approval. */
  pendingProvisioning?: boolean;
  /** Template references already declared for members of this squad in the registry. */
  registeredTemplates?: Record<string, string>;
  /** The squads home. Absent skips `dirs-outside-home`. */
  squadsDir?: string;
  /** Ids of every other squad in the registry; set on create paths. */
  otherSquadIds?: string[];
  /** Native agent id (standing or backing) → squad id, for every other squad. */
  otherSquadMembers?: Record<string, string>;
  /** Host fetches that failed while building this context. Each becomes one warning. */
  hostErrors?: string[];
  /** What the doctor could learn about this squad's Workboard board. Absent skips `board-sync`. */
  board?: {
    /** Whether Workboard has any record of this board at all — an id `workboard.boards.list`
     * returns, whether from an explicit upsert or merely from having at least one card. False means
     * no board has ever been created for this squad. */
    exists: boolean;
    /** The board's current name, when one was ever set. Workboard creates a board implicitly the
     * first time a card names it, with no name of its own (`buildBoardUpsert`'s best-effort naming
     * can also simply not have run yet) — so `exists: true` with `name` absent is a normal,
     * unremarkable state, never "no board exists". */
    name?: string;
    /** Every agent id currently assigned to a non-archived card on this board. */
    cardAssignees: string[];
  };
  /** Project path → whether it exists as a directory, or the error code when it cannot be read, probed by
   * `probeProjectDirs`. Absent skips `workflow-project-missing`. */
  projectDirs?: Record<string, boolean | { unreadable: string }>;
  /** Resolved skill status per ephemeral id (`ephemerals[i].id`), probed by `probeEphemeralSkills`. */
  ephemeralSkills?: Record<string, {
    missing: Array<{ ref: string; reason: string }>;
    driftedTools: Array<{ ref: string; tools: string[] }>;
  }>;
  /** What the doctor could learn about this squad's on-disk memory tree. Absent skips `memory-sync`. */
  memoryTree?: {
    /** Whether the resolved memory directory (`resolveSquadMemoryDir`) exists at all. */
    dirExists: boolean;
    /** The error code when the tree is on disk but cannot be read. */
    unreadable?: string;
    /** Member ids that own at least one fact file anywhere under the tree. */
    memberIdsOnDisk: string[];
  };
  /** `plugins.entries.clawsquads.hooks` as `openclaw config get plugins.entries.clawsquads.hooks
   * --json` reads it — the host's own gate on this plugin's Workshop/skill hooks.
   * Absent skips `hooks-consent-missing`: an unread host config is never evidence of a missing
   * consent flag. */
  hostPluginHooks?: { allowConversationAccess?: boolean; allowPromptModification?: boolean };
  /** The host config object (`api.config`). Absent skips the OpenShell and sandbox-tool rules. */
  hostConfig?: unknown;
};

/** What a rule returns: the finding minus the code and severity the table supplies. */
export type RuleFinding = Pick<DoctorFinding, "path" | "message" | "fix">;

export type MethodRule = {
  code: string;
  severity: DoctorSeverity;
  /** One line, positive form, for `squad_catalog` and the docs. */
  summary: string;
  check: (manifest: SquadManifest, ctx: DoctorContext) => RuleFinding[];
};

export const REVIEW_ROLE = /review|qa|critic|audit/i;
export const REVIEW_STEP = /review|qa|critic|audit|\bcheck\b/i;
export const ROUTINE_ROLE = /inbox|record|receipt|clip|filing|triage|scrape|log|archive/i;
export const HEAVY_MODEL_RE = /(?:^|\/)(?:claude-opus|gpt-6|o1\b|o3\b|.*-ultra|.*-max)/i;
export const LIGHT_MODEL_RE = /(?:flash|haiku|mini|hydrogen|lite|nano)/i;

export function pathsRelated(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return inside(ra, rb) || inside(rb, ra);
}

/** Index in `listFirstClassMembers` order → manifest path prefix. */
export function memberPath(index: number): string {
  return index === 0 ? "coordinator" : `specialists.${index - 1}`;
}

/** True when `child` is `parent` or lies under it. */
export function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  if (rel === "") return true;
  return !path.isAbsolute(rel) && rel.split(path.sep)[0] !== "..";
}

export function hostIds(ctx: DoctorContext): Set<string> | undefined {
  return ctx.hostAgents ? new Set(ctx.hostAgents.map((agent) => agent.id)) : undefined;
}

/**
 * True when every first-class member (coordinator + specialists) is `source: "host"` — a squad built straight
 * from the roster rather than one this plugin provisions. Its members already have a role
 * (whatever the roster gave them) and an identity (the roster's), and there is no "someone reviews"
 * or "ship a spawn profile" convention to enforce on agents the operator did not just hand-design —
 * so the rules that assume a provisioned, `claw`-shaped squad skip it entirely.
 */
export function allHost(manifest: SquadManifest): boolean {
  return listFirstClassMembers(manifest).every((member) => member.source === "host");
}

export function modelFindings(
  manifest: SquadManifest,
  bad: Set<string>,
  message: (model: string) => string,
): RuleFinding[] {
  const out: RuleFinding[] = [];
  listFirstClassMembers(manifest).forEach((member, index) => {
    if (member.model && bad.has(member.model)) {
      out.push({ path: `${memberPath(index)}.model`, message: message(member.model) });
    }
  });
  manifest.ephemerals.forEach((ephemeral, index) => {
    if (ephemeral.model && bad.has(ephemeral.model)) {
      out.push({ path: `ephemerals.${index}.model`, message: message(ephemeral.model) });
    }
  });
  return out;
}
