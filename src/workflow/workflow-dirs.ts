// Single source of truth for organized workflow directory layout, context-aware paths, and
// idempotent scaffolding. Default root is `<sharedDir>/workflows`; operators may link a custom
// squad-level `workflowsDir` or per-workflow `dir`.
import fs from "node:fs/promises";
import path from "node:path";

import { hasSharedBind } from "../host/host-sandbox.js";
import type { SquadManifest, SquadWorkflow } from "../manifest/squad-manifest.js";

/** Canonical subdirectories created inside every workflow directory. */
export const WORKFLOW_SUBDIRS = ["briefs", "inputs", "runs"] as const;

export type WorkflowFolderScope = "workflow" | "squad" | "default";

export type WorkflowFolderLayout = {
  dir: string;
  briefs: string;
  inputs: string;
  runs: string;
  custom: boolean;
  scope: WorkflowFolderScope;
};

/** Host-absolute root holding squad workflows: custom `manifest.workflowsDir`, else `<sharedDir>/workflows`. */
export function resolveWorkflowsRoot(manifest: Pick<SquadManifest, "sharedDir" | "workflowsDir">): string {
  return manifest.workflowsDir ? path.resolve(manifest.workflowsDir) : path.join(path.resolve(manifest.sharedDir), "workflows");
}

/** Host-absolute directory for one workflow: custom `workflow.dir`, else `<workflowsRoot>/<workflow.id>`. */
export function resolveWorkflowDir(
  manifest: Pick<SquadManifest, "sharedDir" | "workflowsDir">,
  workflow: Pick<SquadWorkflow, "id" | "dir">,
): string {
  return workflow.dir ? path.resolve(workflow.dir) : path.join(resolveWorkflowsRoot(manifest), workflow.id);
}

/** Structured layout for one workflow folder and whether it comes from a custom link. */
export function workflowFolderLayout(
  manifest: Pick<SquadManifest, "sharedDir" | "workflowsDir">,
  workflow: Pick<SquadWorkflow, "id" | "dir">,
): WorkflowFolderLayout {
  const dir = resolveWorkflowDir(manifest, workflow);
  const scope: WorkflowFolderScope = workflow.dir ? "workflow" : manifest.workflowsDir ? "squad" : "default";
  return {
    dir,
    briefs: path.join(dir, "briefs"),
    inputs: path.join(dir, "inputs"),
    runs: path.join(dir, "runs"),
    custom: scope !== "default",
    scope,
  };
}

function mapPathForSandbox(
  manifest: Pick<SquadManifest, "sharedDir" | "sharedMount">,
  hostPath: string,
  options?: { sandboxed?: boolean; hasSharedBind?: boolean },
): string {
  const resolved = path.resolve(hostPath);
  if (!options?.sandboxed || !options.hasSharedBind) return resolved;
  const sharedDir = path.resolve(manifest.sharedDir);
  const rel = path.relative(sharedDir, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return resolved;
  if (!rel) return manifest.sharedMount;
  return path.posix.join(manifest.sharedMount, ...rel.split(path.sep));
}

/** Workflows root as seen by an agent (mapped under `sharedMount` when sandboxed with shared bind). */
export function workflowRootForContext(
  manifest: Pick<SquadManifest, "sharedDir" | "sharedMount" | "workflowsDir">,
  options?: { sandboxed?: boolean; hasSharedBind?: boolean },
): string {
  return mapPathForSandbox(manifest, resolveWorkflowsRoot(manifest), options);
}

/** Single workflow directory as seen by an agent (mapped under `sharedMount` when sandboxed with shared bind). */
export function workflowDirForContext(
  manifest: Pick<SquadManifest, "sharedDir" | "sharedMount" | "workflowsDir">,
  workflow: Pick<SquadWorkflow, "id" | "dir">,
  options?: { sandboxed?: boolean; hasSharedBind?: boolean },
): string {
  return mapPathForSandbox(manifest, resolveWorkflowDir(manifest, workflow), options);
}

export function workflowDirForAgent(
  manifest: SquadManifest,
  workflow: Pick<SquadWorkflow, "id" | "dir">,
  hostConfig: unknown,
  agentId: string,
  sandboxed = true,
): string {
  return workflowDirForContext(manifest, workflow, { sandboxed, hasSharedBind: hasSharedBind(hostConfig, agentId, manifest) });
}

async function ensureDir(target: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(target);
    if (!stat.isDirectory()) {
      throw new Error(`Workflow path is not a directory: ${target}`);
    }
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await fs.mkdir(target, { recursive: true });
  return true;
}

/** Idempotently creates `<dir>`, `<dir>/briefs`, `<dir>/inputs`, and `<dir>/runs` without touching existing files. */
export async function ensureWorkflowDirs(
  manifest: Pick<SquadManifest, "sharedDir" | "workflowsDir">,
  workflow: Pick<SquadWorkflow, "id" | "dir">,
): Promise<{ dir: string; created: string[] }> {
  const layout = workflowFolderLayout(manifest, workflow);
  const targets = [layout.dir, layout.briefs, layout.inputs, layout.runs];
  const created: string[] = [];
  for (const target of targets) {
    if (await ensureDir(target)) created.push(target);
  }
  return { dir: layout.dir, created };
}

/** Idempotently creates the squad's workflows root and every saved workflow's organized folder tree. */
export async function ensureSquadWorkflowDirs(
  manifest: Pick<SquadManifest, "sharedDir" | "workflowsDir" | "workflows">,
): Promise<void> {
  await ensureDir(resolveWorkflowsRoot(manifest));
  for (const workflow of manifest.workflows ?? []) {
    await ensureWorkflowDirs(manifest, workflow);
  }
}
