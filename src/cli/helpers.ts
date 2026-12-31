import path from "node:path";
import type { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation";
import type { OpenClawPluginApi } from "../../api.js";
import type { ClawsquadsPluginConfig } from "../config.js";
import type { BindAllowlistProbe } from "../host/host-config-schema.js";
import type { Ledger } from "../ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../manifest/squad-manifest.js";
import { buildSquadManifestTemplate, readSquadManifest, SQUAD_MANIFEST_ENV_KEY, SquadManifestError } from "../manifest/squad-manifest-file.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { SquadMemberConfigPatch } from "../squad/squad-config-patch.js";
import type { SquadRegistry } from "../squad/squad-registry.js";
import type { UpResult } from "../squad/lifecycle/squad-up.js";
import { upFailureMessage, type UpStamp } from "../squad/lifecycle/squad-up-exec.js";
import { instantiatePreset, loadPreset, type PresetInstall } from "../templates/presets.js";
import type { WorkflowProposalStore } from "../workflow/workflow-proposals.js";
import type { WorkflowBoardCard } from "../workflow/workflow-run.js";
import type { Failure } from "../values.js";

export type ManifestOptions = { manifest?: string; squad?: string; json?: boolean };
export type DoctorOptions = ManifestOptions & { sync?: boolean; lint?: boolean; all?: boolean; fix?: boolean; only?: string[]; skip?: string[]; severityMin?: string };
export type WorkflowProposeOptions = { squad?: string; file?: string; by?: string; json?: boolean };
export type ApplyOptions = ManifestOptions & { write?: boolean; approveBacking?: string[] };
export type AssignOptions = ManifestOptions & {
  member?: string;
  task?: string;
  notes?: string;
  priority?: string;
  board?: string;
  labels?: string;
};
export type InitOptions = ManifestOptions & {
  approveBacking?: string[];
  modelRouting?: string;
  localModel?: string;
  id?: string;
  shared?: string;
  private?: string;
  coordinator?: string;
  specialist?: string[];
  preset?: string;
  name?: string;
  memberName?: string[];
  skin?: string;
  backend?: string;
  openshellPresets?: string;
  force?: boolean;
  up?: boolean;
  acknowledgeTemplateRisk?: boolean;
};
export type IdentitySetOptions = ManifestOptions & {
  member?: string;
  name?: string;
  emoji?: string;
  avatar?: string;
  theme?: string;
};
export type LedgerReportOptions = ManifestOptions & { member?: string; since?: string };
export type LedgerStampOptions = ManifestOptions;
export type LedgerExportOptions = { out?: string; json?: boolean };
export type LedgerCompareOptions = { member?: string; json?: boolean };
export type LedgerBackfillOptions = { squad?: string; json?: boolean };
export type LedgerRecordOptions = ManifestOptions & { card?: string; workflow?: string; run?: string; md?: boolean; html?: string };

export function collectOption(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

export function requireManifestPath(opts: ManifestOptions, registry: SquadRegistry): string {
  if (opts.manifest?.trim()) {
    return path.resolve(opts.manifest.trim());
  }
  const parsed = registry.list().filter((entry) => entry.manifest !== null);
  const ids = parsed.map((entry) => entry.id);
  if (opts.squad?.trim()) {
    const entry = registry.get(opts.squad.trim());
    if (!entry) {
      throw new Error(`No squad ${JSON.stringify(opts.squad.trim())} in ${registry.squadsDir}. Known: ${ids.length ? ids.join(", ") : "(none)"}.`);
    }
    return entry.path;
  }
  const env = process.env[SQUAD_MANIFEST_ENV_KEY]?.trim();
  if (env) {
    return path.resolve(env);
  }
  if (parsed.length === 1) {
    return parsed[0]!.path;
  }
  if (parsed.length === 0) {
    throw new Error(`No squad found in ${registry.squadsDir}. Run \`openclaw clawsquads init --id <squad-id>\`, or pass --manifest <path>.`);
  }
  throw new Error(`Several squads: ${ids.join(", ")}. Pass --squad <id>.`);
}

export function reportManifestError(error: unknown): never {
  if (error instanceof SquadManifestError) {
    const detail = error.errors.length ? `\n  ${error.errors.join("\n  ")}` : "";
    throw new Error(`${error.message}${detail}`);
  }
  throw error;
}

/** Parses `--since <YYYY-MM-DD>` as UTC midnight epoch ms; undefined when the flag is absent. */
export function parseSinceDate(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }
  const ms = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid --since date: ${value} (expected YYYY-MM-DD)`);
  }
  return ms;
}

export async function loadManifest(opts: ManifestOptions, registry: SquadRegistry) {
  const manifestPath = requireManifestPath(opts, registry);
  try {
    return { manifestPath, manifest: await readSquadManifest(manifestPath) };
  } catch (error) {
    reportManifestError(error);
  }
}

export type InitTarget = PresetInstall;

/** Instantiates a preset into a manifest, allowing optional `--specialist`, `--member-name`, and `--skin` overrides. */
export async function buildPresetManifest(presetName: string, target: InitTarget, opts: InitOptions): Promise<string> {
  const preset = await loadPreset(presetName);
  const lead = opts.coordinator?.trim();
  const memberIds = new Set([preset.coordinator.id, ...(preset.specialists ?? []).map((member) => member.id), ...(preset.ephemerals ?? []).map((member) => member.id)]);
  const extraSpecialists = [...new Set((opts.specialist ?? []).map((id) => id.trim()).filter(Boolean))];
  const memberNames: [string, string][] = (opts.memberName ?? []).map((entry) => {
    const separator = entry.indexOf("=");
    const id = entry.slice(0, separator).trim();
    const name = entry.slice(separator + 1).trim();
    if (separator < 1 || !name || name.length > 80) throw new Error("--member-name expects a preset member id and a name of 1 to 80 characters, as id=name.");
    if (!memberIds.has(id) && !extraSpecialists.includes(id)) {
      throw new Error(`Unknown preset member ${JSON.stringify(id)}. Choose from ${[...memberIds].join(", ")}.`);
    }
    if (lead && id === preset.coordinator.id) throw new Error("The attached coordinator keeps its existing display name.");
    return [id, name];
  });
  const manifest = instantiatePreset(preset, {
    ...target,
    ...(lead ? { coordinator: lead } : {}),
    ...(memberNames.length ? { memberNames: Object.fromEntries(memberNames) } : {}),
    ...(opts.skin !== undefined ? { skin: opts.skin } : {}),
  }) as Record<string, unknown>;
  if (extraSpecialists.length) {
    const existing = new Set<string>([
      String((manifest.coordinator as { id?: string })?.id ?? ""),
      ...((manifest.specialists as Array<{ id: string }> | undefined) ?? []).map((m) => m.id),
    ]);
    const takenDomains = new Set<string>(
      ((manifest.specialists as Array<{ domain?: string }> | undefined) ?? []).map((m) => m.domain ?? "").filter(Boolean),
    );
    const list = (manifest.specialists as Array<Record<string, unknown>> | undefined) ?? [];
    const customNames = Object.fromEntries(memberNames);
    for (const spId of extraSpecialists) {
      if (existing.has(spId)) continue;
      existing.add(spId);
      const domain = takenDomains.has(spId) ? `${spId}-extra` : spId;
      takenDomains.add(domain);
      list.push({
        id: spId,
        source: "host",
        role: "member",
        domain,
        ...(customNames[spId] ? { identity: { name: customNames[spId] } } : {}),
      });
    }
    manifest.specialists = list;
  }
  const result = parseSquadManifest(manifest);
  if (!result.ok) {
    throw new Error(`Preset "${presetName}"${lead ? ` led by "${lead}"` : ""} produced an invalid manifest:\n  ${result.errors.join("\n  ")}`);
  }
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function buildCoordinatorManifest(target: InitTarget, opts: InitOptions): string {
  const base = buildSquadManifestTemplate({ ...target, coordinatorId: opts.coordinator as string, specialistIds: opts.specialist ?? [] });
  if (!opts.memberName?.length && opts.skin === undefined) return base;
  const obj = JSON.parse(base) as {
    coordinator: { id: string; identity?: { name?: string } };
    specialists?: Array<{ id: string; identity?: { name?: string } }>;
    ui?: { skin?: string };
  };
  if (opts.skin?.trim()) {
    obj.ui = { ...(obj.ui ?? {}), skin: opts.skin.trim() };
  }
  for (const entry of opts.memberName ?? []) {
    const separator = entry.indexOf("=");
    const id = entry.slice(0, separator).trim();
    const name = entry.slice(separator + 1).trim();
    if (separator < 1 || !name || name.length > 80) throw new Error("--member-name expects <id>=<name> (1 to 80 characters).");
    if (obj.coordinator.id === id) {
      obj.coordinator.identity = { ...(obj.coordinator.identity ?? {}), name };
      continue;
    }
    const spec = (obj.specialists ?? []).find((m) => m.id === id);
    if (spec) spec.identity = { ...(spec.identity ?? {}), name };
  }
  return `${JSON.stringify(obj, null, 2)}\n`;
}

export const TEMPLATE_RISK_OPTION_HELP =
  "Acknowledge the host's trust warnings for template members (local Template projects are not scanned by ClawHub)";

/**
 * True when the gateway's own squad registry will actually read this manifest: under `squadsDir`,
 * or named by the plugin config's `manifestPath`, or by `CLAWSQUADS_MANIFEST_PATH` — the same three
 * sources `index.ts` gives `createSquadRegistry` (`squadsDir` + `extraManifestPaths`). `up`/`apply --write`
 * do not point the host config at an outside manifest, so a squad provisioned there installs real
 * agents that the registry never resolves: no tools, hooks, or control-UI tab see them.
 */
export function isManifestServed(
  manifestPath: string,
  ctx: { squadsDir: string; manifestPathConfig?: string; manifestPathEnv?: string },
): boolean {
  const resolved = path.resolve(manifestPath);
  const squadsDir = path.resolve(ctx.squadsDir);
  if (resolved === squadsDir || resolved.startsWith(`${squadsDir}${path.sep}`)) return true;
  if (ctx.manifestPathConfig && path.resolve(ctx.manifestPathConfig) === resolved) return true;
  if (ctx.manifestPathEnv && path.resolve(ctx.manifestPathEnv) === resolved) return true;
  return false;
}

/** The one-line fix for a manifest `isManifestServed` reports as not served. */
export function notServedNote(squadsDir: string): string {
  return `not served by the gateway: move it under ${squadsDir} or set plugins.entries.clawsquads.config.manifestPath`;
}

export function reportUpHuman(
  result: UpResult,
  stamp: UpStamp,
  logger: { info: (msg: string) => void },
): void {
  if (result.skipped.length) logger.info(`already installed: ${result.skipped.join(", ")}`);
  for (const id of result.installed) logger.info(`installed ${id}`);
  for (const id of result.adopted) logger.info(`adopted ${id} (workspace kept, agent re-registered)`);
  for (const id of result.attached) logger.info(`attached ${id} (host agent)`);
  for (const id of result.backingCreated) logger.info(`created ${id} (backing agent of a tool-scoped ephemeral)`);
  if (result.skillsWritten.length) {
    logger.info(`wrote clawsquads-member skill for ${result.skillsWritten.join(", ")}`);
  }
  for (const entry of result.skillsSkipped) logger.info(`Note: clawsquads-member skill not written for ${entry.id}: ${entry.reason}`);
  for (const entry of result.pipelinesSkipped) logger.info(`Note: pipeline file not written for workflow ${entry.id}: ${entry.reason}`);
  if (result.rosterError) logger.info(`Note: host roster unavailable (${result.rosterError}); orphan check skipped`);
  if (result.written.length) {
    logger.info(`wrote per-member config (shared mount, squad-tool grant) for ${result.written.length} member(s)`);
  }
  if (!result.failed && result.installedComplete) logger.info("squad is up: every member is installed");
  if (stamp && "stamped" in stamp) {
    logger.info(`ledger: stamped ${Object.keys(stamp.stamped).length} member(s)`);
  } else if (stamp) {
    logger.info(`ledger: stamp skipped: ${stamp.stampError}`);
  }
}

export function throwOnUpFailure(result: UpResult): void {
  const message = upFailureMessage(result);
  if (message) {
    throw new Error(message);
  }
}

/** Builds one workflow run as a report page. */
export type RunReportReader = (
  sources: { ledger: Ledger; run: ClawCommandRunner; now: () => number },
  manifest: SquadManifest,
  workflowId: string,
  runNumber: number,
  snapshot?: readonly WorkflowBoardCard[],
) => Promise<{ ok: true; filename: string; content: string } | Failure>;

export type ClawsquadsCliDeps = {
  /**
   * Where `--json` goes: one document to stdout. The plugin logger writes to stderr behind a
   * "[plugins]" prefix, which is fine for a human and useless to a script or a Lobster step.
   */
  writeJson?: (value: unknown) => void;
  /** Where `--md` goes: one document to stdout. */
  writeText?: (text: string) => void;
  /** The page `ledger record --html` writes; the plugin entry passes the tab's. */
  runReport?: RunReportReader;
  /** The host config mutation; injected so a test never touches the machine's real config. */
  mutateConfig?: typeof mutateConfigFile;
  /**
   * Whether the host's config schema accepts the docker bind allowlist. The default
   * asks the host itself over `config schema --json`; injected so a test never spawns the CLI.
   */
  hostAcceptsBindAllowlist?: BindAllowlistProbe;
  /**
   * Shells the host CLI for `agents set-identity` and Workboard calls (`workboard create`,
   * `gateway call workboard.boards.upsert`); injected so a test never spawns the real CLI.
   */
  runClawCommand?: ClawCommandRunner;
  /** The argv that runs this same CLI with the given arguments, stored by `workflow schedule`; defaults to `openclawCliArgv`. */
  cliArgv?: (args: readonly string[]) => string[] | undefined;
  /** The squad ledger behind `ledger *`; defaults to the real SQLite store at `resolveLedgerPath`. */
  ledger?: Ledger;
  /** The squads registry; injected so a test serves a temp home. Defaults to the plugin config's squadsDir. */
  registry?: SquadRegistry;
  /** Pending workflow proposals (`workflow propose|pending|withdraw`); defaults to the store beside the ledger. */
  workflowProposals?: WorkflowProposalStore;
  /** What `workflow propose` reads when no `--file` is given; defaults to process.stdin. */
  readStdin?: () => Promise<string>;
  /** How long `list`/`status` wait on the host's `agents list`; defaults to HOST_ROSTER_TIMEOUT_MS. */
  hostRosterTimeoutMs?: number;
  /** Reads the live host config snapshot instead of startup api.config. */
  readHostConfig?: () => unknown;
  /** Closes and evicts any cached memory store handle for a squad being disbanded. */
  closeMemoryStore?: (manifest: SquadManifest) => void;
};

export async function readProcessStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function defaultWriteJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function defaultWriteText(text: string): void {
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

export type CliContext = {
  api: OpenClawPluginApi;
  pluginConfig: ClawsquadsPluginConfig;
  deps: ClawsquadsCliDeps;
  writeJson: (value: unknown) => void;
  writeText: (text: string) => void;
  mutateConfig: typeof mutateConfigFile;
  hostAcceptsBindAllowlist: BindAllowlistProbe;
  runClawCommand: ClawCommandRunner;
  registry: SquadRegistry;
  ledger: Ledger;
  workflowProposals: WorkflowProposalStore;
  canWriteBindAllowlist: (patch: SquadMemberConfigPatch) => Promise<boolean>;
  readHostConfig: () => unknown;
};

export type CliProgram = Parameters<Parameters<OpenClawPluginApi["registerCli"]>[0]>[0]["program"];
export type CliCommand = ReturnType<CliProgram["command"]>;

/** What each `workflow` subcommand registration receives. */
export type WorkflowCommandScope = Pick<CliContext, "api" | "deps" | "writeJson" | "registry" | "workflowProposals" | "runClawCommand" | "ledger"> & {
  workflowCommand: CliCommand;
  workflowFail: (opts: { json?: boolean }, errors: string[]) => void;
  workflowSquad: (squadId: string) => SquadManifest | null;
  unknownSquad: (squadId: string) => string;
};
