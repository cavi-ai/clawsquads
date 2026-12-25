// Turns "give this task to this member" into the Workboard card a squad is allowed to create.
//
// This is where ClawSquads' authority lives for cards: the assigned agent must be a standing member
// the manifest declares, and a card's workspace must be one of the manifest's projects. A profile
// is never a card's `agentId`, even when it has a backing workspace. The card itself is created
// and executed by Workboard (see workboard-runner.ts); this module is pure so the rule is testable
// without a host.

import path from "node:path";

import { listFirstClassMembers, listProjects, type SquadManifest } from "../manifest/squad-manifest.js";
import { isAuthorizedSharedRef } from "../squad/squad-registry.js";
import { fail, type Failure } from "../values.js";

/** Mirrors Workboard's own priority set (packages/workboard-contract WORKBOARD_PRIORITIES). */
export const SQUAD_CARD_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type SquadCardPriority = (typeof SQUAD_CARD_PRIORITIES)[number];

/** Mirrors packages/workboard-contract WORKBOARD_BOARD_ID_PATTERN, so a squad id is always a valid board id. */
const BOARD_ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;

/** Workboard's `workspace` for a card that runs in a project folder (`kind: "dir"`, `path` absolute). */
export type SquadCardWorkspace = { kind: "dir"; path: string };

/** Workboard's own path cap is not published; this bounds what a tool argument can carry. */
export const SQUAD_CARD_WORKSPACE_PATH_MAX = 2000;

/** Workboard rejects card titles longer than this. */
export const SQUAD_CARD_TITLE_MAX = 180;

export type SquadCardSpec = {
  title: string;
  agentId: string;
  boardId: string;
  priority: SquadCardPriority;
  notes?: string;
  labels?: string[];
  parents?: string[];
  idempotencyKey?: string;
  workspace?: SquadCardWorkspace;
  /** A card Workboard holds until explicitly released. */
  status?: "blocked" | "scheduled";
  /** Declared workflow outputs that must be published via `squad_handoff` before completion. */
  handoffOutputs?: { text: string[]; references: string[] };
  handoffInputs?: string[];
};

export type BuildSquadCardSpecInput = {
  manifest: SquadManifest;
  /** Home manifest for a cross-squad assignment. The consumer's reference alone grants no access. */
  sharedHome?: SquadManifest;
  member: string;
  task: string;
  notes?: string;
  priority?: string;
  /** Defaults to the squad id: one board per squad. */
  board?: string;
  labels?: string[];
  parents?: string[];
  idempotencyKey?: string;
  workspace?: { kind?: string; path?: string };
};

export type BuildSquadCardSpecResult =
  | { ok: true; spec: SquadCardSpec }
  | Failure;

/** True when `target` is `dir` or a path inside it. Lexical: neither path is read from disk. */
export function isInsideDir(dir: string, target: string): boolean {
  const relative = path.relative(path.resolve(dir), path.resolve(target));
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function isPriority(value: string): value is SquadCardPriority {
  return (SQUAD_CARD_PRIORITIES as readonly string[]).includes(value);
}

// Cuts at the last space within the limit, else hard at limit-1, and ends with "…".
function cutTitle(text: string): string {
  const window = text.slice(0, SQUAD_CARD_TITLE_MAX);
  const space = window.lastIndexOf(" ");
  const head = space > 0 ? text.slice(0, space).trimEnd() : text.slice(0, SQUAD_CARD_TITLE_MAX - 1);
  return `${head}…`;
}

export function buildSquadCardSpec(input: BuildSquadCardSpecInput): BuildSquadCardSpecResult {
  const { manifest } = input;
  const members = listFirstClassMembers(manifest);
  const known = members.map((entry) => entry.id).join(", ");
  const member = input.member.trim();
  const fullTask = input.task.trim();
  const oneLine = fullTask.replace(/\s+/g, " ");
  const overLong = oneLine.length > SQUAD_CARD_TITLE_MAX;
  const title = overLong ? cutTitle(oneLine) : oneLine;

  if (!title) {
    return fail("a card needs a task");
  }
  if (!members.some((entry) => entry.id === member) && !isAuthorizedSharedRef(input.sharedHome, manifest, member)) {
    if (manifest.ephemerals.some((ephemeral) => ephemeral.id === member)) {
      return fail(
        `${JSON.stringify(member)} is an ephemeral profile, not a standing member. A Workboard card ` +
          `needs an agent with a workspace to run it. Members: ${known}.`,
      );
    }
    return fail(`${JSON.stringify(member)} is not a member of squad ${manifest.id}. Members: ${known}.`);
  }

  // A blank priority is "no preference", not a request for a priority named "".
  const priority = input.priority?.trim() || "normal";
  if (!isPriority(priority)) {
    return fail(`unknown priority ${JSON.stringify(priority)}; use one of ${SQUAD_CARD_PRIORITIES.join(", ")}`);
  }

  const boardId = input.board?.trim() || manifest.id;
  if (!BOARD_ID_RE.test(boardId)) {
    return fail(`board id ${JSON.stringify(boardId)} is not a valid Workboard board id (${String(BOARD_ID_RE)})`);
  }

  if (input.idempotencyKey && input.idempotencyKey.length > 160) {
    return fail("idempotency key must be 160 characters or fewer");
  }

  let workspace: SquadCardWorkspace | undefined;
  if (input.workspace !== undefined) {
    const workspacePath = input.workspace.path?.trim() ?? "";
    if (input.workspace.kind !== "dir") {
      return fail(`workspace kind must be "dir", got ${JSON.stringify(input.workspace.kind)}`);
    }
    if (!workspacePath || !path.isAbsolute(workspacePath)) {
      return fail("workspace path must be an absolute directory path");
    }
    if (workspacePath.length > SQUAD_CARD_WORKSPACE_PATH_MAX) {
      return fail(`workspace path must be ${SQUAD_CARD_WORKSPACE_PATH_MAX} characters or fewer`);
    }
    // A card runs under the operator's authority, so a member names only folders the operator listed.
    const projects = listProjects(manifest);
    if (!projects.some((project) => isInsideDir(project.path, workspacePath))) {
      return fail(
        projects.length
          ? `workspace path must be inside one of squad ${manifest.id}'s projects: ${projects.map((project) => `${project.id} (${project.path})`).join(", ")}`
          : `squad ${manifest.id} has no projects, so a card cannot name a workspace; the operator adds the folder under projects in the squad's manifest first`,
      );
    }
    workspace = { kind: "dir", path: path.resolve(workspacePath) };
  }

  const givenNotes = input.notes?.trim() || undefined;
  const notes = overLong || /[\r\n]/.test(fullTask) ? (givenNotes ? `${fullTask}\n\n${givenNotes}` : fullTask) : givenNotes;
  const labels = input.labels?.map((label) => label.trim()).filter(Boolean);
  const parents = input.parents?.map((parent) => parent.trim()).filter(Boolean);
  return {
    ok: true,
    spec: {
      title,
      agentId: member,
      boardId,
      priority,
      ...(notes ? { notes } : {}),
      ...(labels && labels.length ? { labels } : {}),
      ...(parents && parents.length ? { parents } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(workspace ? { workspace } : {}),
    },
  };
}
