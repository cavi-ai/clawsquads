// The team method in the host's Doctor contract (openclaw/plugin-sdk/health): one health check per
// method rule, run over every squad it is given.
import type { HealthCheck, HealthFinding } from "openclaw/plugin-sdk/health";

import type { SquadManifest } from "../../manifest/squad-manifest.js";
import { SQUAD_METHOD, type DoctorContext, type MethodRule } from "../squad-method.js";

export const SQUAD_HEALTH_SOURCE = "clawsquads";
export const SQUAD_MANIFEST_CHECK_ID = "clawsquads/manifest-readable";

export type SquadHealthTarget = {
  id: string;
  manifestPath: string;
  /** Null when the manifest did not parse; `parseError` says why. */
  manifest: SquadManifest | null;
  parseError?: string;
};

export type SquadHealthDeps = {
  listSquads: () => SquadHealthTarget[];
  /** What the rules may know about the host for one squad. Called once per squad per run. */
  contextFor: (manifest: SquadManifest, manifestPath: string) => Promise<DoctorContext>;
};

export function squadHealthCheckId(code: string): string {
  return `${SQUAD_HEALTH_SOURCE}/${code}`;
}

function sentence(summary: string): string {
  return `${summary.charAt(0).toUpperCase()}${summary.slice(1)}.`;
}

function manifestCheck(deps: SquadHealthDeps): HealthCheck {
  return {
    id: SQUAD_MANIFEST_CHECK_ID,
    kind: "plugin",
    source: SQUAD_HEALTH_SOURCE,
    description: "Every squad manifest parses.",
    async detect() {
      return deps.listSquads().flatMap((squad): HealthFinding[] =>
        squad.manifest
          ? []
          : [
              {
                checkId: SQUAD_MANIFEST_CHECK_ID,
                severity: "error",
                message: squad.parseError ?? "the manifest could not be read",
                source: SQUAD_HEALTH_SOURCE,
                path: squad.manifestPath,
                target: squad.id,
              },
            ],
      );
    },
  };
}

function ruleCheck(
  rule: MethodRule,
  deps: SquadHealthDeps,
  beginCheck: (checkId: string) => (manifest: SquadManifest, manifestPath: string) => Promise<DoctorContext>,
): HealthCheck {
  const id = squadHealthCheckId(rule.code);
  return {
    id,
    kind: "plugin",
    source: SQUAD_HEALTH_SOURCE,
    description: sentence(rule.summary),
    async detect() {
      const contextOf = beginCheck(id);
      const findings: HealthFinding[] = [];
      for (const squad of deps.listSquads()) {
        if (!squad.manifest) continue;
        const context = await contextOf(squad.manifest, squad.manifestPath);
        for (const finding of rule.check(squad.manifest, context)) {
          findings.push({
            checkId: id,
            severity: rule.severity === "error" ? "error" : "warning",
            message: finding.message,
            source: SQUAD_HEALTH_SOURCE,
            path: squad.manifestPath,
            target: squad.id,
            ...(finding.fix ? { fixHint: finding.fix } : {}),
            ...(finding.path ? { details: { field: finding.path } } : {}),
          });
        }
      }
      return findings;
    },
  };
}

/** The manifest check, then one check per method rule in table order. */
export function createSquadHealthChecks(deps: SquadHealthDeps): HealthCheck[] {
  let seen = new Set<string>();
  let contexts = new Map<string, { manifest: SquadManifest; promise: Promise<DoctorContext> }>();
  const beginCheck = (checkId: string): SquadHealthDeps["contextFor"] => {
    if (seen.has(checkId)) {
      seen = new Set([checkId]);
      contexts = new Map();
    } else {
      seen.add(checkId);
    }
    const batch = contexts;
    return (manifest, manifestPath) => {
      const cached = batch.get(manifestPath);
      if (cached && cached.manifest === manifest) return cached.promise;
      const promise = deps.contextFor(manifest, manifestPath).catch((error) => {
        if (batch.get(manifestPath)?.promise === promise) batch.delete(manifestPath);
        throw error;
      });
      batch.set(manifestPath, { manifest, promise });
      return promise;
    };
  };
  return [manifestCheck(deps), ...SQUAD_METHOD.map((rule) => ruleCheck(rule, deps, beginCheck))];
}
