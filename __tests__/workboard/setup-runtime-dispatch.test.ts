import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callGatewayFromCli } from "openclaw/plugin-sdk/gateway-runtime";
import { cliHarness } from "../helpers/cli-harness.js";
import { runPanelAction } from "../../src/control-ui/panel/panel-actions.js";
import { workflowCardKey, workflowCardLabels } from "../../src/workflow/workflow-run.js";
import { boardList, fail, harness, manifest, ok } from "../helpers/panel-actions-harness.js";

vi.mock("openclaw/plugin-sdk/gateway-runtime", async (importOriginal) => ({
  ...await importOriginal<typeof import("openclaw/plugin-sdk/gateway-runtime")>(),
  callGatewayFromCli: vi.fn(),
}));

const refusal = "target sandbox backend does not provide local workspace confinement.";
const guidance = /restricted Workboard card.*local workspace confinement.*OpenShell.*Docker.*Podman.*openclaw sandbox explain --agent/i;
let root: string;

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "dispatch-")); });
afterEach(async () => {
  process.exitCode = undefined;
  vi.mocked(callGatewayFromCli).mockClear();
  await rm(root, { recursive: true, force: true });
});

function fixture(backend = "openshell") {
  const squad = manifest();
  squad.sharedDir = join(root, "shared");
  squad.privateRoot = join(root, "private");
  squad.board = { adapter: "openclaw" };
  const sandbox = { mode: "all", backend: "openshell" };
  const config = { agents: { defaults: { sandbox }, entries: { scout: {}, "member-one": {}, "member-two": { sandbox: { backend } } } } };
  return harness({ readHostConfig: () => config, manifestPath: join(root, "squad.json") }, squad);
}

function card(unrestricted?: boolean, stepId = "plan") {
  const squad = manifest();
  const workflow = squad.workflows![0]!;
  const step = workflow.steps.find(entry => entry.id === stepId)!;
  return {
    id: `${step.id}-card`, agentId: step.runner, status: "ready",
    labels: workflowCardLabels(workflow, step.id, false),
    metadata: { automation: {
      idempotencyKey: workflowCardKey(squad.id, workflow.id, 1, step.id),
      ...(unrestricted === undefined ? {} : { workspaceAccess: { unrestricted } }),
    } },
  };
}

describe("restricted Workboard dispatch", () => {
  it("refuses a known incompatible start before asking the host to launch", async () => {
    const { deps, run } = fixture();
    run.mockResolvedValueOnce(boardList(card(false)));
    const result = await runPanelAction(deps, "card-start", { cardId: "plan-card" });
    expect(result).toMatchObject({ ok: false, errors: [expect.stringMatching(guidance)] });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([["openshell", true], ["openshell", undefined], ["docker", false], ["podman", false]] as const)(
    "leaves %s with unrestricted=%s to Workboard", async (backend, unrestricted) => {
      const { deps, run } = fixture(backend);
      run.mockResolvedValueOnce(boardList(card(unrestricted)));
      expect(await runPanelAction(deps, "card-start", { cardId: "plan-card" })).toEqual({ ok: true, cardId: "plan-card" });
      expect(run).toHaveBeenCalledTimes(2);
    },
  );

  it("explains a core refusal after assignment without retrying or exposing command output", async () => {
    const { deps, run } = fixture();
    run.mockResolvedValue(fail("", "Gateway: " + refusal + " " + root));
    const result = await runPanelAction(deps, "assign", { member: "member-two", task: "Plan" });
    expect(result).toMatchObject({ ok: true, started: false, startError: expect.stringMatching(guidance) });
    expect(JSON.stringify(result)).not.toContain(root);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("retains partial dispatch counts and explains the failed starts", async () => {
    const { deps, run } = fixture();
    run.mockImplementation(async (args) => (args[1] === "list"
      ? ok(JSON.stringify({ cards: [] }))
      : ok(JSON.stringify({ started: ["other"], startFailures: [{ cardId: "plan-card", error: refusal }] }))));
    expect(await runPanelAction(deps, "dispatch", { confirm: true })).toMatchObject({
      ok: true, started: 1, failures: 1, diagnostic: expect.stringMatching(guidance),
    });
  });

  it("refuses an incompatible retry before moving a blocked card", async () => {
    const { deps, run } = fixture();
    run.mockResolvedValueOnce(boardList({ ...card(false), status: "blocked", updatedAt: 1 }));
    expect(await runPanelAction(deps, "card-retry", { cardId: "plan-card" })).toMatchObject({
      ok: false, errors: [expect.stringMatching(guidance)],
    });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does not report a failed start for a workflow step still waiting for a parent", async () => {
    const { deps, run } = fixture();
    const child = card(false, "build");
    run.mockResolvedValueOnce(boardList({ ...card(true), status: "running" }, child));
    expect(await runPanelAction(deps, "workflow-start", { workflowId: "wf1", engine: "workboard" })).toMatchObject({ started: [], startFailures: [] });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("shows a reported confinement failure in human CLI output without retrying", async () => {
    const cli = cliHarness({}, { squadsDir: root });
    vi.mocked(callGatewayFromCli).mockResolvedValueOnce({ ok: true, startFailures: [{ stepId: "plan", error: refusal }] });
    await cli.run("clawsquads workflow run", { squad: "squad-alpha", workflow: "wf1", engine: "workboard" });
    expect(cli.logs.join(" ")).toMatch(guidance);
    expect(callGatewayFromCli).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("fails the Workboard CLI command when a card fails to start (json=%s)", async (json) => {
    const output: unknown[] = [];
    const cli = cliHarness({ writeJson: (value) => output.push(value) }, { squadsDir: root });
    const startFailures = [{ stepId: "plan", error: "Agent is unavailable." }];
    vi.mocked(callGatewayFromCli).mockResolvedValueOnce({ ok: true, started: [], startFailures });
    await cli.run("clawsquads workflow run", { squad: "squad-alpha", workflow: "wf1", engine: "workboard", json });
    expect(process.exitCode).toBe(1);
    if (json) expect(output).toEqual([{ ok: false, started: [], startFailures, errors: ["plan: Agent is unavailable."] }]);
    else {
      expect(cli.logs).toContain("plan: Agent is unavailable.");
      expect(cli.logs).not.toContain("started workflow wf1 via workboard");
    }
    expect(callGatewayFromCli).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("reports workflow start failures with restriction known=%s", async (known) => {
    const { deps, run } = fixture();
    run.mockResolvedValueOnce(known ? boardList(card(false)) : boardList()).mockResolvedValue(fail("", refusal));
    expect(await runPanelAction(deps, "workflow-start", { workflowId: "wf1", engine: "workboard" })).toMatchObject({
      ok: true, started: [], startFailures: [{ stepId: "plan", error: expect.stringMatching(guidance) }],
    });
    expect(run).toHaveBeenCalledTimes(known ? 1 : 2);
  });
});
