import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { createAgentSkillsCache } from "../../src/control-ui/data/catalog.js";
import { listAgentSkills } from "../../src/host/catalog/host-catalog.js";
import { PANEL_ACTION_PATH, PANEL_PATH, registerControlUiPanel } from "../../src/control-ui/register.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { createGatewayRpcCaller, type GatewayRpcCaller } from "../../src/runners/gateway-rpc.js";
import { createWorkflowProposalStore } from "../../src/workflow/workflow-proposals.js";
import { registerSkillWorkshopHooks } from "../../src/workshop/hooks.js";
import { gatherSuggestInput } from "../../src/workshop/suggest-inputs.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

type Route = { path: string; handler: (req: unknown, res: unknown) => Promise<unknown> };

function makeManifest(): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    name: "Alpha Squad",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one" },
    specialists: [
      { id: "member-two", role: "builder" },
      { id: "member-three", role: "writer" },
    ],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

function makeHarness() {
  const calls: string[][] = [];
  const run: ClawCommandRunner = async (args) => {
    calls.push(args);
    if (args[0] === "skills") {
      return {
        code: 0,
        stdout: JSON.stringify({
          workspaceDir: `/srv/ws/${args[3]}`,
          skills: args[3] === "member-three" ? [{ name: "code-review", eligible: true, bundled: false, source: "openclaw-workspace" }] : [],
        }),
        stderr: "",
      };
    }
    if (args[0] === "workboard" && args[1] === "list") {
      return {
        code: 0,
        stdout: JSON.stringify({
          cards: [1, 2, 3].flatMap((n) => [
            { id: `d-${n}`, title: "Draft summary", agentId: "member-three", status: "done", completedAt: n * 100 },
            { id: `p-${n}`, title: "Publish summary", agentId: "member-one", status: "done", parents: [`d-${n}`], completedAt: n * 100 + 10 },
          ]),
        }),
        stderr: "",
      };
    }
    if (args[0] === "agents") return { code: 0, stdout: "[]", stderr: "" };
    if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [] }), stderr: "" };
    if (args[0] === "config") return { code: 0, stdout: "{}", stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const routes: Route[] = [];
  const listeners = new Map<string, Array<(event: unknown, ctx: { agentId?: string }) => void>>();
  const api = {
    registerHttpRoute: (route: Route) => routes.push(route),
    on: (name: string, fn: (event: unknown, ctx: { agentId?: string }) => void) => {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
    },
    session: { controls: { registerControlUiDescriptor: () => {} } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  const dir = mkdtempSync(path.join(os.tmpdir(), "workshop-cache-"));
  const proposals = createWorkflowProposalStore(path.join(dir, "workflow-proposals"));
  const registry = createStaticRegistry([{ id: "squad-alpha", path: "/srv/squads/squad-alpha/squad.json", manifest: makeManifest() }]);
  const ledger = openLedger(":memory:");
  const { invalidateSkillViews } = registerControlUiPanel(api, {
    registry,
    run,
    ledger,
    lastSquadPath: path.join(dir, "panel-last-squad.json"),
    workflowProposals: proposals,
    workshopDir: path.join(dir, "workshop"),
    prewarm: false,
  });
  registerSkillWorkshopHooks(api, {
    listManifests: () => registry.list().flatMap(({ manifest }) => manifest ? [manifest] : []),
    store: ledger,
    now: Date.now,
    agentForWorkspace: () => undefined,
    onChanged: invalidateSkillViews,
  });
  const get = routes.find((route) => route.path === PANEL_PATH)!;
  const actionRoute = routes.find((route) => route.path === PANEL_ACTION_PATH)!;
  const invoke = async (route: Route, method: string, url: string, body?: unknown) => {
    const res = { statusCode: 0, body: "" };
    const io = {
      writeHead(status: number) {
        res.statusCode = status;
        return this;
      },
      end(chunk?: string) {
        res.body = chunk ?? "";
        return this;
      },
    };
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = {
      url,
      method,
      headers: payload ? { "content-type": "application/json" } : {},
      async *[Symbol.asyncIterator]() {
        if (payload) yield Buffer.from(payload);
      },
    };
    await route.handler(req, io);
    return res;
  };
  const readWorkshop = (query = "") => invoke(get, "GET", `${PANEL_PATH}?workshop=1${query}`);
  const getPage = () => invoke(get, "GET", PANEL_PATH);
  const postAction = (nonce: string, action: string, args: Record<string, unknown>) =>
    invoke(actionRoute, "POST", PANEL_ACTION_PATH, { nonce, squad: "squad-alpha", action, args });
  const emitSkillChanged = (agentId?: string) => {
    for (const fn of listeners.get("skill_changed") ?? []) fn({ after: { source: "openclaw-workspace" } }, { agentId });
  };
  return { calls, readWorkshop, getPage, postAction, emitSkillChanged, registry };
}

const skillCalls = (calls: string[][]) => calls.filter((args) => args[0] === "skills").length;
const boardCalls = (calls: string[][]) => calls.filter((args) => args[0] === "workboard" && args[1] === "list").length;

describe("Workshop caching and in-process RPC", () => {
  it("limits concurrent skill reads while gathering independent board and project facts", async () => {
    const manifest = makeManifest();
    manifest.specialists = Array.from({ length: 11 }, (_, i) => ({ ...manifest.specialists[0]!, id: `builder-${i}` }));
    let active = 0;
    let peak = 0;
    const result = await gatherSuggestInput({
      run: async () => ({ code: 0, stdout: "[]", stderr: "" }),
      readAgentSkills: async (agent) => {
        peak = Math.max(++active, peak);
        await new Promise<void>((resolve) => setImmediate(resolve));
        active--;
        return { agent, list: [] };
      },
    }, manifest);
    expect(peak).toBe(4);
    expect(Object.keys(result.skills)).toHaveLength(12);
  });

  it("caches repeat and concurrent ?workshop=1 reads and bypasses cache on &refresh=1", async () => {
    const h = makeHarness();
    const [r1, r2] = await Promise.all([h.readWorkshop(), h.readWorkshop()]);
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(skillCalls(h.calls)).toBe(3); // once per standing member
    expect(boardCalls(h.calls)).toBe(1);

    const r3 = await h.readWorkshop();
    expect(r3.statusCode).toBe(200);
    expect(skillCalls(h.calls)).toBe(3);
    expect(boardCalls(h.calls)).toBe(1);

    const [r4, r5] = await Promise.all([h.readWorkshop("&refresh=1"), h.readWorkshop("&refresh=1")]);
    expect(r4.statusCode).toBe(200);
    expect(r5.statusCode).toBe(200);
    // Board rebuilds on explicit refresh; skills remain warm in the 60s per-agent cache until invalidated.
    expect(boardCalls(h.calls)).toBe(2);
    expect(skillCalls(h.calls)).toBe(3);

    // skill_changed invalidates the changed member's cached skills and the squad's Workshop cache.
    h.emitSkillChanged("member-three");
    await h.readWorkshop();
    expect(boardCalls(h.calls)).toBe(3);
    expect(skillCalls(h.calls)).toBe(4);
  });

  it("revalidates a discard with the current board and expires the cached view on success", async () => {
    const h = makeHarness();
    const page = await h.getPage();
    const nonceMatch = page.body.match(/"nonce":"([^"]+)"/);
    expect(nonceMatch).not.toBeNull();
    const nonce = nonceMatch![1]!;

    const initial = JSON.parse((await h.readWorkshop()).body) as { html: string };
    const match = initial.html.match(/data-ws-discard="(repeated-sequence:[0-9a-f]{12})"/);
    expect(match).not.toBeNull();
    const itemId = match![1]!;
    const skillsBefore = skillCalls(h.calls);
    const boardsBefore = boardCalls(h.calls);

    const discarded = await h.postAction(nonce, "workshop-item-discard", { id: itemId });
    expect(discarded.statusCode).toBe(200);
    // Skill reads stay warm, but the board is read again before the write.
    expect(skillCalls(h.calls)).toBe(skillsBefore);
    expect(boardCalls(h.calls)).toBe(boardsBefore + 1);

    const after = JSON.parse((await h.readWorkshop()).body) as { html: string };
    expect(after.html).not.toContain(`data-ws-discard="${itemId}"`);
    expect(boardCalls(h.calls)).toBe(boardsBefore + 2);
  });

  it("rejects a cached suggestion after the manifest changes and refreshes the next view", async () => {
    const h = makeHarness();
    const page = await h.getPage();
    const nonce = page.body.match(/"nonce":"([^"]+)"/)![1]!;
    const initial = JSON.parse((await h.readWorkshop()).body) as { html: string };
    const itemId = initial.html.match(/data-ws-discard="(repeated-sequence:[0-9a-f]{12})"/)![1]!;
    expect(initial.html).toContain(`data-ws-discard="${itemId}"`);

    const entry = h.registry.get("squad-alpha")!;
    const current = entry.manifest!;
    entry.manifest = { ...current, specialists: current.specialists.filter((member) => member.id !== "member-three") };

    const result = await h.postAction(nonce, "workshop-item-discard", { id: itemId });
    expect(result.statusCode).toBe(422);
    expect(JSON.parse(result.body).errors).toEqual([`no Workshop item "${itemId}" in squad squad-alpha`]);
    expect(JSON.parse((await h.readWorkshop()).body).html).not.toContain(`data-ws-discard="${itemId}"`);
  });

  it("uses in-process skills.status and workboard.cards.list RPCs with zero CLI spawns and falls back cleanly", async () => {
    const cliRun = vi.fn<ClawCommandRunner>(async () => ({ code: 0, stdout: JSON.stringify({ skills: [{ name: "cli-skill", eligible: true, bundled: false }] }), stderr: "" }));
    const rpc = vi.fn<GatewayRpcCaller>(async (method, params) => {
      if (method === "skills.status") {
        return { workspaceDir: `/srv/ws/${String(params?.agentId)}`, skills: [{ name: "rpc-skill", eligible: true, bundled: false, source: "openclaw-workspace" }] };
      }
      if (method === "workboard.cards.list") {
        return { cards: [{ id: "c1", title: "Step", status: "done" }] };
      }
      throw new Error(`unexpected rpc ${method}`);
    });
    const gathered = await gatherSuggestInput({ run: cliRun, callGateway: rpc }, makeManifest());
    expect(cliRun).not.toHaveBeenCalled();
    expect(gathered.skills["member-one"]).toContain("rpc-skill");
    expect(gathered.cards).toHaveLength(1);
    expect(gathered.notes).toEqual([]);

    const failingRpc = createGatewayRpcCaller({
      run: cliRun,
      useDirect: true,
      directCall: async () => { throw new Error("rpc unavailable"); },
    });
    const fallback = await listAgentSkills(cliRun, "member-one", failingRpc);
    expect(cliRun).toHaveBeenCalledTimes(1);
    expect(cliRun).toHaveBeenCalledWith(["skills", "list", "--agent", "member-one", "--json"]);
    expect(fallback.list.map((s) => s.name)).toEqual(["cli-skill"]);
  });

  it("deduplicates concurrent per-agent skill reads and refetches after expire", async () => {
    let loads = 0;
    const cache = createAgentSkillsCache(60_000, async (agentId) => {
      loads += 1;
      return { agent: agentId, list: [{ name: `skill-${loads}`, eligible: true }] };
    });
    const [a, b] = await Promise.all([cache.get("member-one"), cache.get("member-one")]);
    expect(loads).toBe(1);
    expect(a.list[0]?.name).toBe("skill-1");
    expect(b.list[0]?.name).toBe("skill-1");

    cache.expire("member-one");
    const c = await cache.get("member-one");
    expect(loads).toBe(2);
    expect(c.list[0]?.name).toBe("skill-2");
  });
});
