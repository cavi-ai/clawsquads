import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { deletedHostAgentReason } from "../../src/host/host-sandbox.js";
import { runAssign, runCardRetry } from "../../src/control-ui/panel/panel-actions/board-actions.js";
import type { PanelActionDeps } from "../../src/control-ui/panel/panel-actions/types.js";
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
});
