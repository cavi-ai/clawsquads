// Which build of the plugin is running: the package version plus the commit `pnpm build` stamped into
// dist/build-info.json (scripts/write-build-info.mjs). Read once; an unstamped dist (a bare `tsc`)
// still reports its package version, with commit "unknown".
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type BuildInfo = {
  name: string;
  version: string;
  commit: string;
  dirty: boolean;
  builtAt?: string;
};

export type GatewayBuild = { build: BuildInfo } | { unreachable: string };
export const GATEWAY_BUILD_ARGS = ["gateway", "call", "clawsquads.squad.status", "--params", "{}", "--json"] as const;

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    // No readable build file: the caller reports no build info.
    return undefined;
  }
}

/** Reads the stamp from `distRoot` (the directory holding build-info.json and, one level up, package.json). */
export function readBuildInfo(distRoot: string): BuildInfo {
  const stamp = readJson(path.join(distRoot, "build-info.json"));
  const pkg = readJson(path.join(distRoot, "..", "package.json"));
  const str = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);
  return {
    name: str(stamp?.name) ?? str(pkg?.name) ?? "clawsquads",
    version: str(stamp?.version) ?? str(pkg?.version) ?? "0.0.0",
    commit: str(stamp?.commit) ?? "unknown",
    dirty: stamp?.dirty === true,
    ...(str(stamp?.builtAt) ? { builtAt: str(stamp?.builtAt) } : {}),
  };
}

/** A build read back from JSON, as the gateway reports it; undefined for anything else. */
export function parseBuildInfo(value: unknown): BuildInfo | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.version !== "string" || typeof raw.commit !== "string") return undefined;
  return {
    name: typeof raw.name === "string" ? raw.name : "clawsquads",
    version: raw.version,
    commit: raw.commit,
    dirty: raw.dirty === true,
    ...(typeof raw.builtAt === "string" ? { builtAt: raw.builtAt } : {}),
  };
}

/** `1.0.0 (75ab7237)`, `1.0.0 (75ab7237, dirty)`, or `1.0.0` for an unstamped build. */
export function formatBuildInfo(info: BuildInfo): string {
  if (info.commit === "unknown") return info.version;
  return `${info.version} (${info.commit}${info.dirty ? ", dirty" : ""})`;
}

export const sameBuild = (a: BuildInfo, b: BuildInfo): boolean => a.version === b.version && a.commit === b.commit && a.dirty === b.dirty && a.builtAt === b.builtAt;

/** Decode a successful squad status call from either CLI stream. */
export function parseGatewayBuildOutput(
  output: { stdout: string; stderr: string }, parseJson: <T>(text: string) => T | undefined,
): GatewayBuild {
  for (const stream of [output.stdout, output.stderr]) {
    const payload = parseJson<{ build?: unknown; squads?: unknown }>(stream);
    if (payload && Array.isArray(payload.squads)) {
      const build = parseBuildInfo(payload.build);
      return build ? { build } : { unreachable: "the squad status omitted valid build information" };
    }
  }
  return { unreachable: "its answer was not the squad status" };
}

let cached: BuildInfo | undefined;

/** This module sits at dist/src/build-info.js once built, so dist/ is one directory up. */
export function currentBuildInfo(): BuildInfo {
  cached ??= readBuildInfo(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
  return cached;
}
