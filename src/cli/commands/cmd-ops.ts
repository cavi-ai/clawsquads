import path from "node:path";
import { currentBuildInfo } from "../../build-info.js";
import { gatewayActiveWork, liveSwapRefusalLine } from "../../host/gateway-active-work.js";
import { listHostAgents, type HostAgent } from "../../host/host-roster.js";
import { baselinePolicyPath } from "../../host/openshell/openshell-policy.js";
import { resolveLedgerPath } from "../../ledger/store.js";
import { squadBudgetRefusal } from "../../ledger/member-budget.js";
import { listFirstClassMembers, listSharedMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import { SQUAD_MANIFEST_ENV_KEY } from "../../manifest/squad-manifest-file.js";
import { deletedHostAgentReason, usesOpenShell } from "../../host/host-sandbox.js";
import { assertBackingApproval, checkProvisioning, commitProvisioning, resolveProvisioning, verifyProvisioning } from "../../squad/lifecycle/squad-provisioning.js";
import { formatEphemeralProfiles, PROFILE_SUPPORT_NOTE, resolveEphemeralProfiles } from "../../profiles/ephemeral/ephemeral-profile.js";
import { PROFILE_LABEL_PREFIX } from "../../profiles/ephemeral/ephemeral-spawn-hook.js";
import { listHostPlugins, readGatewayBuild } from "../../squad/lifecycle/install-checks.js";
import { applySquadPlan } from "../../squad/lifecycle/squad-apply.js";
import {
  applyMemberConfigPatch,
  BIND_ALLOWLIST_PENDING_NOTE,
  isEmptyMemberConfigPatch,
  patchHasPendingBindAllowlist,
  removeMemberConfigPatch,
  type HostConfigDraft,
} from "../../squad/squad-config-patch.js";
import { disbandSquad, managedSquadDir } from "../../squad/lifecycle/squad-disband.js";
import { buildDoctorContext, buildSyncContext, formatDoctorFindings, probeEphemeralSkills, probeOpenShellPolicy, probeProjectDirs, probeWorkflowDirs, runSquadDoctor, syncDoctorFields } from "../../squad/health/squad-doctor.js";
import type { SquadHealthTarget } from "../../squad/health/squad-health.js";
import type { DoctorContext } from "../../squad/squad-method.js";
import { buildSquadPlan } from "../../squad/lifecycle/squad-plan.js";
import { assertUniqueAgentClaims, authorizedSharedHome, doctorContextFrom } from "../../squad/squad-registry.js";
import { createHostAgentLister, formatSquadStatus, HostRosterTimeoutError, readSquadStatus } from "../../squad/health/squad-status.js";
import { execReviewedUp } from "../../squad/lifecycle/squad-up-exec.js";
import { acpDispatchIssue } from "../../squad/member-runtime.js";
import { resolveBoardPort } from "../../workboard/adapters/index.js";
import { buildBoardUpsert } from "../../workboard/board-spec.js";
import { buildSquadCardSpec } from "../../workboard/card-spec.js";
import { createSquadCard, upsertBoard } from "../../workboard/workboard-runner.js";
import { runDoctorAll } from "../doctor-all.js";
import { readSquadHealthTarget, runSquadDoctorLint } from "../doctor-lint.js";
import {
  collectOption,
  isManifestServed,
  loadManifest,
  notServedNote,
  reportUpHuman,
  requireManifestPath,
  TEMPLATE_RISK_OPTION_HELP,
  throwOnUpFailure,
  type ApplyOptions,
  type AssignOptions,
  type CliCommand,
  type CliContext,
  type DoctorOptions,
  type ManifestOptions,
} from "../helpers.js";
import { failureText } from "../../values.js";

export function registerOpsCommands(
  command: CliCommand,
  context: Omit<CliContext, "readHostConfig"> & { readHostConfig?: CliContext["readHostConfig"] },
): void {
  const ctx: CliContext = { ...context, readHostConfig: context.readHostConfig ?? (() => context.api.config) };
  registerApply(command, ctx);
  registerUp(command, ctx);
  registerAssign(command, ctx);
  registerStatus(command, ctx);
  registerList(command, ctx);
  registerDoctor(command, ctx);
  registerRemove(command, ctx);
  registerDisband(command, ctx);
}

/** Everything the method may know about the host for one squad. */
async function doctorContextFor(ctx: CliContext, manifest: SquadManifest, manifestPath: string, sync: boolean): Promise<DoctorContext> {
  const { pluginConfig, runClawCommand, registry, readHostConfig } = ctx;
  const hostConfig = readHostConfig();
  const context = await buildDoctorContext(runClawCommand, { ...doctorContextFrom(registry, manifest.id), hostConfig });
  context.projectDirs = await probeProjectDirs(manifest);
  context.workflowDirs = await probeWorkflowDirs(manifest);
  context.ephemeralSkills = await probeEphemeralSkills(manifest, {
    manifestDir: path.dirname(manifestPath),
    hostAgents: context.hostAgents,
    hostConfig,
  });
  if (usesOpenShell(manifest, hostConfig)) {
    Object.assign(context, await probeOpenShellPolicy(hostConfig), { openshellBaselinePath: baselinePolicyPath() });
  }
  if (sync) {
    const synced = await buildSyncContext(runClawCommand, manifest, { memoryDir: pluginConfig.memoryDir, hostConfig });
    // `syncDoctorFields` is the one place that decides which sync facts are worth surfacing
    // (a board or memory tree that has simply never come into being yet reads as "nothing to
    // sync", not a warning) — the control-UI tab reads the same helper, so the CLI and the tab
    // never again disagree about the same squad at the same head.
    Object.assign(context, syncDoctorFields(synced));
    if (synced.hostErrors?.length) context.hostErrors = [...(context.hostErrors ?? []), ...synced.hostErrors];
  }
  return context;
}

/** Every squad in the squads home as a health target; one whose manifest did not parse keeps its error. */
function everySquad({ registry }: CliContext): SquadHealthTarget[] {
  return registry.list().map((entry) => ({ id: entry.id, manifestPath: entry.path, manifest: entry.manifest, ...(entry.parseError ? { parseError: entry.parseError } : {}) }));
}

function registerApply(command: CliCommand, ctx: CliContext): void {
  const { api, pluginConfig, writeJson, mutateConfig, runClawCommand, registry, canWriteBindAllowlist } = ctx;
    command
      .command("apply")
      .description("Create squad directories and seed files, then print or apply the agent config patch")
      .option("--manifest <path>", "Squad manifest path")
      .option("--squad <id>", "Squad id in the squads home")
      .option(
        "--write",
        "Apply the per-member config patch (tool grant, shared mount) to the host config instead of printing it",
        false,
      )
      .option("--approve-backing <ids...>", "Acknowledge these exact backing IDs before preparing the squad")
      .option("--json", "Print JSON", false)
      .action(async (opts: ApplyOptions) => {
        const { manifestPath, manifest } = await loadManifest(opts, registry);
        const plan = buildSquadPlan(manifest, { manifestDir: path.dirname(manifestPath) });
        const provisioning = resolveProvisioning(manifest, plan, ctx.readHostConfig());
        if (opts.write) await checkProvisioning(provisioning, runClawCommand, registry, opts.approveBacking ?? []);
        else {
          assertUniqueAgentClaims(manifest, registry);
          assertBackingApproval(provisioning, opts.approveBacking);
        }
        const result = await applySquadPlan(plan);
        const { patch: mountPatch, attachedIds } = provisioning;
        const writeBindAllowlist = await canWriteBindAllowlist(mountPatch);
        let written: string[] = [];
        if (opts.write) {
          const committed = await commitProvisioning(provisioning, mutateConfig, writeBindAllowlist, registry);
          written = committed.ids;
          const failed = await verifyProvisioning(runClawCommand, committed);
          if (failed.length) throw new Error(`Gateway config did not retain the expected settings for ${failed.join(", ")}.`);
        }
        const ephemerals = manifest.ephemerals.length
          ? resolveEphemeralProfiles(manifest)
          : undefined;
        const served = isManifestServed(manifestPath, {
          squadsDir: registry.squadsDir,
          manifestPathConfig: pluginConfig.manifestPath,
          manifestPathEnv: process.env[SQUAD_MANIFEST_ENV_KEY],
        });
        if (opts.json) {
          writeJson({
            ...result,
            mountPatch,
            written,
            bindAllowlistWritten: writeBindAllowlist && written.length > 0,
            ephemerals,
            served,
          });
          return;
        }
        for (const entry of [...result.directories, ...result.files]) {
          api.logger.info(`${entry.state === "created" ? "created " : "existing"} ${entry.target}`);
        }
        const created = [...result.agents, ...result.templates].map((action) => action.agentId);
        if (created.length) {
          api.logger.info("");
          api.logger.info(`Create ${created.join(", ")} as host agents: openclaw clawsquads up`);
        }
        if (result.attached.length) {
          api.logger.info(
            `Attached ${result.attached.length} host agent(s), nothing written: ${result.attached
              .map((action) => action.agentId)
              .join(", ")}`,
          );
        }
        if (!isEmptyMemberConfigPatch(mountPatch)) {
          api.logger.info("");
          if (written.length) {
            api.logger.info(
              `Applied per-member config (tool grant, shared mount when sandboxed) for ${written.length} member(s) to the host config.`,
            );
            if (!served) api.logger.info(notServedNote(registry.squadsDir));
          } else {
            // Preview exactly what --write would write: apply to an empty draft so the shown config
            // carries only keys this host accepts.
            const preview: HostConfigDraft = {};
            applyMemberConfigPatch(preview, mountPatch, { writeBindAllowlist, attachedIds });
            api.logger.info(
              "Then add this per-member config for each member (or re-run with --write):",
            );
            api.logger.info(JSON.stringify({ agents: preview.agents }, null, 2));
          }
          if (patchHasPendingBindAllowlist(mountPatch) && !writeBindAllowlist) {
            api.logger.info(`Note: ${BIND_ALLOWLIST_PENDING_NOTE}`);
          }
        }
        if (ephemerals) {
          api.logger.info("");
          api.logger.info(
            "Ephemeral profiles need no config: they are enforced when a spawn is labelled.",
          );
          api.logger.info(formatEphemeralProfiles(ephemerals));
          api.logger.info(`Spawn one with label "${PROFILE_LABEL_PREFIX}<id>".`);
          api.logger.info(`Note: ${PROFILE_SUPPORT_NOTE}`);
        }
      });
}

function registerUp(command: CliCommand, ctx: CliContext): void {
  const { api, pluginConfig, writeJson, mutateConfig, runClawCommand, registry, ledger, canWriteBindAllowlist } = ctx;
    command
      .command("up")
      .description(
        "Create every member (agents add, or templates add for a template member), write the per-member config back, then verify",
      )
      .option("--manifest <path>", "Squad manifest path")
      .option("--squad <id>", "Squad id in the squads home")
      .option("--acknowledge-template-risk", TEMPLATE_RISK_OPTION_HELP, false)
      .option("--approve-backing <ids...>", "Explicitly approve creating these exact persistent backing agent IDs")
      .option("--json", "Print JSON", false)
      .action(async (opts: ManifestOptions & { acknowledgeTemplateRisk?: boolean; approveBacking?: string[] }) => {
        const { manifestPath, manifest } = await loadManifest(opts, registry);
        const { result, stamp } = await execReviewedUp(manifestPath, manifest, {
          registry,
          readHostConfig: () => ctx.readHostConfig(),
          runClawCommand, mutateConfig, canWriteBindAllowlist, ledger, logger: api.logger,
          acknowledgeTemplateRisk: opts.acknowledgeTemplateRisk === true,
          approvedBackings: opts.approveBacking ?? [],
        });
        const served = isManifestServed(manifestPath, {
          squadsDir: registry.squadsDir,
          manifestPathConfig: pluginConfig.manifestPath,
          manifestPathEnv: process.env[SQUAD_MANIFEST_ENV_KEY],
        });
        if (opts.json) {
          writeJson({ ...result, served, ...(stamp ? { ledger: stamp } : {}) });
        } else {
          reportUpHuman(result, stamp, api.logger);
          if (!served) api.logger.info(notServedNote(registry.squadsDir));
        }
        throwOnUpFailure(result);
      });
}

function registerAssign(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, runClawCommand, registry, ledger } = ctx;
    command
      .command("assign")
      .description(
        "Create a Workboard card for a squad task, assigned to a standing member; Workboard runs it",
      )
      .option("--member <id>", "Standing member the card is assigned to")
      .option("--task <text>", "What the card asks the member to do")
      .option("--notes <text>", "Card notes")
      .option("--priority <priority>", "low, normal, high, or urgent", "normal")
      .option("--board <id>", "Board id (defaults to the squad id)")
      .option("--labels <items>", "Comma-separated labels")
      .option("--manifest <path>", "Squad manifest path")
      .option("--squad <id>", "Squad id in the squads home")
      .option("--json", "Print JSON", false)
      .action(async (opts: AssignOptions) => {
        if (!opts.member?.trim()) {
          throw new Error("Pass --member <id>: the standing member to assign the card to.");
        }
        if (!opts.task?.trim()) {
          throw new Error("Pass --task <text>: what the card asks the member to do.");
        }
        const { manifest } = await loadManifest(opts, registry);
        const built = buildSquadCardSpec({
          manifest,
          member: opts.member,
          task: opts.task,
          notes: opts.notes,
          priority: opts.priority,
          board: opts.board,
          labels: opts.labels ? opts.labels.split(",") : undefined,
        });
        if (!built.ok) {
          throw new Error(failureText(built));
        }
        const refusal = squadBudgetRefusal(manifest, ledger, Date.now(), built.spec.agentId, (id) => registry.byMember(id)?.manifest);
        if (refusal) throw new Error(refusal);
        const hostConfig = ctx.readHostConfig();
        const missingAgent = deletedHostAgentReason(hostConfig, built.spec.agentId);
        if (missingAgent) throw new Error(missingAgent);
        const issue = await acpDispatchIssue(manifest, [built.spec.agentId], hostConfig, "config");
        if (issue) throw new Error(issue);
        const { adapterId, port } = resolveBoardPort(manifest, { run: runClawCommand, hostConfig });
        const created = adapterId !== "openclaw"
          ? await port.createCard(built.spec)
          : await createSquadCard(built.spec, runClawCommand);
        if (!created.ok) {
          throw new Error(`workboard create failed: ${failureText(created)}`);
        }
        const cardId = adapterId !== "openclaw"
          ? (created as { ok: true; value: { cardId: string } }).value.cardId
          : (created as { ok: true; cardId: string }).cardId;
        // Best-effort: Workboard already created the board implicitly (the card just named it), so
        // a failure here never fails the assign — the board just keeps its bare id as a name.
        const boardSpec = buildBoardUpsert(manifest, built.spec.boardId);
        const boardResult = adapterId !== "openclaw"
          ? await port.upsertBoard(boardSpec)
          : await upsertBoard(runClawCommand, boardSpec);
        const board = boardResult.ok
          ? { upserted: true as const }
          : { upserted: false as const, reason: failureText(boardResult) };
        if (opts.json) {
          writeJson({ cardId, ...built.spec, board, boardAdapter: adapterId });
          return;
        }
        api.logger.info(
          `created card ${cardId} for ${built.spec.agentId} on board ${built.spec.boardId}: ${built.spec.title}`,
        );
        if (!board.upserted) {
          api.logger.info(`board name not updated: ${board.reason}`);
        }
      });
}

function registerStatus(command: CliCommand, ctx: CliContext): void {
  const { api, deps, writeJson, runClawCommand, registry } = ctx;
    command
      .command("status")
      .description("Show whether each squad member's workspace and shared directory exist")
      .option("--manifest <path>", "Squad manifest path")
      .option("--squad <id>", "Squad id in the squads home")
      .option("--json", "Print JSON", false)
      .action(async (opts: ManifestOptions) => {
        const { manifest } = await loadManifest(opts, registry);
        const status = await readSquadStatus(manifest, {
          listHostAgentIds: createHostAgentLister(runClawCommand, { timeoutMs: deps.hostRosterTimeoutMs }),
        });
        if (opts.json) {
          const sharedMembers = listSharedMembers(manifest).filter((ref) => authorizedSharedHome(registry, manifest, ref.id));
          writeJson(sharedMembers.length ? { ...status, sharedMembers } : status);
          return;
        }
        for (const line of formatSquadStatus(status)) {
          api.logger.info(line);
        }
      });
}

function registerList(command: CliCommand, ctx: CliContext): void {
  const { api, deps, writeJson, runClawCommand, registry } = ctx;
    command
      .command("list")
      .description("Every squad in the squads home (and the config manifest outside it), with install state")
      .option("--json", "Print JSON", false)
      .action(async (opts: { json?: boolean }) => {
        // One `agents list` for every squad.
        // Bounded: a host that never answers `agents list` must not hang the listing. On timeout the
        // squads are still printed, with `installed: null` (unknown) and `hostRoster: "timeout"`.
        let roster: Promise<HostAgent[]> | undefined;
        const listHostAgentIds = () =>
          (roster ??= createHostAgentLister(runClawCommand, { timeoutMs: deps.hostRosterTimeoutMs })());
        type SquadListEntry = {
          id: string;
          name?: string;
          path: string;
          external: boolean;
          members: string[];
          installed: boolean | null;
          orphaned: string[];
          parseError?: string;
          hostRoster?: "timeout";
        };
        const rosterTimedOut = async (): Promise<boolean> => {
          if (!roster) return false;
          try {
            await roster;
            return false;
          } catch (error) {
            return error instanceof HostRosterTimeoutError;
          }
        };
        const squads: SquadListEntry[] = [];
        for (const entry of registry.list()) {
          if (!entry.manifest) {
            squads.push({ id: entry.id, path: entry.path, external: entry.external, parseError: entry.parseError, members: [], installed: false, orphaned: [] });
            continue;
          }
          const status = await readSquadStatus(entry.manifest, { listHostAgentIds });
          const timedOut = await rosterTimedOut();
          squads.push({
            id: entry.id,
            ...(entry.manifest.name ? { name: entry.manifest.name } : {}),
            path: entry.path,
            external: entry.external,
            members: listFirstClassMembers(entry.manifest).map((member) => member.id),
            installed: timedOut ? null : status.installed,
            orphaned: timedOut ? [] : status.orphaned,
            ...(timedOut ? { hostRoster: "timeout" as const } : {}),
          });
        }
        if (opts.json) {
          writeJson({ squadsDir: registry.squadsDir, squads });
          return;
        }
        api.logger.info(`squads home: ${registry.squadsDir}`);
        for (const squad of squads) {
          api.logger.info(
            squad.parseError
              ? `${squad.id}: broken (${squad.parseError})`
              : `${squad.id}${squad.name ? ` "${squad.name}"` : ""}: ${squad.members.join(", ")}${squad.installed ? " — installed" : ""}${squad.hostRoster === "timeout" ? " — install state unknown (host roster timed out)" : ""}${squad.orphaned.length ? ` — orphaned: ${squad.orphaned.join(", ")}` : ""}${squad.external ? " (outside the squads home)" : ""}`,
          );
        }
      });
}

function registerDoctor(command: CliCommand, cli: CliContext): void {
  const { api, pluginConfig, writeJson, mutateConfig, runClawCommand, registry, ledger } = cli;
    command
      .command("doctor")
      .description("Check the squad against the team method: errors block provisioning, warnings inform")
      .option("--manifest <path>", "Squad manifest path")
      .option("--squad <id>", "Squad id in the squads home")
      .option("--sync", "Also check the squad's Workboard board and memory tree against the host", false)
      .option("--lint", "Run the method as health checks, as `openclaw doctor --lint` does; with no squad named, every squad", false)
      .option("--all", "Check the install and every squad in one table: hook consent, ledger, memory, host plugins, the gateway's build, then the method", false)
      .option("--fix", "With --all: apply the repairs that only set a config key, and print each change", false)
      .option("--only <id>", "With --lint or --all: run only this check id (repeatable)", collectOption, [])
      .option("--skip <id>", "With --lint or --all: skip this check id (repeatable)", collectOption, [])
      .option("--severity-min <level>", "Lowest severity that prints (info, warning, error); with --lint it also fails the run", "warning")
      .option("--json", "Print JSON", false)
      .action(async (opts: DoctorOptions) => {
        if (opts.fix && !opts.all) throw new Error("--fix needs --all");
        if (opts.all) {
          if (opts.manifest?.trim() || opts.squad?.trim()) throw new Error("--all checks every squad: leave out --squad and --manifest");
          const squads = everySquad(cli);
          await runDoctorAll(
            { api, writeJson, mutateConfig },
            {
              squads,
              contextFor: (manifest, manifestPath) => doctorContextFor(cli, manifest, manifestPath, opts.sync === true),
              install: {
                listManifests: () => squads.flatMap((squad) => (squad.manifest ? [squad.manifest] : [])),
                ledgerUnavailable: () => ledger.unavailable,
                ledgerPath: resolveLedgerPath(pluginConfig),
                ...(pluginConfig.memoryDir ? { memoryDir: pluginConfig.memoryDir } : {}),
                hostPlugins: () => listHostPlugins(runClawCommand),
                gatewayBuild: () => readGatewayBuild(runClawCommand),
                agentWorkspace: async (agentId) => (await listHostAgents(runClawCommand)).find((agent) => agent.id === agentId)?.workspace,
                build: currentBuildInfo(),
              },
            },
            opts,
          );
          return;
        }
        if (opts.lint) {
          const squads: SquadHealthTarget[] = [];
          if (opts.manifest?.trim() || opts.squad?.trim()) {
            const manifestPath = requireManifestPath(opts, registry);
            squads.push(await readSquadHealthTarget(manifestPath, opts.manifest?.trim() ? undefined : opts.squad?.trim()));
          } else {
            squads.push(...everySquad(cli));
          }
          await runSquadDoctorLint({ api, writeJson }, squads, (manifest, manifestPath) => doctorContextFor(cli, manifest, manifestPath, opts.sync === true), opts);
          return;
        }
        const { manifestPath, manifest } = await loadManifest(opts, registry);
        const ctx = await doctorContextFor(cli, manifest, manifestPath, opts.sync === true);
        const result = runSquadDoctor(manifest, ctx);
        if (opts.json) {
          writeJson({ ok: result.ok, manifestPath, findings: result.findings, build: currentBuildInfo() });
        } else {
          for (const line of formatDoctorFindings(result.findings)) {
            api.logger.info(line);
          }
          if (result.ok) {
            api.logger.info(`doctor: ${manifest.id} passes the method${result.findings.length ? ` with ${result.findings.length} warning(s)` : ""}`);
          }
        }
        const errors = result.findings.filter((finding) => finding.severity === "error").length;
        if (errors) {
          throw new Error(`doctor: ${errors} error(s) in ${manifestPath}`);
        }
      });
}

function registerRemove(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, mutateConfig, registry } = ctx;
    command
      .command("remove")
      .description("Remove the per-member config this plugin wrote: the tool grant and the shared mount")
      .option("--manifest <path>", "Squad manifest path")
      .option("--squad <id>", "Squad id in the squads home")
      .option("--json", "Print JSON", false)
      .action(async (opts: ManifestOptions) => {
        const { manifest } = await loadManifest(opts, registry);
        const members = listFirstClassMembers(manifest);
        // Removal unwrites the squad's config patch; the agents themselves stay, created or attached.
        const removed = members.filter((member) => member.source !== "host").map((member) => member.id);
        const detached = members.filter((member) => member.source === "host").map((member) => member.id);
        const memberIds = [...removed, ...detached];
        // Unwrites exactly what `apply --write` wrote, keyed by member id; other config is untouched.
        // The host refuses a write that shrinks a config below half its size unless the shrink is
        // declared intended; two tool grants per member are most of
        // a small profile, so removing them is exactly that shrink.
        await mutateConfig({
          writeOptions: { allowConfigSizeDrop: true },
          mutate: (draft) =>
            removeMemberConfigPatch(draft as HostConfigDraft, memberIds, path.resolve(manifest.sharedDir), new Set(detached)),
        });
        if (opts.json) {
          writeJson({ removed, detached });
          return;
        }
        api.logger.info(
          `Removed per-member config (tool grant, shared mount) for ${removed.length} member(s) from the host config.`,
        );
        if (detached.length) {
          api.logger.info(`Detached ${detached.length} host agent(s): ${detached.join(", ")}`);
        }
      });
}

function registerDisband(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, mutateConfig, runClawCommand, registry } = ctx;
    command
      .command("disband")
      .description("Disband a squad: its agents stay with their workspaces; the squad's manifest, history, member config and squad files are removed")
      .requiredOption("--squad <id>", "Squad id in the squads home")
      .option("--yes", "Confirm the disband", false)
      .option("--json", "Print JSON", false)
      .action(async (opts: { squad?: string; yes?: boolean; json?: boolean }) => {
        const squadId = (opts.squad as string).trim();
        const entry = registry.get(squadId);
        if (!entry?.manifest) {
          throw new Error(`no squad ${JSON.stringify(squadId)} in the squads home (squads: ${registry.list().map((each) => each.id).join(", ") || "none"})`);
        }
        const squadDir = await managedSquadDir(registry, squadId, entry.path);
        if (!squadDir) {
          throw new Error(`refusing to disband a squad outside the squads home: ${path.dirname(entry.path)}`);
        }
        const members = listFirstClassMembers(entry.manifest).map((member) => member.id);
        if (!opts.yes) {
          throw new Error(`disband ${squadId} keeps its agents (${members.join(", ")}) and removes the squad; pass --yes to confirm`);
        }
        const active = await gatewayActiveWork(runClawCommand);
        if (active.state === "busy") throw new Error(liveSwapRefusalLine(active));
        const result = await disbandSquad(
          { run: runClawCommand, mutateConfig, registry, closeMemoryStore: ctx.deps.closeMemoryStore },
          entry.manifest,
          squadDir,
        );
        registry.invalidate();
        if (opts.json) {
          writeJson({ ok: true, removed: squadId, ...result });
          return;
        }
        api.logger.info(`Disbanded ${squadId}. Kept ${result.agents.length} agent(s): ${result.agents.join(", ")}`);
        for (const line of result.cleaned) api.logger.info(`Removed the squad section: ${line}`);
        for (const skip of result.skipped) api.logger.info(`Left as it is: ${skip.id}: ${skip.reason}`);
        for (const folder of result.kept) api.logger.info(`Kept: ${folder}`);
      });
}
