// Applies a squad plan: creates the shared directory and its files. Agent and workspace creation is
// left to `up`: `agents add` for an `agent` member, `templates add` for a `template` member, so this
// step only writes what the plugin owns.
import { constants as fsConstants, existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { SquadAgentAction, SquadAttachAction, SquadPlan, SquadTemplateAction } from "./squad-plan.js";

export type SquadApplyOutcome = {
  target: string;
  state: "created" | "existing";
};

export type SquadApplyResult = {
  squadId: string;
  directories: SquadApplyOutcome[];
  files: SquadApplyOutcome[];
  /** `source: "template"` members: `up` creates these with `templates add`. */
  templates: SquadTemplateAction[];
  /** `source: "agent"` members: `up` creates these with `agents add` and seeds their workspace. */
  agents: SquadAgentAction[];
  /** `source: "host"` members: nothing was written for these — see squad-plan.ts's SquadAttachAction. */
  attached: SquadAttachAction[];
};

async function ensureDirectory(target: string): Promise<SquadApplyOutcome> {
  if (existsSync(target)) {
    const stat = await fs.lstat(target);
    if (!stat.isDirectory()) {
      throw new Error(`Squad path is not a directory: ${target}`);
    }
    return { target, state: "existing" };
  }
  await fs.mkdir(target, { recursive: true });
  return { target, state: "created" };
}

export class InvalidSeedPathError extends Error {}

/** The shared file reader rejects symlinks and hardlinks, so neither can satisfy a seed. */
export async function seedFileExists(target: string): Promise<boolean> {
  try {
    const entry = await fs.lstat(target);
    if (!entry.isFile() || entry.nlink !== 1) {
      throw new InvalidSeedPathError(`Expected a regular file without links at ${target}.`);
    }
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return false;
    if (code === "ENOTDIR") throw new InvalidSeedPathError(`A parent of ${target} is not a directory.`);
    throw error;
  }
}

export async function seedFile(target: string, contents: string): Promise<SquadApplyOutcome> {
  if (await seedFileExists(target)) {
    return { target, state: "existing" };
  }
  await fs.mkdir(path.dirname(target), { recursive: true });
  // Exclusive create: a file that appears between the check and the write stays untouched.
  const handle = await fs.open(target, "wx");
  try {
    await handle.writeFile(contents, "utf8");
  } finally {
    await handle.close();
  }
  return { target, state: "created" };
}

/** Same idempotency contract as `seedFile`, for a binary asset copied from the host instead of text. */
export async function seedFileFromSource(target: string, sourcePath: string): Promise<SquadApplyOutcome> {
  if (await seedFileExists(target)) {
    return { target, state: "existing" };
  }
  await fs.mkdir(path.dirname(target), { recursive: true });
  // Exclusive create: a file that appears between the check and the write stays untouched.
  await fs.copyFile(sourcePath, target, fsConstants.COPYFILE_EXCL);
  return { target, state: "created" };
}

/**
 * Runs a plan. Directory and file work is idempotent, so re-applying an unchanged manifest reports
 * everything as `existing` and rewrites nothing.
 */
export async function applySquadPlan(plan: SquadPlan): Promise<SquadApplyResult> {
  const directories: SquadApplyOutcome[] = [];
  const files: SquadApplyOutcome[] = [];
  const templates: SquadTemplateAction[] = [];
  const agents: SquadAgentAction[] = [];
  const attached: SquadAttachAction[] = [];

  for (const action of plan.actions) {
    if (action.kind === "directory") {
      directories.push(await ensureDirectory(action.target));
      continue;
    }
    if (action.kind === "file") {
      files.push(
        "contents" in action
          ? await seedFile(action.target, action.contents)
          : await seedFileFromSource(action.target, action.sourcePath),
      );
      continue;
    }
    if (action.kind === "attach") {
      // Nothing to write: the host already runs this agent.
      attached.push(action);
      continue;
    }
    if (action.kind === "agent") {
      // Nothing to write here: the workspace is seeded right before `agents add` creates the agent.
      agents.push(action);
      continue;
    }
    templates.push(action);
  }

  return { squadId: plan.squadId, directories, files, templates, agents, attached };
}
