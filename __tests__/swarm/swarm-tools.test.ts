import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { registerSquadTools } from "../../src/tools.js";
import { cliHarness } from "../helpers/cli-harness.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { swarmManifest, tempShared } from "./swarm-fixture.js";

type ToolResult = { content: { text: string }[]; details: Record<string, unknown> };
type ToolDef = (ctx: { agentId?: string }) => { execute: (id: string, params: Record<string, unknown>) => Promise<ToolResult> };

function harness(squads: SquadManifest[]) {
  const registered = new Map<string, ToolDef>();
  const api = { registerTool: (def: ToolDef, opts: { name: string }) => registered.set(opts.name, def) } as unknown as OpenClawPluginApi;
  registerSquadTools(api, {
    router: {
      squadFor: (agentId) => (agentId ? squads.find((s) => s.coordinator.id === agentId || s.specialists.some((m) => m.id === agentId)) ?? null : null),
      squadIds: () => squads.map((s) => s.id),
    },
  });
  return (name: string, params: Record<string, unknown>, agentId?: string) => registered.get(name)!({ agentId }).execute("call", params);
}

describe("squad_swarm_export / squad_swarm_sync", () => {
  it("exports and syncs only for the caller's own squad", async () => {
    const mine = swarmManifest(tempShared());
    const other = swarmManifest(tempShared(), { id: "other-squad", coordinator: { id: "other-lead" }, specialists: [], ephemerals: [], workflows: undefined });
    const call = harness([mine, other]);

    const stranger = await call("squad_swarm_export", {}, "stranger");
    expect(stranger.details.squad).toBeNull();
    expect(fs.existsSync(path.join(mine.sharedDir, "swarms"))).toBe(false);

    const none = await call("squad_swarm_export", {}, "other-lead");
    expect(none.content[0]!.text).toContain("no workflows");

    const exported = await call("squad_swarm_export", { runId: "tool-run", monitor: true }, "composer");
    expect(exported.details).toMatchObject({ exported: true, runId: "tool-run" });
    expect(fs.existsSync(path.join(mine.sharedDir, "swarms", "tool-run", "plan.json"))).toBe(true);
    expect(fs.existsSync(path.join(other.sharedDir, "swarms"))).toBe(false);

    fs.writeFileSync(
      path.join(mine.sharedDir, "swarms", "tool-run", "events.jsonl"),
      `${JSON.stringify({ seq: 1, agent: "director", text: "[done] brief" })}\n${JSON.stringify({ seq: 2, agent: "composer", text: "Screenshot: shots/mix.png | Mixer open" })}\n`,
    );
    const synced = await call("squad_swarm_sync", {}, "director");
    expect(synced.details).toMatchObject({ synced: true, runId: "tool-run" });
    expect(synced.content[0]!.text).toContain("wave-1 [done]");
    expect(synced.content[0]!.text).toContain("Mixer open");
    expect(fs.existsSync(path.join(mine.sharedDir, "swarms", "tool-run", "state.json"))).toBe(true);

    const crossSquad = await call("squad_swarm_sync", { run: "tool-run" }, "other-lead");
    expect(crossSquad.details.synced).toBe(false);
  });

  it("takes a run id, never a path, and asks which run when several exist", async () => {
    const mine = swarmManifest(tempShared());
    const call = harness([mine]);
    await call("squad_swarm_export", { runId: "one" }, "director");
    await call("squad_swarm_export", { runId: "two" }, "director");
    for (const run of ["../one", "/tmp", "one/../two", "one\u0000"]) {
      const refused = await call("squad_swarm_sync", { run }, "director");
      expect(refused.details.synced).toBe(false);
      expect(refused.content[0]!.text).toContain("refused");
    }
    const ambiguous = await call("squad_swarm_sync", {}, "director");
    expect(ambiguous.content[0]!.text).toContain("Choose from one, two");
    const duplicate = await call("squad_swarm_export", { runId: "one" }, "director");
    expect(duplicate.details.exported).toBe(false);
  });
});

describe("clawsquads swarm CLI", () => {
  it("exports, syncs and lists a run for a squad in the squads home", async () => {
    const squadsDir = fs.realpathSync(tempShared());
    const sharedDir = path.join(squadsDir, "video-studio", "shared");
    fs.mkdirSync(sharedDir, { recursive: true });
    const manifest = swarmManifest(sharedDir);
    fs.writeFileSync(path.join(squadsDir, "video-studio", "squad.json"), JSON.stringify(manifest));
    const json: unknown[] = [];
    const text: string[] = [];
    const cli = cliHarness({ writeJson: (value) => json.push(value), writeText: (value) => text.push(value) }, { squadsDir });

    await cli.run("clawsquads swarm export", { squad: "video-studio", runId: "cli-run", json: true });
    expect(json.pop()).toMatchObject({ ok: true, runId: "cli-run", launch: { verifier: "verifier", threads: 3 } });
    await cli.run("clawsquads swarm export", { squad: "video-studio", stdout: true });
    expect(JSON.parse(text.pop()!)).toMatchObject({ schema: "swarm-plan-v1", plan: { workflowId: "release-video" } });
    await cli.run("clawsquads swarm export", { squad: "video-studio", format: "markdown" });
    expect(text.pop()).toContain("# Swarm brief: Release Video");
    await expect(cli.run("clawsquads swarm export", { squad: "video-studio", runId: "../bad" })).rejects.toThrow("invalid run id");

    fs.writeFileSync(path.join(sharedDir, "swarms", "cli-run", "events.jsonl"), `${JSON.stringify({ seq: 1, agent: "director", text: "[done] brief" })}\n`);
    await cli.run("clawsquads swarm sync", { squad: "video-studio", run: "cli-run", json: true });
    expect(json.pop()).toMatchObject({ ok: true, squad: { completedSteps: ["brief"] }, state: { status: "working", progress: { done: 1, total: 4 } } });
    expect(fs.existsSync(path.join(sharedDir, "swarms", "cli-run", "state.json"))).toBe(true);
    await expect(cli.run("clawsquads swarm sync", { squad: "video-studio", run: "../../etc" })).rejects.toThrow();

    await cli.run("clawsquads swarm status", { squad: "video-studio", json: true });
    expect(json.pop()).toMatchObject({ runs: [{ runId: "cli-run", synced: true }] });
    await cli.run("clawsquads swarm status", { squad: "video-studio", run: path.join(sharedDir, "swarms", "cli-run") });
    expect(text.pop()).toContain("Swarm cli-run: Release Video");
  });
});
