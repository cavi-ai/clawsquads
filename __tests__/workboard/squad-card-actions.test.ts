import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi, OpenClawPluginToolContext } from "../../api.js";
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
  const registered = new Map<string, (ctx: OpenClawPluginToolContext) => {
    execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
  }>();
  const api = {
    registerTool(entry: unknown, opts?: { name?: string }) {
      const factory = entry as (ctx: OpenClawPluginToolContext) => {
        name: string;
        execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
      };
      registered.set(opts?.name ?? factory({}).name, factory);
    },
  } as unknown as OpenClawPluginApi;
  const manifest = squad();
  const sessionKey = "agent:member-one:main";
  const run = vi.fn(async (): Promise<ClawCommandResult> => ({ code: 0, stdout: JSON.stringify({ card }), stderr: "" }));
  registerSquadWorkboardTools(api, {
    readHostConfig: () => ({}),
    squadForMember: (m) => (m === "member-one" ? manifest : null),
    squadIds: () => [manifest.id],
    run,
    canDecideCard: async (ctx) => ctx.sessionKey === sessionKey && ctx.sessionId === "chat",
    decideCard: async (manifest, decision, authorize) => await authorize()
      ? decideCard(manifest, decision)
      : { ok: false, errors: ["This decision requires the original assignment conversation."] },
  });
  return {
    decideCard,
    call: (params: Record<string, unknown>, context: OpenClawPluginToolContext = {}) =>
      registered.get("squad_card_status")!({
        agentId: "member-one", sessionKey, sessionId: "chat", senderIsOwner: true,
        inputProvenance: { kind: "external_user" }, ...context,
      }).execute("c1", params),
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

  it("refuses workers, non-owner turns, and other chats on the same board", async () => {
    const h = setup({ id: "c-rev", status: "review", boardId: "squad-alpha", updatedAt: 200 });
    const input = { cardId: "c-rev", action: "accept" };
    await expect(h.call(input, { senderIsOwner: false })).rejects.toThrow(/operator conversation/);
    await expect(h.call(input, { inputProvenance: { kind: "internal_system" } })).rejects.toThrow(/operator conversation/);
    await expect(h.call(input, { sessionKey: "agent:member-one:clawsquads:squad-alpha:card:worker" })).rejects.toThrow(/operator conversation/);
    await expect(h.call(input, { sessionId: "other-chat" })).rejects.toThrow(/original assignment conversation/);
    expect(h.decideCard).not.toHaveBeenCalled();
  });
});
