import path from "node:path";
import { describe, expect, it } from "vitest";

import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import {
  resolveMemberScope,
  resolveScopeRequest,
  resolveSquadMemoryDir,
  writableScopes,
} from "../../src/squad/squad-memory.js";

function manifest(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one", role: "planner" },
    specialists: [
      { id: "member-two", role: "builder", domain: "delivery" },
      { id: "member-three", role: "roving" },
    ],
    ephemerals: [{ id: "scout", purpose: "read-only survey" }],
  });
  if (!result.ok) {
    throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  }
  return result.manifest;
}

describe("memory directory", () => {
  it("defaults beside the private workspaces, not inside the shared mount", () => {
    const squad = manifest();
    const dir = resolveSquadMemoryDir(squad);
    expect(dir).toBe(path.join("/srv/squads/alpha/private", ".memory"));
    expect(dir.startsWith(squad.sharedDir)).toBe(false);
  });

  it("honours an operator override", () => {
    expect(resolveSquadMemoryDir(manifest(), " /var/lib/squad-memory ")).toBe(
      path.join("/var/lib/squad-memory", manifest().id),
    );
  });

  it("a configured memoryDir holds one tree per squad", () => {
    expect(resolveSquadMemoryDir(manifest(), "/var/squad-memory")).toBe(
      path.join("/var/squad-memory", manifest().id),
    );
  });
});

describe("member scope", () => {
  it("files a specialist's memory under its domain", () => {
    const resolved = resolveMemberScope(manifest(), "member-two");
    expect(resolved).toMatchObject({
      ok: true,
      scope: { domain: "delivery", member: "member-two" },
      label: "delivery/member-two",
    });
  });

  it("gives the coordinator a member scope with no domain", () => {
    const resolved = resolveMemberScope(manifest(), "member-one");
    expect(resolved).toMatchObject({ ok: true, scope: { member: "member-one" }, label: "member-one" });
  });

  it("gives a specialist with no domain a member scope too", () => {
    const resolved = resolveMemberScope(manifest(), "member-three");
    expect(resolved).toMatchObject({ ok: true, scope: { member: "member-three" } });
  });

  it("refuses an ephemeral, and says why", () => {
    const resolved = resolveMemberScope(manifest(), "scout");
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) {
      expect(resolved.errors[0]).toContain("ephemeral");
      expect(resolved.errors[0]).toContain("no memory");
    }
  });

  it("refuses an id the manifest does not know", () => {
    const resolved = resolveMemberScope(manifest(), "stranger");
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) {
      expect(resolved.errors[0]).toContain("not a member");
    }
  });
});

describe("scope request", () => {
  it("widens to the squad on request, without needing an agent id", () => {
    expect(resolveScopeRequest(manifest(), { shared: true })).toMatchObject({
      ok: true,
      scope: {},
      label: "squad",
    });
  });

  it("widens to the caller's domain", () => {
    expect(
      resolveScopeRequest(manifest(), { agent: "member-two", domainShared: true }),
    ).toMatchObject({ ok: true, scope: { domain: "delivery" }, label: "delivery" });
  });

  it("refuses domainShared for a member that owns no domain", () => {
    const resolved = resolveScopeRequest(manifest(), { agent: "member-one", domainShared: true });
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) {
      expect(resolved.errors[0]).toContain("declares no domain");
    }
  });

  it("refuses a call that names no agent and no scope", () => {
    expect(resolveScopeRequest(manifest(), {}).ok).toBe(false);
  });
});

describe("writable scopes", () => {
  it("covers own, domain, and squad — never another member", () => {
    expect(writableScopes(manifest(), "member-two")).toEqual([
      { domain: "delivery", member: "member-two" },
      { domain: "delivery" },
      {},
    ]);
  });

  it("omits the domain level for a member that has none", () => {
    expect(writableScopes(manifest(), "member-one")).toEqual([{ member: "member-one" }, {}]);
  });

  it("is empty for a non-member", () => {
    expect(writableScopes(manifest(), "scout")).toEqual([]);
  });
});

describe("manifest domains", () => {
  it("rejects a domain that could not be a directory name", () => {
    const result = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/shared",
      privateRoot: "/srv/private",
      coordinator: { id: "member-one" },
      specialists: [{ id: "member-two", domain: "Delivery Ops" }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("lower-kebab");
    }
  });
});
