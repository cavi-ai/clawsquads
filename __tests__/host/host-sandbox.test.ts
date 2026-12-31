import { describe, expect, it } from "vitest";

import { deletedHostAgentReason, hostSandboxFacts, openshellPlugin, sandboxToolsAllowed, usesOpenShell, usesOpenShellHandoff } from "../../src/host/host-sandbox.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";

const IMG = "openclaw-sandbox-common:bookworm-slim";

describe("hostSandboxFacts", () => {
  it("names the first Docker bind outside the agent's workspace and bind allowlist unless the host allows outside sources", () => {
    const cfg = (docker: Record<string, unknown>) => ({ agents: { entries: { a: { workspace: "/w/a", sandbox: { mode: "all", docker } } } } });
    expect(hostSandboxFacts(cfg({ binds: ["/w/a/data:/data:rw", "/srv/shared:/squad:rw"] }), "a").refusedBind).toBe("/srv/shared");
    expect(hostSandboxFacts(cfg({ binds: ["/w/a/data:/data:rw"] }), "a").refusedBind).toBeUndefined();
    expect(hostSandboxFacts(cfg({ binds: ["/w/a/..data:/data:rw"] }), "a").refusedBind).toBeUndefined();
    expect(hostSandboxFacts(cfg({ binds: ["/srv/shared:/squad:rw"], dangerouslyAllowExternalBindSources: true }), "a").refusedBind).toBeUndefined();
    expect(hostSandboxFacts(cfg({ binds: ["/srv/shared/docs:/squad:rw"], allowedBindSources: ["/srv/shared"] }), "a").refusedBind).toBeUndefined();
  });

  it("reads mode, backend, binds and image from the defaults when the agent has no override", () => {
    const cfg = {
      agents: {
        defaults: { sandbox: { mode: "non-main", docker: { image: IMG, binds: ["/a:/a", "/b:/b"] } } },
        list: [{ id: "a" }],
      },
    };
    expect(hostSandboxFacts(cfg, "a")).toEqual({ sandboxed: true, backend: "docker", binds: 2, image: IMG });
    expect(hostSandboxFacts(cfg, "unlisted")).toEqual({ sandboxed: true, backend: "docker", binds: 2, image: IMG });
  });

  it("an agent's own mode, backend, image and binds combine with the defaults", () => {
    const cfg = {
      agents: {
        defaults: { sandbox: { mode: "off", backend: " ssh ", docker: { binds: ["/a:/a"] } } },
        list: [{ id: "a", sandbox: { mode: "all", backend: "openshell", docker: { image: "mine:2", binds: ["/c:/c", 7] } } }],
      },
    };
    expect(hostSandboxFacts(cfg, "a")).toEqual({ sandboxed: true, backend: "openshell", binds: 2, image: "mine:2" });
    expect(hostSandboxFacts(cfg, "b")).toEqual({ sandboxed: false, backend: "ssh", binds: 1 });
  });

  it("mode off or unset is not sandboxed, and backend falls back to docker", () => {
    expect(hostSandboxFacts({ agents: { defaults: { sandbox: { mode: "off" } } } }, "a")).toEqual({ sandboxed: false, backend: "docker", binds: 0 });
    expect(hostSandboxFacts({}, "a")).toEqual({ sandboxed: false, backend: "docker", binds: 0 });
    expect(hostSandboxFacts(undefined, "a")).toEqual({ sandboxed: false, backend: "docker", binds: 0 });
  });

  it("a malformed image reads as absent and malformed config never throws", () => {
    for (const image of ["-bad", "has space", "semi;colon", "", 5, "x".repeat(300)]) {
      expect(hostSandboxFacts({ agents: { defaults: { sandbox: { mode: "all", docker: { image } } } } }, "a").image).toBeUndefined();
    }
    expect(hostSandboxFacts({ agents: { list: "nope", defaults: { sandbox: "x" } } }, "a")).toEqual({ sandboxed: false, backend: "docker", binds: 0 });
    expect(hostSandboxFacts({ agents: { defaults: { sandbox: { docker: { binds: "x" } } } } }, "a").binds).toBe(0);
  });
});

describe("agents.entries roster", () => {
  const own = { sandbox: { mode: "all", backend: "openshell", docker: { binds: ["/a:/a:rw"], image: "img:1" } }, tools: { sandbox: { tools: { alsoAllow: ["x_tool"] } } } };
  const defaults = { sandbox: { mode: "off", docker: { binds: ["/d:/d:ro"] } } };

  it("reads an agent's own settings from agents.entries", () => {
    const cfg = { agents: { defaults, entries: { "orion-lead": own } } };
    expect(hostSandboxFacts(cfg, "orion-lead")).toEqual({ sandboxed: true, backend: "openshell", binds: 2, image: "img:1" });
    expect(sandboxToolsAllowed(cfg, "orion-lead")).toContain("x_tool");
  });

  it("finds the key regardless of case and surrounding space", () => {
    const cfg = { agents: { defaults, entries: { "Orion-Lead": own } } };
    expect(hostSandboxFacts(cfg, "orion-lead").backend).toBe("openshell");
    expect(hostSandboxFacts(cfg, " ORION-lead ").sandboxed).toBe(true);
  });

  it("prefers entries over list and falls through to list when absent from entries", () => {
    const cfg = { agents: { defaults, entries: { a: own, c: null, d: "bad" }, list: [{ id: "a", sandbox: { mode: "off" } }, { id: "b", sandbox: { mode: "all", backend: "docker" } }, { id: "c", sandbox: { mode: "all", backend: "docker" } }, { id: "d", sandbox: { mode: "all", backend: "openshell" } }] } };
    expect(hostSandboxFacts(cfg, "a").backend).toBe("openshell");
    expect(hostSandboxFacts(cfg, "b")).toMatchObject({ sandboxed: true, backend: "docker" });
    expect(hostSandboxFacts(cfg, "c")).toMatchObject({ sandboxed: true, backend: "docker" });
    expect(hostSandboxFacts(cfg, "d")).toMatchObject({ sandboxed: true, backend: "openshell" });
    expect(deletedHostAgentReason(cfg, "b")).toBeUndefined();
    expect(deletedHostAgentReason(cfg, "c")).toBeUndefined();
    expect(deletedHostAgentReason(cfg, "d")).toBeUndefined();
    expect(deletedHostAgentReason(cfg, "missing")).toMatch(/no longer configured/);
  });
});

describe("usesOpenShell and usesOpenShellHandoff", () => {
  const base = (overrides: Record<string, unknown> = {}) => {
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "os-squad",
      sharedDir: "/srv/os/shared",
      privateRoot: "/srv/os/private",
      coordinator: { id: "lead", source: "host", role: "coordinator" },
      specialists: [],
      sandbox: { enabled: true, backend: "openshell" },
      ...overrides,
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    return parsed.manifest;
  };

  it("usesOpenShell requires a persistent backing ephemeral instead of any tools.allow", () => {
    const dockerLead = { agents: { entries: { lead: { sandbox: { mode: "all", backend: "docker" } } } } };
    expect(usesOpenShell(base({ ephemerals: [{ id: "reader", purpose: "r", tools: { allow: ["read"] } }] }), dockerLead)).toBe(false);
    expect(usesOpenShell(base({ ephemerals: [{ id: "reader", purpose: "r", isolation: "runtime", tools: { allow: ["read"] } }] }), dockerLead)).toBe(false);
    expect(usesOpenShell(base({ ephemerals: [{ id: "reader", purpose: "r", isolation: "backing", tools: { allow: ["read"] } }] }), dockerLead)).toBe(true);
    expect(usesOpenShell(base({ ephemerals: [{ id: "reader", purpose: "r", openshellPolicy: { landlock: "hard_requirement" }, tools: { allow: ["read"] } }] }), dockerLead)).toBe(true);
  });

  it("usesOpenShellHandoff inspects sharedMembers running workflow steps", () => {
    const manifest = base({
      sandbox: { enabled: true, backend: "docker" },
      sharedMembers: [{ id: "shared-os", homeSquad: "home-squad" }],
      workflows: [{ id: "flow", steps: [{ id: "s1", title: "Step", runner: "shared-os" }] }],
    });
    const flow = manifest.workflows![0]!;
    expect(usesOpenShellHandoff(manifest, { agents: { entries: { "shared-os": { sandbox: { mode: "all", backend: "openshell" } } } } }, flow)).toBe(true);
    expect(usesOpenShellHandoff(manifest, { agents: { entries: { "shared-os": { sandbox: { mode: "all", backend: "docker" } } } } }, flow)).toBe(false);
    expect(usesOpenShellHandoff(manifest, { agents: { entries: { "shared-os": { sandbox: { mode: "all", backend: "openshell" } } } } }, { id: "other", steps: [{ id: "s1", title: "Step", runner: "lead" }] })).toBe(false);
  });

  it("usesOpenShell detects host-attached OpenShell members even when manifest.sandbox.enabled is false", () => {
    const manifest = base({
      sandbox: { enabled: false },
      specialists: [{ id: "attached-os", source: "host", role: "builder", domain: "ops" }],
    });
    const hostWithOs = { agents: { entries: { "attached-os": { sandbox: { mode: "all", backend: "openshell" } } } } };
    const hostWithoutOs = { agents: { entries: { "attached-os": { sandbox: { mode: "off" } } } } };
    expect(usesOpenShell(manifest, hostWithOs)).toBe(true);
    expect(usesOpenShell(manifest, hostWithoutOs)).toBe(false);
  });
});

describe("openshellPlugin", () => {
  it("defaults to disabled with the openshell command", () => {
    expect(openshellPlugin({})).toEqual({ enabled: false, command: "openshell" });
    expect(openshellPlugin(undefined)).toEqual({ enabled: false, command: "openshell" });
  });

  it("reads enabled, command, gateway, gatewayEndpoint, workspace, policy, mode, and from", () => {
    const cfg = {
      plugins: {
        entries: {
          openshell: {
            enabled: true,
            config: {
              command: "/opt/bin/openshell",
              gateway: "gw-1",
              gatewayEndpoint: "https://gw.example.com:17670",
              workspace: "ws.main",
              policy: "/srv/policies/squad-policy.yaml",
              mode: "mirror",
              from: "ghcr.io/nvidia/openshell-community/sandboxes/openclaw:latest",
            },
          },
        },
      },
    };
    expect(openshellPlugin(cfg)).toEqual({
      enabled: true,
      command: "/opt/bin/openshell",
      gateway: "gw-1",
      gatewayEndpoint: "https://gw.example.com:17670",
      workspace: "ws.main",
      policy: "/srv/policies/squad-policy.yaml",
      mode: "mirror",
      from: "ghcr.io/nvidia/openshell-community/sandboxes/openclaw:latest",
    });
  });

  it("rejects gatewayEndpoint values with non-http schemes, credentials, or spaces", () => {
    for (const gatewayEndpoint of ["ftp://host:123", "https://user:pass@host:443", "https://bad host/x", "not-a-url"]) {
      expect(
        openshellPlugin({ plugins: { entries: { openshell: { enabled: true, config: { gatewayEndpoint } } } } })
          .gatewayEndpoint,
      ).toBeUndefined();
    }
  });

  it("only a literal true enables it", () => {
    expect(openshellPlugin({ plugins: { entries: { openshell: { enabled: "true" } } } }).enabled).toBe(false);
  });

  it("rejects a command with a space or a semicolon, and a gateway or workspace that is not a plain name", () => {
    for (const command of ["open shell", "openshell;rm", "$(x)", 3]) {
      expect(openshellPlugin({ plugins: { entries: { openshell: { enabled: true, config: { command } } } } }).command).toBe("openshell");
    }
    const bad = openshellPlugin({ plugins: { entries: { openshell: { enabled: true, config: { gateway: "a b", workspace: "x;y" } } } } });
    expect(bad).toEqual({ enabled: true, command: "openshell" });
  });
});

describe("sandboxToolsAllowed", () => {
  it("uses agent-replaces-global precedence per key", () => {
    const cfg = {
      tools: { sandbox: { tools: { allow: ["read"], alsoAllow: ["exec", 4] } } },
      agents: { list: [{ id: "a", tools: { sandbox: { tools: { allow: ["write"], alsoAllow: ["read", "memory_get"] } } } }] },
    };
    expect(sandboxToolsAllowed(cfg, "a").sort()).toEqual(["memory_get", "read", "write"]);
    expect(sandboxToolsAllowed(cfg, "b").sort()).toEqual(["exec", "read"]);
  });

  it("keeps global alsoAllow when agent overrides only allow", () => {
    const cfg = {
      tools: { sandbox: { tools: { allow: ["read"], alsoAllow: ["web_search"] } } },
      agents: { list: [{ id: "a", tools: { sandbox: { tools: { allow: ["write"] } } } }] },
    };
    expect(sandboxToolsAllowed(cfg, "a").sort()).toEqual(["web_search", "write"]);
  });

  it("reads malformed input as empty", () => {
    expect(sandboxToolsAllowed(undefined, "a")).toEqual([]);
    expect(sandboxToolsAllowed({ tools: "x", agents: { list: [null, 3] } }, "a")).toEqual([]);
  });
});
