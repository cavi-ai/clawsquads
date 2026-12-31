import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { registerWorkflowAssignGate } from "../../src/workflow/assign-gate.js";
import { workflowCardKey, workflowCardLabels } from "../../src/workflow/workflow-run.js";

const parsed = parseSquadManifest({
  schemaVersion: 1,
  id: "crew",
  sharedDir: "/srv/crew/shared",
  privateRoot: "/srv/crew/private",
  coordinator: { id: "lead" },
  workflows: [
    {
      id: "ship",
      steps: [
        { id: "plan", title: "Plan", runner: "lead" },
        { id: "release", title: "Release", runner: "lead", needs: ["plan"], approval: { prompt: "Release it?" } },
      ],
    },
  ],
});
if (!parsed.ok) throw new Error(parsed.errors.join("; "));
const manifest = parsed.manifest;

type Result = {
  block?: boolean;
  blockReason?: string;
  requireApproval?: { title: string; description: string; allowedDecisions: string[]; onResolution: (decision: string) => Promise<void> };
};
type Handler = (event: { toolName: string; params: Record<string, unknown> }, ctx: { agentId?: string }) => Promise<Result | undefined>;

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function gate(planStatus = "done", listing?: ClawCommandResult, squad: SquadManifest = manifest) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-gate-"));
  roots.push(root);
  const ledger = openLedger(path.join(root, "ledger.sqlite"));
  const cards = [{ id: "c1", status: planStatus, labels: workflowCardLabels(squad.workflows![0]!, "plan", false), metadata: { automation: { idempotencyKey: workflowCardKey("crew", "ship", 1, "plan") } } }];
  const run = vi.fn(async (_args: string[]) => listing ?? { code: 0, stdout: JSON.stringify({ cards }), stderr: "" });
  let handler: Handler | undefined;
  const api = { on: (name: string, registered: Handler) => { if (name === "before_tool_call") handler = registered; } };
  registerWorkflowAssignGate(api as unknown as OpenClawPluginApi, {
    squadForMember: (member) => (member === "lead" ? squad : undefined),
    run,
    ledger,
    now: () => 7,
  });
  const call = (params: Record<string, unknown>) => handler!({ toolName: "squad_assign", params }, { agentId: "lead" });
  return { run, ledger, call };
}

const release = { member: "lead", task: "Release", workflow: "ship", step: "release" };
const rows = (ledger: ReturnType<typeof openLedger>) => ledger.listWorkflowApprovals({ squad: "crew" });

describe("workflow assign gate", () => {
  it("leaves a plain task and an ungated step alone without reading the board", async () => {
    const { run, call } = await gate();
    expect(await call({ member: "lead", task: "triage" })).toBeUndefined();
    expect(await call({ ...release, step: "plan" })).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
  });

  it("blocks a step whose needs are not done", async () => {
    const { call } = await gate("running");
    expect(await call(release)).toEqual({ block: true, blockReason: "Release waits on: plan. It can be approved when they are done." });
  });

  it.each(["lead", " lead "])("asks for approval for %j, records allow-once, then lets the same call through", async (member) => {
    const { call, ledger } = await gate();
    const assignment = { ...release, member };
    const asked = await call(assignment);
    expect(asked!.requireApproval).toMatchObject({
      title: "Approve: release",
      description: "crew · ship · Run 1. Approve once to release this step.",
      detail: "Release it?",
      allowedDecisions: ["allow-once", "deny"],
    });
    await asked!.requireApproval!.onResolution("timeout");
    expect(rows(ledger)).toEqual([]);
    await asked!.requireApproval!.onResolution("allow-once");
    await asked!.requireApproval!.onResolution("deny");
    expect(rows(ledger)).toEqual([expect.objectContaining({ run: 1, step: "release", decision: "approved", via: "prompt", requested_by: "lead", at: 7 })]);
    expect(await call(assignment)).toBeUndefined();
  });

  it("records a denial and asks again", async () => {
    const { call, ledger } = await gate();
    await (await call(release))!.requireApproval!.onResolution("deny");
    expect(rows(ledger)).toEqual([expect.objectContaining({ decision: "denied", via: "prompt" })]);
    expect((await call(release))!.requireApproval).toBeDefined();
  });

  it("drops a fresh-run decision after its coordinator loses starter authority", async () => {
    const squad = { ...manifest, workflows: [{ id: "ship", steps: [{ ...manifest.workflows![0]!.steps[1]!, needs: [] }] }] };
    const { call, ledger } = await gate("done", { code: 0, stdout: '{"cards":[]}', stderr: "" }, squad);
    const asked = (await call(release))!.requireApproval!;
    expect(asked).toBeDefined();
    squad.specialists = [{ ...squad.coordinator, domain: "delivery" }];
    squad.coordinator = { id: "new-lead" };
    await asked.onResolution("allow-once");
    expect(rows(ledger)).toEqual([]);
  });

  it("lets a local-only assignment create a held card without requesting chat approval", async () => {
    const { call, ledger } = await gate("done", undefined, { ...manifest, modelRouting: "local-only" });
    expect(await call(release)).toBeUndefined();
    expect(rows(ledger)).toEqual([]);
  });

  it("lets the call through when the board cannot be read, since squad_assign creates the card blocked", async () => {
    const { call } = await gate("done", { code: 1, stdout: "", stderr: "down" });
    expect(await call(release)).toBeUndefined();
  });

  it("does not return requireApproval when member does not match step.runner", async () => {
    const { run, call } = await gate();
    expect(await call({ ...release, member: "wrong-member" })).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
  });
});

describe("member token budget", () => {
  const NOW = 10 * 86_400_000;
  const budgeted = parseSquadManifest({
    schemaVersion: 1,
    id: "crew",
    sharedDir: "/srv/crew/shared",
    privateRoot: "/srv/crew/private",
    coordinator: { id: "lead" },
    specialists: [{ id: "dev", domain: "delivery", budget: { tokens: 1000, period: "day" } }],
  });
  if (!budgeted.ok) throw new Error(budgeted.errors.join("; "));

  async function budgetGate(runs: Array<{ tokens: number; endedAt: number }>) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-budget-"));
    roots.push(root);
    const ledger = openLedger(path.join(root, "ledger.sqlite"));
    runs.forEach((entry, index) =>
      ledger.recordAgentRun({ runId: `r${index}`, member: "dev", squadId: budgeted.manifest.id, startedAt: entry.endedAt - 1000, endedAt: entry.endedAt, success: true, inputTokens: entry.tokens, outputTokens: 0, tokens: entry.tokens, calls: 1 }),
    );
    const run = vi.fn(async (_args: string[]) => ({ code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" }));
    let handler: Handler | undefined;
    const api = { on: (name: string, registered: Handler) => { if (name === "before_tool_call") handler = registered; } };
    registerWorkflowAssignGate(api as unknown as OpenClawPluginApi, { squadForMember: () => budgeted.manifest, run, ledger, now: () => NOW });
    return (member: string) => handler!({ toolName: "squad_assign", params: { member, task: "Build it" } }, { agentId: "lead" });
  }

  it("blocks a new card for a member whose use in the period has reached its budget, and names the budget", async () => {
    const assign = await budgetGate([{ tokens: 700, endedAt: NOW - 60_000 }, { tokens: 500, endedAt: NOW - 3_600_000 }]);
    const result = await assign("dev");
    expect(result?.block).toBe(true);
    expect(result?.blockReason).toContain("over budget");
    expect(result?.blockReason).toContain("1200 of 1000 tokens");
    expect(result?.blockReason).toContain("24 hours");
    expect(await assign("lead")).toBeUndefined();
  });

  it("lets the card through under the budget and once the use is older than the period", async () => {
    expect(await (await budgetGate([{ tokens: 999, endedAt: NOW - 60_000 }]))("dev")).toBeUndefined();
    expect(await (await budgetGate([{ tokens: 5000, endedAt: NOW - 2 * 86_400_000 }]))("dev")).toBeUndefined();
  });
});

describe("squad token budget", () => {
  const NOW = 40 * 86_400_000;
  const DAY = 86_400_000;
  const squad = (budget: unknown) =>
    parseSquadManifest({
      schemaVersion: 1,
      id: "crew",
      sharedDir: "/srv/crew/shared",
      privateRoot: "/srv/crew/private",
      coordinator: { id: "lead" },
      specialists: [{ id: "dev", domain: "delivery" }, { id: "qa", domain: "quality" }],
      budget,
    });

  async function squadGate(budget: unknown, runs: Array<{ member: string; tokens: number; endedAt: number }>) {
    const parsedSquad = squad(budget);
    if (!parsedSquad.ok) throw new Error(parsedSquad.errors.join("; "));
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-squad-budget-"));
    roots.push(root);
    const ledger = openLedger(path.join(root, "ledger.sqlite"));
    runs.forEach((entry, index) =>
      ledger.recordAgentRun({ runId: `r${index}`, member: entry.member, squadId: parsedSquad.manifest.id, startedAt: entry.endedAt - 1000, endedAt: entry.endedAt, success: true, inputTokens: entry.tokens, outputTokens: 0, tokens: entry.tokens, calls: 1 }),
    );
    const run = vi.fn(async (_args: string[]) => ({ code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" }));
    let handler: Handler | undefined;
    const api = { on: (name: string, registered: Handler) => { if (name === "before_tool_call") handler = registered; } };
    registerWorkflowAssignGate(api as unknown as OpenClawPluginApi, { squadForMember: () => parsedSquad.manifest, run, ledger, now: () => NOW });
    return (member: string) => handler!({ toolName: "squad_assign", params: { member, task: "Build it" } }, { agentId: "lead" });
  }

  it("refuses a new card for a member with no budget of its own once the members together used the squad budget", async () => {
    const assign = await squadGate({ tokens: 1000, period: "day" }, [{ member: "lead", tokens: 600, endedAt: NOW - 60_000 }, { member: "dev", tokens: 400, endedAt: NOW - 3_600_000 }]);
    const result = await assign("qa");
    expect(result?.block).toBe(true);
    expect(result?.blockReason).toContain("Squad crew is over its budget");
    expect(result?.blockReason).toContain("1000 of 1000 tokens");
    expect(result?.blockReason).toContain("24 hours");
  });

  it("counts a month as the last 30 days, and leaves out older use and the use of an agent outside the squad", async () => {
    const month = { tokens: 1000, period: "month" };
    const inside = await (await squadGate(month, [{ member: "dev", tokens: 1000, endedAt: NOW - 29 * DAY }]))("qa");
    expect(inside?.blockReason).toContain("30 days");
    expect(await (await squadGate(month, [{ member: "dev", tokens: 5000, endedAt: NOW - 31 * DAY }]))("qa")).toBeUndefined();
    expect(await (await squadGate(month, [{ member: "stranger", tokens: 5000, endedAt: NOW - 60_000 }]))("qa")).toBeUndefined();
    expect(await (await squadGate(month, [{ member: "dev", tokens: 999, endedAt: NOW - 60_000 }]))("qa")).toBeUndefined();
  });

  it("takes a warning mark as a percent under 100, and refuses a period it does not count", () => {
    expect(squad({ tokens: 1000, period: "week", warnAt: 80 })).toMatchObject({ ok: true, manifest: { budget: { tokens: 1000, period: "week", warnAt: 80 } } });
    expect(squad({ tokens: 1000, period: "week", warnAt: 100 }).ok).toBe(false);
    expect(squad({ tokens: 1000, period: "year" }).ok).toBe(false);
    expect(squad({ tokens: 0, period: "day" }).ok).toBe(false);
  });
});
