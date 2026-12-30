// Workflow proposals: the shared validation, the pending store, and the squad_workflow_propose tool.
import { mkdtempSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { routerFor } from "../../src/squad/squad-registry.js";
import { registerSquadWorkflowTool } from "../../src/workflow/workflow-proposal-tool.js";
import {
  createWorkflowProposalStore,
  PENDING_PROPOSALS_MAX,
  validateWorkflowProposal,
} from "../../src/workflow/workflow-proposals.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

function squad(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "career",
    sharedDir: "/srv/squads/career/shared",
    privateRoot: "/srv/squads/career/private",
    coordinator: { id: "mira", role: "coordinator" },
    specialists: [{ id: "scout", domain: "search" }],
    ephemerals: [{ id: "reader", purpose: "read a posting" }],
    projects: [{ id: "site", path: "/srv/site" }],
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

const step = (id: string, runner: string, extra: Record<string, unknown> = {}) => ({ id, title: `Do ${id}`, runner, ...extra });
const workflow = (extra: Record<string, unknown> = {}) => ({
  id: "job-hunt",
  steps: [step("find", "scout"), step("apply", "mira", { needs: ["find"] })],
  ...extra,
});
const errorsOf = (raw: unknown) => {
  const result = validateWorkflowProposal(squad(), raw);
  return result.ok ? [] : result.errors;
};

describe("validateWorkflowProposal", () => {
  it("requires one direct producer and transferable paths for OpenShell handoffs", () => {
    const manifest = squad();
    const draft = (inputs: string[], needs: string[], output = "report.md") => workflow({ steps: [
      step("find", "scout", { outputs: [output] }),
      step("apply", "mira", { inputs, needs }),
    ] });
    manifest.sandbox = { enabled: true, backend: "docker" };
    expect(validateWorkflowProposal(manifest, draft(["report.md"], [])).ok).toBe(true);
    manifest.sandbox = { enabled: true, backend: "openshell" };
    expect(validateWorkflowProposal(manifest, draft(["report.md"], []))).toMatchObject({
      ok: false, errors: [expect.stringMatching(/apply.*one direct producer.*report.md/)],
    });
    expect(validateWorkflowProposal(manifest, draft(["../report.md"], ["find"], "/tmp/report.md"))).toMatchObject({
      ok: false,
      errors: [
        expect.stringMatching(/find.*outputs.*report\.md/),
        expect.stringMatching(/apply.*inputs.*report\.md/),
        expect.stringMatching(/find.*outputs.*temporary path.*\/tmp\/report\.md/),
      ],
    });
    expect(validateWorkflowProposal(manifest, draft(["report.md"], ["find"], manifest.sharedMount + "/report.md")).ok).toBe(true);
    expect(validateWorkflowProposal(manifest, draft(["reports"], ["find"], "reports/")).ok).toBe(true);
  });

  it("rejects OpenShell handoffs when tool deny patterns cover required transfers", () => {
    const manifest = squad();
    manifest.sandbox = { enabled: true, backend: "openshell" };
    manifest.board = { adapter: "openclaw" };
    manifest.specialists[0]!.tools = { deny: ["WORKBOARD_*"] };
    manifest.coordinator.tools = { deny: ["SQUAD_HANDOFF"] };
    const draft = workflow({ steps: [
      step("find", "scout", { outputs: ["report.md"] }),
      step("apply", "mira", { inputs: ["report.md"], needs: ["find"] }),
    ] });
    expect(validateWorkflowProposal(manifest, draft)).toEqual({
      ok: false, errors: [
        'step "find": scout denies workboard_attachment_add for required outputs.',
        'step "apply": mira denies squad_handoff for report.md.',
      ],
    });
  });

  it("checks a shared producer's handoff tools in its home squad", () => {
    const manifest = squad();
    manifest.sandbox = { enabled: true, backend: "openshell" };
    manifest.board = { adapter: "openclaw" };
    manifest.sharedMembers = [{ id: "researcher", homeSquad: "services" }];
    const home: SquadManifest = {
      ...squad(), id: "services",
      coordinator: { ...manifest.coordinator, id: "researcher", sharedWith: [manifest.id], tools: { deny: ["workboard_attachment_add"] } },
    };
    const registry = createStaticRegistry([{ id: home.id, path: "/services/squad.json", manifest: home }]);
    const draft = workflow({ steps: [
      step("find", "researcher", { outputs: ["report.md"] }),
      step("apply", "mira", { inputs: ["report.md"], needs: ["find"] }),
    ] });
    expect(validateWorkflowProposal(manifest, draft, undefined, registry)).toEqual({
      ok: false, errors: ['step "find": researcher denies workboard_attachment_add for required outputs.'],
    });
  });

  it("only accepts an owned profile on its owner's step before saving a proposal", () => {
    const manifest = squad();
    manifest.ephemerals[0]!.owner = "scout";
    const draft = (runner: string) => workflow({ steps: [step("find", runner, { ephemeral: "reader" })] });
    expect(validateWorkflowProposal(manifest, draft("mira"))).toEqual({
      ok: false, errors: ['step "find" runner: Only scout can spawn reader.'],
    });
    expect(validateWorkflowProposal(manifest, draft("scout")).ok).toBe(true);
  });

  it("accepts a proposal whose runners are standing members and whose needs are its own steps", () => {
    const result = validateWorkflowProposal(squad(), workflow());
    expect(result.ok).toBe(true);
  });

  it("refuses an ephemeral runner with the reason, naming the step and field", () => {
    expect(errorsOf(workflow({ steps: [step("find", "reader")] }))).toEqual([
      'step "find" runner: "reader" is an ephemeral profile; ephemerals cannot run a Workboard card',
    ]);
  });

  it("refuses a runner that is nobody in the squad", () => {
    expect(errorsOf(workflow({ steps: [step("find", "ghost")] }))[0]).toMatch(/^step "find" runner: "ghost" is not a standing member of squad career/);
  });

  it("rejects unknown delegated profiles without rejecting valid standing runners", () => {
    expect(errorsOf(workflow({ steps: [step("find", "scout", { ephemeral: "reader" })] }))).toEqual([]);
    expect(errorsOf(workflow({ steps: [step("find", "scout", { ephemeral: "unknown" })] }))).toEqual([
      'step "find" ephemeral: "unknown" is not declared in squad career',
    ]);
  });

  it("refuses a needs id that is not a step of the proposal", () => {
    expect(errorsOf(workflow({ steps: [step("find", "scout", { needs: ["nope"] })] }))).toEqual([
      'step "find" needs: "nope" is not a step of this proposal',
    ]);
  });

  it("refuses a cycle", () => {
    const errors = errorsOf(workflow({ steps: [step("a", "scout", { needs: ["b"] }), step("b", "mira", { needs: ["a"] })] }));
    expect(errors).toEqual(['step "a" needs: dependency cycle a -> b -> a']);
  });

  it("names the step id and field for a schema problem", () => {
    expect(errorsOf(workflow({ steps: [step("find", "scout", { priority: "asap" })] }))[0]).toMatch(/^step "find" priority:/);
  });

  it("refuses an empty step list and an unknown project", () => {
    expect(errorsOf(workflow({ steps: [] }))).toEqual(["steps: a workflow needs at least one step"]);
    expect(errorsOf(workflow({ project: "elsewhere" }))[0]).toMatch(/^project: "elsewhere" is not in squad career's projects/);
  });

  it("clips over-long free text instead of refusing", () => {
    expect(validateWorkflowProposal(squad(), workflow({ name: "n".repeat(500) })).ok).toBe(true);
  });
});

describe("workflow proposal store", () => {
  const dir = () => mkdtempSync(path.join(os.tmpdir(), "wf-store-"));
  const wf = (id: string) => ({ id, steps: [step("s", "scout")] }) as never;

  it("keeps one entry per workflow id, newest wins, with submittedBy and submittedAt", async () => {
    let tick = 0;
    const store = createWorkflowProposalStore(dir(), () => new Date(Date.UTC(2026, 9, 7, 12, 0, tick++)));
    await store.put("career", wf("a"), "mira");
    await store.put("career", wf("b"));
    await store.put("career", { ...wf("a"), name: "A v2" } as never, "scout");
    const list = await store.list("career");
    expect(list.map((e) => [e.workflow.id, e.submittedBy ?? null])).toEqual([["a", "scout"], ["b", null]]);
    expect(list[0]!.workflow.name).toBe("A v2");
    expect(list[0]!.submittedAt).toBe("2026-10-07T12:00:02.000Z");
  });

  it("is one file per squad", async () => {
    const d = dir();
    const store = createWorkflowProposalStore(d);
    await store.put("career", wf("a"));
    await store.put("other", wf("a"));
    expect((await fs.readdir(d)).sort()).toEqual(["career.json", "other.json"]);
    expect(await store.list("third")).toEqual([]);
  });

  it("refuses a new id past the per-squad cap but still replaces an existing id", async () => {
    const store = createWorkflowProposalStore(dir());
    for (let i = 0; i < PENDING_PROPOSALS_MAX; i++) expect((await store.put("career", wf(`w${i}`))).ok).toBe(true);
    const over = await store.put("career", wf("extra"));
    expect(over.ok).toBe(false);
    expect(!over.ok && over.errors[0]).toMatch(/already has 8 pending workflow proposals/);
    expect((await store.put("career", wf("w0"))).ok).toBe(true);
    expect(await store.list("career")).toHaveLength(PENDING_PROPOSALS_MAX);
  });

  it("refuses a proposal over the size cap", async () => {
    const store = createWorkflowProposalStore(dir());
    const big = { id: "big", steps: Array.from({ length: 32 }, (_, i) => ({ id: `s${i}`, title: "t", runner: "scout", notes: "n".repeat(4000) })) };
    const result = await store.put("career", big as never);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors[0]).toMatch(/larger than/);
  });

  it("remove reports whether anything was removed, and a squad id that is a path is refused", async () => {
    const store = createWorkflowProposalStore(dir());
    await store.put("career", wf("a"));
    expect(await store.remove("career", "a")).toBe(true);
    expect(await store.remove("career", "a")).toBe(false);
    expect((await store.put("../escape", wf("a"))).ok).toBe(false);
  });

  it("never overwrites corrupt, partially invalid or oversized pending files", async () => {
    const d = dir();
    const file = path.join(d, "career.json");
    const store = createWorkflowProposalStore(d);
    const good = { workflow: wf("a"), submittedAt: "2026-10-07T12:00:02.000Z" };
    for (const raw of ["{not json", JSON.stringify({ pending: [good, null] }), " ".repeat(1024 * 1024)]) {
      await fs.writeFile(file, raw);
      expect(await store.list("career")).toEqual(raw.includes("submittedAt") ? [good] : []);
      expect((await store.put("career", wf("b"))).ok).toBe(false);
      expect(await store.remove("career", "a")).toBe(false);
      expect(await fs.readFile(file, "utf8")).toEqual(raw);
    }
  });

  it("restores the original bytes after an audited replacement cannot be confirmed", async () => {
    const d = dir();
    const file = path.join(d, "career.json");
    const store = createWorkflowProposalStore(d);
    const raw = JSON.stringify({ pending: [{ workflow: wf("a"), submittedAt: "2026-10-07T12:00:02.000Z" }] }, null, 2);
    await fs.writeFile(file, raw);
    const result = await store.put("career", wf("a"), "main", { gradeId: "g1", suggestionId: "s1", sourceRevision: "r1" });
    expect(result.ok).toBe(false);
    expect(await fs.readFile(file, "utf8")).toBe(raw);
  });
});

describe("squad_workflow_propose tool", () => {
  function setup() {
    let factory: ((ctx: { agentId?: string }) => { execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: unknown }> }) | undefined;
    const api = { registerTool: (f: typeof factory) => { factory = f; } } as unknown as OpenClawPluginApi;
    const registry = createStaticRegistry([{ id: "career", path: "/srv/squads/career/squad.json", manifest: squad() }]);
    const store = createWorkflowProposalStore(mkdtempSync(path.join(os.tmpdir(), "wf-tool-")));
    registerSquadWorkflowTool(api, { router: routerFor(registry), store, apply: async () => ({ ok: false, errors: ["not applied here"] }) });
    const call = (agentId: string | undefined, params: unknown) => factory!({ agentId }).execute("t", params);
    return { call, store };
  }

  it("stores a valid proposal as pending, submitted by the caller", async () => {
    const { call, store } = setup();
    const result = await call("scout", { workflow: workflow() });
    expect(result.details).toEqual({ ok: true, squad: "career", workflowId: "job-hunt", pending: true });
    expect(result.content[0]!.text).toContain("Review the proposal in the Workshop.");
    const [entry] = await store.list("career");
    expect(entry).toMatchObject({ submittedBy: "scout" });
    expect(entry!.workflow.id).toBe("job-hunt");
  });

  it("throws the validation errors and stores nothing", async () => {
    const { call, store } = setup();
    await expect(call("mira", { workflow: workflow({ steps: [step("find", "reader")] }) })).rejects.toThrow(/ephemerals cannot run a Workboard card/);
    expect(await store.list("career")).toEqual([]);
  });

  it("refuses a caller that belongs to no squad and a squad that is not the caller's", async () => {
    const { call } = setup();
    await expect(call("stranger", { workflow: workflow() })).rejects.toThrow();
    await expect(call("mira", { workflow: workflow(), squad: "other" })).rejects.toThrow(/not "other"|not \\"other\\"/);
  });
});
