import { describe, expect, it } from "vitest";

import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { DIRECTOR_ORCHESTRATOR_TOOLS } from "../../src/profiles/director-profiles.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";

function manifest(overrides: Record<string, unknown> = {}): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-guards",
    sharedDir: "/srv/squads/squad-guards/shared",
    privateRoot: "/srv/squads/squad-guards/private",
    coordinator: {
      id: "lead",
      role: "planner",
      tools: { allow: [...DIRECTOR_ORCHESTRATOR_TOOLS] },
      identity: { emoji: "🧭" },
    },
    specialists: [
      { id: "builder", role: "builder", domain: "delivery", identity: { emoji: "🔨" } },
      { id: "checker", role: "reviewer", domain: "review", identity: { emoji: "🔍" } },
    ],
    ephemerals: [],
    sandbox: { enabled: true },
    ...overrides,
  });
  if (!result.ok) throw new Error(`fixture invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

const byCode = (m: SquadManifest, code: string, ctx = {}) =>
  runSquadDoctor(m, ctx).findings.filter((f) => f.code === code);

describe("team-setup doctor guards", () => {
  it("catches all of Bobby's 14-specialist failure modes in one pass", () => {
    const ephemerals = Array.from({ length: 14 }, (_, i) => {
      const id = `spec-${String(i + 1).padStart(2, "0")}`;
      const base: Record<string, unknown> = {
        id,
        role: `specialist-${i + 1}`,
        model: "anthropic/claude-sonnet-4-6",
        purpose: `Handle lane ${id}`,
      };
      // Only 1 of 14 sets a valid positive timeout; spec-02 sets 0 (invalid) and 12 omit it.
      if (i === 0) base.runTimeoutSeconds = 300;
      if (i === 1) base.runTimeoutSeconds = 0;
      // Prose skill references with 0/14 explicit skills[] bindings.
      if (i === 0) base.purpose = "Follow skills/build-app/SKILL.md for builds";
      if (i === 2) base.persona = "Consult the release skill file before shipping.";
      if (i === 4) base.purpose = "Use skills/qa-checklist when auditing diffs";
      return base;
    });

    // Only 8 of 14 ephemerals are referenced (leaving spec-09..spec-14 orphaned).
    const workflow = {
      id: "main-flow",
      steps: [
        { id: "s1", title: "Step 1", runner: "builder", ephemeral: "spec-01" },
        { id: "s2", title: "Step 2", runner: "builder", ephemeral: "spec-02", needs: ["s1"] },
        { id: "s3", title: "Step 3", runner: "builder", ephemeral: "spec-03", needs: ["s2"] },
        { id: "s4", title: "Step 4", runner: "builder", ephemeral: "spec-04", needs: ["s3"] },
        { id: "s5", title: "Step 5", runner: "spec-05", needs: ["s4"] },
        { id: "s6", title: "Step 6", runner: "spec-06", needs: ["s5"] },
        { id: "s7", title: "Step 7", runner: "checker", ephemeral: "spec-07", needs: ["s6"] },
        { id: "s8", title: "Step 8", runner: "checker", ephemeral: "spec-08", needs: ["s7"] },
      ],
    };

    const m = manifest({ ephemerals, workflows: [workflow] });
    const result = runSquadDoctor(m);

    // Every new guard is a warning (does not fail hard on its own).
    expect(result.ok).toBe(true);

    // 0/14 tools declared.
    const missingTools = result.findings.filter((f) => f.code === "ephemeral-missing-tools");
    expect(missingTools).toHaveLength(14);
    expect(missingTools.every((f) => f.severity === "warn")).toBe(true);
    expect(missingTools[0]).toMatchObject({ path: "ephemerals.0.tools" });
    expect(missingTools[13]).toMatchObject({ path: "ephemerals.13.tools" });

    // 1/14 valid timeout -> 13 warnings (12 omitted + 1 set to 0).
    const missingTimeout = result.findings.filter((f) => f.code === "ephemeral-missing-timeout");
    expect(missingTimeout).toHaveLength(13);
    expect(missingTimeout.map((f) => f.path)).not.toContain("ephemerals.0.runTimeoutSeconds");
    expect(missingTimeout.map((f) => f.path)).toContain("ephemerals.1.runTimeoutSeconds");

    // 3 prose-only skill references with 0/14 bound skills[].
    const proseSkills = result.findings.filter((f) => f.code === "ephemeral-prose-skill-unbound");
    expect(proseSkills.map((f) => f.path)).toEqual([
      "ephemerals.0.skills",
      "ephemerals.2.skills",
      "ephemerals.4.skills",
    ]);

    // 6/14 orphaned specialists (spec-09 through spec-14).
    const unreferenced = result.findings.filter((f) => f.code === "ephemeral-unreferenced-workflow");
    expect(unreferenced.map((f) => f.path)).toEqual([
      "ephemerals.8",
      "ephemerals.9",
      "ephemerals.10",
      "ephemerals.11",
      "ephemerals.12",
      "ephemerals.13",
    ]);

    // 0 projects registered.
    expect(result.findings.filter((f) => f.code === "squad-no-projects")).toEqual([
      expect.objectContaining({ severity: "warn", path: "projects" }),
    ]);

    // >8 ephemerals roster bloat.
    expect(result.findings.filter((f) => f.code === "ephemeral-roster-bloat")).toEqual([
      expect.objectContaining({
        severity: "warn",
        path: "ephemerals",
        message: expect.stringContaining("14 ephemeral profiles"),
      }),
    ]);
  });

  it("clears every team-setup warning on a properly configured team", () => {
    const m = manifest({
      projects: [{ id: "app", path: "/work/app" }],
      ephemerals: [
        {
          id: "coder",
          role: "implementer",
          purpose: "Follow skills/build-app/SKILL.md inside the app repo",
          model: "anthropic/claude-sonnet-4-6",
          tools: { allow: ["read", "write", "edit", "exec"] },
          skills: ["skills/build-app/SKILL.md"],
          runTimeoutSeconds: 600,
        },
        {
          id: "auditor",
          role: "verifier",
          purpose: "Independently run checks and verify negative isolation cases",
          model: "anthropic/claude-sonnet-4-6",
          tools: { allow: ["read", "exec"] },
          runTimeoutSeconds: 300,
        },
      ],
      workflows: [
        {
          id: "ship",
          steps: [
            { id: "build", title: "Build candidate", runner: "builder", ephemeral: "coder" },
            { id: "verify", title: "Verify candidate", runner: "checker", ephemeral: "auditor", needs: ["build"] },
          ],
        },
      ],
    });

    const result = runSquadDoctor(m);
    expect(result).toEqual({ ok: true, findings: [] });
  });

  it("respects boundary conditions for each new warning rule", () => {
    // tools.deny alone counts as a declared tool policy.
    const denyOnly = manifest({
      ephemerals: [{
        id: "reader",
        purpose: "skilled reviewer whose skills include triage",
        model: "anthropic/claude-sonnet-4-6",
        tools: { deny: ["exec"] },
        runTimeoutSeconds: 120,
      }],
    });
    expect(byCode(denyOnly, "ephemeral-missing-tools")).toEqual([]);
    expect(byCode(denyOnly, "ephemeral-prose-skill-unbound")).toEqual([]);
    expect(byCode(denyOnly, "ephemeral-missing-timeout")).toEqual([]);
    expect(byCode(denyOnly, "ephemeral-unreferenced-workflow")).toEqual([]);
    expect(byCode(denyOnly, "squad-no-projects")).toEqual([]);

    // 3 ephemerals with 0 workflows triggers squad-no-projects; 8 ephemerals does not trigger bloat, 9 does.
    const mkEph = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        id: `e-${i + 1}`,
        purpose: "Scoped task lane",
        model: "anthropic/claude-sonnet-4-6",
        tools: { allow: ["read"] },
        runTimeoutSeconds: 60,
      }));
    const eight = manifest({ ephemerals: mkEph(8) });
    expect(byCode(eight, "squad-no-projects")).toHaveLength(1);
    expect(byCode(eight, "ephemeral-roster-bloat")).toEqual([]);
    expect(byCode(eight, "ephemeral-unreferenced-workflow")).toEqual([]);

    const nine = manifest({ ephemerals: mkEph(9) });
    expect(byCode(nine, "ephemeral-roster-bloat")).toHaveLength(1);
  });

  it("reports a named skill missing from an otherwise populated binding list", () => {
    const profile = { id: "reader", purpose: "Follow skills/release/SKILL.md", skills: ["skills/triage/SKILL.md"] };
    expect(byCode(manifest({ ephemerals: [profile] }), "ephemeral-prose-skill-unbound")).toEqual([
      expect.objectContaining({ message: expect.stringContaining("skills/release/SKILL.md") }),
    ]);
    expect(byCode(manifest({ ephemerals: [{ ...profile, skills: [...profile.skills, "./skills/release/SKILL.md"] }] }),
      "ephemeral-prose-skill-unbound")).toEqual([]);
  });

  it("accepts authorized sharedMembers in workflow-unknown-runner and board-sync, while rejecting unknown ids", () => {
    const withShared = manifest({
      sharedMembers: [{ id: "orion-lead", homeSquad: "dev", role: "advisor" }],
      projects: [{ id: "app", path: "/work/app" }],
      workflows: [
        {
          id: "cross-team",
          steps: [
            { id: "consult", title: "Consult Orion", runner: "orion-lead" },
            { id: "build", title: "Build", runner: "builder", needs: ["consult"] },
          ],
        },
      ],
    });

    expect(byCode(withShared, "workflow-unknown-runner")).toEqual([]);
    expect(
      byCode(withShared, "board-sync", {
        board: { exists: true, name: "squad-guards", cardAssignees: ["orion-lead", "builder"] },
      }),
    ).toEqual([]);

    const withUnknown = manifest({
      sharedMembers: [{ id: "orion-lead", homeSquad: "dev" }],
      projects: [{ id: "app", path: "/work/app" }],
      workflows: [
        {
          id: "cross-team",
          steps: [{ id: "consult", title: "Consult ghost", runner: "phantom-runner" }],
        },
      ],
    });

    expect(byCode(withUnknown, "workflow-unknown-runner")).toEqual([
      expect.objectContaining({
        code: "workflow-unknown-runner",
        severity: "error",
        path: "workflows.0.steps.0.runner",
        message: expect.stringContaining('"phantom-runner"'),
      }),
    ]);
    expect(
      byCode(withUnknown, "board-sync", {
        board: { exists: true, name: "squad-guards", cardAssignees: ["orion-lead", "phantom-assignee"] },
      }),
    ).toEqual([
      expect.objectContaining({
        code: "board-sync",
        severity: "warn",
        message: expect.stringContaining('"phantom-assignee"'),
      }),
    ]);
  });
});
