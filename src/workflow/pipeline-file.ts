// The one writer of `<sharedDir>/pipelines/<workflowId>.lobster`. Every member mounts the shared
// folder read-write, so the write goes through the guarded folder.
import fs from "node:fs/promises";
import path from "node:path";
import { FsSafeError } from "openclaw/plugin-sdk/security-runtime";

import { memberFolder } from "../host/member/member-folder.js";
import { squadPipelinePath } from "./lobster/lobster-pipeline.js";
import type { Failure } from "../values.js";

export type PipelineFileWrite = { ok: true; path: string } | (Failure & { path: string });

export async function writeSquadPipelineFile(sharedDir: string, workflowId: string, yaml: string): Promise<PipelineFileWrite> {
  const sharedPath = path.resolve(sharedDir);
  const target = squadPipelinePath(sharedPath, workflowId);
  await fs.mkdir(sharedPath, { recursive: true });
  try {
    const shared = await memberFolder(sharedPath);
    await shared.write(path.relative(sharedPath, target), yaml, { mkdir: true });
    return { ok: true, path: target };
  } catch (error) {
    if (!(error instanceof FsSafeError)) throw error;
    return { ok: false, path: target, errors: [`${target} was not written: ${error.message}`] };
  }
}
