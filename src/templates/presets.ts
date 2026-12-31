// Bundled squad presets. A preset is data — one JSON file per preset under <packageRoot>/presets —
// describing a squad's shape (members, domains, ephemerals, sandbox) without any install-specific
// paths. `clawsquads init --preset <name>` overlays the operator's id and directories and validates
// the result through the same parser as any hand-written manifest, so a preset can never produce a
// manifest the parser would reject.
import fs from "node:fs/promises";
import path from "node:path";
import { newSquadSandbox, squadWorkflowSchema, type SquadEphemeral, type SquadOpenShellPolicyConfig, type SquadWorkflow } from "../manifest/squad-manifest.js";
import { SQUAD_VERSION_DEFAULT } from "../manifest/squad-version.js";
import { resolvePackageDir } from "../package-dir.js";
import { applyPresetPortraits } from "./bundled-portraits.js";

export type PresetIdentity = { name?: string; emoji?: string; avatar?: string; theme?: string };

export type PresetMemberSource = {
  source?: "agent" | "template" | "host";
  template?: string;
  model?: string;
  tools?: { allow?: string[]; deny?: string[] };
  openshellPolicy?: SquadOpenShellPolicyConfig;
};

export type PresetSpecialist = PresetMemberSource & {
  id: string;
  role?: string;
  domain?: string;
  delegates?: string[];
  persona?: string;
  extraSharedRoots?: string[];
  identity?: PresetIdentity;
};

export type PresetUi = { skin?: string; dashboards?: string[] };

export type PresetShape = {
  /** Display name for squads created from this preset, unless the install names one. */
  name?: string;
  description?: string;
  /** High-level preset category (e.g. `engineering`, `marketing`, `media`, `research`). */
  category?: string;
  /** Domain tags used to match compatible workflow patterns. */
  domains?: string[];
  coordinator: PresetMemberSource & { id: string; role?: string; extraSharedRoots?: string[]; identity?: PresetIdentity };
  specialists?: PresetSpecialist[];
  ephemerals?: SquadEphemeral[];
  sandbox?: {
    enabled?: boolean;
    backend?: "docker" | "openshell";
    image?: string;
    network?: string;
    openshellPolicy?: SquadOpenShellPolicyConfig;
  };
  sharedMount?: string;
  ui?: PresetUi;
  /** Workflows the squad starts with; step runners are preset member ids, scoped on instantiate. */
  workflows?: SquadWorkflow[];
};

export type PresetInstall = {
  backend?: "openshell" | "docker" | "off";
  squadId: string;
  sharedDir: string;
  privateRoot: string;
  name?: string;
  /** An agent the host already has that leads the squad in place of the preset's own coordinator. */
  coordinator?: string;
  /** Optional custom display names keyed by preset member/ephemeral id (e.g. `{ lead: "Director" }`). */
  memberNames?: Record<string, string>;
  /** Optional UI skin override applied to the instantiated manifest. */
  skin?: string;
  /** Optional naming theme id stored in `ui.namingTheme`. */
  namingTheme?: string;
};

/** The preset `init` and the create-squad action use when none is named. */
export const DEFAULT_PRESET = "starter-squad";

export class UnknownPresetError extends Error {
  constructor(
    readonly name: string,
    readonly available: string[],
  ) {
    super(
      `Unknown preset "${name}". Available: ${available.length ? available.join(", ") : "(none)"}.`,
    );
    this.name = "UnknownPresetError";
  }
}

/** <packageRoot>/presets, the folder of presets the plugin ships. */
export function resolvePresetsDir(startDir?: string): string {
  return resolvePackageDir("presets", startDir);
}

function presetsDir(): string {
  return resolvePresetsDir();
}

export async function listPresetNames(): Promise<string[]> {
  const entries = await fs.readdir(presetsDir());
  return entries
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .sort();
}

export async function loadPreset(name: string): Promise<PresetShape> {
  const available = await listPresetNames();
  if (!available.includes(name)) {
    throw new UnknownPresetError(name, available);
  }
  return readPreset(name);
}

async function readPreset(name: string): Promise<PresetShape> {
  const raw = await fs.readFile(path.join(presetsDir(), `${name}.json`), "utf8");
  const preset = JSON.parse(raw) as PresetShape;
  if (preset.workflows !== undefined) {
    const checked = squadWorkflowSchema.array().max(16).safeParse(preset.workflows);
    if (!checked.success) {
      throw new Error(`Preset "${name}" has invalid workflows: ${checked.error.issues.map((issue) => issue.message).join("; ")}`);
    }
  }
  return applyPresetPortraits(name, preset);
}

/**
 * Overlays install-specific fields onto a preset's squad shape, producing a manifest object shaped
 * like the `init` template so the two stay indistinguishable to every downstream command. The result
 * is a plain object; the caller validates it through `parseSquadManifest` before writing.
 */
export function instantiatePreset(preset: PresetShape, install: PresetInstall): unknown {
  const scoped = (id: string) => `${install.squadId}-${id}`;
  const sandbox = newSquadSandbox(preset.sandbox, install.backend);
  const sharedDir = path.resolve(install.sharedDir);
  const sharedMount = preset.sharedMount ?? "/squad";
  const prefix = sharedMount.endsWith("/") ? sharedMount : sharedMount + "/";
  // Only an unsandboxed run uses host paths. Keep the same relative handoff names on all backends.
  const installArtifact = (file: string) => {
    if (sandbox.enabled || !file.startsWith(prefix)) return file;
    const relative = file.slice(prefix.length);
    if (relative.split(/[\\/]/).includes("..")) throw new Error("Preset artifact escapes the shared directory.");
    return path.join(sharedDir, relative);
  };
  const lead = install.coordinator?.trim();
  const customName = (presetId: string): string | undefined => {
    const raw = install.memberNames?.[presetId]?.trim();
    return raw ? raw : undefined;
  };
  const configureMember = <T extends { identity?: PresetIdentity; openshellPolicy?: SquadOpenShellPolicyConfig }>(member: T, presetId: string): T => {
    if (!sandbox.enabled || sandbox.backend === "docker") delete member.openshellPolicy;
    const renamed = customName(presetId);
    if (!renamed) return member;
    return { ...member, identity: { ...(member.identity ?? {}), name: renamed } };
  };
  // A host lead keeps its own id, identity and tools: the preset gives it the role, the lanes and the workflows.
  const coordinator = lead
    ? { id: lead, source: "host", ...(preset.coordinator.role ? { role: preset.coordinator.role } : {}) }
    : configureMember({ ...preset.coordinator, id: scoped(preset.coordinator.id) }, preset.coordinator.id);
  const runner = (id: string) => (lead && id === preset.coordinator.id ? lead : scoped(id));
  const skinOverride = install.skin?.trim();
  const namingThemeOverride = install.namingTheme?.trim();
  const ui = preset.ui || skinOverride || namingThemeOverride
    ? { ...(preset.ui ?? {}), ...(skinOverride ? { skin: skinOverride } : {}), ...(namingThemeOverride ? { namingTheme: namingThemeOverride } : {}) }
    : undefined;
  return {
    schemaVersion: 1,
    version: SQUAD_VERSION_DEFAULT,
    id: install.squadId,
    ...(install.name || preset.name ? { name: install.name ?? preset.name } : {}),
    sharedDir,
    privateRoot: path.resolve(install.privateRoot),
    sharedMount,
    coordinator,
    specialists: (preset.specialists ?? []).map((s) => configureMember({
      ...s, id: scoped(s.id), ...(s.delegates ? { delegates: s.delegates.map(scoped) } : {}),
    }, s.id)),
    ephemerals: (preset.ephemerals ?? []).map((e) => configureMember({
      ...e, id: scoped(e.id), ...(e.owner ? { owner: runner(e.owner) } : {}),
    }, e.id)),
    sandbox,
    ...(ui ? { ui } : {}),
    ...(preset.workflows
      ? {
          workflows: preset.workflows.map((workflow) => ({
            ...workflow,
            steps: workflow.steps.map((step) => ({
              ...step,
              runner: runner(step.runner),
              ...(step.inputs ? { inputs: step.inputs.map(installArtifact) } : {}),
              ...(step.outputs ? { outputs: step.outputs.map(installArtifact) } : {}),
              ...(step.ephemeral ? { ephemeral: scoped(step.ephemeral) } : {}),
            })),
          })),
        }
      : {}),
  };
}

export type PresetSummary = {
  name: string;
  /** The preset's display name, when it has one. */
  displayName?: string;
  description?: string;
  category?: string;
  domains?: string[];
  sandbox?: { enabled: boolean; backend?: "docker" | "openshell" };
  coordinator: { id: string; role?: string; emoji?: string };
  specialists: { id: string; role?: string; domain?: string; emoji?: string; delegates?: string[] }[];
  ephemerals: { id: string; purpose: string; emoji?: string; owner?: string; memory?: "private" }[];
  workflows?: { id: string; name?: string; goal?: string; stepCount: number }[];
};

/** What the tab shows when picking a preset: who is in it, without instantiating a manifest. */
export async function listPresetSummaries(): Promise<PresetSummary[]> {
  const summaries: PresetSummary[] = [];
  const names = await listPresetNames();
  const loaded = await Promise.allSettled(names.map(readPreset));
  for (const [index, result] of loaded.entries()) {
    if (result.status === "rejected") continue;
    const name = names[index]!;
    const preset = result.value;
    const resolvedSandbox = newSquadSandbox(preset.sandbox);
    summaries.push({
      name,
      ...(preset.name ? { displayName: preset.name } : {}),
      ...(preset.description ? { description: preset.description } : {}),
      ...(preset.category ? { category: preset.category } : {}),
      ...(preset.domains?.length ? { domains: preset.domains } : {}),
      sandbox: { enabled: resolvedSandbox.enabled, ...(resolvedSandbox.backend ? { backend: resolvedSandbox.backend } : {}) },
      coordinator: { id: preset.coordinator.id, ...(preset.coordinator.role ? { role: preset.coordinator.role } : {}), ...(preset.coordinator.identity?.emoji ? { emoji: preset.coordinator.identity.emoji } : {}) },
      specialists: (preset.specialists ?? []).map((s) => ({
        id: s.id, ...(s.role ? { role: s.role } : {}), ...(s.domain ? { domain: s.domain } : {}),
        ...(s.delegates ? { delegates: s.delegates } : {}), ...(s.identity?.emoji ? { emoji: s.identity.emoji } : {}),
      })),
      ephemerals: (preset.ephemerals ?? []).map((e) => ({
        id: e.id, purpose: e.purpose, ...(e.identity?.emoji ? { emoji: e.identity.emoji } : {}),
        ...(e.owner ? { owner: e.owner } : {}), ...(e.memory ? { memory: e.memory } : {}),
      })),
      ...(preset.workflows?.length
        ? {
            workflows: preset.workflows.map((wf) => ({
              id: wf.id,
              ...(wf.name ? { name: wf.name } : {}),
              ...(wf.goal ? { goal: wf.goal } : {}),
              stepCount: wf.steps.length,
            })),
          }
        : {}),
    });
  }
  return summaries;
}
