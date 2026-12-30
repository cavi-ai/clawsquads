// Guards saved workflows against depending on temporary/scratch directories (`tmp`, `.tmp`, `/tmp`,
// `/var/tmp`, `/private/tmp`). Scratch dirs are fine for throwaway or test runs, never durable steps.
import type { SquadManifest, SquadWorkflow } from "../manifest/squad-manifest.js";

const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const DRIVE_OR_SCHEME_RE = /^[a-z][a-z0-9+.-]{1,}:\//i;
const NOTE_PATH_RE = /(?:^|[\s([`"'])([\w.<>/@~%+:\\-]+)/g;
const TEMP_SEGMENTS = new Set(["tmp", ".tmp"]);
const PATH_SEPARATORS = /[/\\]+/;
type WorkflowSharedPathContext = Pick<SquadManifest, "sharedDir" | "sharedMount" | "sandbox">;

function sharedRoots(manifest: WorkflowSharedPathContext): string[] {
  return manifest.sandbox.enabled ? [manifest.sharedDir, manifest.sharedMount] : [manifest.sharedDir];
}

/** True when a local path traverses a `tmp` or `.tmp` directory segment. */
export function isTemporaryPath(raw: string, roots: readonly string[] = []): boolean {
  const value = raw.trim();
  if (!value || URL_SCHEME_RE.test(value) || DRIVE_OR_SCHEME_RE.test(value)) return false;
  let relative = value;
  if (!value.split(PATH_SEPARATORS).includes("..")) {
    for (const root of roots) {
      const prefix = root.replace(/[/\\]+$/, "");
      if (value === prefix || value.startsWith(prefix + "/") || value.startsWith(prefix + "\\")) {
        relative = value.slice(prefix.length);
        break;
      }
    }
  }
  return relative.split(PATH_SEPARATORS).some((segment) => TEMP_SEGMENTS.has(segment.toLowerCase()));
}

/** Extracts explicit file/subpath references under a `tmp/` or `.tmp/` directory from prose. */
export function findTemporaryNoteRefs(text: string | undefined, roots: readonly string[] = []): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  for (const match of text.matchAll(NOTE_PATH_RE)) {
    const ref = match[1]!.replace(/[.,;:!?]+$/, "");
    const path = ref.replace(/[/\\]+$/, "");
    const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    if (separator >= 0 && isTemporaryPath(path.slice(0, separator), roots)) seen.add(ref);
  }
  return [...seen];
}

export type WorkflowTemporaryPathIssue = {
  stepIndex: number;
  stepId: string;
  field: "inputs" | "outputs";
  value: string;
  message: string;
};

export type WorkflowTemporaryNoteIssue = {
  stepIndex: number;
  stepId: string;
  refs: string[];
  message: string;
};

export type WorkflowTemporaryDirIssue = {
  path: string;
  value: string;
  message: string;
};

/** Returns an error message when a single workflow's custom `dir` points into a temporary directory. */
export function workflowDirTemporaryIssue(workflow: Pick<SquadWorkflow, "id" | "dir">): string | undefined {
  if (!workflow.dir || !isTemporaryPath(workflow.dir)) return undefined;
  return `workflow ${JSON.stringify(workflow.id)} dir uses temporary path ${JSON.stringify(workflow.dir)}; link a durable folder instead (or omit dir to use <workflowsDir>/${workflow.id}/)`;
}

/** Reports custom `workflowsDir` or per-workflow `dir` entries pointing into a temporary directory. */
export function workflowTemporaryDirIssues(
  manifest: Pick<SquadManifest, "workflowsDir" | "workflows">,
): WorkflowTemporaryDirIssue[] {
  const issues: WorkflowTemporaryDirIssue[] = [];
  if (manifest.workflowsDir && isTemporaryPath(manifest.workflowsDir)) {
    issues.push({
      path: "workflowsDir",
      value: manifest.workflowsDir,
      message: `workflowsDir uses temporary path ${JSON.stringify(manifest.workflowsDir)}; link a durable folder instead (or clear it to use <sharedDir>/workflows)`,
    });
  }
  (manifest.workflows ?? []).forEach((workflow, index) => {
    const message = workflowDirTemporaryIssue(workflow);
    if (!message || !workflow.dir) return;
    issues.push({
      path: `workflows.${index}.dir`,
      value: workflow.dir,
      message,
    });
  });
  return issues;
}

/** Reports every step `inputs` or `outputs` entry pointing into a temporary directory. */
export function workflowTemporaryPathIssues(manifest: WorkflowSharedPathContext, workflow: Pick<SquadWorkflow, "id" | "steps">): WorkflowTemporaryPathIssue[] {
  const issues: WorkflowTemporaryPathIssue[] = [];
  const roots = sharedRoots(manifest);
  workflow.steps.forEach((step, stepIndex) => {
    for (const field of ["inputs", "outputs"] as const) {
      for (const value of step[field] ?? []) {
        if (!isTemporaryPath(value, roots)) continue;
        issues.push({
          stepIndex,
          stepId: step.id,
          field,
          value,
          message: `step ${JSON.stringify(step.id)} ${field} uses temporary path ${JSON.stringify(value)}; use the workflow folder (<workflowsDir>/${workflow.id}/briefs/, inputs/, or runs/)`,
        });
      }
    }
  });
  return issues;
}

/** Reports every step whose `notes` or `check` references explicit files under `tmp/` or `.tmp/`. */
export function workflowTemporaryNoteIssues(manifest: WorkflowSharedPathContext, workflow: Pick<SquadWorkflow, "id" | "steps">): WorkflowTemporaryNoteIssue[] {
  const issues: WorkflowTemporaryNoteIssue[] = [];
  const roots = sharedRoots(manifest);
  workflow.steps.forEach((step, stepIndex) => {
    const refs = [...new Set([
      ...findTemporaryNoteRefs(step.notes, roots),
      ...findTemporaryNoteRefs(step.check, roots),
    ])];
    if (!refs.length) return;
    issues.push({
      stepIndex,
      stepId: step.id,
      refs,
      message: `step ${JSON.stringify(step.id)} references temporary file path(s) (${refs.join(", ")}); move durable briefs, protocols, and scripts into <workflowsDir>/${workflow.id}/briefs/, inputs/, or runs/`,
    });
  });
  return issues;
}
