// The settings window's edit model: a snapshot and a node id (or an archetype) become an editable
// form, and an edited form becomes a proposed manifest. No DOM, no fetch. The tab runs these same
// functions, so this is the rule the operator's browser applies.
//
// The server (manifest-write.ts, via register.ts) is the final authority: it refuses a changed
// sharedDir/privateRoot/sharedMount/id and refuses removing or renaming a provisioned member. This
// model only enforces what an operator should never be allowed to submit at all: a missing or
// malformed new id, a duplicate id, a non-integer run timeout, an unrecognised thinking level, and
// "the coordinator cannot be removed".
import type { Skin, SkinShape } from "../manifest/skins.js";
import type { SquadEphemeral, SquadSpecialist, SquadManifest } from "../manifest/squad-manifest.js";
import { MEMORY_HOST_TOOLS } from "../squad/squad-tools.js";
import { applyMemberRuntime as writeMemberRuntime } from "./member-runtime.js";

// Keep the name used by the plain browser script when this function is serialized.
const applyMemberRuntime = writeMemberRuntime;

/** A host read that arrived, or one that did not. */
type HostRead<T> = { ok: true; data: T } | { ok: false };
/** What the forms read of the host catalog: its agents and the workspace skills it scanned. */
type HostCatalog = {
  agents: HostRead<{ id: string; workspace?: string; inSquad?: string; identityName?: string; name?: string; role?: string; description?: string }[]>;
  scanWorkspaceSkills?: HostRead<unknown[]>;
};
/** What a form reads of an archetype. */
type ArchetypeSeed = { tier: "specialist" | "ephemeral"; role?: string; domain?: string; purpose?: string };

export type NodeForm = {
  kind: "member" | "ephemeral" | "squad";
  id: string;
  isNew: boolean;
  fields: Record<string, string>;
};

/** One row of the SQUAD view's NEXT STEPS card. A "goto" target is a view-relative fragment the
 * tab's [data-goto] handler understands (for example "/add=shape:specialist"); an "action" target
 * names a panel action. */
export type NextStep = {
  id: string;
  label: string;
  hint: string;
  kind: "goto" | "action";
  target: string;
  disabled: boolean;
  reason?: string;
};

/** Structural: the real PanelSnapshot satisfies this, and so does a minimal test fixture. */
type PanelModelSnapshot = {
  manifest: SquadManifest;
  members?: ReadonlyArray<{ id: string; identity?: { name?: string; emoji?: string } }>;
  ephemerals?: ReadonlyArray<{ id: string }>;
  /** The skin the page currently resolves to, whatever manifest.ui.skin names. */
  skin?: Partial<Skin>;
};

export type BuildProposedManifestResult = { manifest: unknown } | { errors: string[] };

/** One ephemeral a candidate scan proposes (the proposedEphemeral of an EphemeralCandidate). */
export type ProposedEphemeral = { id: string; purpose: string; skills: string[] };

type SquadSandbox = SquadManifest["sandbox"];

/** The longest avatar the squad file accepts: a data URI's length in characters. */
export const AVATAR_MAX_CHARS = 2_800_000;
const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
/** The thinking levels a profile may name. */
export const PROFILE_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const THINKING_VALUES: readonly string[] = PROFILE_THINKING_LEVELS;
/** The tools a profile with private memory must be allowed. */
export const PRIVATE_MEMORY_TOOLS = [...MEMORY_HOST_TOOLS, "write"] as const;
/** The 13 colour tokens the skin schema declares, in the customize editor's display order. */
const SKIN_TOKEN_KEYS = ["bg", "bg2", "ink", "dim", "gold", "hot", "cyan", "lime", "red", "orange", "shadow", "tile", "tile2"];
/** The 7 shape tokens the skin schema declares, as [key, label, options]: one radio row apiece in the customize editor. */
const SKIN_SHAPE_FIELDS: [keyof SkinShape, string, string[]][] = [
  ["radius", "Corner radius", ["0", "sm", "md", "lg"]],
  ["borderWidth", "Border weight", ["hairline", "standard", "heavy"]],
  ["density", "Density", ["compact", "cozy"]],
  ["caseStyle", "Text case", ["upper", "sentence"]],
  ["shadowStyle", "Shadow", ["hard", "soft", "none"]],
  ["motion", "Motion", ["none", "arcade"]],
  ["tileStyle", "Tile style", ["cabinet", "card"]],
];
// The one place a shape default is written: the cabinet look arcade.json and crt.json (which carry no
// shape block) render with. Read at call time, so a parsed skin never carries defaults baked in.
const SKIN_SHAPE_DEFAULTS: SkinShape = {
  radius: "0",
  borderWidth: "standard",
  density: "compact",
  caseStyle: "upper",
  shadowStyle: "hard",
  motion: "arcade",
  tileStyle: "cabinet",
};

/** "borderWidth" -> "BorderWidth": the suffix a skin field name carries (skinColorBg, skinShapeBorderWidth). */
function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function splitList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/**
 * A member's domain, derived from its workspace directory: the kebab of the workspace's basename
 * with a leading "workspace-" segment stripped (".../workspace-marketing" gives "marketing",
 * ".../support-desk" gives "support-desk"). Falls back to the agent's id when there is no workspace, or
 * the derived slug is empty, so it always satisfies the domain schema because a host agent id does.
 */
export function deriveDomain(agent: { id: string; workspace?: string }): string {
  if (!agent.workspace) return agent.id;
  const trimmed = String(agent.workspace).replace(/\/+$/, "");
  const base = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  const slug = base.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const stripped = slug.startsWith("workspace-") ? slug.slice("workspace-".length).replace(/^-+/, "") : slug;
  return stripped || agent.id;
}

/** Every shape token, filled from skin.shape where the skin sets it and the defaults elsewhere.
 * A skin with no shape block, or no skin at all, resolves to all defaults. */
export function resolveSkinShape(skin: Pick<Partial<Skin>, "shape"> | null | undefined): SkinShape {
  return { ...SKIN_SHAPE_DEFAULTS, ...(skin ? skin.shape : undefined) };
}

function manifestSpecialist(manifest: SquadManifest, id: string): SquadSpecialist | null {
  return manifest.specialists.find((specialist) => specialist.id === id) || null;
}

function manifestEphemeral(manifest: SquadManifest, id: string): SquadEphemeral | null {
  return manifest.ephemerals.find((ephemeral) => ephemeral.id === id) || null;
}

/** A member's form. Its name and emoji come from the manifest's identity, else the snapshot's. */
export function formForMember(snapshot: PanelModelSnapshot, id: string): NodeForm {
  const manifest = snapshot.manifest;
  const isCoordinator = manifest.coordinator.id === id;
  const member = isCoordinator ? manifest.coordinator : manifestSpecialist(manifest, id);
  const snapMember = (snapshot.members || []).find((candidate) => candidate.id === id);
  const fields: Record<string, string> = {
    name: member?.identity?.name || snapMember?.identity?.name || "",
    emoji: member?.identity?.emoji || snapMember?.identity?.emoji || "",
    role: member?.role || "",
    model: member?.model || "",
    extraSharedRoots: (member?.extraSharedRoots || []).join(", "),
    toolsAllow: (member?.tools?.allow || []).join(", "),
    toolsDeny: (member?.tools?.deny || []).join(", "),
    budgetTokens: member?.budget ? String(member.budget.tokens) : "",
    budgetPeriod: member?.budget?.period || "day",
    runtimeType: member?.runtime?.type ?? "native",
    acpAgent: member?.runtime?.acp?.agent ?? "",
    acpBackend: member?.runtime?.acp?.backend ?? "",
    acpModel: member?.runtime?.acp?.model ?? "",
    acpSwarm: member?.runtime?.acp?.swarm ? "1" : "",
  };
  if (!isCoordinator) {
    fields.domain = (member as SquadSpecialist | null)?.domain || "";
  }
  return { kind: "member", id, isNew: false, fields };
}

export function formForEphemeral(snapshot: PanelModelSnapshot, id: string): NodeForm {
  const eph = manifestEphemeral(snapshot.manifest, id);
  return {
    kind: "ephemeral", id, isNew: false,
    fields: {
      name: eph?.identity?.name || "", emoji: eph?.identity?.emoji || "", role: eph?.role || "", domain: eph?.domain || "",
      purpose: eph?.purpose || "", owner: eph?.owner || "", memory: eph?.memory || "", model: eph?.model || "",
      thinking: eph?.thinking || "", toolsAllow: (eph?.tools?.allow || []).join(", "), toolsDeny: (eph?.tools?.deny || []).join(", "),
      skills: (eph?.skills || []).join(", "), sharedRoots: (eph?.sharedRoots || []).join(", "),
      runTimeoutSeconds: eph?.runTimeoutSeconds != null ? String(eph.runTimeoutSeconds) : "",
    },
  };
}

/** The "Where work runs" choice a manifest's sandbox settings stand for: "off", "openshell", "docker" or "" (the gateway's default). */
function runsInOf(sandbox: SquadSandbox | null | undefined): string {
  if (sandbox && sandbox.enabled === false) return "off";
  return (sandbox && sandbox.backend) || "";
}

/** Writes a "Where work runs" choice into the sandbox settings; OpenShell drops the Docker image and network. */
function applyRunsIn(sandbox: SquadSandbox, choice: string): void {
  if (choice === "off") {
    sandbox.enabled = false;
    delete sandbox.backend;
    return;
  }
  sandbox.enabled = true;
  if (choice === "openshell") {
    sandbox.backend = "openshell";
    delete sandbox.image;
    delete sandbox.network;
  } else if (choice === "docker") sandbox.backend = "docker";
  else delete sandbox.backend;
}

export const MEMORY_ADAPTER_OPTIONS = [
  ["knowledge", "OpenClaw Knowledge (default)"],
  ["obsidian-vault", "Obsidian Vault"],
  ["sqlite-markdown", "SQLite + Markdown"],
  ["openclaw-canonical", "OpenClaw Canonical"],
] as const;

const MEMORY_ADAPTER_HELP = {
  knowledge: "Uses OpenClaw's shared knowledge store.",
  "obsidian-vault": "Reads markdown notes from a local Obsidian vault folder.",
  "sqlite-markdown": "Stores squad facts in SQLite with markdown sync.",
  "openclaw-canonical": "Searches the caller's OpenClaw memory alongside scoped squad facts.",
};
const MEMORY_VAULT_MAX_LEN = 1024;
const ABSOLUTE_PATH_RE = /^(\/|[A-Za-z]:[\\/])/;

function applyMemoryFields(manifest: SquadManifest, fields: Record<string, string>): string | undefined {
  if (fields.memoryAdapter === undefined && fields.memoryVaultPath === undefined) return;
  const adapter = (fields.memoryAdapter ?? "").trim();
  const vaultPath = (fields.memoryVaultPath ?? "").trim();
  if (adapter === "obsidian-vault") {
    if (!vaultPath) return "Enter an absolute vault path for Obsidian Vault.";
    if (!ABSOLUTE_PATH_RE.test(vaultPath)) {
      return "Enter an absolute path for the Obsidian vault folder (for example, /path/to/vault).";
    }
    if (vaultPath.length > MEMORY_VAULT_MAX_LEN) {
      return "The Obsidian vault path must be 1024 characters or fewer.";
    }
    manifest.memory = { adapter, vaultPath };
    return;
  }
  if (!adapter || adapter === "knowledge") {
    delete manifest.memory;
    return;
  }
  if (!ID_PATTERN.test(adapter)) return "Choose a supported memory adapter.";
  if (manifest.memory?.adapter !== adapter) manifest.memory = { adapter };
}

/**
 * The squad's form. The customize editor's fields (skinName, skinColor*, skinShape*, skinFlag*,
 * skinFont) are seeded from snapshot.skin, the skin the page currently resolves to, so opening
 * Customize always starts from something that already renders; buildProposedManifest never reads
 * them. projRows marks "this form owns manifest.projects" (a form without it leaves them alone);
 * each project row is projId_/projName_/projPath_/projIsolate_ plus a stable uid.
 */
export function formForSquad(snapshot: PanelModelSnapshot): NodeForm {
  const manifest = snapshot.manifest;
  const resolvedSkin = snapshot.skin || {};
  const resolvedTokens: Record<string, string | undefined> = resolvedSkin.tokens || {};
  const resolvedFlags: { pixelate?: boolean; scanlines?: boolean } = resolvedSkin.flags || {};
  const resolvedShape = resolveSkinShape(resolvedSkin);
  const fields: Record<string, string> = {
    name: manifest.name || "",
    runsIn: runsInOf(manifest.sandbox),
    sandboxImage: manifest.sandbox.image || "",
    sandboxNetwork: manifest.sandbox.network || "",
    memoryAdapter: manifest.memory?.adapter ?? "knowledge",
    memoryVaultPath: manifest.memory?.vaultPath ?? "",
    boardAdapter: manifest.board?.adapter ?? "",
    workflowEngine: manifest.workflowEngine ?? "",
    skin: manifest.ui?.skin || "",
    namingTheme: manifest.ui?.namingTheme || "",
    dashboards: (manifest.ui?.dashboards || []).join(", "),
    victory: manifest.ui?.victory || "",
    squadBudgetTokens: manifest.budget ? String(manifest.budget.tokens) : "",
    squadBudgetPeriod: manifest.budget?.period || "month",
    squadBudgetWarnAt: manifest.budget?.warnAt !== undefined ? String(manifest.budget.warnAt) : "",
    skinName: resolvedSkin.label || "",
    skinFont: resolvedSkin.font || "",
    skinFlagPixelate: resolvedFlags.pixelate ? "1" : "",
    skinFlagScanlines: resolvedFlags.scanlines ? "1" : "",
  };
  for (const key of SKIN_TOKEN_KEYS) fields["skinColor" + capitalize(key)] = resolvedTokens[key] || "";
  for (const field of SKIN_SHAPE_FIELDS) fields["skinShape" + capitalize(field[0])] = resolvedShape[field[0]];
  fields.projRows = "1";
  (manifest.projects || []).forEach((project, index) => {
    fields["projId_r" + index] = project.id;
    fields["projName_r" + index] = project.name || "";
    fields["projPath_r" + index] = project.path;
    fields["projIsolate_r" + index] = project.isolate || "";
  });
  return { kind: "squad", id: "squad", isNew: false, fields };
}

/** The Projects editor's rows as { uid, id, name, path, isolate }, in field order, read from a squad form's fields. */
export function projectRowsFromFields(fields: Record<string, string>): Array<{ uid: string; id: string; name: string; path: string; isolate: string }> {
  const rows: Array<{ uid: string; id: string; name: string; path: string; isolate: string }> = [];
  for (const key of Object.keys(fields)) {
    const match = /^projId_(.+)$/.exec(key);
    if (!match) continue;
    const uid = match[1]!;
    rows.push({ uid, id: fields[key]!, name: fields["projName_" + uid] || "", path: fields["projPath_" + uid] || "", isolate: fields["projIsolate_" + uid] || "" });
  }
  return rows;
}

/**
 * The SQUAD view's NEXT STEPS card: null once the squad has grown past the coordinator alone (any
 * specialist or ephemeral). The six steps are in fixed order and every row has a real destination.
 * No dismissal state: the card is a pure function of the manifest, so it disappears on its own the
 * moment a specialist or ephemeral exists.
 */
export function nextStepsModel(manifest: SquadManifest, catalog: HostCatalog | null): NextStep[] | null {
  if (manifest.specialists.length > 0 || manifest.ephemerals.length > 0) return null;
  const coordinatorId = manifest.coordinator.id;
  const scan = catalog?.scanWorkspaceSkills;
  const scanHint =
    scan && scan.ok
      ? scan.data.length + (scan.data.length === 1 ? " candidate" : " candidates") + " found in " + coordinatorId + "'s workspace so far"
      : "look through " + coordinatorId + "'s workspace for skills worth turning into ephemerals";
  return [
    { id: "add-members", label: "Add members", hint: "bring in another member so the squad is more than one voice", kind: "goto", target: "/add=shape:specialist", disabled: false },
    { id: "add-specialist", label: "Add an ephemeral", hint: "add a spawn-only ephemeral the squad can call on for one job", kind: "goto", target: "/add=shape:ephemeral", disabled: false },
    { id: "scan-skills", label: "Scan " + coordinatorId + "'s workspace skills", hint: scanHint, kind: "goto", target: "/add=scan", disabled: false },
    { id: "design-workflow", label: "Design a workflow", hint: "ask " + coordinatorId + " to propose a multi-step workflow for the squad to run", kind: "goto", target: "/add=workflow", disabled: false },
    { id: "sync-board", label: "Sync the board", hint: "make sure the Workboard board matches this squad's name", kind: "action", target: "upsert-board", disabled: false },
    { id: "give-work", label: "Give work", hint: "open the Give work form and hand the squad a task", kind: "goto", target: "/move=assign", disabled: false },
  ];
}

export function formForArchetype(archetype: ArchetypeSeed): NodeForm {
  if (archetype.tier === "ephemeral") {
    return {
      kind: "ephemeral",
      id: "",
      isNew: true,
      fields: {
        name: "", emoji: "", role: archetype.role || "", domain: archetype.domain || "",
        purpose: archetype.purpose || "", owner: "", memory: "", model: "", thinking: "",
        toolsAllow: "", toolsDeny: "", skills: "", sharedRoots: "", runTimeoutSeconds: "",
      },
    };
  }
  return {
    kind: "member",
    id: "",
    isNew: true,
    fields: { role: archetype.role || "", model: "", domain: archetype.domain || "", extraSharedRoots: "" },
  };
}

/**
 * Infers a meaningful squad role for a host agent from explicit `?role=`, its own metadata,
 * identity name, workspace basename, or agent id before falling back to `"member"`.
 */
export function inferHostRole(
  agent: { id: string; workspace?: string; identityName?: string; name?: string; role?: string; description?: string },
  explicitRole?: string,
): string {
  const explicit = typeof explicitRole === "string" ? explicitRole.trim() : "";
  if (explicit) return explicit;
  const ownRole = typeof agent.role === "string" ? agent.role.trim() : "";
  if (ownRole && ownRole.toLowerCase() !== "member") return ownRole;
  const hints = [agent.identityName, agent.name, agent.description, agent.workspace, agent.id]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" ");
  const patterns = [
    { role: "librarian", re: /\b(librarian|library|archivist|archive|curator|wiki|knowledge|sage)\b/i },
    { role: "researcher", re: /\b(researcher|research|scout|investigator|analyst)\b/i },
    { role: "reviewer", re: /\b(reviewer|review|qa|critic|auditor|audit|verify|security)\b/i },
    { role: "copywriter", re: /\b(copywriter|copy|writer|editor|content|journalist)\b/i },
    { role: "strategist", re: /\b(strategist|strategy|marketing|growth|campaign)\b/i },
    { role: "designer", re: /\b(designer|design|visual|creative|ux|ui)\b/i },
    { role: "builder", re: /\b(builder|build|developer|dev|engineer|engineering|coder|frontend|backend|fullstack|architect|ops|devops)\b/i },
  ];
  for (let i = 0; i < patterns.length; i++) {
    const entry = patterns[i];
    if (entry && entry.re.test(hints)) return entry.role;
  }
  return "member";
}

/**
 * The Existing-agent form: a specialist attached from the host roster instead of created by up.
 * hostAgent defaults to the first squad-eligible agent the catalog reports. There is no model field:
 * a host specialist never overrides the host's own model choice. `role` honors `explicitRole`
 * (`?role=<slot>`) or infers from host metadata before falling back to `"member"`. `domain` is
 * `deriveDomain(agent)` unless `takenDomains` already claims it, in which case the agent's own id
 * breaks the tie. `pick` names the agent to start on instead of the first.
 */
export function formForHostAgent(catalog: HostCatalog, takenDomains?: ReadonlySet<string>, pick?: string, explicitRole?: string): NodeForm {
  const available = catalog.agents.ok ? catalog.agents.data.filter((agent) => !agent.inSquad) : [];
  const first = pick ? available.find((agent) => agent.id === pick) : available[0];
  let domain = "";
  let role = typeof explicitRole === "string" && explicitRole.trim() ? explicitRole.trim() : "member";
  if (first) {
    const derived = deriveDomain(first);
    domain = takenDomains && takenDomains.has(derived) ? first.id : derived;
    role = inferHostRole(first, explicitRole);
  }
  return {
    kind: "member",
    id: first ? first.id : "",
    isNew: true,
    fields: { source: "host", hostAgent: first ? first.id : "", role, domain },
  };
}

/**
 * Appends scan proposals to a copy of manifest. A proposal whose skills are all already declared on
 * an existing ephemeral is skipped (the same skill found in two workspaces is added once); an id
 * already taken by a member, an ephemeral, or an earlier proposal is refused, since the server would
 * reject the whole save for it anyway. Never mutates its input.
 */
export function appendEphemerals(
  manifest: SquadManifest,
  proposed: ProposedEphemeral[],
): { manifest: SquadManifest } | { errors: string[] } {
  const next: SquadManifest = JSON.parse(JSON.stringify(manifest));
  const taken = new Set<string>([next.coordinator.id]);
  for (const specialist of next.specialists) taken.add(specialist.id);
  for (const ephemeral of next.ephemerals) taken.add(ephemeral.id);
  const declared = new Set<string>();
  for (const ephemeral of next.ephemerals) for (const skill of ephemeral.skills || []) declared.add(skill);
  const errors: string[] = [];
  for (const proposal of proposed) {
    if (proposal.skills.length && proposal.skills.every((skill) => declared.has(skill))) continue;
    if (taken.has(proposal.id)) {
      const message = 'ephemeral id "' + proposal.id + '" is already used in this squad';
      if (errors.indexOf(message) === -1) errors.push(message);
      continue;
    }
    taken.add(proposal.id);
    for (const skill of proposal.skills) declared.add(skill);
    next.ephemerals.push({ id: proposal.id, purpose: proposal.purpose, skills: proposal.skills.slice() });
  }
  return errors.length ? { errors } : { manifest: next };
}

/** Applies squad settings to the caller's copy of the manifest. */
function applySquadForm(manifest: SquadManifest, fields: Record<string, string>): BuildProposedManifestResult {
  const memoryError = applyMemoryFields(manifest, fields);
  if (memoryError) return { errors: [memoryError] };
  if (fields.boardAdapter !== undefined) {
    const ba = fields.boardAdapter.trim();
    if (!ba) delete manifest.board;
    else if (!ID_PATTERN.test(ba)) return { errors: ["Choose a supported board adapter."] };
    else manifest.board = { adapter: ba };
  }
  if (fields.workflowEngine !== undefined) {
    const we = fields.workflowEngine.trim();
    if (!we) delete manifest.workflowEngine;
    else if (!ID_PATTERN.test(we)) return { errors: ["Choose a supported workflow engine."] };
    else manifest.workflowEngine = we;
  }
  if (fields.name) manifest.name = fields.name;
  else delete manifest.name;
  if (fields.sandboxImage) manifest.sandbox.image = fields.sandboxImage;
  else delete manifest.sandbox.image;
  if (fields.sandboxNetwork) manifest.sandbox.network = fields.sandboxNetwork;
  else delete manifest.sandbox.network;
  applyRunsIn(manifest.sandbox, fields.runsIn || "");
  if (fields.skin) {
    manifest.ui = manifest.ui || {};
    manifest.ui.skin = fields.skin;
  } else if (manifest.ui?.skin !== undefined) {
    delete manifest.ui.skin;
  }
  const dashboards = splitList(fields.dashboards);
  if (dashboards.length) {
    manifest.ui = manifest.ui || {};
    manifest.ui.dashboards = dashboards;
  } else if (manifest.ui?.dashboards !== undefined) {
    delete manifest.ui.dashboards;
  }
  if (fields.victory) {
    manifest.ui = manifest.ui || {};
    manifest.ui.victory = fields.victory as NonNullable<SquadManifest["ui"]>["victory"];
  } else if (manifest.ui?.victory !== undefined) {
    delete manifest.ui.victory;
  }
  if (fields.namingTheme) {
    manifest.ui = manifest.ui || {};
    manifest.ui.namingTheme = fields.namingTheme;
  } else if (fields.namingTheme !== undefined && manifest.ui?.namingTheme !== undefined) {
    delete manifest.ui.namingTheme;
  }
  if (manifest.ui && Object.keys(manifest.ui).length === 0) delete manifest.ui;
  // The budget fields own the squad budget when the form carries them; an empty amount removes it.
  if (fields.squadBudgetTokens !== undefined) {
    const tokens = Number(fields.squadBudgetTokens);
    const warnAt = Number(fields.squadBudgetWarnAt || NaN);
    if (fields.squadBudgetTokens === "") delete manifest.budget;
    else if (!Number.isInteger(tokens) || tokens < 1) return { errors: ["the squad token budget must be a whole number above zero"] };
    else if (fields.squadBudgetWarnAt && (!Number.isInteger(warnAt) || warnAt < 1 || warnAt > 99)) return { errors: ["the squad budget warning must be a whole percent from 1 to 99"] };
    else {
      const period = fields.squadBudgetPeriod === "day" || fields.squadBudgetPeriod === "week" ? fields.squadBudgetPeriod : "month";
      manifest.budget = { tokens, period, ...(fields.squadBudgetWarnAt ? { warnAt } : {}) };
    }
  }
  if (fields.projRows !== undefined) {
    const projectErrors: string[] = [];
    const projects: NonNullable<SquadManifest["projects"]> = [];
    const seenProjects = new Set<string>();
    for (const row of projectRowsFromFields(fields)) {
      const pid = row.id.trim();
      const pname = row.name.trim();
      const ppath = row.path.trim();
      if (!pid && !pname && !ppath) continue;
      if (!pid) projectErrors.push("a project needs an id");
      else if (!ID_PATTERN.test(pid)) projectErrors.push('project id "' + pid + '" must be lower-kebab: a-z, 0-9, dashes, no leading dash');
      else if (seenProjects.has(pid)) projectErrors.push('project id "' + pid + '" is used more than once');
      seenProjects.add(pid);
      if (!ppath) projectErrors.push('project "' + pid + '" needs a path');
      else if (!ppath.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(ppath)) projectErrors.push('project "' + pid + '" path must be absolute');
      projects.push({ id: pid, path: ppath, ...(pname ? { name: pname } : {}), ...(row.isolate === "worktree" ? { isolate: "worktree" as const } : {}) });
    }
    for (const workflow of manifest.workflows || []) {
      if (workflow.project && !seenProjects.has(workflow.project)) {
        projectErrors.push('workflow "' + workflow.id + '" is scoped to project "' + workflow.project + '"; move or re-scope it before removing the project');
      }
    }
    if (projectErrors.length) return { errors: projectErrors };
    if (projects.length) manifest.projects = projects;
    else delete manifest.projects;
  }
  return { manifest };
}

/**
 * Builds a proposed manifest from the current snapshot and an edited form. A squad or ephemeral is
 * rebuilt from the trimmed field values, so a blanked optional field does not make it into the
 * result; a member keeps every field its form does not own. Only a new node gets id validation: the
 * server re-validates the whole thing and is the only place sharedDir/privateRoot/sharedMount/id and
 * provisioned-member protection are enforced.
 */
export function buildProposedManifest(
  snapshot: PanelModelSnapshot,
  form: NodeForm,
  action?: "save" | "remove",
): BuildProposedManifestResult {
  const applyIdentityFields = (
    target: { identity?: { name?: string; emoji?: string; [key: string]: unknown } },
    fields: Record<string, string>,
  ): void => {
    if (fields.name === undefined && fields.emoji === undefined) return;
    const next = target.identity ? { ...target.identity } : {};
    for (const key of ["name", "emoji"] as const) {
      if (fields[key] === undefined) continue;
      if (fields[key]) next[key] = fields[key];
      else delete next[key];
    }
    if (Object.keys(next).length) target.identity = next;
    else delete target.identity;
  };
  const manifest: SquadManifest = JSON.parse(JSON.stringify(snapshot.manifest));

  if (action === "remove") {
    if (form.kind === "member") {
      if (form.id === manifest.coordinator.id) {
        return { errors: ["the coordinator cannot be removed from the tab"] };
      }
      manifest.specialists = manifest.specialists.filter((specialist) => specialist.id !== form.id);
    } else if (form.kind === "ephemeral") {
      manifest.ephemerals = manifest.ephemerals.filter((ephemeral) => ephemeral.id !== form.id);
    }
    return { manifest };
  }

  const fields: Record<string, string> = {};
  for (const key of Object.keys(form.fields)) {
    fields[key] = form.fields[key]!.trim();
  }

  if (form.kind === "squad") return applySquadForm(manifest, fields);

  const errors: string[] = [];
  const id = form.id.trim();

  if (form.isNew) {
    if (!id) {
      errors.push("an id is required");
    } else if (!ID_PATTERN.test(id)) {
      errors.push("ids use lower-kebab: a-z, 0-9, dashes, no leading dash");
    } else {
      const used = new Set<string>([
        manifest.coordinator.id,
        ...manifest.specialists.map((specialist) => specialist.id),
        ...manifest.ephemerals.map((ephemeral) => ephemeral.id),
      ]);
      if (used.has(id)) errors.push('id "' + id + '" is already used');
    }
  }

  let runTimeoutSeconds: number | undefined;
  if (form.kind === "ephemeral" && fields.runTimeoutSeconds !== undefined && fields.runTimeoutSeconds !== "") {
    const parsed = Number(fields.runTimeoutSeconds);
    if (!Number.isInteger(parsed) || parsed < 0) {
      errors.push("runTimeoutSeconds must be a whole number of seconds");
    } else {
      runTimeoutSeconds = parsed;
    }
  }

  let budgetTokens: number | undefined;
  if (form.kind === "member" && fields.budgetTokens !== undefined && fields.budgetTokens !== "") {
    const parsed = Number(fields.budgetTokens);
    if (!Number.isInteger(parsed) || parsed < 1) {
      errors.push("the token budget must be a whole number above zero");
    } else {
      budgetTokens = parsed;
    }
  }

  let thinking: string | undefined;
  if (form.kind === "ephemeral" && fields.thinking !== undefined && fields.thinking !== "") {
    if (!THINKING_VALUES.includes(fields.thinking)) {
      errors.push("Choose a supported thinking level.");
    } else {
      thinking = fields.thinking;
    }
  }

  if (errors.length) return { errors };

  if (form.kind === "member") {
    const isCoordinator = !form.isNew && id === manifest.coordinator.id;
    // A new member's source comes from the form itself (the Existing-agent form carries "host", the
    // template form "template", every other add flow none, which means "agent"); an edited member
    // keeps the source it already had: the origin of a member never changes after add.
    const existingMember = form.isNew ? null : isCoordinator ? manifest.coordinator : manifestSpecialist(manifest, id);
    const source = form.isNew
      ? (fields.source === "host" || fields.source === "template" ? fields.source : "agent")
      : (existingMember?.source || "agent");
    // The form owns role, model, domain, extra shared roots, name, emoji and, when it carries them,
    // the budget and tools. Every other field the member has is kept as it is.
    const target: SquadSpecialist = existingMember ? (JSON.parse(JSON.stringify(existingMember)) as SquadSpecialist) : { id, source };
    target.id = id;
    target.source = source;
    if (source === "template") {
      const templateRef = form.isNew ? (fields.template || "").trim() : existingMember?.template;
      if (!templateRef) return { errors: ["template is required"] };
      target.template = templateRef;
    }
    if (fields.role) target.role = fields.role;
    else delete target.role;
    if (fields.model) target.model = fields.model;
    else delete target.model;
    if (!isCoordinator && fields.domain) target.domain = fields.domain;
    else delete target.domain;
    const extraSharedRoots = splitList(fields.extraSharedRoots);
    if (extraSharedRoots.length) target.extraSharedRoots = extraSharedRoots;
    else delete target.extraSharedRoots;
    applyIdentityFields(target, fields);
    // The budget fields own the budget when the form carries them; an empty amount removes it.
    if (fields.budgetTokens !== undefined) {
      if (budgetTokens === undefined) delete target.budget;
      else target.budget = { tokens: budgetTokens, period: fields.budgetPeriod === "week" ? "week" : "day" };
    }
    // The loadout fields own tools when the form carries them; a form without them keeps the member's.
    if (fields.toolsAllow !== undefined || fields.toolsDeny !== undefined) {
      const allow = splitList(fields.toolsAllow || "");
      const deny = splitList(fields.toolsDeny || "");
      delete target.tools;
      if (allow.length || deny.length) {
        target.tools = {};
        if (allow.length) target.tools.allow = allow;
        if (deny.length) target.tools.deny = deny;
      }
    }

    const runtimeError = applyMemberRuntime(target, fields);
    if (runtimeError) return { errors: [runtimeError] };

    if (isCoordinator) {
      const { domain: _domain, ...coordinatorTarget } = target;
      manifest.coordinator = coordinatorTarget;
    } else if (form.isNew) {
      manifest.specialists.push(target);
    } else {
      const index = manifest.specialists.findIndex((specialist) => specialist.id === id);
      if (index === -1) return { errors: ['id "' + id + '" not found'] };
      manifest.specialists[index] = target;
    }
  } else {
    // Edit the cloned profile in place. A model change must preserve every field outside this form.
    const target: SquadEphemeral | null = form.isNew ? { id, purpose: "" } : manifestEphemeral(manifest, id);
    if (!target) return { errors: ['id "' + id + '" not found'] };
    if (fields.purpose !== undefined) target.purpose = fields.purpose;
    for (const key of ["role", "domain", "owner", "model"] as const) {
      if (fields[key] === undefined) continue;
      if (fields[key]) target[key] = fields[key];
      else delete target[key];
    }
    applyIdentityFields(target, fields);
    if (fields.memory === "private") target.memory = "private";
    else if (fields.memory === "") delete target.memory;
    if (thinking) target.thinking = thinking as SquadEphemeral["thinking"];
    else if (fields.thinking === "") delete target.thinking;
    if (runTimeoutSeconds !== undefined) target.runTimeoutSeconds = runTimeoutSeconds;
    else if (fields.runTimeoutSeconds === "") delete target.runTimeoutSeconds;
    for (const key of ["allow", "deny"] as const) {
      const value = fields[key === "allow" ? "toolsAllow" : "toolsDeny"];
      if (value === undefined || value === (target.tools?.[key] ?? []).join(", ")) continue;
      const list = splitList(value);
      if (list.length) (target.tools ??= {})[key] = list;
      else if (target.tools) delete target.tools[key];
    }
    if (target.tools && !Object.keys(target.tools).length) delete target.tools;
    for (const key of ["skills", "sharedRoots"] as const) {
      if (fields[key] === undefined || fields[key] === (target[key] ?? []).join(", ")) continue;
      const list = splitList(fields[key]);
      if (list.length) target[key] = list;
      else delete target[key];
    }
    if (target.memory === "private") {
      if (!target.owner) errors.push("Choose an owner for private memory.");
      if (!manifest.sandbox.enabled) errors.push("Private memory requires OpenShell or Docker.");
      if (PRIVATE_MEMORY_TOOLS.some((tool) => !target.tools?.allow?.includes(tool) || target.tools.deny?.includes(tool))) {
        errors.push("Allow " + PRIVATE_MEMORY_TOOLS.join(", ") + " for private memory and remove them from Tools deny.");
      }
    }
    if (errors.length) return { errors };
    if (form.isNew) manifest.ephemerals.push(target);
  }

  return { manifest };
}

export const EDIT_MODEL_RULES = {
  constants: {
    AVATAR_MAX_CHARS, ID_PATTERN, THINKING_VALUES, PRIVATE_MEMORY_TOOLS, SKIN_TOKEN_KEYS, SKIN_SHAPE_FIELDS, SKIN_SHAPE_DEFAULTS,
    MEMORY_ADAPTER_OPTIONS, MEMORY_ADAPTER_HELP, MEMORY_VAULT_MAX_LEN, ABSOLUTE_PATH_RE,
  },
  functions: [
    capitalize, splitList, deriveDomain, inferHostRole, resolveSkinShape, manifestSpecialist, manifestEphemeral,
    formForMember, formForEphemeral, runsInOf, applyRunsIn, formForSquad, projectRowsFromFields,
    nextStepsModel, formForArchetype, formForHostAgent, appendEphemerals, applyMemoryFields, applySquadForm, buildProposedManifest,
  ],
};
