// `clawsquads doctor --lint`: the team method run by the host's own lint runner, so check ids,
// --only and --skip, severities and the exit code behave as in `openclaw doctor --lint`.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import path from "node:path";
import {
  exitCodeFromFindings,
  healthFindingMeetsSeverity,
  parseHealthFindingSeverity,
  runDoctorLintChecks,
  type HealthFinding,
} from "openclaw/plugin-sdk/health";
import { defaultRuntime } from "openclaw/plugin-sdk/runtime-env";

import { currentBuildInfo } from "../build-info.js";
import { readSquadManifest, SquadManifestError } from "../manifest/squad-manifest-file.js";
import { createSquadHealthChecks, type SquadHealthDeps, type SquadHealthTarget } from "../squad/health/squad-health.js";
import type { CliContext } from "./helpers.js";

export type DoctorLintOptions = { only?: string[]; skip?: string[]; severityMin?: string; json?: boolean };

export async function readSquadHealthTarget(manifestPath: string, squadId?: string): Promise<SquadHealthTarget> {
  try {
    const manifest = await readSquadManifest(manifestPath);
    return { id: manifest.id, manifestPath, manifest };
  } catch (error) {
    const message = formatErrorMessage(error);
    const details = error instanceof SquadManifestError ? error.errors : [];
    return {
      id: squadId ?? path.basename(path.dirname(manifestPath)),
      manifestPath,
      manifest: null,
      parseError: [message, ...details].join("; "),
    };
  }
}

export function formatHealthFinding(finding: HealthFinding): string {
  const target = finding.target ? ` ${finding.target}` : "";
  const fix = finding.fixHint ? ` (${finding.fixHint})` : "";
  return `${finding.severity} ${finding.checkId}${target}: ${finding.message}${fix}`;
}

export async function runSquadDoctorLint(
  cli: Pick<CliContext, "api" | "writeJson">,
  squads: SquadHealthTarget[],
  contextFor: SquadHealthDeps["contextFor"],
  opts: DoctorLintOptions,
): Promise<void> {
  const severityMin = parseHealthFindingSeverity(opts.severityMin ?? "warning");
  if (!severityMin) {
    throw new Error(`Invalid --severity-min: ${opts.severityMin} (expected info, warning or error)`);
  }
  const result = await runDoctorLintChecks(
    { mode: "lint", runtime: defaultRuntime, cfg: cli.api.config, env: process.env, cwd: process.cwd() },
    {
      checks: createSquadHealthChecks({ listSquads: () => squads, contextFor }),
      onlyIds: opts.only ?? [],
      skipIds: opts.skip ?? [],
    },
  );
  const findings = result.findings.filter((finding) => healthFindingMeetsSeverity(finding, severityMin));
  const exitCode = exitCodeFromFindings(result.findings, severityMin);
  if (opts.json) {
    cli.writeJson({
      ok: exitCode === 0,
      checksRun: result.checksRun,
      checksSkipped: result.checksSkipped,
      findings,
      build: currentBuildInfo(),
    });
  } else {
    for (const finding of findings) cli.api.logger.info(formatHealthFinding(finding));
    cli.api.logger.info(
      `doctor --lint: ${result.checksRun} check(s) run over ${squads.length} squad(s), ${findings.length} finding(s)`,
    );
  }
  if (exitCode !== 0) process.exitCode = exitCode;
}
