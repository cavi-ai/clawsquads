import type { SquadManifest, SquadWorkflow } from "../manifest/squad-manifest.js";

const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const DRIVE_OR_SCHEME_RE = /^[a-z][a-z0-9+.-]{1,}:\//i;
const NOTE_PATH_RE = /(?:^|[\s([\x60"'])([\w.<>/@~%+:\\-]+)/g;
const TEMP_SEGMENTS = ["tmp", ".tmp"];
const PATH_SEPARATORS = /[/\\]+/;
const STATIC_BRIEF_RE = /(?:^|[-_/])(brief|runner|protocol|answer|guide|rules)/i;
type WorkflowSharedPathContext = Pick<SquadManifest, "sharedDir" | "sharedMount" | "sandbox">;

export function sharedWorkflowRoots(manifest: WorkflowSharedPathContext): string[] {
  return manifest.sandbox.enabled ? [manifest.sharedDir, manifest.sharedMount] : [manifest.sharedDir];
}

export function relativeArtifactPath(manifest: WorkflowSharedPathContext, value: string): string {
  const root = manifest.sandbox.enabled ? manifest.sharedMount : manifest.sharedDir;
  const prefix = root.endsWith("/") ? root : root + "/";
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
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
  return relative.split(PATH_SEPARATORS).some((segment) => TEMP_SEGMENTS.includes(segment.toLowerCase()));
}

export function temporaryNoteMatches(text: string, roots: readonly string[]): { ref: string; start: number }[] {
  const matches: { ref: string; start: number }[] = [];
  for (const match of text.matchAll(NOTE_PATH_RE)) {
    const ref = match[1]!.replace(/[.,;:!?]+$/, "");
    const path = ref.replace(/[/\\]+$/, "");
    const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    if (separator >= 0 && isTemporaryPath(path.slice(0, separator), roots)) {
      matches.push({ ref, start: match.index + match[0].length - match[1]!.length });
    }
  }
  return matches;
}

function durableWorkflowPath(value: string, kind: "input" | "output"): string {
  const parts = value.replace(/\\/g, "/").split("/");
  const segments = parts.map((part) => part.toLowerCase());
  const temp = Math.max(segments.lastIndexOf("tmp"), segments.lastIndexOf(".tmp"));
  const tail = parts.slice(temp + 1).filter((part) => part && part !== "." && part !== "..");
  if (!tail.length) tail.push("artifact");
  const name = tail.join("/");
  const suffix = /[/\\]$/.test(value) ? "/" : "";
  if (["runs", "briefs", "inputs"].includes(tail[0]!)) return name + suffix;
  const bucket = kind === "output" ? "runs" : STATIC_BRIEF_RE.test(name) ? "briefs" : "inputs";
  return bucket + "/" + name + suffix;
}

function rewriteWorkflowPathText(text: string, roots: readonly string[], replace: (ref: string) => string): string {
  let next = "";
  let start = 0;
  for (const match of temporaryNoteMatches(text, roots)) {
    next += text.slice(start, match.start) + replace(match.ref);
    start = match.start + match.ref.length;
  }
  return next + text.slice(start);
}

function rewriteTemporaryStepPaths(
  manifest: SquadManifest, workflow: SquadWorkflow, staticFiles: Set<string>,
) {
  const roots = sharedWorkflowRoots(manifest);
  const producers = new Map<string, string>();
  const key = (value: string) => relativeArtifactPath(manifest, value).replace(/\/$/, "");
  const sources = new Map<string, string>();
  let error: string | undefined;
  const reserve = (source: string, destination: string) => {
    const name = key(destination);
    const prior = sources.get(name);
    if (prior !== undefined && prior !== source) {
      error ??= 'Workflow "' + workflow.id + '" would merge "' + prior + '" and "' + source + '" at "' + name + '". Choose distinct paths.';
    }
    sources.set(name, source);
    return destination;
  };
  for (const step of workflow.steps) {
    for (const value of [...(step.inputs ?? []), ...(step.outputs ?? [])]) {
      if (!isTemporaryPath(value, roots)) reserve(key(value.trim()), value.trim());
    }
  }
  let count = 0;
  for (const step of workflow.steps) {
    if (!step.outputs) continue;
    const start = count;
    const outputs = step.outputs.map((value) => {
      if (!isTemporaryPath(value, roots)) return value;
      const name = key(value.trim());
      const next = producers.get(name) ?? durableWorkflowPath(value.trim(), "output");
      producers.set(name, next);
      count += 1;
      return reserve(name, next);
    });
    if (count !== start) step.outputs = [...new Set(outputs)];
  }
  const replaceInput = (value: string) => {
    count += 1;
    const produced = producers.get(key(value.trim()));
    if (produced !== undefined) return produced;
    const next = durableWorkflowPath(value.trim(), "input");
    staticFiles.add(next);
    return reserve(key(value.trim()), next);
  };
  for (const step of workflow.steps) {
    if (step.inputs) {
      const start = count;
      const inputs = step.inputs.map((value) => isTemporaryPath(value, roots) ? replaceInput(value) : value);
      if (count !== start) step.inputs = [...new Set(inputs)];
    }
    if (step.notes) step.notes = rewriteWorkflowPathText(step.notes, roots, replaceInput);
    if (step.check) step.check = rewriteWorkflowPathText(step.check, roots, replaceInput);
  }
  return { count, error };
}

export function planWorkflowPathRepair(manifest: SquadManifest, targetId: string) {
  const next = structuredClone(manifest);
  const staticFiles = new Map<string, Set<string>>();
  let changed = 0;
  let rewrites = 0;
  if (targetId === "*" && next.workflowsDir && isTemporaryPath(next.workflowsDir)) {
    delete next.workflowsDir;
    changed += 1;
    rewrites += 1;
  }
  for (const workflow of next.workflows ?? []) {
    if (targetId !== "*" && workflow.id !== targetId) continue;
    const files = new Set<string>();
    let { count, error } = rewriteTemporaryStepPaths(next, workflow, files);
    if (error) return { manifest, changed: 0, rewrites: 0, staticFiles: new Map<string, Set<string>>(), error };
    if (workflow.dir && isTemporaryPath(workflow.dir)) {
      delete workflow.dir;
      count += 1;
    }
    if (files.size) staticFiles.set(workflow.id, files);
    if (count) changed += 1;
    rewrites += count;
  }
  return { manifest: next, changed, rewrites, staticFiles, error: undefined };
}

export const WORKFLOW_PATH_REPAIR_RULES = {
  constants: { URL_SCHEME_RE, DRIVE_OR_SCHEME_RE, NOTE_PATH_RE, TEMP_SEGMENTS, PATH_SEPARATORS, STATIC_BRIEF_RE },
  functions: [
    sharedWorkflowRoots, relativeArtifactPath, isTemporaryPath, temporaryNoteMatches,
    durableWorkflowPath, rewriteWorkflowPathText, rewriteTemporaryStepPaths, planWorkflowPathRepair,
  ],
};
