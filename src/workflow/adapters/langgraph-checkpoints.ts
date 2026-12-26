import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveStateDir } from "../../../api.js";
import { listProjects, listWorkflows, type SquadManifest, type SquadWorkflow } from "../../manifest/squad-manifest.js";
import { atomicWrite } from "../../memory/fact-file.js";
import { workflowRevision } from "../workflow-revision.js";

export function langGraphRevision(manifest: SquadManifest, workflow: SquadWorkflow): string {
  const revision = workflowRevision(workflow);
  if (!workflow.project) return revision;
  const project = listProjects(manifest).find((entry) => entry.id === workflow.project);
  return createHash("sha256").update(JSON.stringify([revision, project?.path])).digest("hex").slice(0, 24);
}

export type LangGraphCheckpoint = {
  threadId: string;
  assistantId: string;
  revision: string;
  endpoint: string;
  closed?: true;
  approvals: { stepId: string; prompt: string; approvalId?: string }[];
};

export function langGraphCheckpointPath(squadId: string, workflowId: string, stateDir?: string): string {
  return path.join(stateDir ?? path.join(resolveStateDir(), "clawsquads", "langgraph"), squadId, `${workflowId}.json`);
}

export async function loadLangGraphCheckpoint(file: string): Promise<LangGraphCheckpoint | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as LangGraphCheckpoint;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function saveLangGraphCheckpoint(file: string, checkpoint: LangGraphCheckpoint): Promise<void> {
  await atomicWrite(file, JSON.stringify(checkpoint) + "\n", { mode: 0o600, dirMode: 0o700 });
}

export async function readLangGraphApprovals(manifest: SquadManifest) {
  return (await Promise.all(listWorkflows(manifest).map(async (workflow) => {
    const saved = await loadLangGraphCheckpoint(langGraphCheckpointPath(manifest.id, workflow.id)).catch(() => undefined);
    if (!saved || saved.closed || !Array.isArray(saved.approvals) || typeof saved.threadId !== "string" || typeof saved.assistantId !== "string") return;
    return {
      workflowId: workflow.id, threadId: saved.threadId, assistantId: saved.assistantId, approvals: saved.approvals,
      stale: saved.revision !== langGraphRevision(manifest, workflow),
    };
  }))).filter((entry) => entry !== undefined);
}
