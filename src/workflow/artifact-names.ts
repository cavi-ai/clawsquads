import path from "node:path";
import type { SquadManifest, SquadWorkflowStep } from "../manifest/squad-manifest.js";

/** Names are relative to the team root, including paths prefixed with that root. */
export function artifactName(manifest: SquadManifest, value: string): string | undefined {
  const root = manifest.sandbox.enabled ? manifest.sharedMount : manifest.sharedDir;
  const prefix = root.endsWith("/") ? root : root + "/";
  const name = value.startsWith(prefix) ? value.slice(prefix.length) : value;
  if (/[:\\\u0000-\u001f\u007f]/.test(name) || name.split("/").some((part) => !part || part.startsWith("."))) return undefined;
  return name;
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
