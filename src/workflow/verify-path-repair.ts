import fs from "node:fs/promises";
import path from "node:path";
import type { SquadManifest } from "../manifest/squad-manifest.js";
import type { planWorkflowPathRepair } from "../tab-rules/workflow-path-repair.js";
import { isTemporaryPath } from "./durable-paths.js";
import { resolveWorkflowDir, resolveWorkflowsRoot, WORKFLOW_SUBDIRS } from "./workflow-dirs.js";

type Scaffold = ReadonlyMap<string, Scaffold>;
const EMPTY: Scaffold = new Map();
const WORKFLOW_SCAFFOLD: Scaffold = new Map(WORKFLOW_SUBDIRS.map((name) => [name, EMPTY]));

async function isEmptyScaffold(dir: string, scaffold: Scaffold): Promise<boolean> {
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return false;
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const children = scaffold.get(entry.name);
      if (!entry.isDirectory() || !children || !await isEmptyScaffold(path.join(dir, entry.name), children)) return false;
    }
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

export async function workflowPathMoveError(before: SquadManifest, after: SquadManifest): Promise<string | undefined> {
  const message = (from: string, to: string) => `Workflow path repair needs the files moved from "${from}" to "${to}", or a durable folder selected.`;
  if (before.workflowsDir && isTemporaryPath(before.workflowsDir)) {
    const from = resolveWorkflowsRoot(before);
    const to = resolveWorkflowsRoot(after);
    const scaffold = new Map((before.workflows ?? []).map((wf) => [wf.id, WORKFLOW_SCAFFOLD]));
    if (from !== to && !await isEmptyScaffold(from, scaffold)) return message(from, to);
  }
  const next = new Map(after.workflows?.map((workflow) => [workflow.id, workflow]));
  for (const workflow of before.workflows ?? []) {
    const repaired = next.get(workflow.id);
    if (!repaired || !workflow.dir || !isTemporaryPath(workflow.dir)) continue;
    const from = resolveWorkflowDir(before, workflow);
    const to = resolveWorkflowDir(after, repaired);
    if (from !== to && !await isEmptyScaffold(from, WORKFLOW_SCAFFOLD)) return message(from, to);
  }
}

export async function workflowPathRepairError(
  saved: SquadManifest, submitted: SquadManifest, repair: ReturnType<typeof planWorkflowPathRepair>,
): Promise<string | undefined> {
  if (!repair.rewrites) return "No temporary workflow paths were found.";
  const folderError = await workflowPathMoveError(submitted, repair.manifest) ?? await workflowPathMoveError(saved, repair.manifest);
  if (folderError) return folderError;
  for (const workflow of repair.manifest.workflows ?? []) {
    for (const file of repair.staticFiles.get(workflow.id) ?? []) {
      const target = path.join(resolveWorkflowDir(repair.manifest, workflow), file);
      const stat = await fs.stat(target).catch(() => undefined);
      if (!stat?.isDirectory() && (file.endsWith("/") || !stat?.isFile())) {
        return `Workflow path repair needs "${target}". Move the referenced file or folder there before retrying.`;
      }
    }
  }
}
