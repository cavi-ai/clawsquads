// `clawsquads doctor --all`: the install checks, then the team method over every squad, in one table.
// The checks run through the host's lint runner, so check ids, --only and --skip behave as in doctor --lint.
import {
  healthFindingMeetsSeverity,
  parseHealthFindingSeverity,
  runDoctorLintChecks,
  type HealthCheck,
  type HealthFinding,
} from "openclaw/plugin-sdk/health";
import { defaultRuntime } from "openclaw/plugin-sdk/runtime-env";

import { currentBuildInfo } from "../build-info.js";
import { createInstallHealthChecks, type InstallHealthDeps } from "../squad/lifecycle/install-checks.js";
import { createSquadHealthChecks, squadHealthCheckId, type SquadHealthDeps, type SquadHealthTarget } from "../squad/health/squad-health.js";
import type { DoctorLintOptions } from "./doctor-lint.js";
import type { CliContext } from "./helpers.js";

export type DoctorAllOptions = DoctorLintOptions & { fix?: boolean };

export type DoctorFix = { checkId: string; changes: string[] };

const SEVERITY_ORDER: Record<HealthFinding["severity"], number> = { error: 0, warning: 1, info: 2 };
/** Host flags are facts about the install: --all reports each through its install check, under either id. */
const INSTALL_CHECK_OF = new Map([
  [squadHealthCheckId("hooks-consent-missing"), squadHealthCheckId("hooks-consent")],
  [squadHealthCheckId("prompt-brief-blocked"), squadHealthCheckId("prompt-brief")],
]);
const installId = (id: string): string => INSTALL_CHECK_OF.get(id) ?? id;

/** Findings as aligned columns, the worst first; a finding's fix sits on the line under it. */
export function findingsTable(findings: readonly HealthFinding[]): string[] {
  if (!findings.length) return [];
  const sorted = [...findings].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  const head = ["Severity", "Check", "Where", "Finding"];
  const rows = sorted.map((finding) => [finding.severity, finding.checkId, finding.target ?? "", finding.message.replace(/\s+/g, " ").trim()]);
  const widths = [0, 1, 2].map((column) => Math.max(head[column]!.length, ...rows.map((row) => row[column]!.length)));
  const line = (cells: readonly string[]): string =>
    cells
      .map((cell, column) => (column < 3 ? cell.padEnd(widths[column]!) : cell))
      .join("  ")
      .trimEnd();
  const indent = " ".repeat(widths[0]! + 2);
  return [line(head), ...sorted.flatMap((finding, index) => [line(rows[index]!), ...(finding.fixHint ? [`${indent}fix: ${finding.fixHint}`] : [])])];
}

function setConfigAt(draft: Record<string, unknown>, keys: readonly string[], value: unknown): void {
  let at = draft;
  keys.forEach((key, index) => {
    if (index === keys.length - 1) {
      at[key] = value;
      return;
    }
    const next = at[key];
    const child = next && typeof next === "object" && !Array.isArray(next) ? (next as Record<string, unknown>) : {};
    at[key] = child;
    at = child;
  });
}

export async function runDoctorAll(
  cli: Pick<CliContext, "api" | "writeJson" | "mutateConfig">,
  parts: { squads: SquadHealthTarget[]; contextFor: SquadHealthDeps["contextFor"]; install: InstallHealthDeps },
  opts: DoctorAllOptions,
): Promise<void> {
  const severityMin = parseHealthFindingSeverity(opts.severityMin ?? "warning");
  if (!severityMin) {
    throw new Error(`Invalid --severity-min: ${opts.severityMin} (expected info, warning or error)`);
  }
  const checks: HealthCheck[] = [
    ...createInstallHealthChecks(parts.install),
    ...createSquadHealthChecks({ listSquads: () => parts.squads, contextFor: parts.contextFor }).filter((check) => !INSTALL_CHECK_OF.has(check.id)),
  ];
  const checkOrder = new Map(checks.map((check, index) => [check.id, index]));
  const context = { runtime: defaultRuntime, cfg: cli.api.config, env: process.env, cwd: process.cwd() };
  const result = await runDoctorLintChecks({ mode: "lint", ...context }, { checks, onlyIds: (opts.only ?? []).map(installId), skipIds: (opts.skip ?? []).map(installId) });
  /** The worst first; inside one severity the install checks, then the method's rules, each in its own order. */
  const ordered = result.findings
    .map((finding, index) => ({ finding, index }))
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.finding.severity] - SEVERITY_ORDER[b.finding.severity] ||
        (checkOrder.get(a.finding.checkId) ?? checks.length) - (checkOrder.get(b.finding.checkId) ?? checks.length) ||
        a.index - b.index,
    )
    .map((entry) => entry.finding);
  const fixes: DoctorFix[] = [];
  if (opts.fix) {
    const repairs: Array<{ checkId: string; repair: NonNullable<HealthCheck["repair"]>; findings: HealthFinding[] }> = [];
    for (const check of checks) {
      const found = ordered.filter((finding) => finding.checkId === check.id);
      if (!check.repair || !found.length) continue;
      const repair = await check.repair({ mode: "fix", ...context }, found);
      if (repair.status === "repaired" && repair.diffs?.some((diff) => diff.kind === "config" && diff.after !== undefined)) {
        repairs.push({ checkId: check.id, repair: check.repair, findings: found });
      }
    }
    if (repairs.length) {
      await cli.mutateConfig({
        mutate: async (draft) => {
          for (const entry of repairs) {
            const repair = await entry.repair({ mode: "fix", ...context, cfg: draft }, entry.findings);
            if (repair.status !== "repaired") continue;
            const sets = repair.diffs?.filter((diff) => diff.kind === "config" && diff.after !== undefined) ?? [];
            if (!sets.length) continue;
            for (const set of sets) {
              setConfigAt(draft as unknown as Record<string, unknown>, set.path.split("."), JSON.parse(set.after!) as unknown);
            }
            fixes.push({ checkId: entry.checkId, changes: [...repair.changes] });
          }
        },
      });
    }
  }
  const fixed = new Set(fixes.map((fix) => fix.checkId));
  const open = ordered.filter((finding) => !fixed.has(finding.checkId));
  const shown = open.filter((finding) => healthFindingMeetsSeverity(finding, severityMin));
  const errors = open.filter((finding) => finding.severity === "error").length;
  const warnings = open.filter((finding) => finding.severity === "warning").length;
  if (opts.json) {
    cli.writeJson({
      ok: errors === 0,
      checksRun: result.checksRun,
      checksSkipped: result.checksSkipped,
      squads: parts.squads.length,
      findings: shown,
      fixes,
      build: currentBuildInfo(),
    });
  } else {
    for (const fix of fixes) {
      for (const change of fix.changes) cli.api.logger.info(`fixed ${fix.checkId}: ${change}`);
    }
    for (const line of findingsTable(shown)) cli.api.logger.info(line);
    cli.api.logger.info(
      `doctor --all: ${result.checksRun} check(s) run over the install and ${parts.squads.length} squad(s): ${errors} error(s), ${warnings} warning(s)${fixes.length ? `, ${fixes.length} fixed` : ""}`,
    );
  }
  if (errors) process.exitCode = 1;
}
