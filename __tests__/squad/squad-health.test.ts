import { runDoctorLintChecks } from "openclaw/plugin-sdk/health";
import { defaultRuntime } from "openclaw/plugin-sdk/runtime-env";
import { describe, expect, it } from "vitest";

import type { HostAgent } from "../../src/host/host-roster.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { DIRECTOR_ORCHESTRATOR_TOOLS } from "../../src/profiles/director-profiles.js";
import { createSquadHealthChecks, type SquadHealthDeps, type SquadHealthTarget } from "../../src/squad/health/squad-health.js";
import { SQUAD_METHOD } from "../../src/squad/squad-method.js";

/** A squad the method fully approves; each case below breaks one rule. */
function squad(id: string, overrides: Record<string, unknown> = {}): SquadHealthTarget {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id,
    sharedDir: `/srv/squads/${id}/shared`,
    privateRoot: `/srv/squads/${id}/private`,
    coordinator: {
      id: "atlas", role: "planner", identity: { emoji: "🧭" },
      tools: { allow: [...DIRECTOR_ORCHESTRATOR_TOOLS] },
    },
    specialists: [
      { id: "vale", role: "builder", domain: "delivery", identity: { emoji: "🔨" } },
      { id: "rue", role: "reviewer", domain: "review", identity: { emoji: "🔍" } },
    ],
    ephemerals: [{
      id: "scout",
      purpose: "read-only survey",
      model: "anthropic/claude-sonnet-4-6",
      tools: { allow: ["read"] },
      runTimeoutSeconds: 120,
      identity: { emoji: "🛰️" },
    }],
    sandbox: { enabled: true },
    ...overrides,
  });
  if (!result.ok) throw new Error(`fixture invalid: ${result.errors.join("; ")}`);
  return { id, manifestPath: `/srv/squads/${id}/squad.json`, manifest: result.manifest };
}

const lint = (
  squads: SquadHealthTarget[],
  onlyIds: string[] = [],
  contextFor: SquadHealthDeps["contextFor"] = async () => ({}),
) =>
  runDoctorLintChecks(
    { mode: "lint", runtime: defaultRuntime, cfg: {}, env: {}, cwd: "/" },
    { checks: createSquadHealthChecks({ listSquads: () => squads, contextFor }), onlyIds },
  );

describe("squad health checks", () => {
  it("a squad the method approves passes every check", async () => {
    expect(await lint([squad("squad-alpha")])).toEqual({
      findings: [],
      checksRun: SQUAD_METHOD.length + 1,
      checksSkipped: 0,
    });
  });

  it("reports missing lead tool allowlists in the host lint adapter", async () => {
    const unbounded = squad("squad-alpha", {
      coordinator: { id: "atlas", role: "planner" },
      specialists: [{ id: "vale", role: "engineering lead", domain: "delivery" }],
    });
    const { findings } = await lint([unbounded], ["clawsquads/broad-lead-tools"]);
    expect(findings).toMatchObject([
      { severity: "warning", details: { field: "coordinator.tools.allow" } },
      { severity: "warning", details: { field: "specialists.0.tools.allow" } },
    ]);
  });

  it("reports a broken rule in the host's finding shape, under the rule's own check id", async () => {
    const broken = squad("squad-alpha", { coordinator: { id: "atlas", identity: { emoji: "🧭" } } });
    expect(await lint([broken], ["clawsquads/coordinator-role"])).toEqual({
      findings: [
        {
          checkId: "clawsquads/coordinator-role",
          severity: "error",
          message: "the coordinator has no role",
          source: "clawsquads",
          path: "/srv/squads/squad-alpha/squad.json",
          target: "squad-alpha",
          fixHint: 'set coordinator.role, e.g. "planner"',
          details: { field: "coordinator.role" },
        },
      ],
      checksRun: 1,
      checksSkipped: SQUAD_METHOD.length,
    });
  });

  it("checks every squad and names the one at fault", async () => {
    const beta = squad("squad-beta", {
      specialists: [
        { id: "nix", role: "builder", identity: { emoji: "🔨" } },
        { id: "ode", role: "reviewer", domain: "review", identity: { emoji: "🔍" } },
      ],
    });
    const { findings } = await lint([squad("squad-alpha"), beta], ["clawsquads/specialist-domain"]);
    expect(findings).toMatchObject([
      {
        checkId: "clawsquads/specialist-domain",
        severity: "error",
        target: "squad-beta",
        path: "/srv/squads/squad-beta/squad.json",
        details: { field: "specialists.0.domain" },
      },
    ]);
  });

  it("a rule that reads the host gets the squad's context", async () => {
    const hostAgents = [{ id: "vale" }] as HostAgent[];
    const { findings } = await lint([squad("squad-alpha")], ["clawsquads/id-collision"], async () => ({ hostAgents }));
    expect(findings.map((finding) => [finding.checkId, finding.severity, finding.target])).toEqual([
      ["clawsquads/id-collision", "error", "squad-alpha"],
    ]);
  });

  it("builds the host context once per squad across all checks", async () => {
    const built: string[] = [];
    await lint([squad("squad-alpha"), squad("squad-beta")], [], async (_manifest, manifestPath) => {
      built.push(manifestPath);
      return {};
    });
    expect(built).toEqual(["/srv/squads/squad-alpha/squad.json", "/srv/squads/squad-beta/squad.json"]);
  });

  it("an unparsed manifest is one error finding and the rules skip it", async () => {
    const broken: SquadHealthTarget = {
      id: "squad-bad",
      manifestPath: "/srv/squads/squad-bad/squad.json",
      manifest: null,
      parseError: "schemaVersion: expected 1",
    };
    expect((await lint([broken])).findings).toEqual([
      {
        checkId: "clawsquads/manifest-readable",
        severity: "error",
        message: "schemaVersion: expected 1",
        source: "clawsquads",
        path: "/srv/squads/squad-bad/squad.json",
        target: "squad-bad",
      },
    ]);
  });

  it("refreshes context across runs and evicts rejected promises", async () => {
    let calls = 0;
    let shouldFail = true;
    const target = squad("squad-alpha");
    const checks = createSquadHealthChecks({
      listSquads: () => [target],
      contextFor: async () => {
        calls += 1;
        if (shouldFail) throw new Error("transient host failure");
        return { hostAgents: calls === 2 ? ([{ id: "vale" }] as HostAgent[]) : [] };
      },
    });
    const run = () =>
      runDoctorLintChecks(
        { mode: "lint", runtime: defaultRuntime, cfg: {}, env: {}, cwd: "/" },
        { checks, onlyIds: ["clawsquads/id-collision"] },
      );

    const first = await run();
    expect(first.findings).toMatchObject([
      { checkId: "clawsquads/id-collision", message: "health check threw: transient host failure", severity: "error" },
    ]);
    shouldFail = false;
    const second = await run();
    expect(second.findings.map((f) => f.checkId)).toEqual(["clawsquads/id-collision"]);
    const third = await run();
    expect(third.findings).toEqual([]);
    expect(calls).toBe(3);
  });
});
