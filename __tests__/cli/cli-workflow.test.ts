// `clawsquads workflow propose|pending|withdraw` and the bounded host roster in `list`.
import { mkdtempSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { createWorkflowProposalStore } from "../../src/workflow/workflow-proposals.js";
import { langGraphApprovalLines, workboardDecision } from "../../src/cli/commands/cmd-workflow-runs.js";
import { cliHarness } from "../helpers/cli-harness.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

function squad(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "ds-squad",
    sharedDir: "/srv/squads/ds-squad/shared",
    privateRoot: "/srv/squads/ds-squad/private",
    coordinator: { id: "ds-lead", role: "coordinator" },
    specialists: [{ id: "ds-analyst", domain: "analysis" }],
    ephemerals: [{ id: "ds-reader", purpose: "read a file" }],
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

const proposal = {
  id: "weekly-report",
  name: "Weekly report",
  steps: [
    { id: "pull", title: "Pull the numbers", runner: "ds-analyst" },
    { id: "write", title: "Write it up", runner: "ds-lead", needs: ["pull"] },
    { id: "review", title: "Review it", runner: "ds-lead", needs: ["write"] },
  ],
};

function setup(stdin = JSON.stringify(proposal), hostConfig?: Record<string, unknown>, manifestOverrides?: Partial<SquadManifest>) {
  const out: unknown[] = [];
  const dir = mkdtempSync(path.join(os.tmpdir(), "cli-wf-"));
  const store = createWorkflowProposalStore(dir);
  const cli = cliHarness({
    writeJson: (v) => out.push(v),
    registry: createStaticRegistry([{ id: "ds-squad", path: "/srv/squads/ds-squad/squad.json", manifest: { ...squad(), ...manifestOverrides } }]),
    workflowProposals: store,
    readStdin: async () => stdin,
    runClawCommand: async () => ({ code: 1, stdout: "", stderr: "no host" }),
  }, {}, hostConfig);
  return { cli, out, store, dir };
}

afterEach(() => {
  process.exitCode = undefined;
});

describe("Remote workflow decisions", () => {
  const gate = { workflowId: "weekly-report", stepId: "review", cardId: "card-1", run: 3, revision: "reviewed", updatedAt: 42,
    title: "Review", prompt: "Publish?", agentId: "ds-lead" };
  const selection = { workflow: gate.workflowId, step: gate.stepId };

  it("binds a Workboard decision to the exact reviewed card and timestamp", () => {
    const preview = workboardDecision("ds-squad", [gate], selection);
    expect(preview.request).toBeUndefined();
    expect(preview.review).toMatchObject({ prompt: gate.prompt, cardId: gate.cardId, run: 3 });
    const reviewed = { ...selection, approvalId: preview.review!.approvalId };
    const { request } = workboardDecision("ds-squad", [gate], { ...reviewed, cancel: true });
    expect(request).toEqual([
      "clawsquads.workflow.approve", { json: true, timeout: "120000" },
      { squadId: "ds-squad", workflowId: "weekly-report", stepId: "review", cardId: "card-1",
        run: 3, revision: "reviewed", updatedAt: 42, approved: false, cancel: true },
      { progress: false, scopes: ["operator.write"] },
    ]);
    expect(workboardDecision("ds-squad", [gate], reviewed).request?.[2]).toMatchObject({ approved: true });
    expect(workboardDecision("ds-squad", [gate], { ...reviewed, reject: true }).request?.[2]).toMatchObject({ approved: false });
    for (const change of [{ updatedAt: 43 }, { revision: "another" }, { run: 4 }, { cardId: "card-2" }]) {
      expect(() => workboardDecision("ds-squad", [{ ...gate, ...change }], reviewed)).toThrow(/out of date/);
    }
    expect(() => workboardDecision("ds-squad", [gate], { ...selection, approve: true })).toThrow(/approval-id/);
    const active = { ...gate, approvalId: "prompt" };
    expect(() => workboardDecision("ds-squad", [active], reviewed)).toThrow(/active request/);
  });

  it("identifies missing review fields before sending a Workboard decision", async () => {
    const { cli, out, dir } = setup(undefined, undefined, { workflows: [proposal] });
    try {
      await cli.run("clawsquads workflow resume", { squad: "ds-squad", engine: "workboard", workflow: proposal.id, json: true });
      expect(out).toEqual([{ ok: false, errors: [expect.stringMatching(/--workflow.*--step/)] }]);
      expect(process.exitCode).toBe(1);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("reuses the reviewed cancellation ID once the pending gate leaves squad status", () => {
    const { review } = workboardDecision("ds-squad", [gate], selection);
    const { request } = workboardDecision("ds-squad", [], { ...selection, approvalId: review!.approvalId, cancel: true });
    expect(request?.[0]).toBe("clawsquads.workflow.approve");
    expect(request?.[2]).toEqual({
      squadId: "ds-squad", workflowId: gate.workflowId, stepId: gate.stepId,
      engine: "workboard", approvalId: review!.approvalId, approved: false, cancel: true,
    });
  });

  it("prints every LangGraph prompt with its thread, step and interrupt ID", () => {
    const lines = langGraphApprovalLines({
      ok: true, engine: "langgraph", status: "needs_approval", threadId: "thread-3",
      approvals: [{ stepId: "draft", prompt: "Draft?", approvalId: "a" }, { stepId: "review", prompt: "Review?", approvalId: "b" }],
    }, proposal.id);
    expect(lines).toEqual([
      "LangGraph paused for approval · --workflow weekly-report · --thread-id thread-3",
      "Draft? · --step draft · --approval-id a",
      "Review? · --step review · --approval-id b",
    ]);
  });
});

describe("Direct workflow CLI", () => {
  it("rejects a worktree in dry run before writing a pipeline", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "cli-direct-isolated-"));
    const manifest = { ...squad(), sharedDir: dir, projects: [{ id: "repo", path: dir, isolate: "worktree" as const }],
      workflows: [{ ...proposal, project: "repo" }] };
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (v) => out.push(v),
      registry: createStaticRegistry([{ id: manifest.id, path: path.join(dir, "squad.json"), manifest }]) });
    try {
      await cli.run("clawsquads workflow run", { squad: manifest.id, workflow: proposal.id, engine: "direct", dryRun: true, json: true });
      expect(out[0]).toMatchObject({ ok: false, errors: [expect.stringContaining("worktree isolation")] });
      expect(process.exitCode).toBe(1);
      expect(await fs.readdir(dir)).toEqual([]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("prints the next gate's prompt and bound resume command", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "cli-direct-gates-"));
    const manifest = { ...squad(), sharedDir: dir, workflows: [{ id: "review", steps: [
      { id: "one", runner: "ds-lead", title: "First", approval: { prompt: "Review first?" } },
      { id: "two", runner: "ds-analyst", title: "Second", approval: { prompt: "Review second?" } },
    ] }] };
    const cli = cliHarness({ registry: createStaticRegistry([{ id: manifest.id, path: path.join(dir, "squad.json"), manifest }]) });
    try {
      await cli.run("clawsquads workflow run", { squad: manifest.id, workflow: "review", engine: "direct" });
      const runId = cli.logs.join(" ").match(/--run-id (review-r\d+)/)?.[1];
      expect(runId).toBeDefined();
      await cli.run("clawsquads workflow resume", { squad: manifest.id, runId, step: "one", approve: true });
      expect(cli.logs.join(" ")).toContain("Review second?");
      expect(cli.logs.join(" ")).toContain(`--run-id ${runId} --step two --approve`);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses to run or approve-resume a workflow whose runner was deleted from the live host config", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "cli-direct-deleted-runner-"));
    const manifest = { ...squad(), sharedDir: dir, workflows: [{ id: "review", steps: [
      { id: "one", runner: "ds-lead", title: "First", approval: { prompt: "Review first?" } },
    ] }] };
    let liveConfig: Record<string, unknown> = { agents: { entries: { "ds-lead": {} } } };
    const out: unknown[] = [];
    const cli = cliHarness({
      writeJson: (v) => out.push(v),
      readHostConfig: () => liveConfig,
      registry: createStaticRegistry([{ id: manifest.id, path: path.join(dir, "squad.json"), manifest }]),
    }, {}, { agents: { entries: { "ds-lead": {} } } });
    try {
      liveConfig = { agents: { entries: { other: {} } } };
      await cli.run("clawsquads workflow run", { squad: manifest.id, workflow: "review", engine: "workboard", json: true });
      expect(out[0]).toMatchObject({ ok: false, errors: [expect.stringContaining('step one: Agent "ds-lead" is no longer configured')] });
      expect(process.exitCode).toBe(1);

      process.exitCode = undefined;
      out.length = 0;
      await cli.run("clawsquads workflow run", { squad: manifest.id, workflow: "missing-wf", engine: "workboard", json: true });
      expect(out[0]).toMatchObject({ ok: false, errors: [expect.stringContaining('no workflow "missing-wf"')] });
      expect(process.exitCode).toBe(1);

      process.exitCode = undefined;
      out.length = 0;
      await cli.run("clawsquads workflow resume", { squad: manifest.id, runId: "review-r1", step: "one", approve: true, json: true });
      expect(out[0]).toMatchObject({ ok: false, errors: [expect.stringContaining('step one: Agent "ds-lead" is no longer configured')] });
      expect(process.exitCode).toBe(1);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("workflow propose", () => {
  it("checks handoffs against the host's default sandbox before storing a workflow", async () => {
    const draft = { ...proposal, steps: [{ ...proposal.steps[0], inputs: ["missing.md"] }] };
    const host = { agents: { defaults: { sandbox: { backend: "openshell" } } } };
    const { cli, out, store } = setup(JSON.stringify(draft), host, { sandbox: { enabled: true } });
    await cli.run("clawsquads workflow propose", { squad: "ds-squad", json: true });
    expect(out[0]).toMatchObject({ ok: false, errors: [expect.stringContaining("one direct producer")] });
    expect(await store.list("ds-squad")).toEqual([]);
  });

  it("stores the stdin proposal as pending, prints {ok,squad,workflowId,pending:true}, exits 0, writes no manifest", async () => {
    const { cli, out, store } = setup();
    await cli.run("clawsquads workflow propose", { squad: "ds-squad", json: true, by: "ds-lead" });
    expect(out).toEqual([{ ok: true, squad: "ds-squad", workflowId: "weekly-report", pending: true }]);
    expect(process.exitCode).toBeUndefined();
    const [entry] = await store.list("ds-squad");
    expect(entry).toMatchObject({ submittedBy: "ds-lead" });
    expect(entry!.workflow.steps).toHaveLength(3);
  });

  it("reads --file when given", async () => {
    const { cli, out, store } = setup("not read");
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "cli-wf-file-")), "wf.json");
    await fs.writeFile(file, JSON.stringify(proposal));
    await cli.run("clawsquads workflow propose", { squad: "ds-squad", json: true, file });
    expect(out[0]).toMatchObject({ ok: true, workflowId: "weekly-report" });
    expect(await store.list("ds-squad")).toHaveLength(1);
  });

  it("prints {ok:false,errors} naming step and field and exits 1 for an ephemeral runner", async () => {
    const bad = { ...proposal, steps: [{ id: "pull", title: "Pull", runner: "ds-reader" }] };
    const { cli, out, store } = setup(JSON.stringify(bad));
    await cli.run("clawsquads workflow propose", { squad: "ds-squad", json: true });
    expect(out).toEqual([{ ok: false, errors: ['step "pull" runner: "ds-reader" is an ephemeral profile; ephemerals cannot run a Workboard card'] }]);
    expect(process.exitCode).toBe(1);
    expect(await store.list("ds-squad")).toEqual([]);
  });

  it("refuses a dangling needs id, a cycle, invalid JSON, and an unknown squad with exit 1", async () => {
    for (const [stdin, squadId, expected] of [
      [JSON.stringify({ ...proposal, steps: [{ id: "pull", title: "Pull", runner: "ds-lead", needs: ["ghost"] }] }), "ds-squad", /step "pull" needs: "ghost"/],
      [JSON.stringify({ ...proposal, steps: [{ id: "a", title: "A", runner: "ds-lead", needs: ["b"] }, { id: "b", title: "B", runner: "ds-lead", needs: ["a"] }] }), "ds-squad", /dependency cycle/],
      ["{nope", "ds-squad", /not valid JSON/],
      [JSON.stringify(proposal), "ghost-squad", /no squad "ghost-squad"/],
    ] as const) {
      process.exitCode = undefined;
      const { cli, out } = setup(stdin);
      await cli.run("clawsquads workflow propose", { squad: squadId, json: true });
      expect((out[0] as { errors: string[] }).errors.join("\n")).toMatch(expected);
      expect(process.exitCode).toBe(1);
    }
  });

  it("a second proposal with the same workflow id replaces the first", async () => {
    const { cli, store } = setup();
    await cli.run("clawsquads workflow propose", { squad: "ds-squad", json: true });
    await cli.run("clawsquads workflow propose", { squad: "ds-squad", json: true });
    expect(await store.list("ds-squad")).toHaveLength(1);
  });
});

describe("workflow pending / withdraw", () => {
  it("lists pending proposals as JSON and withdraws one", async () => {
    const { cli, out } = setup();
    await cli.run("clawsquads workflow propose", { squad: "ds-squad", json: true, by: "ds-lead" });
    out.length = 0;
    await cli.run("clawsquads workflow pending", { squad: "ds-squad", json: true });
    expect(out[0]).toMatchObject({ ok: true, squad: "ds-squad", pending: [{ workflowId: "weekly-report", steps: 3, submittedBy: "ds-lead", errors: [] }] });
    out.length = 0;
    await cli.run("clawsquads workflow withdraw", { squad: "ds-squad", workflow: "weekly-report", json: true });
    expect(out[0]).toEqual({ ok: true, squad: "ds-squad", workflowId: "weekly-report", withdrawn: true });
    out.length = 0;
    await cli.run("clawsquads workflow pending", { squad: "ds-squad", json: true });
    expect(out[0]).toEqual({ ok: true, squad: "ds-squad", pending: [] });
  });

  it("withdraw of an id that is not pending exits 1", async () => {
    const { cli, out } = setup();
    await cli.run("clawsquads workflow withdraw", { squad: "ds-squad", workflow: "nope", json: true });
    expect(out[0]).toMatchObject({ ok: false });
    expect(process.exitCode).toBe(1);
  });
});

describe("list with a host that never answers", () => {
  const never: ClawCommandRunner = () => new Promise(() => {});

  it("prints the squads with installed:null and hostRoster:timeout instead of hanging", async () => {
    const out: unknown[] = [];
    const cli = cliHarness({
      writeJson: (v) => out.push(v),
      registry: createStaticRegistry([{ id: "ds-squad", path: "/srv/squads/ds-squad/squad.json", manifest: squad() }]),
      runClawCommand: never,
      hostRosterTimeoutMs: 20,
    });
    await cli.run("clawsquads list", { json: true });
    const listing = out[0] as { squads: Array<Record<string, unknown>> };
    expect(listing.squads).toHaveLength(1);
    expect(listing.squads[0]).toMatchObject({ id: "ds-squad", installed: null, hostRoster: "timeout", orphaned: [] });
  });

  it("status reports the roster as unavailable instead of hanging", async () => {
    const out: unknown[] = [];
    const cli = cliHarness({
      writeJson: (v) => out.push(v),
      registry: createStaticRegistry([{ id: "ds-squad", path: "/srv/squads/ds-squad/squad.json", manifest: squad() }]),
      runClawCommand: never,
      hostRosterTimeoutMs: 20,
    });
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "cli-wf-status-")), "squad.json");
    await fs.writeFile(file, JSON.stringify(squad()));
    await cli.run("clawsquads status", { manifest: file, json: true });
    expect((out[0] as { rosterError: string }).rosterError).toMatch(/did not answer `agents list`/);
  });
});

describe("workflow validate / run --dry-run / resume", () => {
  it.each([
    { route: "Workboard", hostConfig: {}, parentRef: "$pull.json.details.card.cardId" },
    {
      route: "OpenShell",
      hostConfig: { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } },
      parentRef: "$pull.json.details.step.text",
    },
    {
      route: "Workboard disabled",
      hostConfig: { plugins: { entries: { workboard: { enabled: false } } } },
      parentRef: "$pull.json.details.step.text",
    },
  ])("validates and exports the Lobster pipeline used for $route", async ({ hostConfig, parentRef }) => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "cli-wf-lobster-"));
    const withWf = parseSquadManifest({
      schemaVersion: 1,
      id: "ds-squad",
      sharedDir: path.join(tmp, "shared"),
      privateRoot: path.join(tmp, "private"),
      coordinator: { id: "ds-lead", role: "coordinator" },
      specialists: [{ id: "ds-analyst", domain: "analysis" }],
      workflows: [proposal],
    });
    if (!withWf.ok) throw new Error(withWf.errors.join("; "));
    const out: unknown[] = [];
    const cli = cliHarness({
      writeJson: (v) => out.push(v),
      registry: createStaticRegistry([{ id: "ds-squad", path: path.join(tmp, "squad.json"), manifest: withWf.manifest }]),
      runClawCommand: async () => ({ code: 1, stdout: "", stderr: "no host" }),
    }, {}, hostConfig);

    await cli.run("clawsquads workflow validate", { squad: "ds-squad", json: true });
    expect(out[0]).toMatchObject({
      ok: true,
      squad: "ds-squad",
      lobsterParserChecked: true,
      workflows: [{ workflowId: "weekly-report", ok: true, waves: [["pull"], ["write"], ["review"]] }],
    });

    out.length = 0;
    await cli.run("clawsquads workflow run", { squad: "ds-squad", workflow: "weekly-report", engine: "lobster", dryRun: true, json: true });
    expect(out[0]).toMatchObject({ ok: true, dryRun: true, engine: "lobster", workflowId: "weekly-report" });
    const written = await fs.readFile((out[0] as { pipelinePath: string }).pipelinePath, "utf8");
    expect(written).toContain("pipeline: >");
    expect(written).toContain(parentRef);

    out.length = 0;
    await cli.run("clawsquads workflow export", { squad: "ds-squad", workflow: "weekly-report", engine: "lobster", json: true });
    expect(out[0]).toMatchObject({ ok: true, engine: "lobster", content: written });

    out.length = 0;
    await cli.run("clawsquads workflow compare", { squad: "ds-squad", workflow: "weekly-report", json: true });
    expect(out[0]).toMatchObject({
      ok: true,
      engines: expect.arrayContaining([expect.objectContaining({ id: "lobster", artifactBytes: Buffer.byteLength(written) })]),
    });

    out.length = 0;
    await cli.run("clawsquads workflow resume", { json: true });
    expect(out[0]).toEqual({ ok: false, errors: ["workflow resume requires --token or --approval-id"] });
    expect(process.exitCode).toBe(1);
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it("prints a refused Lobster resume as { ok: false, error } under --json and exits 1", async () => {
    const { cli, out } = setup();
    await cli.run("clawsquads workflow resume", { squad: "ds-squad", token: "no-such-token", json: true });
    expect(JSON.parse(JSON.stringify(out))).toEqual([{ ok: false, errors: ["No matching Lobster checkpoint in this squad"] }]);
    expect(process.exitCode).toBe(1);
  });
});
