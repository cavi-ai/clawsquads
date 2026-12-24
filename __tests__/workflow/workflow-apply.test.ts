// A squad coordinator's workflows are written into squad.json directly; everyone else's stay pending.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { listManifestHistory } from "../../src/manifest/squad-history.js";
import { cliWorkboardPort } from "../../src/host/host-port.js";
import { workshopRun } from "../helpers/workshop-fixture.js";
import { createSquadRegistry, routerFor } from "../../src/squad/squad-registry.js";
import { applyCoordinatorProposals, createWorkflowApplier } from "../../src/workflow/workflow-apply.js";
import { registerSquadWorkflowTool } from "../../src/workflow/workflow-proposal-tool.js";
import { createWorkflowProposalStore } from "../../src/workflow/workflow-proposals.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

const step = (id: string, runner: string, extra: Record<string, unknown> = {}) => ({ id, title: `Do ${id}`, runner, ...extra });
const workflow = (id = "job-hunt") => ({ id, steps: [step("find", "scout"), step("apply", "mira", { needs: ["find"] })] });

async function setup(write?: Parameters<typeof createWorkflowApplier>[0]["write"], mode?: "propose" | "auto", readHostConfig?: () => unknown) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-apply-")));
  roots.push(root);
  const squadsDir = path.join(root, "squads");
  await fs.mkdir(path.join(squadsDir, "career"), { recursive: true });
  const manifestPath = path.join(squadsDir, "career", "squad.json");
  await fs.writeFile(
    manifestPath,
    JSON.stringify({
      schemaVersion: 1,
      id: "career",
      sharedDir: "/srv/squads/career/shared",
      privateRoot: "/srv/squads/career/private",
      coordinator: { id: "mira", role: "coordinator" },
      specialists: [{ id: "scout", domain: "search" }],
    }),
  );
  const registry = createSquadRegistry({ squadsDir });
  const store = createWorkflowProposalStore(path.join(root, "proposals"));
  const apply = createWorkflowApplier({ registry, workboard: cliWorkboardPort(workshopRun), readHostConfig, ...(write ? { write } : {}) });
  type Tool = { description: string; execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: unknown }> };
  let factory: ((ctx: { agentId?: string }) => Tool) | undefined;
  const api = { registerTool: (f: typeof factory) => { factory = f; } } as unknown as OpenClawPluginApi;
  registerSquadWorkflowTool(api, { router: routerFor(registry), store, apply, readHostConfig, ...(mode ? { mode } : {}) });
  const call = (agentId: string | undefined, params: unknown) => factory!({ agentId }).execute("t", params);
  const manifestWorkflows = async () =>
    ((JSON.parse(await fs.readFile(manifestPath, "utf8")) as { workflows?: Array<{ id: string }> }).workflows ?? []).map((wf) => wf.id);
  const describeTool = () => factory!({}).description;
  return { registry, store, apply, call, manifestWorkflows, manifestPath, describeTool };
}

describe("squad_workflow_propose: coordinator direct apply", () => {
  it("checks inherited OpenShell handoffs before direct writes and pending submission", async () => {
    const { call, store, apply, manifestWorkflows } = await setup(undefined, undefined, () => ({
      agents: { defaults: { sandbox: { backend: "openshell" } } },
    }));
    const draft = { ...workflow(), steps: [step("apply", "mira", { inputs: ["missing.txt"] })] };
    await expect(call("mira", { workflow: draft })).rejects.toThrow(/one direct producer/);
    await expect(call("scout", { workflow: draft })).rejects.toThrow(/one direct producer/);
    expect(await apply("career", draft)).toMatchObject({ ok: false, errors: [expect.stringMatching(/one direct producer/)] });
    expect(await store.list("career")).toEqual([]);
    expect(await manifestWorkflows()).toEqual([]);
  });

  it("writes the coordinator's workflow into squad.json and reports applied", async () => {
    const { call, store, manifestWorkflows } = await setup();
    const result = await call("mira", { workflow: workflow() });
    expect(result.details).toEqual({ ok: true, squad: "career", workflowId: "job-hunt", applied: true });
    expect(await manifestWorkflows()).toEqual(["job-hunt"]);
    expect(await store.list("career")).toEqual([]);
  });

  it("replaces a workflow with the same id and clears a stale pending entry", async () => {
    const { call, store, manifestWorkflows } = await setup();
    await store.put("career", workflow() as never, "scout");
    await call("mira", { workflow: workflow() });
    await call("mira", { workflow: { ...workflow(), name: "Again" } });
    expect(await manifestWorkflows()).toEqual(["job-hunt"]);
    expect(await store.list("career")).toEqual([]);
  });

  it("keeps a specialist's workflow pending and leaves squad.json alone", async () => {
    const { call, store, manifestWorkflows } = await setup();
    const result = await call("scout", { workflow: workflow() });
    expect(result.details).toEqual({ ok: true, squad: "career", workflowId: "job-hunt", pending: true });
    expect(await manifestWorkflows()).toEqual([]);
    expect((await store.list("career")).map((entry) => entry.submittedBy)).toEqual(["scout"]);
  });

  it("refuses a caller the host does not name, whatever id the parameter claims, and stores nothing", async () => {
    const { call, store, manifestWorkflows } = await setup();
    await expect(call(undefined, { workflow: workflow(), agentId: "mira" })).rejects.toThrow(/the host did not identify you/);
    await expect(call(undefined, { workflow: workflow() })).rejects.toThrow(/the host did not identify you/);
    expect(await manifestWorkflows()).toEqual([]);
    expect(await store.list("career")).toEqual([]);
  });

  it("refuses a specialist claiming to be the coordinator and writes nothing", async () => {
    const { call, store, manifestWorkflows } = await setup();
    await expect(call("scout", { workflow: workflow(), agentId: "mira" })).rejects.toThrow(/not "mira"|not \\"mira\\"/);
    expect(await manifestWorkflows()).toEqual([]);
    expect(await store.list("career")).toEqual([]);
  });

  it.each([false, true])("protects a newer submission when a direct save fails (previous pending: %s)", async hadPending => {
    const newer = { ...workflow(), name: "A later submission" };
    const { call, store, manifestWorkflows } = await setup(async () => {
      await store.put("career", newer, "scout");
      throw new Error("disk full");
    });
    if (hadPending) await store.put("career", { ...workflow(), name: "Earlier" }, "scout");
    await expect(call("mira", { workflow: workflow() })).rejects.toThrow(/pending workflow proposal changed/i);
    expect(await store.list("career")).toMatchObject([{ workflow: newer, submittedBy: "scout" }]);
    expect(await manifestWorkflows()).toEqual([]);
  });

  it("keeps the proposal pending when the manifest write fails", async () => {
    const { call, store, manifestWorkflows } = await setup(async () => {
      throw new Error("disk full");
    });
    const result = await call("mira", { workflow: workflow() });
    expect(result.details).toEqual({ ok: true, squad: "career", workflowId: "job-hunt", pending: true });
    expect(result.content[0]!.text).toMatch(/disk full/);
    expect(await manifestWorkflows()).toEqual([]);
    expect((await store.list("career")).map((entry) => entry.submittedBy)).toEqual(["mira"]);
  });
});

describe("applyCoordinatorProposals", () => {
  it("moves the coordinator's pending entries into squad.json and leaves everyone else's pending", async () => {
    const { registry, store, apply, manifestWorkflows } = await setup();
    await store.put("career", workflow("from-lead") as never, "mira");
    await store.put("career", workflow("from-scout") as never, "scout");
    await store.put("career", workflow("anonymous") as never);
    await applyCoordinatorProposals({ registry, store, apply });
    expect(await manifestWorkflows()).toEqual(["from-lead"]);
    expect((await store.list("career")).map((entry) => entry.workflow.id).sort()).toEqual(["anonymous", "from-scout"]);
  });

  it("keeps a failing entry pending and logs it once", async () => {
    const { registry, store } = await setup();
    const failing = createWorkflowApplier({
      registry,
      write: async () => {
        throw new Error("read-only");
      },
    });
    await store.put("career", workflow("from-lead") as never, "mira");
    const warnings: string[] = [];
    await applyCoordinatorProposals({ registry, store, apply: failing, logger: { warn: (m) => warnings.push(m) } });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/from-lead.*career.*read-only/);
    expect((await store.list("career")).map((entry) => entry.workflow.id)).toEqual(["from-lead"]);
  });
});

describe("squad_workflow_propose: Workshop auto mode", () => {
  it("saves a specialist's workflow at once and names the specialist in the history", async () => {
    const { call, store, manifestWorkflows, manifestPath } = await setup(undefined, "auto");
    const result = await call("scout", { workflow: workflow() });
    expect(result.details).toEqual({ ok: true, squad: "career", workflowId: "job-hunt", applied: true });
    expect(await manifestWorkflows()).toEqual(["job-hunt"]);
    expect(await store.list("career")).toEqual([]);
    expect((await listManifestHistory(manifestPath)).current?.actor).toBe("scout");
  });

  it("refuses a caller the host does not name, whatever id the parameter claims", async () => {
    const { call, store, manifestWorkflows } = await setup(undefined, "auto");
    await expect(call(undefined, { workflow: workflow(), agentId: "scout" })).rejects.toThrow(/the host did not identify you/);
    expect(await manifestWorkflows()).toEqual([]);
    expect(await store.list("career")).toEqual([]);
  });

  it("says the Workshop holds a specialist's workflow that could not be saved", async () => {
    const { call, store } = await setup(async () => {
      throw new Error("disk full");
    }, "auto");
    const result = await call("scout", { workflow: workflow() });
    expect(result.details).toEqual({ ok: true, squad: "career", workflowId: "job-hunt", pending: true });
    expect(result.content[0]!.text).toContain("(disk full); it waits for the operator in the Workshop on the ClawSquads tab.");
    expect((await store.list("career")).map((entry) => entry.workflow.id)).toEqual(["job-hunt"]);
  });

  it("describes what happens to a submission in each mode", async () => {
    expect((await setup(undefined, "auto")).describeTool()).toContain("A standing member's submission is saved to the squad at once.");
    expect((await setup()).describeTool()).toContain("Other members' submissions wait for the operator.");
  });
});

describe("squad_workflow_propose: a coordinator's replacement that removes an approval", () => {
  const gated = () => ({
    id: "job-hunt",
    steps: [step("find", "scout"), step("apply", "mira", { needs: ["find"], approval: { prompt: "Send the application?" } })],
  });
  const savedApproval = (registry: Awaited<ReturnType<typeof setup>>["registry"]) => {
    registry.invalidate();
    return registry.get("career")?.manifest?.workflows?.[0]?.steps.find((entry) => entry.id === "apply")?.approval;
  };

  it("stays pending for the operator and leaves the saved approval in place", async () => {
    const { call, store, registry, apply } = await setup();
    await call("mira", { workflow: gated() });
    const result = await call("mira", { workflow: workflow() });
    expect(result.details).toEqual({ ok: true, squad: "career", workflowId: "job-hunt", pending: true, needsApproval: ["apply"] });
    expect(result.content[0]!.text).toContain("operator");
    expect(savedApproval(registry)).toMatchObject({ prompt: "Send the application?" });
    expect((await store.list("career")).map((entry) => entry.workflow.id)).toEqual(["job-hunt"]);
    await applyCoordinatorProposals({ registry, store, apply });
    expect(savedApproval(registry)).toMatchObject({ prompt: "Send the application?" });
    expect((await store.list("career")).map((entry) => entry.workflow.id)).toEqual(["job-hunt"]);
  });

  it("stays pending when the approval step is renamed", async () => {
    const { call, registry } = await setup();
    await call("mira", { workflow: gated() });
    const renamed = { id: "job-hunt", steps: [step("find", "scout"), step("send", "mira", { needs: ["find"] })] };
    const result = await call("mira", { workflow: renamed });
    expect(result.details).toMatchObject({ pending: true, needsApproval: ["apply"] });
    expect(savedApproval(registry)).toMatchObject({ prompt: "Send the application?" });
  });

  it("stays pending when a later step stops waiting for the approval step", async () => {
    const { call, registry } = await setup();
    const build = step("build", "scout");
    const approve = step("approve", "mira", { needs: ["build"], approval: { prompt: "Ship it?" } });
    const pack = step("pack", "scout", { needs: ["approve"] });
    await call("mira", { workflow: { id: "release", steps: [build, approve, pack, step("ship", "scout", { needs: ["pack"] })] } });

    const rerouted = { id: "release", steps: [build, approve, step("pack", "scout", { needs: ["build"] }), step("ship", "scout", { needs: ["pack"] })] };
    const result = await call("mira", { workflow: rerouted });

    expect(result.details).toEqual({ ok: true, squad: "career", workflowId: "release", pending: true, needsApproval: ["approve"] });
    registry.invalidate();
    expect(registry.get("career")?.manifest?.workflows?.[0]?.steps.find((entry) => entry.id === "pack")?.needs).toEqual(["approve"]);
  });

  it("is saved at once when a step is added behind the approval and none leaves it", async () => {
    const { call } = await setup();
    await call("mira", { workflow: gated() });
    const longer = { id: "job-hunt", steps: [...gated().steps, step("follow-up", "scout", { needs: ["apply"] }), step("log", "scout")] };
    const result = await call("mira", { workflow: longer });
    expect(result.details).toEqual({ ok: true, squad: "career", workflowId: "job-hunt", applied: true });
  });

  it("is saved at once when every approval is kept", async () => {
    const { call, registry } = await setup();
    await call("mira", { workflow: gated() });
    const result = await call("mira", { workflow: { ...gated(), name: "Job hunt" } });
    expect(result.details).toEqual({ ok: true, squad: "career", workflowId: "job-hunt", applied: true });
    registry.invalidate();
    expect(registry.get("career")?.manifest?.workflows?.[0]?.name).toBe("Job hunt");
  });
});

describe("the coordinator rule is stated where an agent reads it", () => {
  it("in the tool description and in the design-a-workflow skill", async () => {
    const { describeTool } = await setup();
    expect(describeTool()).toContain("removes an approval");
    const skill = (await fs.readFile(new URL("../../skills/design-a-workflow/SKILL.md", import.meta.url), "utf8")).replace(/\s+/g, " ");
    expect(skill).toContain("saved to the squad at once");
    expect(skill).toContain("removes an approval");
    expect(skill).not.toContain("It never writes the");
  });
});
