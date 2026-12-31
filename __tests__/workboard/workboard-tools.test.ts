import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { formatStepCardNotes } from "../../src/squad/squad-workflow.js";
import { registerSquadWorkboardTools } from "../../src/workboard/tools.js";
import { approvalKey, WORKFLOW_APPROVAL_LABEL, workflowCardKey, workflowCardLabels, workflowRevision } from "../../src/workflow/workflow-run.js";
import { workboardCreateCardCallArgs } from "../../src/host/host-port.js";
import { openLedger } from "../../src/ledger/store.js";
import type { Tool, ToolFactory } from "../helpers/tool-types.js";

function manifest(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one", role: "planner" },
    specialists: [{ id: "member-two", role: "builder", domain: "delivery" }],
    ephemerals: [{ id: "scout", purpose: "read-only survey" }],
    workflows: [{ id: "ship", steps: [{ id: "build", title: "Build it", runner: "member-two" }] }],
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

/** The same squad with one project folder a card may run in. */
function manifestWithProject(projectPath = "/repos/app"): SquadManifest {
  const result = parseSquadManifest({ ...manifest(), projects: [{ id: "app", name: "App", path: projectPath }] });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

/** A second squad on the same host. */
function beta(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-beta",
    sharedDir: "/srv/squads/beta/shared",
    privateRoot: "/srv/squads/beta/private",
    coordinator: { id: "beta-one", role: "planner" },
    specialists: [],
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

const tempRoots: string[] = [];
afterEach(async () => {
  while (tempRoots.length) await fs.rm(tempRoots.pop()!, { recursive: true, force: true });
});

const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });
const fail = (stdout: string, stderr = ""): ClawCommandResult => ({ code: 1, stdout, stderr });

/** `others`: more squads on the same host; `call`'s third argument is the host-supplied caller id. */
function tools(
  squad: SquadManifest | null,
  run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>(),
  ledger?: Parameters<typeof registerSquadWorkboardTools>[1]["ledger"],
  others: SquadManifest[] = [],
) {
  const registered = new Map<string, ToolFactory>();
  const api = {
    registerTool(entry: Tool | ToolFactory, opts?: { name?: string }) {
      const factory: ToolFactory = typeof entry === "function" ? entry : () => entry;
      registered.set(opts?.name ?? factory({}).name, factory);
    },
  } as unknown as OpenClawPluginApi;
  const squads = [...(squad ? [squad] : []), ...others];
  const has = (s: SquadManifest, m: string) => s.coordinator.id === m || s.specialists.some((l) => l.id === m);
  registerSquadWorkboardTools(api, {
    readHostConfig: () => ({ agents: { entries: { "member-one": {}, "member-two": {} } } }),
    squadForMember: (m) => squads.find((s) => has(s, m)) ?? null,
    squadIds: () => squads.map((s) => s.id),
    run,
    ...(ledger ? { ledger } : {}),
  });
  return {
    names: [...registered.keys()],
    run,
    call: (name: string, params: Record<string, unknown>, agentId?: string) => {
      const factory = registered.get(name);
      if (!factory) throw new Error(`tool not registered: ${name}`);
      return factory({ agentId }).execute("test-call", params);
    },
  };
}

/** A failed squad tool must throw an error named ToolInputError: /tools/invoke answers that with HTTP 400
 * (`resolveToolInputErrorStatus`), so the openclaw.invoke shim exits non-zero and a Lobster step fails. */
async function expectToolInputError(promise: Promise<unknown>, message: RegExp | string) {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).name).toBe("ToolInputError");
  expect((error as Error).message).toMatch(message);
}

describe("registerSquadWorkboardTools", () => {
  it("registers squad_assign, squad_board and squad_card_status", () => {
    expect(tools(manifest()).names.sort()).toEqual(["squad_assign", "squad_board", "squad_card_status"]);
  });
});

describe("squad_assign", () => {
  it("rechecks the actual member's budget at card creation even without an approval hook", async () => {
    const squad = manifest();
    squad.specialists[0]!.budget = { tokens: 100, period: "day" };
    const ledger = openLedger(":memory:");
    try {
      const now = Date.now();
      ledger.recordAgentRun({ runId: "prior", member: "member-two", startedAt: now - 1, endedAt: now,
        tokens: 100, inputTokens: 60, outputTokens: 40, success: true, calls: 1 });
      const agent = tools(squad, undefined, ledger);
      await expectToolInputError(agent.call("squad_assign", { member: "member-two", task: "Build" }), /over budget/);
      expect(agent.run).not.toHaveBeenCalled();
      await expectToolInputError(tools(squad).call("squad_assign", { member: "member-two", task: "Build" }), /ledger.*unavailable/);
    } finally {
      ledger.close();
    }
  });

  it("refuses direct tool invocations at the squad budget before creating a card", async () => {
    const squad = { ...manifest(), budget: { tokens: 100, period: "day" as const } };
    const spent = tools(squad, undefined, {
      listWorkflowApprovals: () => [],
      usageByMember: () => ({ "member-one": { tokens: 100, inputTokens: 100, outputTokens: 0, runs: 1 } }),
    });
    await expectToolInputError(spent.call("squad_assign", { member: "member-two", task: "Build" }), /over its budget/);
    expect(spent.run).not.toHaveBeenCalled();

    const unavailable = tools(squad);
    await expectToolInputError(unavailable.call("squad_assign", { member: "member-two", task: "Build" }), /ledger.*unavailable/);
    expect(unavailable.run).not.toHaveBeenCalled();
  });

  it("checks the executing member's local route before a board mutation", async () => {
    const t = tools({ ...manifest(), modelRouting: "local-only" });
    await expectToolInputError(t.call("squad_assign", { member: "member-two", task: "build" }), /verified local model/);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("explains there is no squad when no manifest is configured, without running anything", async () => {
    const t = tools(null);
    await expectToolInputError(t.call("squad_assign", { member: "member-one", task: "x" }), /no squad exists/i);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("refuses an ephemeral profile (no squad has it as a standing member) before touching Workboard", async () => {
    const t = tools(manifest());
    await expectToolInputError(
      t.call("squad_assign", { member: "scout", task: "survey" }),
      'No squad has a standing member "scout"',
    );
    expect(t.run).not.toHaveBeenCalled();
  });

  it("tells a member that names one of its squad's lanes how to start the lane instead", async () => {
    const t = tools(manifest());
    await expectToolInputError(
      t.call("squad_assign", { member: "scout", task: "survey" }, "member-one"),
      '"scout" is a lane of your squad, not a standing member, so it cannot hold a card. Start it with sessions_spawn and label "eph:scout".',
    );
    expect(t.run).not.toHaveBeenCalled();
  });

  it("refuses a member no squad has, naming the squads", async () => {
    const t = tools(manifest());
    await expectToolInputError(t.call("squad_assign", { member: "ghost", task: "x" }), /"ghost".*squad-alpha/s);
  });

  it("creates the card, upserts the board, and returns the card id", async () => {
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok('{"card":{"id":"card-1"}}'))
      .mockResolvedValueOnce(ok('{"board":{"id":"squad-alpha","name":"squad-alpha"}}'));
    const t = tools(manifest(), run);
    const result = await t.call("squad_assign", { member: "member-two", task: "triage inbox", priority: "high" });
    expect(run).toHaveBeenNthCalledWith(
      1,
      workboardCreateCardCallArgs({ title: "triage inbox", agentId: "member-two", boardId: "squad-alpha", priority: "high" }),
    );
    expect(run).toHaveBeenNthCalledWith(2, [
      "gateway", "call", "workboard.boards.upsert",
      "--params",
      JSON.stringify({ id: "squad-alpha", name: "squad-alpha", orchestration: { defaultAssignee: "member-one" }, defaultWorkspace: { kind: "dir", path: "/srv/squads/alpha/shared" } }),
      "--json",
    ]);
    const details = result.details as {
      card: { cardId: string; agentId: string; boardId: string };
      board: { upserted: boolean };
    };
    expect(details.card).toMatchObject({ cardId: "card-1", agentId: "member-two", boardId: "squad-alpha" });
    expect(details.board).toEqual({ upserted: true });
    expect(result.content[0]!.text).toContain("card-1");
    expect(result.content[0]!.text).toContain("It starts on a later board pass, after your turn ends; read it in a later turn with squad_card_status.");
  });

  it("keeps one copy of a step's notes when a pipeline passes its own rendering of them", async () => {
    const parsed = parseSquadManifest({
      ...manifest(),
      board: { adapter: "openclaw" },
      sandbox: { enabled: true, backend: "openshell" },
      workflows: [{ id: "ship", steps: [{ id: "build", title: "Build it", runner: "member-two", notes: "Use the spec.", inputs: ["spec.md"] }] }],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const step = parsed.manifest.workflows![0]!.steps[0]!;
    const onThisHost = formatStepCardNotes(step, parsed.manifest, true)!;
    const fromPipeline = formatStepCardNotes(step, parsed.manifest, false)!;
    expect(fromPipeline).not.toBe(onThisHost);
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok(JSON.stringify({ cards: [] })))
      .mockResolvedValueOnce(ok('{"card":{"id":"card-1"}}'))
      .mockResolvedValue(ok('{"board":{"id":"squad-alpha"}}'));
    await tools(parsed.manifest, run).call("squad_assign", { member: "member-two", task: "Build it", workflow: "ship", step: "build", notes: fromPipeline }, "member-one");
    expect((JSON.parse(run.mock.calls[1]![0][4]!) as { notes?: string }).notes).toBe(onThisHost);
  });

  it("creates a workflow step's card under the current run's key with the step label", async () => {
    const previous = { id: "c0", status: "done", metadata: { automation: { idempotencyKey: workflowCardKey("squad-alpha", "ship", 1, "build") } } };
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok(JSON.stringify({ cards: [previous] })))
      .mockResolvedValueOnce(ok('{"card":{"id":"card-2"}}'))
      .mockResolvedValue(ok('{"board":{"id":"squad-alpha","name":"squad-alpha"}}'));
    const t = tools(manifest(), run);
    const result = await t.call("squad_assign", { member: "member-two", task: "Build it", workflow: "ship", step: "build" }, "member-one");
    expect(run).toHaveBeenNthCalledWith(1, ["workboard", "list", "--board", "squad-alpha", "--include-archived", "--json"]);
    expect((result.details as { card: unknown }).card).toMatchObject({
      cardId: "card-2",
      idempotencyKey: "clawsquads:squad-alpha:ship:r2:build",
      labels: workflowCardLabels(manifest().workflows![0]!, "build", false),
    });
  });

  it("refuses another member's step and a workflow without a step", async () => {
    const t = tools(manifest());
    await expectToolInputError(t.call("squad_assign", { member: "member-one", task: "x", workflow: "ship", step: "build" }), /run by "member-two"/);
    await expectToolInputError(t.call("squad_assign", { member: "member-two", task: "x", workflow: "ship" }), /both workflow and step/);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("refuses a workflow step on another board before reading anything", async () => {
    const t = tools(manifest());
    await expectToolInputError(
      t.call("squad_assign", { member: "member-two", task: "x", workflow: "ship", step: "build", board: "elsewhere" }),
      "A workflow step's card goes on the squad's own board; leave board out.",
    );
    expect(t.run).not.toHaveBeenCalled();
  });

  it("refuses an assignment with a prerequisite that has no Workboard runner", async () => {
    const squad = manifest();
    const workflow = squad.workflows![0]!;
    workflow.steps[0]!.needs = ["survey"];
    workflow.steps.push({ id: "survey", title: "Survey", runner: "scout" });
    const t = tools(squad);
    await expectToolInputError(t.call("squad_assign", { member: "member-two", task: "Build", workflow: "ship", step: "build" }), /depends on "survey", which has an ephemeral runner/);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("reports the card even when the board upsert fails, without failing the assign", async () => {
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok('{"card":{"id":"card-1"}}'))
      .mockResolvedValueOnce(fail('{"message":"upsert unsupported"}'));
    const t = tools(manifest(), run);
    const result = await t.call("squad_assign", { member: "member-two", task: "triage inbox" });
    const details = result.details as { card: { cardId: string }; board: { upserted: boolean; reason?: string } };
    expect(details.card.cardId).toBe("card-1");
    expect(details.board).toEqual({ upserted: false, reason: "upsert unsupported" });
  });

  it("surfaces a Workboard creation failure", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(fail('{"message":"board not found"}'));
    const t = tools(manifest(), run);
    await expectToolInputError(t.call("squad_assign", { member: "member-one", task: "x" }), /Could not create.*board not found/);
  });

  it("refuses a task-less assign", async () => {
    const t = tools(manifest());
    await expectToolInputError(t.call("squad_assign", { member: "member-one", task: " " }), /needs a task/);
    expect(t.run).not.toHaveBeenCalled();
  });
});

describe("squad_assign: a step that needs approval", () => {
  function gated(): SquadManifest {
    const result = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/squads/alpha/shared",
      privateRoot: "/srv/squads/alpha/private",
      coordinator: { id: "member-one", role: "planner" },
      specialists: [{ id: "member-two", role: "builder", domain: "delivery" }],
      workflows: [{ id: "ship", steps: [{ id: "build", title: "Build it", runner: "member-two", approval: { prompt: "Build?" } }] }],
    });
    if (!result.ok) throw new Error(result.errors.join("; "));
    return result.manifest;
  }
  const approvals = (decision?: "approved") => ({
    unavailable: undefined,
    listWorkflowApprovals: () => (decision ? [{
      step: "build", decision, binding: approvalKey({ run: 1, revision: workflowRevision(gated().workflows![0]!), cardId: "card-1", updatedAt: 42 }),
    }] : []),
  }) as unknown as Parameters<typeof registerSquadWorkboardTools>[1]["ledger"];
  const assign = { member: "member-two", task: "Build it", workflow: "ship", step: "build" };

  it("creates the card blocked with the approval label while no approval is recorded", async () => {
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok(JSON.stringify({ cards: [] })))
      .mockResolvedValueOnce(ok('{"card":{"id":"card-1"}}'))
      .mockResolvedValue(ok('{"board":{"id":"squad-alpha"}}'));
    const t = tools(gated(), run, approvals());
    const result = await t.call("squad_assign", assign, "member-one");
    expect(result.content[0]!.text).toContain("It is held for the operator's approval and starts once they approve it; read it in a later turn with squad_card_status.");
    const params = JSON.parse(run.mock.calls[1]![0][4]!) as Record<string, unknown>;
    expect(run.mock.calls[1]![0].slice(0, 3)).toEqual(["gateway", "call", "workboard.cards.create"]);
    expect(params).toMatchObject({ status: "blocked", labels: workflowCardLabels(gated().workflows![0]!, "build", true) });
  });

  it("releases the held card to todo once the approval is recorded", async () => {
    const held = {
      id: "card-1",
      status: "blocked",
      updatedAt: 42,
      labels: workflowCardLabels(gated().workflows![0]!, "build", true),
      metadata: { automation: { idempotencyKey: workflowCardKey("squad-alpha", "ship", 1, "build") } },
    };
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok(JSON.stringify({ cards: [held] })))
      .mockResolvedValueOnce(ok("{}"));
    const t = tools(gated(), run, approvals("approved"));
    const result = await t.call("squad_assign", assign);
    expect(run.mock.calls[1]![0]).toEqual([
      "gateway", "call", "workboard.cards.update",
      "--params", JSON.stringify({ id: "card-1", expectedUpdatedAt: 42, patch: { status: "todo", labels: workflowCardLabels(gated().workflows![0]!, "build", false) } }),
      "--json",
    ]);
    expect(run).toHaveBeenCalledTimes(2);
    expect(result.details).toMatchObject({ card: { cardId: "card-1", idempotencyKey: "clawsquads:squad-alpha:ship:r1:build" }, board: { upserted: false } });
  });
});

describe("squad_assign: parents / idempotencyKey (Lobster pipeline steps)", () => {
  it("uses gateway create and ignores undeclared caller parents for a workflow root", async () => {
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok('{"cards":[]}'))
      .mockResolvedValueOnce(ok('{"card":{"id":"card-1"}}'))
      .mockResolvedValueOnce(ok('{"board":{"id":"squad-alpha","name":"squad-alpha"}}'));
    const t = tools(manifest(), run);
    await t.call("squad_assign", {
      member: "member-two",
      task: "plan",
      workflow: "ship",
      step: "build",
      parents: ["card-0"],
    }, "member-one");
    expect(run).toHaveBeenNthCalledWith(
      2,
      workboardCreateCardCallArgs({
        title: "plan",
        agentId: "member-two",
        boardId: "squad-alpha",
        priority: "normal",
        labels: workflowCardLabels(manifest().workflows![0]!, "build", false),
        idempotencyKey: "clawsquads:squad-alpha:ship:r1:build",
        notes: "Workflow folder: /srv/squads/alpha/shared/workflows/ship (briefs/, inputs/, runs/)",
      }),
    );
  });

  it("routes through the gateway create when only parents is given, no idempotencyKey", async () => {
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok('{"card":{"id":"card-2"}}'))
      .mockResolvedValueOnce(ok('{"board":{"id":"squad-alpha","name":"squad-alpha"}}'));
    const t = tools(manifest(), run);
    await t.call("squad_assign", { member: " member-two ", task: "build", parents: ["card-1"] });
    expect(run.mock.calls[0]![0]).toEqual(
      workboardCreateCardCallArgs({ title: "build", agentId: "member-two", boardId: "squad-alpha", priority: "normal", parents: ["card-1"] }),
    );
  });

  it("creates a plain card through the gateway method too, so its title is never read as an option", async () => {
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok('{"card":{"id":"card-3"}}'))
      .mockResolvedValueOnce(ok('{"board":{"id":"squad-alpha","name":"squad-alpha"}}'));
    const t = tools(manifest(), run);
    await t.call("squad_assign", { member: "member-two", task: "--agent someone-else" });
    expect(run.mock.calls[0]![0]).toEqual(
      workboardCreateCardCallArgs({ title: "--agent someone-else", agentId: "member-two", boardId: "squad-alpha", priority: "normal" }),
    );
  });
});

describe("squad_assign: workspace (a project folder)", () => {
  it("creates the card through the gateway route carrying workspace {kind: dir, path}", async () => {
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok('{"card":{"id":"card-9"}}'))
      .mockResolvedValueOnce(ok('{"board":{"id":"squad-alpha","name":"squad-alpha"}}'));
    const t = tools(manifestWithProject(), run);
    const result = await t.call("squad_assign", {
      member: "member-two",
      task: "fix the bug",
      workspace: { kind: "dir", path: "/repos/app" },
    });
    expect(run.mock.calls[0]![0]).toEqual(
      workboardCreateCardCallArgs({
        title: "fix the bug",
        agentId: "member-two",
        boardId: "squad-alpha",
        priority: "normal",
        workspace: { kind: "dir", path: "/repos/app" },
      }),
    );
    expect(JSON.parse(run.mock.calls[0]![0][4]!)).toMatchObject({ workspace: { kind: "dir", path: "/repos/app" } });
    expect((result.details as { card: { workspace: unknown } }).card.workspace).toEqual({ kind: "dir", path: "/repos/app" });
  });

  it("refuses a relative workspace path before touching Workboard", async () => {
    const t = tools(manifest());
    await expectToolInputError(
      t.call("squad_assign", { member: "member-two", task: "x", workspace: { kind: "dir", path: "repos/app" } }),
      /absolute/,
    );
    expect(t.run).not.toHaveBeenCalled();
  });

  it("refuses a workspace path over 2000 characters", async () => {
    const t = tools(manifest());
    await expectToolInputError(
      t.call("squad_assign", { member: "member-two", task: "x", workspace: { kind: "dir", path: `/${"a".repeat(2000)}` } }),
      /2000 characters/,
    );
    expect(t.run).not.toHaveBeenCalled();
  });

  it("refuses a workspace kind other than dir", async () => {
    const t = tools(manifest());
    await expectToolInputError(
      t.call("squad_assign", { member: "member-two", task: "x", workspace: { kind: "worktree", path: "/repos/app" } }),
      /kind must be "dir"/,
    );
  });
});

describe("squad_assign: who may assign, and where the card may run", () => {
  it("refuses a member of another squad before touching Workboard", async () => {
    const t = tools(manifest(), undefined, undefined, [beta()]);
    await expectToolInputError(t.call("squad_assign", { member: "member-two", task: "x" }, "beta-one"), /your own squad/);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("refuses another squad's board", async () => {
    const t = tools(manifest(), undefined, undefined, [beta()]);
    await expectToolInputError(t.call("squad_assign", { member: "member-two", task: "x", board: "squad-beta" }, "member-one"), /belongs to squad squad-beta/);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("refuses a board that is not the squad's own and names the squad's board", async () => {
    const t = tools(manifest(), undefined, undefined, [beta()]);
    await expectToolInputError(t.call("squad_assign", { member: "member-two", task: "x", board: "scratch" }, "member-one"), /not squad squad-alpha's own board/);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("refuses a workspace outside the squad's projects", async () => {
    const t = tools(manifestWithProject());
    await expectToolInputError(
      t.call("squad_assign", { member: "member-two", task: "x", workspace: { kind: "dir", path: "/etc" } }, "member-one"),
      /inside one of squad squad-alpha's projects/,
    );
    await expectToolInputError(
      t.call("squad_assign", { member: "member-two", task: "x", workspace: { kind: "dir", path: "/repos/app/../../etc" } }, "member-one"),
      /inside one of squad squad-alpha's projects/,
    );
    expect(t.run).not.toHaveBeenCalled();
  });

  it("refuses any workspace when the squad has no projects", async () => {
    const t = tools(manifest());
    await expectToolInputError(
      t.call("squad_assign", { member: "member-two", task: "x", workspace: { kind: "dir", path: "/repos/app" } }),
      /has no projects/,
    );
    expect(t.run).not.toHaveBeenCalled();
  });

  it("refuses a folder inside a project that is a symlink out of it", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-assign-")));
    tempRoots.push(root);
    const project = path.join(root, "project");
    const outside = path.join(root, "outside");
    await fs.mkdir(project);
    await fs.mkdir(outside);
    await fs.symlink(outside, path.join(project, "link"));
    const t = tools(manifestWithProject(project));
    await expectToolInputError(t.call("squad_assign", { member: "member-two", task: "x", workspace: { kind: "dir", path: path.join(project, "link") } }, "member-one"), /resolves outside/);
    await expectToolInputError(t.call("squad_assign", { member: "member-two", task: "x", workspace: { kind: "dir", path: path.join(project, "link", "new-subdir") } }, "member-one"), /resolves outside/);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("accepts a real folder inside a project", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-assign-")));
    tempRoots.push(root);
    await fs.mkdir(path.join(root, "project", "pkg"), { recursive: true });
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue(ok('{"card":{"id":"card-4"}}'));
    const t = tools(manifestWithProject(path.join(root, "project")), run);
    const result = await t.call("squad_assign", { member: "member-two", task: "x", workspace: { kind: "dir", path: path.join(root, "project", "pkg") } }, "member-one");
    expect((result.details as { card: { workspace: unknown } }).card.workspace).toEqual({ kind: "dir", path: path.join(root, "project", "pkg") });
  });
});

describe("squad_card_status", () => {
  it("gives the member the same blocker the operator sees, without private task instructions", async () => {
    const card = { id: "card-1", status: "blocked", boardId: "squad-alpha", notes: "Private instructions",
      metadata: { notifications: [{ id: "event", createdAt: 42, kind: "failed", message: "Missing input" }] } };
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(ok(JSON.stringify({ card })));
    const result = await tools(manifest(), run).call("squad_card_status", { cardId: "card-1" }, "member-one");
    expect(result.content[0]!.text).toContain("Missing input");
    expect(result.content[0]!.text).not.toContain("Private instructions");
  });
  it("reads the card's status from Workboard", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(
      ok('{"card":{"id":"card-1","status":"done","boardId":"squad-alpha","agentId":"member-one","title":"triage inbox"}}'),
    );
    const t = tools(manifest(), run);
    const result = await t.call("squad_card_status", { cardId: "card-1" });
    expect(run).toHaveBeenCalledWith(["workboard", "show", "card-1", "--json"]);
    expect(result.details).toEqual({
      card: { cardId: "card-1", status: "done", boardId: "squad-alpha", agentId: "member-one", title: "triage inbox" },
    });
    expect(result.content[0]!.text).toContain("done");
  });

  it("says a card held for approval waits for the operator, and leaves a card blocked for another reason as it is", async () => {
    const show = (labels: string[]) => vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue(
      ok(JSON.stringify({ card: { id: "card-1", status: "blocked", boardId: "squad-alpha", agentId: "member-two", title: "Publish", labels } })),
    );
    const held = await tools(manifest(), show([WORKFLOW_APPROVAL_LABEL])).call("squad_card_status", { cardId: "card-1" });
    expect(held.content[0]!.text).toBe("Card card-1: blocked, held for the operator's approval (leave it: only the operator releases it) (agent member-two) — Publish");
    expect(held.details).toEqual({ card: { cardId: "card-1", status: "blocked", boardId: "squad-alpha", agentId: "member-two", title: "Publish", awaitingApproval: true } });
    const stuck = await tools(manifest(), show([])).call("squad_card_status", { cardId: "card-1" });
    expect(stuck.content[0]!.text).toBe("Card card-1: blocked (agent member-two) — Publish");
    expect(stuck.details).toEqual({ card: { cardId: "card-1", status: "blocked", boardId: "squad-alpha", agentId: "member-two", title: "Publish" } });
  });

  it("refuses a card on another squad's board", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue(
      ok('{"card":{"id":"card-9","status":"running","boardId":"squad-beta","title":"their work"}}'),
    );
    const t = tools(manifest(), run, undefined, [beta()]);
    await expectToolInputError(t.call("squad_card_status", { cardId: "card-9" }, "member-one"), /not on squad squad-alpha's board/);
    const own = await t.call("squad_card_status", { cardId: "card-9" }, "beta-one");
    expect(own.details).toMatchObject({ card: { cardId: "card-9", status: "running" } });
  });

  it("refuses a card on a board no squad owns when the host names no caller", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue(
      ok('{"card":{"id":"card-9","status":"running","boardId":"personal"}}'),
    );
    await expectToolInputError(tools(manifest(), run).call("squad_card_status", { cardId: "card-9" }), /not on a squad board/);
  });

  it("refuses a caller outside the squads before reading Workboard", async () => {
    const t = tools(manifest());
    await expectToolInputError(t.call("squad_card_status", { cardId: "card-1" }, "outsider"), /not a member/);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("verifies a card belongs to a squad when Workboard gives no board and the host names no caller", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok('{"card":{"id":"card-1","status":"blocked"}}'))
      .mockResolvedValueOnce(ok('{"cards":[{"id":"card-1"}]}'))
      .mockResolvedValueOnce(ok('{"card":{"id":"card-2","status":"blocked"}}'))
      .mockResolvedValueOnce(ok('{"cards":[{"id":"card-1"}]}'));
    const t = tools(manifest(), run);
    await expect(t.call("squad_card_status", { cardId: "card-1" })).resolves.toMatchObject({ details: { card: { cardId: "card-1" } } });
    await expectToolInputError(t.call("squad_card_status", { cardId: "card-2" }), /not on a squad board/);
  });

  it("looks the card up on the caller's board when Workboard reports no board for it", async () => {
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok('{"card":{"id":"card-9","status":"running"}}'))
      .mockResolvedValueOnce(ok('{"cards":[{"id":"card-1"}]}'));
    const t = tools(manifest(), run);
    await expectToolInputError(t.call("squad_card_status", { cardId: "card-9" }, "member-one"), /not on squad squad-alpha's board/);
    expect(run.mock.calls[1]![0]).toEqual(["workboard", "list", "--board", "squad-alpha", "--json"]);
  });

  it("reports a card Workboard cannot find", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(fail('{"message":"card not found"}'));
    const t = tools(manifest(), run);
    await expectToolInputError(t.call("squad_card_status", { cardId: "nope" }), /card not found/);
  });

  it("fails when Workboard shows a card with no status", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(ok('{"card":{"id":"card-1"}}'));
    const t = tools(manifest(), run);
    await expectToolInputError(t.call("squad_card_status", { cardId: "card-1" }), /no status for card card-1/);
  });

  it("fails when no squad exists on the host", async () => {
    const t = tools(null);
    await expectToolInputError(t.call("squad_card_status", { cardId: "card-1" }), /no squad exists/i);
    expect(t.run).not.toHaveBeenCalled();
  });
});

describe("squad_board", () => {
  const cards = JSON.stringify({
    cards: [
      { id: "c-1", status: "done", agentId: "member-one", title: "Plan", updatedAt: 10 },
      { id: "c-2", status: "running", agentId: "member-two", title: "Build it", updatedAt: 30 },
      { id: "c-3", status: "review", agentId: "member-two", title: "Write notes", updatedAt: 20 },
      { id: "c-0", status: "done", agentId: "member-two", title: "Old", updatedAt: 40, metadata: { archivedAt: 5 } },
    ],
  });

  it("lists the caller's squad cards in one Workboard call, newest first, without archived ones", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue(ok(cards));
    const result = await tools(manifest(), run).call("squad_board", {}, "member-one");
    expect(run.mock.calls.map((call) => call[0])).toEqual([["workboard", "list", "--board", "squad-alpha", "--json"]]);
    expect(result.details).toEqual({
      squad: "squad-alpha",
      counts: { running: 1, review: 1, done: 1 },
      cards: [
        { cardId: "c-2", status: "running", agentId: "member-two", title: "Build it" },
        { cardId: "c-3", status: "review", agentId: "member-two", title: "Write notes" },
        { cardId: "c-1", status: "done", agentId: "member-one", title: "Plan" },
      ],
    });
    expect(result.content[0]!.text).toContain("c-2 [running] member-two: Build it");
  });

  it("marks a card held for approval apart from a blocked one, and says how to reach cards past the ones it lists", async () => {
    const many = Array.from({ length: 43 }, (_, i) => ({ id: `c-${i}`, status: "todo", agentId: "member-two", title: `Task ${i}`, updatedAt: 100 - i }));
    const board = JSON.stringify({ cards: [
      { id: "held", status: "blocked", agentId: "member-two", title: "Publish", updatedAt: 900, labels: [WORKFLOW_APPROVAL_LABEL] },
      { id: "stuck", status: "blocked", agentId: "member-two", title: "Build", updatedAt: 800, labels: [] },
      ...many,
    ] });
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue(ok(board));
    const result = await tools(manifest(), run).call("squad_board", {}, "member-one");
    const text = result.content[0]!.text;
    expect(text).toContain("Squad squad-alpha board: 45 cards (2 blocked, 43 todo; 1 awaiting the operator's approval).");
    expect(text).toContain("- held [blocked, awaiting approval] member-two: Publish");
    expect(text).toContain("- stuck [blocked] member-two: Build");
    expect(text.trimEnd().split("\n").at(-1)).toBe("- and 5 more not shown: call squad_board again with offset 40 to list them.");
    const rest = (await tools(manifest(), run).call("squad_board", { offset: 40 }, "member-one")).content[0]!.text;
    expect(rest.trimEnd().split("\n").slice(1)).toEqual([38, 39, 40, 41, 42].map((n) => `- c-${n} [todo] member-two: Task ${n}`));
    expect(text).not.toContain("details");
    const listed = (result.details as { cards: Array<{ cardId: string; awaitingApproval?: boolean }> }).cards;
    expect(listed.filter((card) => card.awaitingApproval).map((card) => card.cardId)).toEqual(["held"]);
  });

  it("filters by status and by member", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue(ok(cards));
    const t = tools(manifest(), run);
    const review = await t.call("squad_board", { status: "review" }, "member-one");
    expect((review.details as { cards: Array<{ cardId: string }> }).cards.map((card) => card.cardId)).toEqual(["c-3"]);
    const mine = await t.call("squad_board", { member: "member-one" }, "member-one");
    expect((mine.details as { cards: Array<{ cardId: string }> }).cards.map((card) => card.cardId)).toEqual(["c-1"]);
  });

  it("refuses a caller the host does not name, whatever id the parameter claims, without reading any board", async () => {
    const t = tools(manifest());
    await expectToolInputError(t.call("squad_board", { agentId: "member-one" }), /the host did not identify you/);
    await expectToolInputError(t.call("squad_board", {}), /the host did not identify you/);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("answers a caller that belongs to no squad without reading any board", async () => {
    const t = tools(manifest());
    await expectToolInputError(t.call("squad_board", {}, "stranger"), /not a member of any squad/);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("surfaces a Workboard failure", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue(fail("", "gateway closed"));
    await expectToolInputError(tools(manifest(), run).call("squad_board", {}, "member-one"), /gateway closed/);
  });
});
