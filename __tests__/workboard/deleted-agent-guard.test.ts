import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { runWorkflowStartAction } from "../../src/actions/workflow-actions.js";
import { registerOpsCommands } from "../../src/cli/commands/cmd-ops.js";
import type { CliCommand, CliContext } from "../../src/cli/helpers.js";
import type { WorkboardPort } from "../../src/host/host-port.js";
import { pingMembers } from "../../src/library/library-run.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { deletedHostAgentReason } from "../../src/host/host-sandbox.js";
import { runAssign, runCardRetry } from "../../src/control-ui/panel/panel-actions/board-actions.js";
import type { PanelActionDeps } from "../../src/control-ui/panel/panel-actions/types.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { registerSquadWorkboardTools } from "../../src/workboard/tools.js";
import { runWorkflowStart } from "../../src/workflow/workboard-workflow.js";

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

describe("deleted host agent dispatch guard", () => {
  it("flags agents absent from a declared host registry and allows undeclared registries", () => {
    expect(deletedHostAgentReason({}, "rev-deleted")).toBeUndefined();
    expect(deletedHostAgentReason(configWithoutRev, "margaret")).toBeUndefined();
    expect(deletedHostAgentReason(configWithoutRev, "rev-deleted")).toContain('"rev-deleted"');
    expect(deletedHostAgentReason({ agents: { entries: { margaret: {} } } }, "rev-deleted")).toContain("no longer configured in OpenClaw");
  });

  it("refuses squad_assign when target agent was deleted from OpenClaw config", async () => {
    const squad = manifest();
    const run = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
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
    });
    await expect(
      registered.get("squad_assign")!({ agentId: "margaret" }).execute("t1", { member: "rev-deleted", task: "Recover LinkedIn" }),
    ).rejects.toThrow(/no longer configured in OpenClaw/);
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses runAssign and runCardRetry when the assignee was deleted from OpenClaw config", async () => {
    const squad = manifest();
    const createCard = vi.fn(async () => ({ ok: true as const, cardId: "c1" }));
    const startCard = vi.fn(async () => ({ ok: true as const }));
    const callGateway = vi.fn(async (method: string) => {
      if (method === "workboard.cards.list") return { cards: [{ id: "c1", boardId: "career", status: "blocked", agentId: "rev-deleted", updatedAt: 10 }] };
      if (method === "workboard.cards.get") return { card: { id: "c1", boardId: "career", status: "blocked", agentId: "rev-deleted", updatedAt: 10 } };
      throw new Error(`unexpected ${method}`);
    });
    const deps = {
      run: vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" })),
      callGateway,
      readHostConfig: () => configWithoutRev,
      createCard,
      startCard,
      upsertBoard: vi.fn(async () => ({ ok: true as const, board: {} })),
    } as unknown as PanelActionDeps;

    expect(await runAssign(deps, squad, { member: "rev-deleted", task: "Recover" }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/rev-deleted.*no longer configured/)] });
    expect(createCard).not.toHaveBeenCalled();

    expect(await runCardRetry(deps, squad, { cardId: "c1" }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/rev-deleted.*no longer configured/)] });
    expect(startCard).not.toHaveBeenCalled();
  });

  it("refuses runWorkflowStart before creating any card when a step runner was deleted", async () => {
    const squad = manifest();
    const createLinkedCard = vi.fn(async () => ({ ok: true as const, cardId: "c1" }));
    const deps = {
      run: vi.fn(async () => ({ code: 0, stdout: "[]", stderr: "" })),
      readHostConfig: () => configWithoutRev,
      createLinkedCard,
      startCard: vi.fn(async () => ({ ok: true as const })),
    } as unknown as PanelActionDeps;

    expect(await runWorkflowStart(deps, squad, { workflowId: "shift" }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/step recover:.*"rev-deleted".*no longer configured/)] });
    expect(createLinkedCard).not.toHaveBeenCalled();
  });

  it("refuses CLI assign when the target agent was deleted from OpenClaw config", async () => {
    await using tmp = await fs.mkdtempDisposable(path.join(os.tmpdir(), "deleted-agent-cli-"));
    const squad = manifest();
    const manifestPath = path.join(tmp.path, "squad.json");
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
      registry: createSquadRegistry({ squadsDir: tmp.path }),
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
    const squad = manifest();
    const created: string[] = [];
    const workboard = {
      listCards: vi.fn(async () => ({ ok: true as const, value: [] })),
      createCard: vi.fn(async (spec: { agentId: string }) => {
        created.push(spec.agentId);
        return { ok: true as const, value: { cardId: `card-${spec.agentId}` } };
      }),
    } as unknown as WorkboardPort;

    const result = await pingMembers(squad, vi.fn(async () => ({ code: 0, stdout: "[]", stderr: "" })), configWithoutRev, { workboard });
    expect(result.created).toEqual([{ member: "margaret", cardId: "card-margaret" }]);
    expect(result.failed).toEqual([
      { member: "rev-deleted", error: expect.stringMatching(/rev-deleted.*no longer configured in OpenClaw/) },
    ]);
    expect(created).toEqual(["margaret"]);
  });

  it("refuses runWorkflowStartAction with direct engine before invoking the adapter when a step runner was deleted", async () => {
    const squad = manifest();
    const engineRun = vi.fn(async () => ({ ok: true as const }));
    const workflowEngines = {
      get: (id: string) => id === "direct" ? { id: "direct", run: engineRun } : undefined,
      list: () => [{ id: "direct", run: engineRun }],
      has: (id: string) => id === "direct",
    } as unknown as NonNullable<PanelActionDeps["workflowEngines"]>;
    const deps = {
      run: vi.fn(async () => ({ code: 0, stdout: "[]", stderr: "" })),
      readHostConfig: () => configWithoutRev,
      workflowEngines,
    } as unknown as PanelActionDeps;

    expect(await runWorkflowStartAction(deps, squad, { workflowId: "shift", engine: "direct" }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/step recover:.*"rev-deleted".*no longer configured/)] });
    expect(engineRun).not.toHaveBeenCalled();
  });
});
