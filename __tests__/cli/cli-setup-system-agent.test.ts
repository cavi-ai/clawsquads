import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { cliHarness } from "../helpers/cli-harness.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function gateway(hostConfig: Record<string, unknown>, status?: Record<string, number>) {
  const workspace = path.join(await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-cli-system-agent-"))), "ops");
  roots.push(path.dirname(workspace));
  const out: unknown[] = [];
  const run: ClawCommandRunner = async (args) => {
    if (args[0] === "agents" && args[1] === "list") return { code: 0, stdout: JSON.stringify([{ id: "ops", workspace }]), stderr: "" };
    if (args[0] === "gateway" && args[2] === "status" && status) return { code: 0, stdout: JSON.stringify({ shutdownBudget: { activeWork: status } }), stderr: "" };
    return { code: 1, stdout: "", stderr: `unhandled ${args.join(" ")}` };
  };
  const written: Record<string, unknown>[] = [];
  const mutateConfig = (async (params: { mutate: (draft: Record<string, unknown>) => void }) => {
    const draft = structuredClone(hostConfig);
    params.mutate(draft);
    written.push(draft);
  }) as never;
  const cli = cliHarness({ writeJson: (value) => out.push(value), runClawCommand: run, mutateConfig }, {}, hostConfig);
  return { cli, out, written, skill: path.join(workspace, "skills", "apply-squad", "SKILL.md") };
}

describe("clawsquads setup system-agent", () => {
  it("gives the gateway's system agent the apply-squad skill and says what it did", async () => {
    const g = await gateway({ agents: { defaults: { systemAgent: { agentId: "ops" } } } });
    await g.cli.run("clawsquads setup system-agent", { json: true });
    expect(g.out).toEqual([{ ok: true, agentId: "ops", granted: false, skill: { path: g.skill, state: "written" } }]);
    expect(g.written).toEqual([]);
    expect((await fs.readFile(g.skill, "utf8")).startsWith("---\nname: apply-squad\n")).toBe(true);

    await g.cli.run("clawsquads setup system-agent", {});
    expect(g.cli.logs).toEqual([
      "system agent ops: squad_apply already allowed",
      `skill already at ${g.skill}`,
      "A squad plan another agent files in chat now goes to this agent, which asks you to approve it.",
    ]);
  });

  it("writes the grant when the gateway is idle or stopped, and nothing while it has work in flight", async () => {
    const needsGrant = { agents: { defaults: { systemAgent: { agentId: "ops" } }, entries: { ops: { tools: { profile: "messaging" } } } } };
    const granted = { tools: { profile: "messaging", alsoAllow: ["squad_apply"] } };

    const busy = await gateway(needsGrant, { runs: 1 });
    await expect(busy.cli.run("clawsquads setup system-agent", {})).rejects.toThrow("gateway has work in flight (runs=1); nothing written — try again when it is idle");
    expect(busy.written).toEqual([]);

    const idle = await gateway(needsGrant, { runs: 0 });
    await idle.cli.run("clawsquads setup system-agent", { json: true });
    expect(idle.out).toMatchObject([{ ok: true, agentId: "ops", granted: true }]);
    expect(idle.written).toMatchObject([{ agents: { entries: { ops: granted } } }]);

    const stopped = await gateway(needsGrant);
    await stopped.cli.run("clawsquads setup system-agent", { json: true });
    expect(stopped.out).toMatchObject([{ ok: true, agentId: "ops", granted: true }]);
    expect(stopped.written).toMatchObject([{ agents: { entries: { ops: granted } } }]);
  });

  it("fails when the gateway names no system agent", async () => {
    const g = await gateway({});
    await expect(g.cli.run("clawsquads setup system-agent", {})).rejects.toThrow(
      "No system agent is set on this gateway. Set agents.defaults.systemAgent.agentId, then run this again.",
    );
    expect(g.out).toEqual([]);
  });
});
