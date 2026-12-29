import { expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { buildLiveData } from "../../src/control-ui/data/live-data.js";
import { registerSquadGatewayMethods, type SquadGatewayMethodDeps } from "../../src/control-ui/gateway-methods.js";
import { bindingFor } from "../../src/notifications.js";
import { manifest, ok, runner, testLedger } from "../helpers/live-data-fixtures.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

it("keeps every current task decision in the session preview on a busy board without rereading cards", async () => {
  const squad = manifest();
  const ledger = testLedger();
  const db = ledger.notificationState()!;
  const reviews = Array.from({ length: 11 }, (_, n) => ({
    id: `task-${n}`, title: `Draft ${n}`, updatedAt: n + 1, agentId: "vale", status: n === 0 ? "blocked" : "review",
    notes: "Private brief", metadata: { comments: [{ createdAt: 1, body: "Latest draft" }] },
  }));
  const now = Date.now();
  const keys = reviews.map((card, n) => {
    const key = bindingFor(n === 7 ? "another" : squad.id, {
      cardId: card.id, updatedAt: n === 8 ? 1 : card.updatedAt, action: n === 0 ? "card-retry" : "card-approve",
    });
    db.reserve(key, n === 9 ? now - 1 : now + 60_000, now);
    db.accepted(key, `plugin:${n}`, now);
    if (n === 10) db.settled(key);
    return key;
  });
  const cards = [...reviews, ...Array.from({ length: 201 }, (_, n) => ({
    id: `running-${n}`, title: "Export", updatedAt: 100 + n, status: "running",
  }))];
  const { run, calls } = runner({ "workboard list": ok({ cards }) });
  const live = await buildLiveData(squad, {}, { run });
  expect(live.cards.ok && live.cards.data.list).toHaveLength(200);
  const reads = calls.length;
  const registry = createStaticRegistry([{ id: squad.id, path: "/s/squad.json", manifest: squad }]);
  let handler!: Parameters<OpenClawPluginApi["registerGatewayMethod"]>[1];
  const api = { registerGatewayMethod(name: string, method: typeof handler) {
    if (name === "clawsquads.squad.status") handler = method;
  } } as unknown as OpenClawPluginApi;
  registerSquadGatewayMethods(api, { registry, run, ledger, getLive: async () => live } as SquadGatewayMethodDeps);
  async function preview() {
    const respond = vi.fn();
    await handler({ params: { squadId: squad.id }, respond } as unknown as Parameters<typeof handler>[0]);
    const [success, response] = respond.mock.calls[0]!;
    expect(success).toBe(true);
    return response.squad.live.activeCards as { id: string; approvalId?: string }[];
  }
  const first = await preview();
  expect(first.map((card) => card.approvalId).sort()).toEqual(reviews.slice(0, 7).map((_, n) => `plugin:${n}`));
  expect(first).toContainEqual(expect.objectContaining({
    id: "task-0", approvalId: "plugin:0", requestedAt: now, status: "blocked", update: "Latest draft",
  }));
  expect(JSON.stringify(first)).not.toContain("Private brief");
  for (const key of keys.slice(1)) db.settled(key);
  const next = await preview();
  expect(next).toHaveLength(6);
  expect(next[0]?.approvalId).toBe("plugin:0");
  expect(next.slice(1).every((card) => card.id.startsWith("running-"))).toBe(true);
  expect(calls).toHaveLength(reads);
});
