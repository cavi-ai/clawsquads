import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { registerSquadGatewayMethods, type SquadGatewayMethodDeps } from "../../src/control-ui/gateway-methods.js";
import { registerSquadNotifications } from "../../src/notifications.js";
import { manifest, testLedger } from "../helpers/live-data-fixtures.js";

const session = { agentId: "atlas", sessionKey: "agent:atlas:main", sessionId: "chat-one", lifecycleRevision: "generation-one" };
const assignment = { squadId: "delivery-team", member: "vale", task: "Review the report" };
const cardId = "report";

function panel(status: "done" | "review" = "done") {
  const squad = manifest();
  const ledger = testLedger();
  const db = ledger.notificationState()!;
  const registry = { get: () => ({ manifest: squad }) } as unknown as SquadGatewayMethodDeps["registry"];
  const run = vi.fn(async () => ({ code: 0, stdout: "[]", stderr: "" }));
  const postSessionNotice = vi.fn(async () => ({ status: "posted", delivered: true }));
  const captureSessionGeneration = vi.fn(async () => ({ ...session, storePath: "/private/store" }));
  let handler!: Parameters<OpenClawPluginApi["registerGatewayMethod"]>[1];
  const api = {
    on: vi.fn(), logger: { warn: vi.fn() },
    runtime: { system: { captureSessionGeneration, postSessionNotice } },
    registerGatewayMethod(name: string, method: typeof handler) {
      if (name === "clawsquads.card.assign") handler = method;
    },
  } as unknown as OpenClawPluginApi;
  const atStart = vi.fn();
  const createCard = vi.fn(async () => ({ ok: true, cardId }));
  const decideCard = vi.fn(async () => ({ ok: true }));
  const callGateway = vi.fn(async (method: string) => {
    if (method === "workboard.cards.start") {
      atStart(db.target(`card:${cardId}`, squad.id));
      const at = Date.now();
      const card = { id: cardId, agentId: assignment.member, title: assignment.task, updatedAt: at, status,
        metadata: { automation: { summary: "Two pages checked" },
          notifications: [{ kind: "completed", createdAt: at, id: "finished" }] } };
      service.onBoardRead(squad, [card], []);
      service.onBoardRead(squad, [card], []);
      return {};
    }
    if (method === "plugin.approval.request") return { status: "accepted", id: "plugin:review" };
    if (method === "plugin.approval.waitDecision") return { id: "plugin:review", decision: "deny" };
    throw new Error(method);
  });
  const deps = {
    ledger, registry, run, createCard, callGateway, decideCard,
    expireLive: vi.fn(), upsertBoard: vi.fn(async () => ({ ok: true, board: {} })),
  };
  const service = registerSquadNotifications(api, deps as unknown as Parameters<typeof registerSquadNotifications>[1]);
  registerSquadGatewayMethods(api, deps as unknown as SquadGatewayMethodDeps);
  const authorize = vi.fn(async (_target: unknown, consume: (entry: typeof session) => unknown) => consume(session));
  async function assign(input: unknown = session, authority: unknown = authorize) {
    const respond = vi.fn();
    await handler({ params: { ...assignment, session: input }, withSessionTurnAuthority: authority, respond } as unknown as Parameters<typeof handler>[0]);
    const [ok, payload, error] = respond.mock.calls[0]!;
    return { ok, payload, error };
  }
  return { assign, db, ledger, authorize, atStart, postSessionNotice, captureSessionGeneration, createCard, callGateway, decideCard };
}

describe("Quick Assign in a conversation", () => {
  it("binds the authorized conversation before dispatch so a fast result reaches it once", async () => {
    const h = panel();
    expect(await h.assign({ ...session, storePath: "/untrusted", localOnly: true })).toMatchObject({ ok: true, payload: { cardId, started: true } });
    expect(h.authorize).toHaveBeenCalledWith({
      sessionKey: session.sessionKey, agentId: session.agentId, sessionId: session.sessionId,
    }, expect.any(Function));
    expect(h.atStart.mock.calls[0]?.[0]?.target).toEqual({ ...session, localOnly: false });
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledTimes(1));
    expect(h.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
      generation: { ...session, storePath: "/private/store" },
      notice: expect.objectContaining({ text: expect.stringContaining("Two pages checked") }),
    }));
  });

  it("posts a Ready for review notice directly to the original session without firing a duplicate approval prompt", async () => {
    const h = panel("review");
    expect((await h.assign()).ok).toBe(true);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
      generation: { ...session, storePath: "/private/store" },
      notice: expect.objectContaining({
        type: "squad-notice",
        data: expect.objectContaining({ status: "Ready for review", tone: "info" }),
      }),
    })));
    expect(h.callGateway.mock.calls.filter(([method]) => method === "plugin.approval.request")).toHaveLength(0);
    expect(h.decideCard).not.toHaveBeenCalled();
  });

  it("never routes an old result into the replacement conversation", async () => {
    const h = panel();
    h.captureSessionGeneration.mockResolvedValue({ ...session, lifecycleRevision: "replacement", storePath: "/private/store" });
    expect((await h.assign()).ok).toBe(true);
    await vi.waitFor(() => expect(h.db.delivery("card:report:finished")).toBe("skipped"));
    expect(h.postSessionNotice).not.toHaveBeenCalled();
  });

  it("rejects missing, denied and stale authority before creating or starting a card", async () => {
    const h = panel();
    const denied = vi.fn(async () => { throw new Error("Access denied"); });
    expect((await h.assign(session, null)).ok).toBe(false);
    expect((await h.assign(session, denied)).ok).toBe(false);
    expect((await h.assign({ ...session, lifecycleRevision: "expired" })).ok).toBe(false);
    expect((await h.assign({ ...session, sessionId: "old" })).ok).toBe(false);
    expect((await h.assign({ ...session, agentId: "vale" })).ok).toBe(false);
    expect((await h.assign({ ...session, sessionKey: "agent:atlas:dashboard:incognito-private" })).ok).toBe(false);
    expect((await h.assign({ sessionKey: session.sessionKey })).ok).toBe(false);
    expect(h.createCard).not.toHaveBeenCalled();
    expect(h.callGateway).not.toHaveBeenCalled();
  });

  it("takes the lifecycle revision from the authorized host entry when a row has none", async () => {
    const h = panel();
    expect((await h.assign({ sessionKey: session.sessionKey, sessionId: session.sessionId })).ok).toBe(true);
    expect(h.atStart).toHaveBeenCalledWith(expect.objectContaining({ target: { ...session, localOnly: false } }));
  });

  it("does not create a task if the notification ledger is unavailable", async () => {
    const h = panel();
    vi.spyOn(h.ledger, "notificationState").mockReturnValue(undefined);
    expect((await h.assign()).ok).toBe(false);
    expect(h.createCard).not.toHaveBeenCalled();
  });

  it("returns the created card without starting it if the route cannot be saved", async () => {
    const h = panel();
    vi.spyOn(h.db, "rememberAssignment").mockImplementation(() => { throw new Error("Write failed"); });
    expect(await h.assign()).toMatchObject({ ok: true, payload: { cardId, started: false, startError: expect.any(String) } });
    expect(h.createCard).toHaveBeenCalledTimes(1);
    expect(h.atStart).not.toHaveBeenCalled();
  });

  it("keeps a pre-existing route and does not restart its card", async () => {
    const h = panel();
    const original = { ...session, sessionId: "previous" };
    h.db.remember("card:report", assignment.squadId, original, 1);
    expect(await h.assign()).toMatchObject({ ok: true, payload: { cardId, started: false } });
    expect(h.db.target("card:report")?.target).toEqual(original);
    expect(h.atStart).not.toHaveBeenCalled();
  });
});
