import { describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../api.js";
import { parseSquadManifest, type SquadManifest } from "../src/manifest/squad-manifest.js";
import { registerSquadTools } from "../src/tools.js";
import { text, type Tool, type ToolFactory, type ToolResult } from "./helpers/tool-types.js";

function manifest(ephemerals: unknown[] = []): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    name: "Alpha Squad",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one", role: "planner" },
    specialists: [{ id: "member-two", role: "builder", domain: "delivery" }],
    ephemerals,
  });
  if (!result.ok) {
    throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  }
  return result.manifest;
}

const scout = {
  id: "scout",
  purpose: "read-only survey",
  model: "anthropic/sonnet-4.6",
  runTimeoutSeconds: 300,
  isolation: "backing" as const,
  tools: { allow: ["read"] },
};

function tools(squads: SquadManifest[]) {
  const registered = new Map<string, ToolFactory | Tool>();
  const api = {
    registerTool(def: ToolFactory | Tool, opts: { name: string }) {
      registered.set(opts.name, def);
    },
  } as unknown as OpenClawPluginApi;
  const router = {
    squadFor: (agentId?: string) =>
      agentId ? squads.find((s) => s.coordinator.id === agentId || s.specialists.some((l) => l.id === agentId)) ?? null : null,
    squadIds: () => squads.map((s) => s.id),
  };
  registerSquadTools(api, { router });
  return {
    call: (name: string, params: Record<string, unknown> = {}, agentId?: string) => {
      const def = registered.get(name);
      if (!def) throw new Error(`tool ${name} was never registered`);
      const tool = typeof def === "function" ? def({ agentId }) : def;
      return tool.execute("test-call", params);
    },
    names: () => [...registered.keys()].sort(),
  };
}

describe("registration", () => {
  it("registers all squad tools", () => {
    expect(tools([manifest()]).names()).toEqual(["squad_ephemeral_profile", "squad_profile_mcp", "squad_roster", "squad_swarm_export", "squad_swarm_sync"]);
  });
});

describe("squad_profile_mcp", () => {
  it("partitions a large MCP tool catalog into <=20-tool ephemeral profiles with token savings", async () => {
    const bigCatalog: string[] = [];
    for (let i = 0; i < 30; i += 1) bigCatalog.push(`daw__mixer_ctrl_${i}`);
    for (let i = 0; i < 20; i += 1) bigCatalog.push(`daw__synth_param_${i}`);
    const result = await tools([manifest()]).call("squad_profile_mcp", {
      tools: bigCatalog,
      maxPerProfile: 20,
      maxProfiles: 3,
      model: "anthropic/haiku-4.5",
      modelWhy: "fast scoped tool calls",
    });
    expect(result.details).toMatchObject({
      summary: { totalTools: 50, maxToolsPerProfile: 20, profileCount: 3 },
    });
    const ephemerals = result.details.ephemerals as Array<{ id: string; model?: string; modelWhy?: string }>;
    expect(ephemerals.length).toBeGreaterThanOrEqual(3);
    expect(ephemerals[0]?.model).toBe("anthropic/haiku-4.5");
    expect(ephemerals[0]?.modelWhy).toBe("fast scoped tool calls");
    expect(text(result)).toContain("Partitioned 50 tool(s)");
  });
});

describe("squad_roster", () => {
  it("lists every standing member with tier and domain", async () => {
    const result = await tools([manifest()]).call("squad_roster", {}, "member-one");
    const body = text(result);
    expect(body).toContain("member-one");
    expect(body).toContain("member-two");
    expect(body).toContain("delivery");
  });

  it("marks the caller so the model need not string-match ids", async () => {
    const result = await tools([manifest()]).call("squad_roster", { agentId: "member-two" });
    expect(body(result).self).toBe("member-two");
    expect(text(result)).toContain("member-two (you)");
  });

  it("refuses a caller that is not a member, rather than a roster with no self marked", async () => {
    const result = await tools([manifest()]).call("squad_roster", { agentId: "stranger" });
    expect(body(result).self).toBeUndefined();
    expect(result.details.squad).toBeNull();
  });

  it("carries the caller's squad brief: every workflow step and who each kind of work goes to", async () => {
    const squad = manifest([scout]);
    squad.workflows = [{ id: "ship", goal: "Ship a release", steps: [{ id: "build", title: "Build it", runner: "member-two" }] }];
    const result = await tools([squad]).call("squad_roster", {}, "member-one");
    const brief = body(result).brief as { schemaVersion: number; self: { id: string }; routing: Array<{ kind: string; to: string }> };
    expect(brief.schemaVersion).toBe(1);
    expect(brief.self.id).toBe("member-one");
    expect(brief.routing.map((route) => route.kind + ":" + route.to)).toEqual(["member:member-two", "workflow:ship", "profile:scout"]);
    expect(text(result)).toContain("  1. build, run by member-two: Build it");
    expect(text(result)).toContain("Routing:");
  });

  it("tells the model where the shared directory is mounted", async () => {
    const sandboxed = { ...manifest(), sandbox: { enabled: true } };
    expect(text(await tools([sandboxed]).call("squad_roster", {}, "member-one"))).toContain("/squad");
  });

  it("keeps ephemerals off the member list so one is never messaged as a teammate", async () => {
    const result = await tools([manifest([scout])]).call("squad_roster", {}, "member-one");
    const details = body(result);
    const memberIds = (details.members as Array<{ id: string }>).map((entry) => entry.id);
    expect(memberIds).toEqual(["member-one", "member-two"]);
    expect((details.ephemerals as Array<{ id: string }>).map((e) => e.id)).toEqual(["scout"]);
  });

  it("says so plainly when no squad is configured", async () => {
    const result = await tools([]).call("squad_roster", {});
    expect(text(result)).toContain("not a member of any squad");
    expect(result.details.squad).toBeNull();
  });
});

describe("squad_ephemeral_profile", () => {
  it("only offers the owning member a private profile through lookup or suggestions", async () => {
    const squad = manifest([scout, { id: "notes", purpose: "Review prior decisions", owner: "member-two",
      memory: "private", tools: { allow: ["write", "memory_search", "memory_get"] } }]);
    const t = tools([squad]);
    const own = await t.call("squad_ephemeral_profile", { profile: "notes" }, "member-two");
    expect(own.details).toMatchObject({ owner: "member-two", memory: "private" });
    expect(text(own)).toContain("Private workspace memory");
    const denied = await t.call("squad_ephemeral_profile", { profile: "notes" }, "member-one");
    expect(denied.details).toEqual({ profile: null, known: ["scout"] });
    expect(text(denied)).not.toContain("Review prior decisions");
    const missing = await t.call("squad_ephemeral_profile", { profile: "missing" }, "member-one");
    expect(text(missing)).not.toContain("notes");
  });

  it("reports the profile and how to spawn it", async () => {
    const result = await tools([manifest([scout])]).call(
      "squad_ephemeral_profile",
      { profile: "scout" },
      "member-one",
    );
    const body = text(result);
    expect(body).toContain("scout");
    expect(body).toContain("eph:scout");
    expect(body).toContain("read-only survey");
  });

  it("separates what is applied from what is only declared", async () => {
    const result = await tools([manifest([scout])]).call(
      "squad_ephemeral_profile",
      { profile: "scout" },
      "member-one",
    );
    const body = text(result);
    expect(body).toContain("model=anthropic/sonnet-4.6");
    expect(body).toContain("runTimeoutSeconds=300");
    expect(body).toContain("agentId=squad-alpha-eph-scout");
    // Mount roots have no per-spawn surface, so they are reported as unenforced, never claimed.
    expect(body).toMatch(/not enforceable by this runtime \(sharedRoots\)/i);
  });

  it("lists the known ids when asked for one that does not exist", async () => {
    const result = await tools([manifest([scout])]).call(
      "squad_ephemeral_profile",
      { profile: "ghost" },
      "member-one",
    );
    expect(text(result)).toContain("scout");
    expect(result.details.profile).toBeNull();
  });

  it("says a squad declares none rather than listing an empty set", async () => {
    const result = await tools([manifest()]).call(
      "squad_ephemeral_profile",
      { profile: "scout" },
      "member-one",
    );
    expect(text(result)).toContain("no ephemeral profiles");
  });

  it("tolerates a padded profile id", async () => {
    const result = await tools([manifest([scout])]).call(
      "squad_ephemeral_profile",
      { profile: "  scout  " },
      "member-one",
    );
    expect(result.details.profile).not.toBeNull();
  });

  it("says so plainly when no squad is configured", async () => {
    const result = await tools([]).call("squad_ephemeral_profile", { profile: "scout" });
    expect(text(result)).toContain("not a member of any squad");
  });
});

describe("routing by caller", () => {
  const alpha = manifest();
  const beta = (() => {
    const r = parseSquadManifest({ schemaVersion: 1, id: "squad-beta", sharedDir: "/srv/squads/beta/shared", privateRoot: "/srv/squads/beta/private", coordinator: { id: "b-one", role: "planner" }, ephemerals: [{ id: "scout", purpose: "beta survey" }] });
    if (!r.ok) throw new Error(r.errors.join("; "));
    return r.manifest;
  })();

  it("squad_roster answers each member from its own squad", async () => {
    const t = tools([alpha, beta]);
    expect((await t.call("squad_roster", {}, "member-two")).details).toMatchObject({ squadId: "squad-alpha" });
    expect((await t.call("squad_roster", {}, "b-one")).details).toMatchObject({ squadId: "squad-beta" });
  });

  it("a non-member is told so and given the squad ids; no other squad's roster leaks", async () => {
    const t = tools([alpha, beta]);
    const result = await t.call("squad_roster", {}, "nobody");
    expect(result.details).toEqual({ squad: null, squads: ["squad-alpha", "squad-beta"] });
    expect(result.content[0]!.text).toContain('"nobody" is not a member of any squad');
  });

  it("an agentId param that disagrees with the caller is refused", async () => {
    const t = tools([alpha]);
    const result = await t.call("squad_roster", { agentId: "member-two" }, "member-one");
    expect(result.details).toMatchObject({ squad: null });
    expect(result.content[0]!.text).toContain('you are "member-one"');
  });

  it("with no caller identity the agentId param is the caller", async () => {
    const t = tools([alpha]);
    expect((await t.call("squad_roster", { agentId: "member-one" })).details).toMatchObject({ squadId: "squad-alpha" });
  });

  it("squad_ephemeral_profile resolves the caller's squad's profile", async () => {
    const t = tools([manifest([scout]), beta]);
    expect((await t.call("squad_ephemeral_profile", { profile: "scout" }, "b-one")).details).toMatchObject({ purpose: "beta survey" });
    expect((await t.call("squad_ephemeral_profile", { profile: "scout" }, "member-one")).details).toMatchObject({ purpose: "read-only survey" });
  });
});

function body(result: ToolResult): Record<string, unknown> {
  return result.details as Record<string, unknown>;
}
