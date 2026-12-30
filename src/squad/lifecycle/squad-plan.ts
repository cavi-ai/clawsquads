// Turns a squad manifest into an explicit plan: the shared directory, what each standing member
// needs to exist, and the shared-mount config each member needs.
//
// An `agent` member (the default) is a host agent `up` creates with `agents add`; the plan carries
// its workspace seed (SOUL.md, avatar) and identity. A `template` member is created by `templates
// add` from its Template source. A `host` member is attached, never created.
import path from "node:path";
import { resolveMemberWorkspace } from "../../host/member/member-folder.js";
import { handoffGuidance } from "../../workflow/artifacts.js";
import { resolveWorkflowsRoot, workflowFolderLayout } from "../../workflow/workflow-dirs.js";
import { memberSoul, resolveMemberAvatar, resolveTemplateSource } from "../../templates/template-package.js";
import {
  listFirstClassMembers,
  listWorkflows,
  type SquadFirstClassMember,
  type SquadManifest,
  type SquadMemberTools,
  type ProfileEffort,
} from "../../manifest/squad-manifest.js";

export type SquadDirectoryAction = {
  kind: "directory";
  /** Absolute host path. */
  target: string;
  reason: "shared" | "workflows";
};

export type SquadFileAction = {
  kind: "file";
  target: string;
  /** Seeded files are never overwritten; an existing file is left exactly as the operator left it. */
  overwrite: false;
} & ({ contents: string } | { sourcePath: string });

/**
 * A `template` member: `up` creates it with `templates add <source>`. The host picks the workspace
 * and applies the Template's own identity, model and sandbox; the squad adds its config patch.
 */
export type SquadTemplateAction = {
  kind: "template";
  delegates?: string[];
  agentId: string;
  /** Standing members only. Profile backings are provisioned separately. */
  tier: "coordinator" | "specialist";
  /** Absolute package directory or a ClawHub reference. */
  source: string;
  role?: string;
  model?: string;
  identity?: SquadAgentIdentity;
  effort?: ProfileEffort;
  domain?: string;
  sharedMountConfig?: SquadSharedMountConfig;
  /** The manifest's `lobster` toggle; undefined when the member leaves it unset. */
  lobster?: boolean;
  /** The member's tool loadout from the manifest; undefined when the member declares none. */
  tools?: SquadMemberTools;
};

/** Cosmetic identity `up` sets with `agents set-identity` after creating an agent member. */
export type SquadAgentIdentity = {
  name?: string;
  theme?: string;
  emoji?: string;
  /** A data URI, or the workspace-relative path the avatar file is seeded at. */
  avatar?: string;
};

/**
 * An `agent` member: a first-class host agent `up` creates with `agents add --workspace`. The
 * workspace files are seeded before the add and only when missing, the same rule the host's own
 * bootstrap follows, so an existing workspace is adopted untouched.
 */
export type SquadAgentAction = {
  kind: "agent";
  delegates?: string[];
  agentId: string;
  /** Standing members only. Profile backings are provisioned separately. */
  tier: "coordinator" | "specialist";
  workspace: string;
  /** SOUL.md body: the member's bootstrap. */
  soul: string;
  /** A file avatar copied into the workspace at `identity.avatar`; absent for a data URI or none. */
  avatarFile?: { sourcePath: string; workspacePath: string };
  identity?: SquadAgentIdentity;
  role?: string;
  effort?: ProfileEffort;
  domain?: string;
  model?: string;
  sharedMountConfig?: SquadSharedMountConfig;
  /** The manifest's `lobster` toggle; undefined when the member leaves it unset. */
  lobster?: boolean;
  /** The member's tool loadout from the manifest; undefined when the member declares none. */
  tools?: SquadMemberTools;
};

/**
 * Shared-mount wiring. A Template's sandbox block has no bind surface, so this is a config patch
 * the squad writes for every member.
 */
export type SquadSharedMountConfig = {
  binds: string[];
  allowedBindSources: string[];
  /** Set only when the manifest names a sandbox backend; absent follows the gateway's own. */
  backend?: "docker" | "openshell";
  image?: string;
  network?: string;
};

/**
 * A `source: "host"` member: an agent the host roster already runs. The plugin writes no package
 * and creates nothing — `up` only verifies the agent exists and writes its config patch.
 */
export type SquadAttachAction = {
  kind: "attach";
  agentId: string;
  /** Only first-class tiers attach; ephemerals never do. */
  tier: "coordinator" | "specialist";
  role?: string;
  effort?: ProfileEffort;
  domain?: string;
  /** Same shape every member action carries; up decides whether to write it (see squad-config-patch.ts). */
  sharedMountConfig?: SquadSharedMountConfig;
  /** The manifest's `lobster` toggle; undefined when the member leaves it unset. */
  lobster?: boolean;
  /** The member's tool loadout from the manifest; undefined when the member declares none. */
  tools?: SquadMemberTools;
};

export type SquadPlanAction =
  | SquadDirectoryAction
  | SquadFileAction
  | SquadTemplateAction
  | SquadAgentAction
  | SquadAttachAction;

/** A member this plugin provisions: created by `agents add` or by `templates add`. */
export type SquadProvisionedAction = SquadAgentAction | SquadTemplateAction;
export type SquadConfiguredAction = Omit<SquadAgentAction, "workspace" | "soul"> | Omit<SquadTemplateAction, "source"> | SquadAttachAction;

export type SquadPlan = {
  squadId: string;
  sharedDir: string;
  sharedMount: string;
  actions: SquadPlanAction[];
};

function sharedMountConfig(
  manifest: SquadManifest,
  member: SquadFirstClassMember,
  sharedDir: string,
): SquadSharedMountConfig | undefined {
  if (!manifest.sandbox.enabled) {
    return undefined;
  }
  const extraRoots = (member.extraSharedRoots ?? []).map((root) => path.resolve(root));
  const openshell = manifest.sandbox.backend === "openshell";
  return {
    binds: openshell ? [] : [`${sharedDir}:${manifest.sharedMount}:rw`],
    // Named roots instead of a blanket override, so every other bind on this agent stays checked
    // against the member's own workspace.
    allowedBindSources: openshell ? [] : [sharedDir, ...extraRoots],
    ...(manifest.sandbox.backend ? { backend: manifest.sandbox.backend } : {}),
    ...(!openshell && manifest.sandbox.image ? { image: manifest.sandbox.image } : {}),
    ...(!openshell && manifest.sandbox.network ? { network: manifest.sandbox.network } : {}),
  };
}

/** Shared by the installer and live comparisons. No avatar, template or workspace reads. */
export function memberPolicyAction(manifest: SquadManifest, member: SquadFirstClassMember): SquadConfiguredAction {
  const mount = sharedMountConfig(manifest, member, path.resolve(manifest.sharedDir));
  const common = {
    agentId: member.id, tier: member.tier,
    ...(member.role ? { role: member.role } : {}),
    ...(member.effort ? { effort: member.effort } : {}),
    ...(member.domain ? { domain: member.domain } : {}),
    ...(member.lobster !== undefined ? { lobster: member.lobster } : {}),
    ...(member.tools ? { tools: member.tools } : {}),
    ...(mount ? { sharedMountConfig: mount } : {}),
  };
  if (member.source === "host") return { kind: "attach", ...common };
  return {
    kind: member.source, ...common,
    ...(member.delegates ? { delegates: member.delegates } : {}),
    ...(member.model ? { model: member.model } : {}),
  };
}

function squadCharter(manifest: SquadManifest): string {
  const title = manifest.name ?? manifest.id;
  const roster = listFirstClassMembers(manifest)
    .map(
      (member) =>
        `- \`${member.id}\` (${member.tier})${member.role ? ` — ${member.role}` : ""}${
          member.domain ? ` [domain: ${member.domain}]` : ""
        }${member.source === "host" ? " (host agent)" : ""}${member.delegates?.length ? ` · may spawn ${member.delegates.join(", ")}` : ""}`,
    )
    .join("\n");
  const ephemerals = manifest.ephemerals.length
    ? [
        "## Ephemeral profiles",
        "",
        ...manifest.ephemerals.map((profile) => [
          `- \`${profile.id}\` — ${profile.purpose}`,
          profile.owner && `owner ${profile.owner}`,
          profile.memory && "private workspace memory",
        ].filter(Boolean).join(" · ")),
        "",
        "Ephemerals run on demand. Tool policies (tools.allow, tools.deny, tools.rules) are enforced at runtime with zero backing agents unless isolation: \"backing\", memory: \"private\", or openshellPolicy is set.",
        "",
      ]
    : [];
  return [
    `# ${title}`,
    "",
    handoffGuidance(manifest),
    "",
    "## Roster",
    "",
    roster,
    "",
    ...ephemerals,
    "## Workflows",
    "",
    `- Root: \`${resolveWorkflowsRoot(manifest)}\``,
    "- Each workflow gets `<workflow-id>/{briefs,inputs,runs}/` (custom folder links override the default).",
    "",
    "## How this directory works",
    "",
    "- Put only team references and decisions here. Keep drafts in your own workspace.",
    "",
  ].join("\n");
}

export type SquadPlanOptions = {
  /** Directory a relative member avatar path is resolved against. Unused otherwise. */
  manifestDir?: string;
};

/** Derives the full ordered plan for a squad manifest. Directories precede the files inside them. */
export function buildSquadPlan(manifest: SquadManifest, options: SquadPlanOptions = {}): SquadPlan {
  const sharedDir = path.resolve(manifest.sharedDir);
  const members = listFirstClassMembers(manifest);
  const workflowsRoot = resolveWorkflowsRoot(manifest);
  const actions: SquadPlanAction[] = [
    { kind: "directory", target: sharedDir, reason: "shared" },
    {
      kind: "file",
      target: path.join(sharedDir, "SQUAD.md"),
      contents: squadCharter(manifest),
      overwrite: false,
    },
    { kind: "directory", target: workflowsRoot, reason: "workflows" },
  ];
  for (const workflow of listWorkflows(manifest)) {
    const layout = workflowFolderLayout(manifest, workflow);
    actions.push(
      { kind: "directory", target: layout.dir, reason: "workflows" },
      { kind: "directory", target: layout.briefs, reason: "workflows" },
      { kind: "directory", target: layout.inputs, reason: "workflows" },
      { kind: "directory", target: layout.runs, reason: "workflows" },
    );
  }

  // Only first-class tiers become agents. Ephemerals are spawn profiles, so provisioning
  // them would create exactly the agent identity they exist to avoid.
  for (const member of members) {
    const policy = memberPolicyAction(manifest, member);
    if (policy.kind === "agent") {
      const identity = member.identity;
      const avatar =
        identity?.avatar !== undefined
          ? resolveMemberAvatar(member.id, identity.avatar, options.manifestDir)
          : undefined;
      const agentIdentity: SquadAgentIdentity = {
        ...(identity?.name ? { name: identity.name } : {}),
        ...(identity?.theme ? { theme: identity.theme } : {}),
        ...(identity?.emoji ? { emoji: identity.emoji } : {}),
        ...(avatar ? { avatar: avatar.avatarValue } : {}),
      };
      actions.push({
        ...policy,
        workspace: resolveMemberWorkspace(manifest, member.id),
        soul: memberSoul(member),
        ...(avatar?.kind === "file"
          ? { avatarFile: { sourcePath: avatar.sourcePath, workspacePath: avatar.avatarValue } }
          : {}),
        ...(Object.keys(agentIdentity).length ? { identity: agentIdentity } : {}),
      });
      continue;
    }
    if (policy.kind === "attach") {
      // A host-source member is an agent the host roster already runs: nothing is created; the
      // plugin only attaches and writes the member's config patch.
      actions.push(policy);
      continue;
    }
    const templateIdentity = member.identity;
    const resolvedTemplateIdentity: SquadAgentIdentity | undefined = templateIdentity
      ? {
          ...(templateIdentity.name ? { name: templateIdentity.name } : {}),
          ...(templateIdentity.theme ? { theme: templateIdentity.theme } : {}),
          ...(templateIdentity.emoji ? { emoji: templateIdentity.emoji } : {}),
          ...(templateIdentity.avatar ? { avatar: templateIdentity.avatar } : {}),
        }
      : undefined;
    actions.push({
      ...policy,
      source: resolveTemplateSource(member.template ?? "", options.manifestDir),
      ...(resolvedTemplateIdentity && Object.keys(resolvedTemplateIdentity).length ? { identity: resolvedTemplateIdentity } : {}),
    });
  }

  return { squadId: manifest.id, sharedDir, sharedMount: manifest.sharedMount, actions };
}

/** Human-readable plan lines for `clawsquads plan`. */
export function formatSquadPlan(plan: SquadPlan): string[] {
  return plan.actions.map((action) => {
    if (action.kind === "directory") {
      return `directory  ${action.target} (${action.reason})`;
    }
    if (action.kind === "file") {
      return `file       ${action.target}`;
    }
    if (action.kind === "attach") {
      return `attach     ${action.agentId} — host agent, nothing to write`;
    }
    if (action.kind === "agent") {
      return `agent      ${action.agentId} [${action.tier}] -> ${action.workspace}`;
    }
    return `template   ${action.agentId} [${action.tier}] <- ${action.source}`;
  });
}
