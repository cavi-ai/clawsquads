import path from "node:path";
import { listWorkflows, type SquadManifest, type SquadWorkflowStep } from "../manifest/squad-manifest.js";

/** Setup files describe intended sharing. Only the per-turn context can confirm a Docker bind. */
export function handoffGuidance(manifest: SquadManifest): string {
  if (!manifest.sandbox.enabled) return "Use the shared directory only when the current turn provides one.";
  if (manifest.sandbox.backend === "openshell") return "Use Workboard attachments and squad_handoff for declared workflow files. Keep drafts private.";
  return "Use " + manifest.sharedMount + " only when the current turn confirms that Docker mount. On OpenShell, use Workboard attachments and squad_handoff.";
}

/** Names are relative to the team root, including paths prefixed with that root. */
export function artifactName(manifest: SquadManifest, value: string): string | undefined {
  const root = manifest.sandbox.enabled ? manifest.sharedMount : manifest.sharedDir;
  const prefix = root.endsWith("/") ? root : root + "/";
  const name = value.startsWith(prefix) ? value.slice(prefix.length) : value;
  if (/[:\\\u0000-\u001f]/.test(name) || name.split("/").some((part) => !part || part.startsWith("."))) return undefined;
  return name;
}

export function outputNames(manifest: SquadManifest): Set<string> {
  const names = new Set<string>();
  for (const workflow of listWorkflows(manifest)) {
    for (const step of workflow.steps) {
      for (const output of step.outputs ?? []) {
        const name = artifactName(manifest, output);
        if (name) names.add(name);
      }
    }
  }
  return names;
}

/** Large media and directories require externally retrievable artifact references. */
export function textArtifacts(manifest: SquadManifest, paths: SquadWorkflowStep["outputs"]): string[] {
  return [...new Set((paths ?? []).flatMap((file) => {
    const name = artifactName(manifest, file);
    return name && /^\.(?:md|txt|csv|json|yaml|yml|srt|vtt|patch|diff)$/i.test(path.posix.extname(name)) ? [name] : [];
  }))];
}

export function referenceArtifacts(manifest: SquadManifest, paths: SquadWorkflowStep["outputs"]): string[] {
  const text = new Set(textArtifacts(manifest, paths));
  return [...new Set((paths ?? []).flatMap((file) => {
    const name = artifactName(manifest, file.replace(/\/$/, ""));
    return name && !text.has(name) ? [name] : [];
  }))];
}

export function transferNames(manifest: SquadManifest, paths: SquadWorkflowStep["outputs"]) {
  return [...textArtifacts(manifest, paths), ...referenceArtifacts(manifest, paths)];
}

export const HANDOFF_INSTRUCTION = "Workboard handoff: attach text (up to 256 KiB) with workboard_attachment_add (id, token, relative fileName, contentBase64). Read parent inputs with squad_handoff (your full cardId, fileName). For media or directories pass workboard_complete artifacts, each with its relative path and an https URL where it can be fetched. Omit trailing slashes.";
