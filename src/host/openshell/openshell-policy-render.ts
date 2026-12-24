// Renders least-privilege OpenShell 0.1.12 YAML policies for squad members and tool-scoped ephemeral
// profiles, and names where they live.
import path from "node:path";

import { resolveStateDir } from "../../../api.js";
import { backingAgentId, hasEphemeralBacking } from "../../profiles/ephemeral/ephemeral-backing.js";
import {
  listFirstClassMembers,
  type OpenShellLandlockMode,
  type OpenShellNetworkPreset,
  type SquadEphemeral,
  type SquadFirstClassMember,
  type SquadManifest,
  type SquadOpenShellEndpoint,
  type SquadOpenShellPolicyConfig,
} from "../../manifest/squad-manifest.js";
import { resolveMemberWorkspace } from "../../squad/lifecycle/squad-plan.js";

const GUEST_MANAGED_ROOT_RE = /^\/(?:sandbox|agent)(?:\/|$)/;
const SAFE_UNQUOTED_POSIX_RE = /^\/[A-Za-z0-9._\/-]+$/;
const DEFAULT_READ_ONLY = ["/usr", "/lib", "/proc", "/dev/urandom", "/app", "/etc", "/var/log"] as const;
const DEFAULT_READ_WRITE = ["/sandbox", "/tmp", "/dev/null"] as const;

export type MemberOpenShellPolicy = {
  memberId: string;
  agentId: string;
  tier: "coordinator" | "specialist" | "ephemeral";
  networkMode: "none" | "restricted";
  presets: OpenShellNetworkPreset[];
  allowEndpoints: SquadOpenShellEndpoint[];
  networkPolicies: Record<string, unknown>;
  landlock: OpenShellLandlockMode;
  workspace: string;
  sharedMount: string;
  yaml: string;
};

export type MergedSquadOpenShellPolicy = {
  networkMode: "none" | "restricted";
  presets: OpenShellNetworkPreset[];
  allowEndpoints: SquadOpenShellEndpoint[];
  landlock: OpenShellLandlockMode;
  yaml: string;
};

function isFirstClass(member: SquadFirstClassMember | SquadEphemeral): member is SquadFirstClassMember {
  return "tier" in member;
}

function yamlStr(value: string): string {
  return JSON.stringify(value);
}

function dedupePresets(sources: Array<readonly OpenShellNetworkPreset[] | undefined>): OpenShellNetworkPreset[] {
  const out = new Set<OpenShellNetworkPreset>();
  for (const list of sources) {
    for (const preset of list ?? []) out.add(preset);
  }
  return [...out];
}

function dedupeEndpoints(sources: Array<readonly SquadOpenShellEndpoint[] | undefined>): SquadOpenShellEndpoint[] {
  const seen = new Set<string>();
  const out: SquadOpenShellEndpoint[] = [];
  for (const list of sources) {
    for (const ep of list ?? []) {
      const normalized: SquadOpenShellEndpoint = {
        host: ep.host.trim(),
        binaries: [...new Set(ep.binaries)].sort(),
        port: ep.port ?? 443,
        protocol: ep.protocol ?? "rest",
        access: ep.access ?? "read-only",
      };
      const key = JSON.stringify([normalized.host.toLowerCase(), normalized.port, normalized.protocol, normalized.access, normalized.binaries]);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(normalized);
    }
  }
  return out;
}

type NetworkPolicyEntry = {
  name?: string;
  endpoints: Array<Record<string, unknown>>;
  binaries: Array<{ path: string }>;
};

function binaries(...paths: string[]): Array<{ path: string }> {
  return paths.map((binary) => ({ path: binary }));
}

function restRules(...rules: Array<[method: string, path: string]>): Array<{ allow: { method: string; path: string } }> {
  return rules.map(([method, rulePath]) => ({ allow: { method, path: rulePath } }));
}

const PRESET_POLICIES: Record<OpenShellNetworkPreset, Record<string, NetworkPolicyEntry>> = {
  github: {
    github_git: {
      name: "github-git",
      endpoints: [{
        host: "github.com",
        port: 443,
        protocol: "rest",
        enforcement: "enforce",
        rules: restRules(["GET", "/**/info/refs*"], ["POST", "/**/git-upload-pack"]),
      }],
      binaries: binaries("/usr/bin/git"),
    },
    github_read: {
      name: "github-read",
      endpoints: [
        {
          host: "api.github.com",
          port: 443,
          protocol: "rest",
          enforcement: "enforce",
          rules: restRules(["GET", "/**"], ["HEAD", "/**"]),
        },
        { host: "raw.githubusercontent.com", port: 443 },
      ],
      binaries: binaries("/usr/bin/curl", "/usr/bin/gh", "/usr/bin/git"),
    },
  },
  npm: {
    npm: {
      name: "npm",
      endpoints: [{ host: "registry.npmjs.org", port: 443 }],
      binaries: binaries("/usr/bin/node", "/usr/bin/npm"),
    },
  },
  pypi: {
    pypi: {
      name: "pypi",
      endpoints: [{ host: "pypi.org", port: 443 }, { host: "files.pythonhosted.org", port: 443 }],
      binaries: binaries("/sandbox/.venv/bin/python3", "/usr/bin/python3"),
    },
  },
};

/** The object held under `network_policies`; empty when nothing is allowed. */
export function memberNetworkPolicies(
  presets: readonly OpenShellNetworkPreset[],
  allowEndpoints: readonly SquadOpenShellEndpoint[],
): Record<string, unknown> {
  const out: Record<string, NetworkPolicyEntry> = {};
  for (const preset of presets) Object.assign(out, structuredClone(PRESET_POLICIES[preset]));
  allowEndpoints.forEach((ep, index) => {
    out[`custom_egress_${index + 1}`] = {
      endpoints: [{ host: ep.host, port: ep.port, protocol: ep.protocol, enforcement: "enforce", access: ep.access }],
      binaries: binaries(...ep.binaries),
    };
  });
  return out;
}

/** Block-style YAML for nested objects and arrays of objects. */
function yamlLines(value: object, indent: number): string[] {
  const pad = " ".repeat(indent);
  if (Array.isArray(value)) {
    return value.flatMap((item: object) => {
      const [first, ...rest] = yamlLines(item, indent + 2);
      return [`${pad}- ${first!.slice(indent + 2)}`, ...rest];
    });
  }
  return Object.entries(value).flatMap(([key, entry]) => {
    if (typeof entry === "object") return [`${pad}${key}:`, ...yamlLines(entry as object, indent + 2)];
    // A single-label host such as "true" or "null" must stay a string in YAML.
    const plain = typeof entry !== "string" || (key !== "host" && /^[A-Za-z][A-Za-z0-9_-]*$/.test(entry));
    return [`${pad}${key}: ${plain ? String(entry) : yamlStr(entry as string)}`];
  });
}

function renderPolicyYaml(params: {
  header: string;
  sharedMount: string;
  landlock: OpenShellLandlockMode;
  presets: OpenShellNetworkPreset[];
  allowEndpoints: SquadOpenShellEndpoint[];
}): string {
  const sharedMount = path.posix.normalize(params.sharedMount);
  const readWrite: string[] = [...DEFAULT_READ_WRITE];
  if (GUEST_MANAGED_ROOT_RE.test(sharedMount) && !readWrite.includes(sharedMount)) {
    readWrite.push(SAFE_UNQUOTED_POSIX_RE.test(sharedMount) ? sharedMount : yamlStr(sharedMount));
  }
  const lines: string[] = [
    params.header,
    "# OpenShell 0.1.12 container-scoped policy (deny-by-default egress).",
    "version: 1",
    "filesystem_policy:",
    "  include_workdir: true",
    "  read_only:",
    ...DEFAULT_READ_ONLY.map((p) => `    - ${p}`),
    "  read_write:",
    ...readWrite.map((p) => `    - ${p}`),
    "landlock:",
    `  compatibility: ${params.landlock}`,
    "process:",
    "  run_as_user: sandbox",
    "  run_as_group: sandbox",
  ];

  const network = memberNetworkPolicies(params.presets, params.allowEndpoints);
  if (!Object.keys(network).length) {
    lines.push("network_policies: {}");
  } else {
    lines.push("network_policies:", ...yamlLines(network, 2));
  }

  return lines.join("\n") + "\n";
}

function mergeConfigs(
  ...configs: Array<SquadOpenShellPolicyConfig | undefined>
): { presets: OpenShellNetworkPreset[]; allowEndpoints: SquadOpenShellEndpoint[]; networkMode: "none" | "restricted" } {
  const presets = dedupePresets(configs.map((c) => c?.presets));
  const allowEndpoints = dedupeEndpoints(configs.map((c) => c?.allowEndpoints));
  return {
    presets,
    allowEndpoints,
    networkMode: presets.length || allowEndpoints.length ? "restricted" : "none",
  };
}

/** Where generated policies live: the plugin's state directory, outside every folder a member can write. */
export function openShellPolicyRoot(stateDir: string = resolveStateDir()): string {
  return path.join(stateDir, "clawsquads", "openshell");
}

/** Absolute directory where generated OpenShell policies are materialized for a squad. */
export function squadPoliciesDir(squadId: string, root: string = openShellPolicyRoot()): string {
  return path.join(root, squadId);
}

/** Absolute path for one member or ephemeral's generated OpenShell policy YAML. */
export function memberPolicyPath(squadId: string, memberId: string, root?: string): string {
  return path.join(squadPoliciesDir(squadId, root), "members", `${memberId}.yaml`);
}

/** Absolute path for the merged squad-level OpenShell policy YAML. */
export function mergedSquadPolicyPath(squadId: string, root?: string): string {
  return path.join(squadPoliciesDir(squadId, root), "squad-policy.yaml");
}

/** The policy every new sandbox starts with: no network access. */
export function renderBaselineOpenShellPolicy(landlock: OpenShellLandlockMode = "best_effort"): string {
  return renderPolicyYaml({
    header: "# Generated by clawsquads (baseline: no network access).",
    sharedMount: "/sandbox",
    landlock,
    presets: [],
    allowEndpoints: [],
  });
}

export function baselinePolicyPath(root: string = openShellPolicyRoot(), landlock: OpenShellLandlockMode = "best_effort"): string {
  return path.join(root, landlock === "hard_requirement" ? "baseline-strict.yaml" : "baseline.yaml");
}

/** OpenShell fixes Landlock at creation. A shared baseline must meet the strictest role's requirement. */
export function requiredLandlock(manifest: SquadManifest): OpenShellLandlockMode {
  return manifest.sandbox.openshellPolicy?.landlock === "hard_requirement" ||
    [...listFirstClassMembers(manifest), ...manifest.ephemerals].some((m) => m.openshellPolicy?.landlock === "hard_requirement")
    ? "hard_requirement" : "best_effort";
}

/**
 * Generates a least-privilege OpenShell 0.1.12 policy YAML document for one squad member or
 * ephemeral. Uses container paths only (never host workspace paths) so Landlock rules validate
 * and apply cleanly inside OpenShell sandboxes.
 */
export function generateMemberOpenShellPolicy(
  manifest: SquadManifest,
  member: SquadFirstClassMember | SquadEphemeral,
): MemberOpenShellPolicy {
  const tier = isFirstClass(member) ? member.tier : "ephemeral";
  const agentId = isFirstClass(member) ? member.id : backingAgentId(manifest.id, member.id);
  const workspace = resolveMemberWorkspace(manifest, agentId);
  const sharedMount = manifest.sharedMount;
  const merged = mergeConfigs(manifest.sandbox.openshellPolicy, member.openshellPolicy);
  const landlock: OpenShellLandlockMode =
    manifest.sandbox.openshellPolicy?.landlock === "hard_requirement" ? "hard_requirement"
      : member.openshellPolicy?.landlock ?? "best_effort";

  return {
    memberId: member.id,
    agentId,
    tier,
    networkMode: merged.networkMode,
    presets: merged.presets,
    allowEndpoints: merged.allowEndpoints,
    networkPolicies: memberNetworkPolicies(merged.presets, merged.allowEndpoints),
    landlock,
    workspace,
    sharedMount,
    yaml: renderPolicyYaml({
      header: `# Generated by clawsquads for squad ${manifest.id} (${tier}: ${member.id}).`,
      sharedMount,
      landlock,
      presets: merged.presets,
      allowEndpoints: merged.allowEndpoints,
    }),
  };
}

/** Only profiles with an actual execution identity can receive an independent policy. */
export function generateSquadOpenShellPolicies(manifest: SquadManifest): MemberOpenShellPolicy[] {
  const standing = listFirstClassMembers(manifest).map((m) => generateMemberOpenShellPolicy(manifest, m));
  const ephemerals = manifest.ephemerals
    .filter(hasEphemeralBacking)
    .map((e) => generateMemberOpenShellPolicy(manifest, e));
  return [...standing, ...ephemerals];
}

/** Generates one merged squad-wide OpenShell policy covering every member and tool-scoped ephemeral. */
export function generateMergedSquadOpenShellPolicy(manifest: SquadManifest): MergedSquadOpenShellPolicy {
  const policies = generateSquadOpenShellPolicies(manifest);
  const merged = mergeConfigs(
    manifest.sandbox.openshellPolicy,
    ...policies.map((p) => ({ presets: p.presets, allowEndpoints: p.allowEndpoints })),
  );
  const landlock = requiredLandlock(manifest);
  return {
    networkMode: merged.networkMode,
    presets: merged.presets,
    allowEndpoints: merged.allowEndpoints,
    landlock,
    yaml: renderPolicyYaml({
      header: `# Generated by clawsquads for squad ${manifest.id} (merged squad policy).`,
      sharedMount: manifest.sharedMount,
      landlock,
      presets: merged.presets,
      allowEndpoints: merged.allowEndpoints,
    }),
  };
}
