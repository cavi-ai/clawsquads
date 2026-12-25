// `clawsquads workflow list|remove`: the operator's view of a squad's saved workflows and its delete.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { listManifestHistory } from "../../src/manifest/squad-history.js";
import { cliWorkboardPort } from "../../src/host/host-port.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { removeSquadWorkflow } from "../../src/workflow/workflow-apply.js";
import { cliHarness } from "../helpers/cli-harness.js";
import { workshopRun } from "../helpers/workshop-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  process.exitCode = undefined;
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

const step = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: `Do ${id}`, runner: "ds-lead", ...extra });

async function setup(workflows: unknown[] | undefined) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "cli-wf-manage-")));
  roots.push(root);
  const squadsDir = path.join(root, "squads");
  const manifestPath = path.join(squadsDir, "ds-squad", "squad.json");
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  await fs.writeFile(
    manifestPath,
    JSON.stringify({
      schemaVersion: 1,
      id: "ds-squad",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "ds-lead", role: "coordinator" },
      specialists: [],
      ephemerals: [{ id: "ds-reader", purpose: "read a file" }],
      ...(workflows ? { workflows } : {}),
    }),
  );
  const registry = createSquadRegistry({ squadsDir });
  const out: unknown[] = [];
  const jobs = [
    { id: "scheduled-v1", declarationKey: "clawsquads:workflow:ds-squad:weekly-v1" },
    { id: "scheduled-v2", declarationKey: "clawsquads:workflow:ds-squad:weekly-v2" },
    { id: "other-squad", declarationKey: "clawsquads:workflow:another-squad:weekly-v1" },
  ];
  const run: typeof workshopRun = async (args) => {
    if (args[0] === "automations" && args[1] === "list") return { code: 0, stdout: JSON.stringify({ jobs }), stderr: "" };
    if (args[0] === "automations" && args[1] === "rm") {
      const index = jobs.findIndex((job) => job.id === args[2]);
      if (index < 0) return { code: 1, stdout: "", stderr: "automation not found" };
      jobs.splice(index, 1);
      return { code: 0, stdout: "", stderr: "" };
    }
    return workshopRun(args);
  };
  const cli = cliHarness({ writeJson: (value) => out.push(value), registry, runClawCommand: run }, { squadsDir });
  const saved = async () => ((JSON.parse(await fs.readFile(manifestPath, "utf8")) as { workflows?: { id: string }[] }).workflows ?? []).map((wf) => wf.id);
  const hasKey = async () => "workflows" in (JSON.parse(await fs.readFile(manifestPath, "utf8")) as object);
  return { cli, out, registry, manifestPath, saved, hasKey, jobs, run };
}

const OLD = { id: "weekly-v1", name: "Weekly report", steps: [step("pull"), step("write", { needs: ["pull"], approval: { prompt: "Send it?" } })] };
const NEW = { id: "weekly-v2", steps: [step("pull", { ephemeral: "ds-reader" }), step("write", { needs: ["pull"] })] };

describe("workflow list", () => {
  it("lists each saved workflow with its step, lane and approval counts", async () => {
    const { cli, out } = await setup([OLD, NEW]);
    await cli.run("clawsquads workflow list", { squad: "ds-squad", json: true });
    expect(out).toEqual([
      {
        ok: true,
        squad: "ds-squad",
        workflows: [
          { id: "weekly-v1", name: "Weekly report", steps: 2, approvals: 1, lanes: 0 },
          { id: "weekly-v2", steps: 2, approvals: 0, lanes: 1 },
        ],
      },
    ]);
  });

  it("says so when the squad has none, and exits 1 for an unknown squad", async () => {
    const { cli, out } = await setup(undefined);
    await cli.run("clawsquads workflow list", { squad: "ds-squad" });
    expect(cli.logs).toEqual(["squad ds-squad has no workflows"]);
    await cli.run("clawsquads workflow list", { squad: "nope", json: true });
    expect(out).toEqual([expect.objectContaining({ ok: false })]);
    expect(process.exitCode).toBe(1);
  });
});

describe("workflow remove", () => {
  it("needs --yes and changes nothing without it", async () => {
    const { cli, out, saved } = await setup([OLD, NEW]);
    await cli.run("clawsquads workflow remove", { squad: "ds-squad", workflow: "weekly-v1", json: true });
    expect(out).toEqual([{ ok: false, errors: ["workflow remove deletes weekly-v1 from squad ds-squad; pass --yes to confirm"] }]);
    expect(process.exitCode).toBe(1);
    expect(await saved()).toEqual(["weekly-v1", "weekly-v2"]);
  });

  it("deletes the superseded workflow, keeps the other, and records the change in the squad's history", async () => {
    const { cli, out, saved, manifestPath, jobs } = await setup([OLD, NEW]);
    await cli.run("clawsquads workflow remove", { squad: "ds-squad", workflow: "weekly-v1", yes: true, json: true });
    expect(out).toEqual([{ ok: true, squad: "ds-squad", workflowId: "weekly-v1", removed: true, remaining: ["weekly-v2"] }]);
    expect(await saved()).toEqual(["weekly-v2"]);
    expect(jobs.map((job) => job.id)).toEqual(["scheduled-v2", "other-squad"]);
    const history = await listManifestHistory(manifestPath);
    expect(history.current).toMatchObject({ actor: "operator", summary: "Removed workflow weekly-v1" });
  });

  it("drops the workflows key with the last workflow and refuses an id the squad does not have", async () => {
    const { cli, out, saved, hasKey } = await setup([OLD]);
    await cli.run("clawsquads workflow remove", { squad: "ds-squad", workflow: "nope", yes: true, json: true });
    expect(out).toEqual([{ ok: false, errors: ['squad ds-squad has no workflow "nope" (workflows: weekly-v1)'] }]);
    expect(await saved()).toEqual(["weekly-v1"]);
    await cli.run("clawsquads workflow remove", { squad: "ds-squad", workflow: "weekly-v1", yes: true, json: true });
    expect(await saved()).toEqual([]);
    expect(await hasKey()).toBe(false);
  });
});

describe("removeSquadWorkflow", () => {
  it("keeps the workflow when its automation cannot be removed", async () => {
    const { registry, saved, run, jobs } = await setup([OLD, NEW]);
    const blockedRun: typeof run = async (args) => args[0] === "automations" && args[1] === "rm"
      ? { code: 1, stderr: "automation removal refused", stdout: "" }
      : run(args);
    const result = await removeSquadWorkflow({
      registry, run: blockedRun, workboard: cliWorkboardPort(blockedRun),
    }, "ds-squad", "weekly-v1");
    expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining("automation removal refused")] });
    expect(await saved()).toEqual(["weekly-v1", "weekly-v2"]);
    expect(jobs.map((job) => job.id)).toEqual(["scheduled-v1", "scheduled-v2", "other-squad"]);
  });

  it("refuses a write made from a manifest that changed underneath it", async () => {
    const { registry, saved, run, jobs } = await setup([OLD, NEW]);
    const result = await removeSquadWorkflow({ registry, run }, "ds-squad", "weekly-v1", { baseDigest: "not-the-current-digest" });
    expect(result.ok).toBe(false);
    expect(await saved()).toEqual(["weekly-v1", "weekly-v2"]);
    expect(jobs.map((job) => job.id)).toEqual(["scheduled-v1", "scheduled-v2", "other-squad"]);
  });
});
