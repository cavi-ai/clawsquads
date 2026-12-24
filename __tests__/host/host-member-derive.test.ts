import { describe, expect, it } from "vitest";

import { deriveDomain, deriveHostMember } from "../../src/host/member/host-member-derive.js";
import type { HostAgent } from "../../src/host/host-roster.js";

const agent = (overrides: Partial<HostAgent> & { id: string }): HostAgent => ({ ...overrides });

describe("deriveDomain", () => {
  it("kebabs the workspace basename and strips a leading workspace- segment", () => {
    expect(deriveDomain(agent({ id: "atlas", workspace: "/srv/teams/marketing/workspace-marketing" }))).toBe(
      "marketing",
    );
  });

  it("uses the basename as-is when it has no workspace- prefix", () => {
    expect(deriveDomain(agent({ id: "atlas", workspace: "/srv/teams/support-desk" }))).toBe("support-desk");
  });

  it("falls back to the agent id when there is no workspace", () => {
    expect(deriveDomain(agent({ id: "vale" }))).toBe("vale");
  });

  it("falls back to the agent id when the derived slug is empty", () => {
    expect(deriveDomain(agent({ id: "vale", workspace: "/" }))).toBe("vale");
    expect(deriveDomain(agent({ id: "rue", workspace: "/teams/___" }))).toBe("rue");
  });

  it("a workspace basename of exactly \"workspace-\" strips to the literal word, not empty", () => {
    // path.basename keeps the trailing dash ("workspace-"); kebab() then trims it as a trailing
    // dash before the "workspace-" prefix check ever runs, so the remainder is "workspace" — real,
    // not empty — and is not stripped again.
    expect(deriveDomain(agent({ id: "vale", workspace: "/teams/workspace-" }))).toBe("workspace");
  });

  it("kebabs odd names: mixed case, spaces, underscores", () => {
    expect(deriveDomain(agent({ id: "x", workspace: "/teams/Workspace_Marketing Ops" }))).toBe("marketing-ops");
    expect(deriveDomain(agent({ id: "x", workspace: "/teams/My Team_2" }))).toBe("my-team-2");
    expect(deriveDomain(agent({ id: "x", workspace: "/teams/Système-Ops!!" }))).toBe("syst-me-ops");
  });

  it("strips a trailing slash the same as a normal path (path.basename semantics)", () => {
    expect(deriveDomain(agent({ id: "x", workspace: "/teams/development/" }))).toBe("development");
  });
});

describe("deriveHostMember", () => {
  it("the coordinator gets role planner, source host, and no domain field", () => {
    const member = deriveHostMember(agent({ id: "atlas", workspace: "/teams/workspace-marketing" }), {
      coordinator: true,
      takenDomains: new Set(),
    });
    expect(member).toEqual({ id: "atlas", source: "host", role: "planner" });
    expect("domain" in member).toBe(false);
  });

  it("a specialist gets role member, source host, and the derived domain", () => {
    const member = deriveHostMember(agent({ id: "vale", workspace: "/teams/support-desk" }), {
      coordinator: false,
      takenDomains: new Set(),
    });
    expect(member).toEqual({ id: "vale", source: "host", role: "member", domain: "support-desk" });
  });

  it("falls back to the agent id when the derived domain is already taken", () => {
    const member = deriveHostMember(agent({ id: "rue", workspace: "/teams/support-desk" }), {
      coordinator: false,
      takenDomains: new Set(["support-desk"]),
    });
    expect(member).toEqual({ id: "rue", source: "host", role: "member", domain: "rue" });
  });

  it("an untaken domain is unaffected by unrelated entries in takenDomains", () => {
    const member = deriveHostMember(agent({ id: "quill", workspace: "/teams/development" }), {
      coordinator: false,
      takenDomains: new Set(["support-desk", "marketing"]),
    });
    expect(member).toEqual({ id: "quill", source: "host", role: "member", domain: "development" });
  });
});
