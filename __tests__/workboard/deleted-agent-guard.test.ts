import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { runWorkflowStartAction } from "../../src/actions/workflow-actions.js";
import { registerOpsCommands } from "../../src/cli/commands/cmd-ops.js";
import type { CliCommand, CliContext } from "../../src/cli/helpers.js";
import { pingMembers } from "../../src/library/library-run.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { deletedHostAgentReason } from "../../src/host/host-sandbox.js";
import { runAssign, runCardRetry } from "../../src/control-ui/panel/panel-actions/board-actions.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { createInternalBoardPort } from "../../src/workboard/adapters/index.js";
import { registerSquadWorkboardTools } from "../../src/workboard/tools.js";
import { runWorkflowStart } from "../../src/workflow/workboard-workflow.js";
import { harness } from "../helpers/panel-actions-harness.js";

function manifest(): SquadManifest {
  return {
    schemaVersion: 1,
    id: "career",
    sharedDir: "/srv/squads/career/shared",
    privateRoot: "/srv/squads/career/private",
    coordinator: { id: "margaret" },
    specialists: [{ id: "rev-deleted" }],
    ephemerals: [],
    sandbox: { enabled: false },
    workflows: [
      {
        id: "shift",
        steps: [{ id: "recover", title: "Recover sign-in", runner: "rev-deleted" }],
      },
    ],
  };
}

const configWithoutRev = { agents: { list: [{ id: "margaret" }] } };

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("deleted host agent dispatch guard", () => {
  it("flags agents absent from a declared host registry and allows undeclared registries", () => {
    expect(deletedHostAgentReason({}, "rev-deleted")).toBeUndefined();
    expect(deletedHostAgentReason(configWithoutRev, "margaret")).toBeUndefined();
    expect(deletedHostAgentReason(configWithoutRev, "rev-deleted")).toContain('"rev-deleted"');
    expect(deletedHostAgentReason({ agents: { entries: { margaret: {} } } }, "rev-deleted")).toContain("no longer configured in OpenClaw");
  });

  it("refuses squad_assign when target agent was deleted from OpenClaw config", async () => {
    const dir = await makeTempDir("deleted-agent-tool-");
    const squad = manifest();
    const run = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
    const board = createInternalBoardPort({ manifest: squad, stateDir: dir, run });
    const registered = new Map<string, (ctx: { agentId?: string }) => { execute: (id: string, params: Record<string, unknown>) => Promise<unknown> }>();
    const api = {
      registerTool(entry: unknown, opts?: { name?: string }) {
        const factory = entry as (ctx: { agentId?: string }) => { name: string; execute: (id: string, params: Record<string, unknown>) => Promise<unknown> };
        registered.set(opts?.name ?? factory({}).name, factory);
      },
    } as unknown as OpenClawPluginApi;
    registerSquadWorkboardTools(api, {
      readHostConfig: () => configWithoutRev,
      squadForMember: (m) => (m === "margaret" || m === "rev-deleted" ? squad : null),
      squadIds: () => [squad.id],
      run,
      workboard: board,
    });
    await expect(
      registered.get("squad_assign")!({ agentId: "margaret" }).execute("t1", { member: "rev-deleted", task: "Recover LinkedIn" }),
    ).rejects.toThrow(/no longer configured in OpenClaw/);
    expect(run).not.toHaveBeenCalled();
    expect(await board.listCards(squad.id)).toEqual({ ok: true, value: [] });
  });

  it("refuses runAssign and runCardRetry when the assignee was deleted from OpenClaw config", async () => {
    const dir = await makeTempDir("deleted-agent-board-");
    const squad = manifest();
    const run = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
    const board = createInternalBoardPort({ manifest: squad, stateDir: dir, run });
    const created = await board.createCard({ boardId: squad.id, agentId: "rev-deleted", title: "Recover", priority: "normal" });
    if (!created.ok) throw new Error(created.errors.join("; "));
    await board.moveCard({ id: created.value.cardId, status: "blocked" });

    const { deps } = harness({
      run,
      workboard: board,
      boardStateDir: dir,
      readHostConfig: () => configWithoutRev,
    }, squad);

    expect(await runAssign(deps, squad, { member: "rev-deleted", task: "Recover" }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/rev-deleted.*no longer configured/)] });
    expect(await board.listCards(squad.id)).toMatchObject({ ok: true, value: [{ id: created.value.cardId, status: "blocked" }] });

    expect(await runCardRetry(deps, squad, { cardId: created.value.cardId }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/rev-deleted.*no longer configured/)] });
    expect(await board.showCard(created.value.cardId)).toMatchObject({ ok: true, value: { status: "blocked" } });
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses runWorkflowStart before creating any card when a step runner was deleted", async () => {
    const dir = await makeTempDir("deleted-agent-wf-");
    const squad = manifest();
    const run = vi.fn(async () => ({ code: 0, stdout: "[]", stderr: "" }));
    const board = createInternalBoardPort({ manifest: squad, stateDir: dir, run });
    const { deps } = harness({
      run,
      workboard: board,
      boardStateDir: dir,
      readHostConfig: () => configWithoutRev,
    }, squad);

    expect(await runWorkflowStart(deps, squad, { workflowId: "shift" }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/step recover:.*"rev-deleted".*no longer configured/)] });
    expect(await board.listCards(squad.id)).toEqual({ ok: true, value: [] });
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses CLI assign when the target agent was deleted from OpenClaw config", async () => {
    const dir = await makeTempDir("deleted-agent-cli-");
    const squad = manifest();
    const manifestPath = path.join(dir, "squad.json");
    await fs.writeFile(manifestPath, JSON.stringify(squad));
    const registered = new Map<string, (opts: Record<string, unknown>) => Promise<unknown>>();
    const branch = (name: string) => {
      const wrapped = {
        command: branch, description: () => wrapped, option: () => wrapped, requiredOption: () => wrapped,
        action(fn: (opts: Record<string, unknown>) => Promise<unknown>) { registered.set(name, fn); return wrapped; },
      };
      return wrapped;
    };
    const run = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
    const ctx = {
      api: { config: configWithoutRev, logger: { info: vi.fn() } },
      pluginConfig: {},
      registry: createSquadRegistry({ squadsDir: dir }),
      runClawCommand: run,
      mutateConfig: vi.fn(),
      writeJson: vi.fn(),
      canWriteBindAllowlist: vi.fn(async () => false),
    } as unknown as CliContext;
    registerOpsCommands(branch("clawsquads") as unknown as CliCommand, ctx);

    await expect(
      registered.get("assign")!({ manifest: manifestPath, member: "rev-deleted", task: "Recover LinkedIn" }),
    ).rejects.toThrow(/rev-deleted.*no longer configured in OpenClaw/);
    expect(run).not.toHaveBeenCalled();
  });

  it("puts deleted members in failed during pingMembers while creating cards for configured members", async () => {
    const dir = await makeTempDir("deleted-agent-ping-");
    const squad = manifest();
    const run = vi.fn(async () => ({ code: 0, stdout: "[]", stderr: "" }));
    const workboard = createInternalBoardPort({ manifest: squad, stateDir: dir, run });

    const result = await pingMembers(squad, run, configWithoutRev, { workboard });
    expect(result.created).toEqual([{ member: "margaret", cardId: expect.any(String) }]);
    expect(result.failed).toEqual([
      { member: "rev-deleted", error: expect.stringMatching(/rev-deleted.*no longer configured in OpenClaw/) },
    ]);
    const listed = await workboard.listCards(squad.id);
    expect(listed.ok && listed.value.map((card) => card.agentId)).toEqual(["margaret"]);
  });

  it("refuses runWorkflowStartAction with direct engine before invoking the adapter when a step runner was deleted", async () => {
    const dir = await makeTempDir("deleted-agent-direct-");
    const squad = manifest();
    const run = vi.fn(async () => ({ code: 0, stdout: "[]", stderr: "" }));
    const { deps } = harness({
      run,
      boardStateDir: dir,
      readHostConfig: () => configWithoutRev,
    }, squad);

    expect(await runWorkflowStartAction(deps, squad, { workflowId: "shift", engine: "direct" }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/step recover:.*"rev-deleted".*no longer configured/)] });
    expect(run).not.toHaveBeenCalled();
  });
});
