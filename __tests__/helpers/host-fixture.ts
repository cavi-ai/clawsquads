// A host held in memory: its config, its board cards and every command it was sent.
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";

export type Card = { id: string; title: string; agentId: string; status: string; metadata?: { automation: { idempotencyKey: string } } };

export function hostFixture(initialConfig: Record<string, unknown> = {}, activeWork: Record<string, number> = { rootRequests: 0 }) {
  const config: Record<string, unknown> = structuredClone(initialConfig);
  const cards: Card[] = [];
  const calls: string[][] = [];
  const reply = (code: number, stdout: string): ClawCommandResult => ({ code, stdout, stderr: "" });
  const run = async (args: string[]): Promise<ClawCommandResult> => {
    calls.push(args);
    if (args[0] === "config" && args[1] === "get") {
      let cursor: unknown = config;
      for (const segment of args[2]!.split(".")) cursor = (cursor as Record<string, unknown> | undefined)?.[segment];
      return cursor === undefined
        ? reply(1, JSON.stringify({ ok: false, error: { message: "Config path is valid but unset" } }))
        : reply(0, JSON.stringify(cursor));
    }
    if (args[0] === "gateway" && args[2] === "workboard.cards.create") {
      const params = JSON.parse(args[4]!) as { title: string; agentId: string; idempotencyKey?: string };
      const key = params.idempotencyKey;
      const existing = key && cards.find(card => card.metadata?.automation?.idempotencyKey === key);
      if (existing) return reply(0, JSON.stringify({ card: { id: existing.id } }));
      const card = { id: `card-${cards.length + 1}`, title: params.title, agentId: params.agentId, status: "todo",
        ...(key ? { metadata: { automation: { idempotencyKey: key } } } : {}) };
      cards.push(card);
      return reply(0, JSON.stringify({ card: { id: card.id } }));
    }
    if (args[0] === "gateway") return reply(0, JSON.stringify({ shutdownBudget: { activeWork } }));
    if (args[0] === "workboard" && args[1] === "list") return reply(0, JSON.stringify(cards));
    return reply(1, "unexpected");
  };
  const mutateConfig = async (params: { mutate: (draft: Record<string, unknown>) => void }) => params.mutate(config);
  return { config, cards, calls, run, mutateConfig };
}
