import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  findEphemeralProfile,
  formatEphemeralProfiles,
  resolveEphemeralProfiles,
} from "../../src/profiles/ephemeral/ephemeral-profile.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { buildSquadRoster, formatSquadRoster } from "../../src/squad/squad-roster.js";
import { readSquadStatus } from "../../src/squad/health/squad-status.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";

function parsed(ephemerals: unknown[]): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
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
  purpose: "read-only survey of an unfamiliar codebase",
  model: "anthropic/sonnet-4.6",
  thinking: "low",
  isolation: "backing" as const,
  tools: { allow: ["read", "grep"], deny: ["write"] },
  skills: ["code-search"],
  sharedRoots: ["/srv/reference"],
  runTimeoutSeconds: 300,
};

describe("ephemeral profiles", () => {
  it("routes a tools.allow profile to its backing agent with skills materialized; roots stay declared", () => {
    const [profile] = resolveEphemeralProfiles(parsed([scout]));
    // runTimeoutSeconds is a documented spawn parameter, so it is applied, not pending.
    expect(profile?.applied).toEqual({
      agentId: "squad-alpha-eph-scout",
      model: "anthropic/sonnet-4.6",
      thinking: "low",
      runTimeoutSeconds: 300,
    });
    expect(profile?.workspaceSkills).toEqual(["code-search"]);
    expect(profile?.requiresProfileSupport).toEqual({
      sharedRoots: [
        path.resolve("/srv/squads/alpha/shared"),
        path.resolve("/srv/reference"),
      ],
    });
  });

  it("rejects an independent network grant without a backing agent", () => {
    const squad = parsed([{ id: "fetcher", purpose: "survey", openshellPolicy: { presets: ["npm"] } }]);
    expect(runSquadDoctor(squad).findings).toContainEqual(expect.objectContaining({ code: "ephemeral-unenforced", severity: "error" }));
  });

  it("enforces skills and persona at runtime on a profile without a backing agent", () => {
    const [profile] = resolveEphemeralProfiles(
      parsed([{ id: "unbacked", purpose: "survey", skills: ["code-search"], persona: "Stay concise." }]),
    );
    expect(profile?.applied.agentId).toBeUndefined();
    expect(profile?.workspaceSkills).toBeUndefined();
    expect(profile?.runtimeSkills).toEqual(["code-search"]);
    expect(profile?.runtimePersona).toBe(true);
    expect(profile?.requiresProfileSupport.skills).toBeUndefined();
    expect(profile?.requiresProfileSupport.persona).toBeUndefined();
  });

  it("derives applied.thinking from effort when thinking is omitted, and lets explicit thinking win", () => {
    const [derived, explicit] = resolveEphemeralProfiles(
      parsed([
        { id: "derived", purpose: "deep check", effort: "xhigh" },
        { id: "explicit", purpose: "fast check", effort: "xhigh", thinking: "low" },
      ]),
    );
    expect(derived?.applied.thinking).toBe("xhigh");
    expect(explicit?.applied.thinking).toBe("low");
  });

  it("enforces tools.deny at runtime without a backing agent and spawns as the caller", () => {
    const [profile] = resolveEphemeralProfiles(parsed([{ id: "scout", purpose: "survey", tools: { deny: ["write"] } }]));
    expect(profile?.applied.agentId).toBeUndefined();
    expect(profile?.runtimeTools).toEqual({ deny: ["write"] });
    expect(profile?.requiresProfileSupport.toolsDeny).toBeUndefined();
  });

  it("never reports a run timeout as unenforceable", () => {
    const [profile] = resolveEphemeralProfiles(
      parsed([{ id: "capped", purpose: "bounded run", runTimeoutSeconds: 45 }]),
    );
    expect(profile?.applied.runTimeoutSeconds).toBe(45);
    expect(profile?.requiresProfileSupport).not.toHaveProperty("runTimeoutSeconds");
  });

  it("reports nothing pending for a profile that only sets model and thinking", () => {
    const [profile] = resolveEphemeralProfiles(
      parsed([{ id: "quick", purpose: "one-shot rewrite", model: "anthropic/haiku-4.5" }]),
    );
    expect(profile?.applied).toEqual({ model: "anthropic/haiku-4.5" });
    expect(profile?.requiresProfileSupport.toolsAllow).toBeUndefined();
    expect(profile?.requiresProfileSupport.skills).toBeUndefined();
    // The squad shared root is always carried, so it is the one pending field here.
    expect(profile?.requiresProfileSupport.sharedRoots).toEqual([
      path.resolve("/srv/squads/alpha/shared"),
    ]);
  });

  it("does not imply private notes need the squad share and reports explicit extra roots", () => {
    const notes = { id: "notes", purpose: "Continuity", owner: "member-one", memory: "private",
      tools: { allow: ["memory_search", "memory_get", "write"] } };
    expect(findEphemeralProfile(parsed([notes]), "notes")?.requiresProfileSupport).toEqual({});
    const withRoot = parsed([{ ...notes, sharedRoots: ["/srv/reference"] }]);
    expect(findEphemeralProfile(withRoot, "notes")?.requiresProfileSupport.sharedRoots).toEqual([path.resolve("/srv/reference")]);
  });

  it("finds a profile by id and reports unknown ids as absent", () => {
    const manifest = parsed([scout]);
    expect(findEphemeralProfile(manifest, "scout")?.id).toBe("scout");
    expect(findEphemeralProfile(manifest, " scout ")?.id).toBe("scout");
    expect(findEphemeralProfile(manifest, "ghost")).toBeUndefined();
  });

  it("resolves nothing for a squad that declares no ephemerals", () => {
    expect(resolveEphemeralProfiles(parsed([]))).toEqual([]);
  });

  it("identifies how to spawn a profile without making workspace claims", () => {
    const text = formatEphemeralProfiles(resolveEphemeralProfiles(parsed([scout])));
    expect(text).toContain("scout");
    expect(text).toContain('Start one with sessions_spawn and label "eph:<id>"');
    expect(text).toContain("Standing members own Workboard cards");
    expect(text).not.toContain("no workspace");
    expect(text).toContain("anthropic/sonnet-4.6");
  });

  it("says so plainly when there are no profiles", () => {
    expect(formatEphemeralProfiles([])).toContain("no ephemeral profiles");
  });
});

describe("roster separation", () => {
  it("keeps ephemerals out of the standing member list", () => {
    const roster = buildSquadRoster(parsed([scout]), "member-two");
    expect(roster.members.map((member) => member.id)).toEqual(["member-one", "member-two"]);
    expect(roster.ephemerals.map((profile) => profile.id)).toEqual(["scout"]);
  });

  it("surfaces tier and domain for standing members", () => {
    const roster = buildSquadRoster(parsed([]), "member-two");
    expect(roster.members[0]?.tier).toBe("coordinator");
    expect(roster.members[1]?.tier).toBe("specialist");
    expect(roster.members[1]?.domain).toBe("delivery");
  });

  it("describes standing members and spawnable profiles in one result", () => {
    const text = formatSquadRoster(buildSquadRoster(parsed([scout]), "member-one"));
    expect(text).toContain("standing member");
    expect(text).toContain("member-one (you) — coordinator");
    expect(text).toContain("[domain: delivery]");
    expect(text).toContain("scout");
  });
});

describe("status reporting", () => {
  it("lists ephemeral ids and does not treat their absence as incomplete", async () => {
    const status = await readSquadStatus(parsed([scout]));
    expect(status.ephemerals).toEqual(["scout"]);
    expect(status.members.map((member) => member.id)).toEqual(["member-one", "member-two"]);
    // Readiness is driven by standing members only; a declared ephemeral owns no path, so it can
    // never hold the squad back; only the standing members' installation is pending.
    expect(status.installed).toBe(false);
  });
});
