import fs from "node:fs/promises";
import path from "node:path";
import type { SquadManifest, SquadWorkflow } from "../manifest/squad-manifest.js";
import { isTemporaryPath, relativeArtifactPath, sharedWorkflowRoots, type planWorkflowPathRepair } from "../tab-rules/workflow-path-repair.js";
import { transferNames } from "./artifact-names.js";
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

async function staticFileError(target: string, directory: boolean): Promise<string | undefined> {
  const stat = await fs.stat(target).catch(() => undefined);
  if (!stat?.isDirectory() && (directory || !stat?.isFile())) {
    return `Workflow path repair needs "${target}". Move the referenced file or folder there before retrying.`;
  }
}

function outputOwners(outputs: ReadonlyMap<string, Set<string>>): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  for (const [step, paths] of outputs) {
    for (const file of paths) {
      const writers = owners.get(file) ?? [];
      writers.push(step);
      owners.set(file, writers);
    }
  }
  return owners;
}

function introducesSharedOutput(before: Map<string, string[]>, after: Map<string, string[]>): boolean {
  const group = (writers: string[]) => JSON.stringify([...writers].sort());
  const retired = new Map<string, number>();
  for (const [file, writers] of before) {
    if (writers.length < 2 || after.has(file)) continue;
    const key = group(writers);
    retired.set(key, (retired.get(key) ?? 0) + 1);
  }
  for (const [file, writers] of after) {
    if (writers.length < 2) continue;
    const previous = before.get(file);
    if (previous) {
      if (writers.every((writer) => previous.includes(writer))) continue;
      return true;
    }
    const key = group(writers);
    const available = retired.get(key) ?? 0;
    if (!available) return true;
    retired.set(key, available - 1);
  }
  return false;
}

/** A repair may drop scratch inputs, but must preserve the distinct outputs and their consumers. */
export function repairHandoffError(manifest: SquadManifest, before: SquadWorkflow, after: SquadWorkflow): string | undefined {
  const names = (paths: string[] = []) => new Set(paths.map((file) => relativeArtifactPath(manifest, file.trim()).replace(/\/$/, "")));
  const outputs = (workflow: SquadWorkflow) => new Map(workflow.steps.map((step) => [step.id, names(step.outputs)]));
  const old = outputs(before);
  const next = outputs(after);
  const beforeOwners = outputOwners(old);
  const afterOwners = outputOwners(next);
  if (afterOwners.size < beforeOwners.size || introducesSharedOutput(beforeOwners, afterOwners)) {
    return "Path repair must keep distinct workflow outputs. Choose a separate path for each artifact.";
  }
  const revised = new Map(after.steps.map((step) => [step.id, step]));
  for (const step of before.steps) {
    if (old.get(step.id)!.size > (next.get(step.id)?.size ?? 0)) {
      return `Path repair must keep the distinct outputs of step "${step.id}".`;
    }
    const previousInputs = names(step.inputs);
    const revisedStep = revised.get(step.id);
    const revisedInputs = names(revisedStep?.inputs);
    for (const producer of step.needs ?? []) {
      const transfers = (files: Set<string> | undefined, inputs: Set<string>) => [...(files ?? [])].filter((name) => inputs.has(name)).length;
      const kept = revisedStep?.needs?.includes(producer) ? transfers(next.get(producer), revisedInputs) : 0;
      if (transfers(old.get(producer), previousInputs) > kept) {
        return `Path repair must keep the handoffs from "${producer}" to "${step.id}".`;
      }
    }
  }
}

export async function workflowPathEditError(before: SquadManifest, after: SquadManifest): Promise<string | undefined> {
  const folderError = await workflowPathMoveError(before, after);
  if (folderError) return folderError;
  const roots = sharedWorkflowRoots(before);
  const previous = new Map(before.workflows?.map((workflow) => [workflow.id, workflow]));
  for (const workflow of after.workflows ?? []) {
    const original = previous.get(workflow.id);
    if (!original) continue;
    const dir = resolveWorkflowDir(after, workflow);
    const inputs = new Map(original.steps.map((step) => [step.id, step.inputs ?? []]));
    const outputs = new Map(workflow.steps.map((step) => [step.id, transferNames(after, step.outputs)]));
    for (const step of workflow.steps) {
      const oldInputs = inputs.get(step.id);
      if (!oldInputs?.some((file) => isTemporaryPath(file, roots) && !step.inputs?.includes(file))) continue;
      const produced = new Set(step.needs?.flatMap((id) => outputs.get(id) ?? []));
      for (const file of step.inputs ?? []) {
        if (oldInputs.includes(file) || isTemporaryPath(file, sharedWorkflowRoots(after))) continue;
        if (transferNames(after, [file]).some((name) => produced.has(name))) continue;
        const mount = after.sharedMount.replace(/\/$/, "") + "/";
        const target = after.sandbox.enabled && file.startsWith(mount)
          ? path.resolve(after.sharedDir, file.slice(mount.length))
          : path.resolve(dir, file);
        const error = await staticFileError(target, file.endsWith("/"));
        if (error) return error;
      }
    }
  }
}

export async function workflowPathRepairError(
  saved: SquadManifest, submitted: SquadManifest, repair: ReturnType<typeof planWorkflowPathRepair>,
): Promise<string | undefined> {
  if (repair.error) return repair.error;
  if (!repair.rewrites) return "No temporary workflow paths were found.";
  const folderError = await workflowPathMoveError(submitted, repair.manifest) ?? await workflowPathMoveError(saved, repair.manifest);
  if (folderError) return folderError;
  for (const workflow of repair.manifest.workflows ?? []) {
    for (const file of repair.staticFiles.get(workflow.id) ?? []) {
      const target = path.join(resolveWorkflowDir(repair.manifest, workflow), file);
      const error = await staticFileError(target, file.endsWith("/"));
      if (error) return error;
    }
  }
}
