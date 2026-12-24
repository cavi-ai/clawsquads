// The gateway's system agent: the host setting ClawSquads reads, and the setup that gives that agent
// the squad_apply tool and the apply-squad operator skill.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { applySkillInstalled, applySkillPath, NO_SYSTEM_AGENT, setupSystemAgent, systemAgentId } from "../../src/squad/system-agent.js";

const PACKAGED = path.resolve(__dirname, "..", "..", "skills-operator", "apply-squad", "SKILL.md");
const SYSTEM = { agents: { defaults: { systemAgent: { agentId: "ops" } } } };
const BUSY = "gateway has work in flight (runs=1); nothing written — try again when it is idle";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function host(config: Record<string, unknown>, options: { busy?: boolean; roster?: (workspace: string) => unknown[] } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-system-agent-")));
  roots.push(root);
  const workspace = path.join(root, "ops");
  let current = structuredClone(config);
  let writes = 0;
  const run = async (args: string[]): Promise<ClawCommandResult> => {
    if (args[0] === "agents" && args[1] === "list") {
      return { code: 0, stdout: JSON.stringify(options.roster?.(workspace) ?? [{ id: "ops", workspace, identityName: "Ops" }]), stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `unhandled ${args.join(" ")}` };
  };
  const deps = {
    run,
    readHostConfig: () => current,
    mutateConfig: async (params: { mutate: (draft: Record<string, unknown>) => void }) => {
      const draft = structuredClone(current);
      params.mutate(draft);
      current = draft;
      writes += 1;
    },
    ...(options.busy === undefined ? {} : { liveSwapRefusal: async () => (options.busy ? BUSY : undefined) }),
  };
  return { workspace, deps, config: () => current as { agents?: { entries?: Record<string, { tools?: Record<string, unknown> }> } }, writes: () => writes };
}

describe("the gateway's system agent", () => {
  it("is the agent the host names in agents.defaults.systemAgent.agentId", () => {
    expect(systemAgentId({ agents: { defaults: { systemAgent: { agentId: " ops " } } } })).toBe("ops");
    expect(systemAgentId({ agents: { defaults: { systemAgent: { agentId: "" } } } })).toBeUndefined();
    expect(systemAgentId({ agents: { defaults: {} } })).toBeUndefined();
    expect(systemAgentId(undefined)).toBeUndefined();
  });
});

describe("system agent setup", () => {
  it("writes this build's apply-squad skill into the system agent's workspace and leaves an allowed tool policy alone", async () => {
    const h = await host(SYSTEM);
    expect(await setupSystemAgent(h.deps)).toEqual({ ok: true, agentId: "ops", granted: false, skill: { path: applySkillPath(h.workspace), state: "written" } });
    expect(applySkillPath(h.workspace)).toBe(path.join(h.workspace, "skills", "apply-squad", "SKILL.md"));
    expect(await fs.readFile(applySkillPath(h.workspace), "utf8")).toBe(await fs.readFile(PACKAGED, "utf8"));
    expect(h.writes()).toBe(0);
    expect(await setupSystemAgent(h.deps)).toMatchObject({ ok: true, skill: { state: "kept" } });
  });

  it("replaces a skill file that is not this build's", async () => {
    const h = await host(SYSTEM);
    await fs.mkdir(path.dirname(applySkillPath(h.workspace)), { recursive: true });
    await fs.writeFile(applySkillPath(h.workspace), "# another build\n");
    expect(await applySkillInstalled(h.workspace)).toBe(false);
    expect(await setupSystemAgent(h.deps)).toMatchObject({ ok: true, skill: { state: "written" } });
    expect(await applySkillInstalled(h.workspace)).toBe(true);
  });

  it("grants squad_apply when the agent's tool policy leaves plugin tools out", async () => {
    const h = await host({ agents: { defaults: SYSTEM.agents.defaults, entries: { ops: { tools: { profile: "messaging", alsoAllow: ["web_search"] } } } } }, { busy: false });
    expect(await setupSystemAgent(h.deps)).toMatchObject({ ok: true, agentId: "ops", granted: true });
    expect(h.config().agents!.entries!.ops!.tools).toEqual({ profile: "messaging", alsoAllow: ["web_search", "squad_apply"] });
    expect(await setupSystemAgent(h.deps)).toMatchObject({ ok: true, granted: false });
    expect(h.writes()).toBe(1);
  });

  it("refuses a deny rule, a gateway that names no system agent, and one whose system agent is not on its roster", async () => {
    const denied = await host({ agents: { defaults: SYSTEM.agents.defaults, entries: { ops: { tools: { deny: ["squad_apply"] } } } } });
    expect(await setupSystemAgent(denied.deps)).toEqual({ ok: false, errors: ["A deny rule blocks squad_apply for Ops."] });
    expect(await applySkillInstalled(denied.workspace)).toBe(false);

    const sandboxed = await host({
      agents: { defaults: SYSTEM.agents.defaults, entries: { ops: { sandbox: { mode: "all" }, tools: { sandbox: { tools: { deny: ["squad_apply"] } } } } } },
    });
    expect(await setupSystemAgent(sandboxed.deps)).toEqual({ ok: false, errors: ["A deny rule blocks squad_apply for Ops."] });
    expect(sandboxed.writes()).toBe(0);
    expect(await applySkillInstalled(sandboxed.workspace)).toBe(false);

    const unset = await host({});
    expect(await setupSystemAgent(unset.deps)).toEqual({ ok: false, errors: [NO_SYSTEM_AGENT] });

    const absent = await host(SYSTEM, { roster: (workspace) => [{ id: "main", workspace }] });
    expect(await setupSystemAgent(absent.deps)).toEqual({ ok: false, errors: ['system agent "ops" is not on this gateway'] });
    expect(await applySkillInstalled(absent.workspace)).toBe(false);
  });

  it("writes no grant on a busy gateway", async () => {
    const h = await host({ agents: { defaults: SYSTEM.agents.defaults, entries: { ops: { tools: { profile: "messaging" } } } } }, { busy: true });
    expect(await setupSystemAgent(h.deps)).toEqual({ ok: false, errors: [BUSY] });
    expect(h.writes()).toBe(0);
    expect(await applySkillInstalled(h.workspace)).toBe(false);
  });
});

describe("the apply-squad skill", () => {
  it("follows the host's operator skill contract and names the tool it uses", async () => {
    const text = await fs.readFile(PACKAGED, "utf8");
    expect(text.startsWith("---\nname: apply-squad\ndescription: ")).toBe(true);
    expect([...text.matchAll(/^## (.+)$/gm)].map((match) => match[1])).toEqual(["Gather", "Mutate", "Repair", "Prove", "Report"]);
    expect(text).toContain("Call `squad_apply` with `proposalId`.");
  });
});
