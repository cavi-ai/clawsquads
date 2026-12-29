import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { registerSquadWorkboardTools } from "../../src/workboard/tools.js";
import { WORKFLOW_APPROVAL_LABEL } from "../../src/workflow/workflow-run.js";

function squad(): SquadManifest {
  return {
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/squad-alpha/shared",
    privateRoot: "/srv/squads/squad-alpha/private",
    coordinator: { id: "member-one" },
    specialists: [],
    ephemerals: [],
    sandbox: { enabled: false },
  };
}

function setup(
  card: Record<string, unknown>,
  decideCard = vi.fn(async (_m: unknown, d: { action: string }) =>
    d.action === "card-retry" ? { ok: true, started: true } : { ok: true }),
) {
  const registered = new Map<string, (ctx: { agentId?: string }) => {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
  }>();
  const api = {
    registerTool(entry: unknown, opts?: { name?: string }) {
      const factory = entry as (ctx: { agentId?: string }) => {
        name: string;
        execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
      };
      registered.set(opts?.name ?? factory({}).name, factory);
    },
  } as unknown as OpenClawPluginApi;
  const manifest = squad();
  const run = vi.fn(async (): Promise<ClawCommandResult> => ({ code: 0, stdout: JSON.stringify({ card }), stderr: "" }));
  registerSquadWorkboardTools(api, {
    readHostConfig: () => ({}),
    squadForMember: (m) => (m === "member-one" ? manifest : null),
    squadIds: () => [manifest.id],
    run,
    decideCard,
  });
  return {
    decideCard,
    call: (params: Record<string, unknown>) => registered.get("squad_card_status")!({ agentId: "member-one" }).execute("c1", params),
  };
}

describe("squad_card_status direct chat actions", () => {
  it("retries blocked cards and accepts review cards directly without extra approval prompts", async () => {
    const blocked = setup({ id: "c-blk", status: "blocked", boardId: "squad-alpha", updatedAt: 100 });
    const retried = await blocked.call({ cardId: "c-blk", action: "retry" });
    expect(blocked.decideCard).toHaveBeenCalledWith(expect.objectContaining({ id: "squad-alpha" }), { cardId: "c-blk", updatedAt: 100, action: "card-retry" });
    expect(retried.content[0]!.text).toContain("Retried card c-blk.");

    const review = setup({ id: "c-rev", status: "review", boardId: "squad-alpha", updatedAt: 200 });
    const accepted = await review.call({ cardId: "c-rev", action: "accept" });
    expect(review.decideCard).toHaveBeenCalledWith(expect.objectContaining({ id: "squad-alpha" }), { cardId: "c-rev", updatedAt: 200, action: "card-approve" });
    expect(accepted.content[0]!.text).toContain("Accepted card c-rev and marked it done.");
  });

  it("refuses mismatched status and held workflow approval gates", async () => {
    const blocked = setup({ id: "c-blk", status: "blocked", boardId: "squad-alpha", updatedAt: 100 });
    await expect(blocked.call({ cardId: "c-blk", action: "accept" })).rejects.toThrow(/expected review/);
    expect(blocked.decideCard).not.toHaveBeenCalled();

    const held = setup({ id: "c-gate", status: "blocked", boardId: "squad-alpha", updatedAt: 300, labels: [WORKFLOW_APPROVAL_LABEL] });
    await expect(held.call({ cardId: "c-gate", action: "retry" })).rejects.toThrow(/workflow approval gate/);
    expect(held.decideCard).not.toHaveBeenCalled();
  });
});
