// A squad coordinator's workflows are written into squad.json directly; everyone else's stay pending.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { listManifestHistory } from "../../src/manifest/squad-history.js";
import { writeManifestAtomic } from "../../src/manifest/manifest-write.js";
import { workflowRevision } from "../../src/workflow/workflow-run.js";
import { cliWorkboardPort } from "../../src/host/host-port.js";
import { workshopRun } from "../helpers/workshop-fixture.js";
import { createSquadRegistry, routerFor } from "../../src/squad/squad-registry.js";
import { applyCoordinatorProposals, createWorkflowApplier } from "../../src/workflow/workflow-apply.js";
import { registerSquadWorkflowTool } from "../../src/workflow/workflow-proposal-tool.js";
import { createWorkflowProposalStore, proposalDigest } from "../../src/workflow/workflow-proposals.js";
import { runWorkflowStart } from "../../src/workflow/workboard-workflow.js";
import { boardList, harness } from "../helpers/panel-actions-harness.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

const step = (id: string, runner: string, extra: Record<string, unknown> = {}) => ({ id, title: `Do ${id}`, runner, ...extra });
const workflow = (id = "job-hunt") => ({ id, steps: [step("find", "scout"), step("apply", "mira", { needs: ["find"] })] });

async function setup(
  write?: Parameters<typeof createWorkflowApplier>[0]["write"],
  mode?: "propose" | "auto",
  readHostConfig?: () => unknown,
  manifestExtra?: Record<string, unknown>,
) {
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
      ...manifestExtra,
    }),
  );
  const registry = createSquadRegistry({ squadsDir });
  const store = createWorkflowProposalStore(path.join(root, "proposals"));
  const apply = createWorkflowApplier({ registry, workboard: cliWorkboardPort(workshopRun), readHostConfig, ...(write ? { write } : {}) });
  type Tool = { description: string; execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: unknown }> };
  let factory: ((ctx: { agentId?: string }) => Tool) | undefined;
  const api = { registerTool: (f: typeof factory) => { factory = f; } } as unknown as OpenClawPluginApi;
  registerSquadWorkflowTool(api, { router: routerFor(registry), registry, store, apply, readHostConfig, ...(mode ? { mode } : {}) });
  const call = (agentId: string | undefined, params: unknown) => factory!({ agentId }).execute("t", params);
  const manifestWorkflows = async () =>
    ((JSON.parse(await fs.readFile(manifestPath, "utf8")) as { workflows?: Array<{ id: string }> }).workflows ?? []).map((wf) => wf.id);
  const describeTool = () => factory!({}).description;
  return { registry, store, apply, call, manifestWorkflows, manifestPath, describeTool };
}

describe("squad_workflow_propose: coordinator direct apply", () => {
  it("saves and dispatches an authorized shared workflow on the consumer board, then blocks it after revocation", async () => {
    const { call, registry, manifestPath } = await setup();
    const consumer = { ...registry.get("career")!.manifest!, sharedMembers: [{ id: "researcher", homeSquad: "services" }],
      ephemerals: [{ id: "reader", purpose: "Read a report" }] };
    await fs.writeFile(manifestPath, JSON.stringify(consumer));
    const homePath = path.join(registry.squadsDir, "services", "squad.json");
    const home = {
      schemaVersion: 1, id: "services", sharedDir: "/srv/squads/services/shared", privateRoot: "/srv/squads/services/private",
      coordinator: { id: "researcher", sharedWith: ["career"] },
    };
    await fs.mkdir(path.dirname(homePath));
    await fs.writeFile(homePath, JSON.stringify(home));
    registry.invalidate();
    const draft = { id: "research", steps: [step("find", "researcher")] };
    await expect(call("mira", { workflow: { ...draft, steps: [step("find", "researcher", { ephemeral: "reader" })] } }))
      .rejects.toThrow(/use a member of squad career to run profile "reader"/);
    expect((await call("mira", { workflow: draft })).details).toMatchObject({ applied: true });
    const saved = registry.get("career")!.manifest!;
    const board = harness({ registry, run: async () => boardList(), startCard: async () => ({ ok: true }) }, saved);
    expect(await runWorkflowStart(board.deps, saved, { workflowId: "research" })).toMatchObject({ ok: true, started: ["find"] });
    expect(board.createLinkedCard).toHaveBeenCalledWith(expect.objectContaining({ boardId: "career", agentId: "researcher" }), expect.any(Function), undefined);

    await fs.writeFile(homePath, JSON.stringify({ ...home, coordinator: { id: "researcher", sharedWith: ["other"] } }));
    registry.invalidate();
    await expect(call("mira", { workflow: draft })).rejects.toThrow(/researcher.*not authorized/);
    expect(await runWorkflowStart(board.deps, saved, { workflowId: "research" })).toMatchObject({
      ok: false, errors: [expect.stringMatching(/researcher.*not authorized/)],
    });
    expect(board.createLinkedCard).toHaveBeenCalledTimes(1);
  });

  it("checks inherited OpenShell handoffs before direct writes and pending submission", async () => {
    const { call, store, apply, manifestWorkflows } = await setup(
      undefined,
      undefined,
      () => ({ agents: { defaults: { sandbox: { backend: "openshell" } } } }),
      { sandbox: { enabled: true } },
    );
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

  it("reports that a direct save succeeded even when pending cleanup fails", async () => {
    const { call, store, manifestWorkflows } = await setup();
    await store.put("career", workflow(), "scout");
    store.remove = async () => { throw new Error("disk full"); };
    const result = await call("mira", { workflow: workflow() });
    expect(result.details).toMatchObject({ applied: true, cleanupPending: true });
    expect(result.content[0]?.text).toContain("pending proposal");
    expect(await manifestWorkflows()).toEqual(["job-hunt"]);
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
  it("continues after failed pending cleanup and retries cleanup without writing the workflow twice", async () => {
    const { registry, store, apply, manifestWorkflows } = await setup();
    await store.put("career", workflow("one"), "mira");
    await store.put("career", workflow("two"), "mira");
    const warnings: string[] = [];
    let interrupted = true;
    await applyCoordinatorProposals({ registry, apply, logger: { warn: message => warnings.push(message) }, store: {
      ...store,
      remove: async (...args) => {
        if (interrupted) {
          interrupted = false;
          throw new Error("disk full");
        }
        return store.remove(...args);
      },
    } });
    expect(warnings).toHaveLength(1);
    expect((await manifestWorkflows()).sort()).toEqual(["one", "two"]);
    expect(await store.list("career")).toHaveLength(1);
    const cleanup = createWorkflowApplier({ registry, write: async () => { throw new Error("unexpected second write"); } });
    await applyCoordinatorProposals({ registry, store, apply: cleanup });
    expect(await store.list("career")).toEqual([]);
  });

  it.each([false, true])("does not overwrite a later operator save during recovery (existing workflow: %s)", async existing => {
    const { registry, call, store, manifestPath } = await setup(async () => { throw new Error("interrupted"); });
    const apply = createWorkflowApplier({ registry, workboard: cliWorkboardPort(workshopRun) });
    if (existing) expect((await apply("career", { ...workflow(), name: "Original" })).ok).toBe(true);
    const draft = { ...workflow(), name: "Retry" };
    expect((await call("mira", { workflow: draft })).details).toMatchObject({ pending: true });
    const operator = { ...workflow(), name: "Operator edit" };
    expect((await apply("career", operator, { actor: "tab" })).ok).toBe(true);
    await applyCoordinatorProposals({ registry, store, apply });
    expect(JSON.parse(await fs.readFile(manifestPath, "utf8")).workflows).toEqual([operator]);
    expect(await store.list("career")).toMatchObject([{ workflow: draft }]);
  });

  it("retries an interrupted replacement when its source is still current", async () => {
    const { registry, call, store, manifestPath } = await setup(async () => { throw new Error("interrupted"); });
    const apply = createWorkflowApplier({ registry, workboard: cliWorkboardPort(workshopRun) });
    expect((await apply("career", workflow())).ok).toBe(true);
    const draft = { ...workflow(), name: "Replacement" };
    await call("mira", { workflow: draft });
    await applyCoordinatorProposals({ registry, store, apply });
    expect(JSON.parse(await fs.readFile(manifestPath, "utf8")).workflows).toEqual([draft]);
    expect(await store.list("career")).toEqual([]);
  });

  it("skips a withdrawn proposal while its manifest write is queued", async () => {
    const { registry, store, apply, manifestWorkflows } = await setup();
    await store.put("career", workflow(), "mira");
    await applyCoordinatorProposals({ registry, store, apply: async (...args) => {
      await store.remove("career", "job-hunt");
      return apply(...args);
    } });
    expect(await manifestWorkflows()).toEqual([]);
  });

  it("keeps the proposal locked until the recovered manifest write finishes", async () => {
    const { registry, store, manifestWorkflows, manifestPath } = await setup();
    await store.put("career", workflow(), "mira");
    const proposalFile = path.resolve(path.dirname(manifestPath), "../../proposals/career.json");
    const apply = createWorkflowApplier({ registry, write: async (...args) => {
      expect(await fs.stat(proposalFile + ".lock")).toBeDefined();
      await writeManifestAtomic(...args);
    } });
    await applyCoordinatorProposals({ registry, store, apply });
    expect(await manifestWorkflows()).toEqual(["job-hunt"]);
    expect(await store.list("career")).toEqual([]);
  });

  it("verifies the current pending selection before cleanup of an exact audit replay", async () => {
    const { registry, store, apply } = await setup();
    const draft = { ...workflow(), name: "Audit" };
    expect((await apply("career", draft)).ok).toBe(true);
    const cleanup = createWorkflowApplier({ registry, write: async () => { throw new Error("unexpected second write"); } });
    const options = { operatorApproved: true, sourceRevision: workflowRevision(workflow()) };
    expect((await cleanup("career", draft, options)).ok).toBe(false);
    const stored = await store.put("career", draft, "mira");
    if (!stored.ok) throw new Error(stored.errors.join("\n"));
    expect((await cleanup("career", draft, { ...options, pending: { store, digest: "changed" } })).ok).toBe(false);
    expect(await cleanup("career", draft, { ...options, pending: { store, digest: proposalDigest(stored.entry) } }))
      .toEqual({ ok: true, saved: draft });
  });

  it("does not confirm an audit write if another same-ID revision replaced it", async () => {
    const { registry, apply } = await setup();
    expect((await apply("career", workflow())).ok).toBe(true);
    const racing = createWorkflowApplier({ registry, write: async (file, manifest) => {
      await fs.writeFile(file, JSON.stringify({ ...manifest, workflows: [{ ...workflow(), name: "Newer edit" }] }));
    } });
    const result = await racing("career", { ...workflow(), name: "Audit" }, { sourceRevision: workflowRevision(workflow()) });
    expect(result).toMatchObject({ ok: false, errors: [expect.stringMatching(/could not be verified/)] });
  });

  it("refuses a native approval after the reviewed saved workflow is removed", async () => {
    const { registry, store, apply, manifestPath, manifestWorkflows } = await setup();
    expect((await apply("career", workflow())).ok).toBe(true);
    const manifest = registry.get("career")!.manifest!;
    const expectedRevision = workflowRevision(manifest.workflows![0]!);
    const draft = { ...workflow(), name: "Replacement" };
    const stored = await store.put("career", draft, "scout");
    if (!stored.ok) throw new Error(stored.errors.join("\n"));
    await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, workflows: [] }));
    await expect(apply("career", draft, {
      actor: "operator", operatorApproved: true, expectedRevision, pending: { store, digest: proposalDigest(stored.entry) },
    })).resolves.toMatchObject({ ok: false, errors: [expect.stringContaining("saved workflow changed")] });
    expect(await manifestWorkflows()).toEqual([]);
    expect(await store.list("career")).toEqual([stored.entry]);
  });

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

  it("reports the host folder to an attached specialist that saves a workflow in a Docker squad", async () => {
    const { call } = await setup(undefined, "auto", () => ({ agents: { list: [
      { id: "mira", sandbox: { mode: "non-main", docker: { binds: ["/srv/squads/career/shared:/squad:rw"] } } },
      { id: "scout", sandbox: { mode: "off" } },
    ] } }), {
      sandbox: { enabled: true, backend: "docker" }, specialists: [{ id: "scout", source: "host" }],
    });
    const result = await call("scout", { workflow: workflow() });
    expect(result.details).toMatchObject({ applied: true });
    expect(result.content[0]!.text).toContain("Workflow folder: /srv/squads/career/shared/workflows/job-hunt");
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
    expect(result.content[0]!.text).toContain("(disk full). Review the proposal in the Workshop.");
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
    expect(result.content[0]!.text).toContain("Review the proposal in the Workshop.");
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
