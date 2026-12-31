import { describe, expect, it } from "vitest";

import { grantProposerTools, proposerAccess } from "../../src/host/member/proposer-access.js";
import { PROPOSER_TOOLS } from "../../src/squad/squad-tools.js";

const ALL = [...PROPOSER_TOOLS];
const config = (agent: Record<string, unknown> = {}, tools?: Record<string, unknown>) => ({
  agents: { entries: { main: agent, other: { tools: { allow: ["read"] } } } },
  ...(tools ? { tools } : {}),
});
const sandboxedAgent = (tools: Record<string, unknown> = {}) => config({ sandbox: { mode: "all" }, tools });

describe("proposerAccess", () => {
  it.each([
    ["an unset profile", config()],
    ["a coding profile with alsoAllow naming the tools", config({ tools: { profile: "coding", alsoAllow: ALL } })],
    ["an allow with group:plugins", config({ tools: { allow: ["group:plugins"] } })],
    ["an allow with the plugin id", config({ tools: { allow: ["clawsquads"] } })],
  ])("is ready for %s", (_name, hostConfig) => {
    expect(proposerAccess(hostConfig, "main")).toEqual({ ready: true, missing: [] });
  });

  it.each([
    ["a coding profile", config({ tools: { profile: "coding" } })],
    ["a global messaging profile", config({}, { profile: "messaging" })],
    ["an explicit allow without the tools", config({ tools: { allow: ["read"] } })],
    ["a sandboxed agent without sandbox entries", sandboxedAgent()],
  ])("misses every tool for %s", (_name, hostConfig) => {
    expect(proposerAccess(hostConfig, "main")).toEqual({ ready: false, missing: ALL });
  });

  it.each([
    ["the agent's", config({ tools: { deny: ["clawsquads"] } })],
    ["the global", config({}, { deny: ["squad_propose"] })],
  ])("reports %s deny entry", (_name, hostConfig) => {
    expect(proposerAccess(hostConfig, "main")).toMatchObject({ ready: false, blockedByDeny: true });
  });

  it("reports a global allow that leaves the tools out", () => {
    expect(proposerAccess(config({}, { allow: ["read"] }), "main")).toEqual({ ready: false, missing: ALL, blockedByGlobal: true });
  });
});

describe("grantProposerTools", () => {
  const grant = (draft: ReturnType<typeof config>) => {
    const other = structuredClone(draft.agents.entries.other);
    expect(grantProposerTools(draft, "main")).toEqual({ changed: true });
    expect(proposerAccess(draft, "main").ready).toBe(true);
    expect(grantProposerTools(draft, "main")).toEqual({ changed: false });
    expect(draft.agents.entries.other).toEqual(other);
    return (draft.agents.entries.main as { tools: Record<string, unknown> }).tools;
  };

  it("appends to an explicit allow and leaves alsoAllow unset", () => {
    expect(grant(config({ tools: { allow: ["read"] } }))).toEqual({ allow: ["read", ...ALL] });
  });

  it("appends to alsoAllow on a coding profile", () => {
    expect(grant(config({ tools: { profile: "coding" } }))).toEqual({ profile: "coding", alsoAllow: ALL });
  });

  it("fills the sandbox layer of a sandboxed agent", () => {
    expect(grant(sandboxedAgent({ sandbox: { tools: { allow: ["read"] } } }))).toEqual({
      alsoAllow: ALL,
      sandbox: { tools: { allow: ["read", ...ALL] } },
    });
  });

  it("treats empty sandbox allow as open without locking out tools", () => {
    const cfg = sandboxedAgent({ sandbox: { tools: { allow: [] } } });
    expect(proposerAccess(cfg, "main")).toEqual({ ready: true, missing: [] });
    expect(grantProposerTools(cfg, "main")).toEqual({ changed: false });
    expect((cfg.agents.entries.main.tools as { sandbox: { tools: { allow: string[] } } }).sandbox.tools.allow).toEqual([]);
  });

  it("seeds local sandbox alsoAllow from global sandbox alsoAllow so global grants are kept", () => {
    const cfg = config(
      { sandbox: { mode: "all" } },
      { sandbox: { tools: { allow: ["read"], alsoAllow: ["web_search"] } } },
    );
    expect(proposerAccess(cfg, "main")).toEqual({ ready: false, missing: ALL });
    expect(grantProposerTools(cfg, "main")).toEqual({ changed: true });
    expect((cfg.agents.entries.main as { tools: { sandbox: { tools: { alsoAllow: string[] } } } }).tools.sandbox.tools.alsoAllow).toEqual([
      "web_search",
      ...ALL,
    ]);
    expect(proposerAccess(cfg, "main")).toEqual({ ready: true, missing: [] });
  });

  it("uses agent-replaces-global precedence for sandbox alsoAllow", () => {
    const cfg = config(
      { sandbox: { mode: "all" }, tools: { sandbox: { tools: { alsoAllow: ["read"] } } } },
      { sandbox: { tools: { alsoAllow: ["clawsquads"] } } },
    );
    expect(proposerAccess(cfg, "main")).toEqual({ ready: false, missing: ALL });
  });
});
