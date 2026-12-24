import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { listWorkflows, parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { ensureSquadPipelineFile } from "../../src/workflow/lobster/lobster-runner.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function fixture() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-pipeline-file-")));
  roots.push(root);
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "member-one" },
    specialists: [],
    workflows: [{ id: "wf1", steps: [{ id: "plan", title: "Plan the launch", runner: "member-one" }] }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return { root, manifest: parsed.manifest, workflow: listWorkflows(parsed.manifest)[0]! };
}

describe("ensureSquadPipelineFile", () => {
  it("writes the validated pipeline into the shared folder", async () => {
    const { root, manifest, workflow } = await fixture();
    const result = await ensureSquadPipelineFile(manifest, workflow);
    expect(result.ok).toBe(true);
    const target = path.join(root, "shared", "pipelines", "wf1.lobster");
    if (result.ok) expect(result.pipelinePath).toBe(target);
    expect(await fs.readFile(target, "utf8")).toContain("plan");
  });

  it("refuses a pipelines directory that is a symlink out of the shared folder", async () => {
    const { root, manifest, workflow } = await fixture();
    const outside = path.join(root, "outside");
    await fs.mkdir(outside, { recursive: true });
    await fs.mkdir(path.join(root, "shared"), { recursive: true });
    await fs.symlink(outside, path.join(root, "shared", "pipelines"));
    const result = await ensureSquadPipelineFile(manifest, workflow);
    expect(await fs.readdir(outside)).toEqual([]);
    expect(result.ok).toBe(false);
  });

  it("refuses a pipeline file that is a symlink to a host file", async () => {
    const { root, manifest, workflow } = await fixture();
    const victim = path.join(root, "victim.txt");
    await fs.writeFile(victim, "host file");
    await fs.mkdir(path.join(root, "shared", "pipelines"), { recursive: true });
    await fs.symlink(victim, path.join(root, "shared", "pipelines", "wf1.lobster"));
    const result = await ensureSquadPipelineFile(manifest, workflow);
    expect(await fs.readFile(victim, "utf8")).toBe("host file");
    expect(result.ok).toBe(false);
  });
});
