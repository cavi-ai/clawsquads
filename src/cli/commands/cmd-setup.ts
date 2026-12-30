import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { createSquad } from "../../squad/lifecycle/create-squad.js";
import { gatewayActiveWork, liveSwapRefusalLine } from "../../host/gateway-active-work.js";
import { createManifestText } from "../../manifest/squad-history.js";
import { newSquadSandbox, OPENSHELL_NETWORK_PRESETS, parseSquadManifest, type OpenShellNetworkPreset } from "../../manifest/squad-manifest.js";
import { formatEphemeralProfiles, PROFILE_SUPPORT_NOTE, resolveEphemeralProfiles } from "../../profiles/ephemeral/ephemeral-profile.js";
import { PROFILE_LABEL_PREFIX } from "../../profiles/ephemeral/ephemeral-spawn-hook.js";
import { BIND_ALLOWLIST_PENDING_NOTE, formatMemberConfigPatch, isEmptyMemberConfigPatch, patchHasPendingBindAllowlist } from "../../squad/squad-config-patch.js";
import { assertBackingApproval, resolveProvisioning } from "../../squad/lifecycle/squad-provisioning.js";
import { squadReadiness } from "../../squad/health/squad-readiness.js";
import { buildDoctorContext, formatDoctorFindings, readHostDelegation, runSquadDoctor } from "../../squad/health/squad-doctor.js";
import { setupModelIssue, withSetupRouting } from "../../squad/routing/model-routing.js";
import { buildSquadPlan, formatSquadPlan } from "../../squad/lifecycle/squad-plan.js";
import { doctorContextFrom, SQUAD_MANIFEST_FILE_NAME } from "../../squad/squad-registry.js";
import { execReviewedUp } from "../../squad/lifecycle/squad-up-exec.js";
import { setupSystemAgent, type SystemAgentSetupDeps } from "../../squad/system-agent.js";
import { DEFAULT_PRESET, listPresetSummaries } from "../../templates/presets.js";
import { createSquadProposalStore, resolveSquadProposalsDir } from "../../squad/proposals/squad-proposals.js";
import { archiveSquadExport } from "../../templates/squad-archive.js";
import { defaultTemplateExportDir, exportSquadTemplates } from "../../templates/template-export.js";
import { importSquadSource, openSquadExport, reviewSquadExport } from "../../templates/template-import.js";
import {
  buildCoordinatorManifest,
  buildPresetManifest,
  collectOption,
  loadManifest,
  reportUpHuman,
  TEMPLATE_RISK_OPTION_HELP,
  throwOnUpFailure,
  type CliCommand,
  type CliContext,
  type InitOptions,
  type InitTarget,
  type ManifestOptions,
} from "../helpers.js";

export function registerSetupCommands(command: CliCommand, ctx: CliContext): void {
  const safeCtx: CliContext = { ...ctx, readHostConfig: ctx.readHostConfig ?? (() => ctx.api.config) };
  registerInit(command, safeCtx);
  registerAdopt(command, safeCtx);
  registerPresets(command, safeCtx);
  registerPlan(command, safeCtx);
  registerExport(command, safeCtx);
  registerImport(command, safeCtx);
  registerSetupSystemAgent(command, safeCtx);
}

function registerInit(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, mutateConfig, runClawCommand, registry, ledger, canWriteBindAllowlist, readHostConfig } = ctx;
    command
      .command("init")
      .description("Write a squad manifest. Use adopt to attach an existing host team.")
      .requiredOption("--id <squad-id>", "Squad id")
      .option("--preset <name>", `Preset to build the squad from (default: ${DEFAULT_PRESET}, unless --coordinator is given alone)`)
      .option("--coordinator <agent-id>", "Squad coordinator agent id. With --preset, an agent the host already has leads the preset's squad")
      .option("--specialist <agent-id>", "Domain specialist agent id (repeatable)", collectOption, [])
      .option("--name <name>", "Squad display name")
      .option("--member-name <id=name>", "Display name for a preset member (repeatable)", collectOption, [])
      .option("--skin <skin>", "Override the preset's tab skin")
      .option("--model-routing <mode>", "Inference routing: current, prefer-local, or local-only")
      .option("--local-model <key>", "Host-listed local model for new members and profiles")
      .option("--backend <backend>", "Sandbox backend: off (host runtime, default), openshell or docker")
      .option("--openshell-presets <presets>", "Comma-separated OpenShell network presets (github,npm,pypi)")
      .option("--shared <path>", "Shared directory (default: <squadsDir>/<id>/shared)")
      .option("--private <path>", "Private workspaces root (default: <squadsDir>/<id>/private)")
      .option("--manifest <path>", "Manifest path to write (default: <squadsDir>/<id>/squad.json)")
      .option("--force", "Write even when the doctor reports errors", false)
      .option("--up", "After writing the manifest, install every member (init + up in one shot)", false)
      .option("--acknowledge-template-risk", TEMPLATE_RISK_OPTION_HELP, false)
      .option("--approve-backing <ids...>", "Explicitly approve creating these exact persistent backing agent IDs with --up")
      .option("--json", "Print JSON", false)
      .action(async (opts: InitOptions) => {
        const squadId = (opts.id as string).trim();
        const home = path.join(registry.squadsDir, squadId);
        const manifestPath = opts.manifest?.trim() ? path.resolve(opts.manifest.trim()) : path.join(home, SQUAD_MANIFEST_FILE_NAME);
        if (existsSync(manifestPath)) {
          throw new Error(`Squad manifest already exists: ${manifestPath}`);
        }
        const existingEntry = registry.get(squadId);
        if (existingEntry) {
          throw new Error(`a squad ${JSON.stringify(squadId)} already exists at ${existingEntry.path}`);
        }
        const backendRaw = opts.backend?.trim();
        if (backendRaw !== undefined && backendRaw !== "docker" && backendRaw !== "openshell" && backendRaw !== "off") {
          throw new Error(`Invalid --backend ${JSON.stringify(backendRaw)}; expected "openshell", "docker" or "off".`);
        }
        const target: InitTarget = {
          squadId,
          backend: backendRaw,
          sharedDir: path.resolve(opts.shared?.trim() || path.join(home, "shared")),
          privateRoot: path.resolve(opts.private?.trim() || path.join(home, "private")),
          name: opts.name,
        };
        const presetName = opts.preset ?? (opts.coordinator ? undefined : DEFAULT_PRESET);
        let contents = presetName ? await buildPresetManifest(presetName, target, opts) : buildCoordinatorManifest(target, opts);
        const presetsRaw = opts.openshellPresets?.trim();
        if ((!presetName && backendRaw) || presetsRaw !== undefined) {
          const obj = JSON.parse(contents) as Record<string, unknown>;
          const sandbox = newSquadSandbox(obj.sandbox as Parameters<typeof newSquadSandbox>[0], backendRaw);
          if (presetsRaw !== undefined) {
            if (sandbox.backend !== "openshell") throw new Error("--openshell-presets requires the OpenShell backend.");
            const allowedPresets = new Set<string>(OPENSHELL_NETWORK_PRESETS);
            const list = [...new Set(presetsRaw.split(",").map((entry) => entry.trim()).filter(Boolean))];
            const invalid = list.filter((entry) => !allowedPresets.has(entry));
            if (invalid.length > 0 || list.length === 0) {
              throw new Error(`Invalid --openshell-presets ${JSON.stringify(presetsRaw)}. Choose from ${OPENSHELL_NETWORK_PRESETS.join(", ")}.`);
            }
            sandbox.openshellPolicy = { ...sandbox.openshellPolicy, presets: list as OpenShellNetworkPreset[] };
          }
          obj.sandbox = sandbox;
          contents = `${JSON.stringify(obj, null, 2)}\n`;
        }
        if (opts.modelRouting) {
          contents = JSON.stringify(withSetupRouting(JSON.parse(contents), opts.modelRouting, opts.localModel), null, 2) + "\n";
        }
        const parsed = parseSquadManifest(JSON.parse(contents));
        if (!parsed.ok) {
          throw new Error(`init produced an invalid manifest:\n  ${parsed.errors.join("\n  ")}`);
        }
        const ctx = await buildDoctorContext(runClawCommand, { ...doctorContextFrom(registry, squadId), hostConfig: readHostConfig() }, {
          manifest: parsed.manifest, manifestDir: path.dirname(manifestPath), force: opts.force,
        });
        const doctor = runSquadDoctor(parsed.manifest, ctx);
        const errors = doctor.findings.filter((finding) => finding.severity === "error");
        if (errors.length && !opts.force) {
          throw new Error(`init refused: ${errors.length} error(s) (pass --force to write anyway)\n  ${formatDoctorFindings(errors).join("\n  ")}`);
        }
        const issue = setupModelIssue(parsed.manifest, opts.localModel, ctx.modelsFull);
        if (issue) throw new Error(issue);
        if (opts.up) {
          const plan = buildSquadPlan(parsed.manifest, { manifestDir: path.dirname(manifestPath) });
          const provisioning = resolveProvisioning(parsed.manifest, plan, readHostConfig());
          try {
            assertBackingApproval(provisioning, opts.approveBacking);
          } catch (error) {
            const ids = provisioning.missingBackings.map((entry) => entry.agentId);
            const hint = ids.length ? ` Re-run with: openclaw clawsquads up --squad ${squadId} --approve-backing ${ids.join(" ")}` : "";
            throw new Error(`${formatErrorMessage(error)}${hint}`);
          }
        }
        await fs.mkdir(path.dirname(manifestPath), { recursive: true });
        await createManifestText(manifestPath, contents, { actor: "cli" });
        registry.invalidate();
        if (!opts.up) {
          if (opts.json) {
            writeJson({ manifestPath, ...(presetName ? { preset: presetName } : {}), findings: doctor.findings });
            return;
          }
          api.logger.info(`Wrote squad manifest ${manifestPath}${presetName ? ` from preset ${presetName}` : ""}`);
          for (const line of formatDoctorFindings(doctor.findings)) api.logger.info(line);
          return;
        }
        api.logger.info(`Wrote squad manifest ${manifestPath}${presetName ? ` from preset ${presetName}` : ""}`);
        if (errors.length) throw new Error(`up refused: --force only writes the manifest\n  ${formatDoctorFindings(errors).join("\n  ")}`);
        const { result: upResult, stamp } = await execReviewedUp(manifestPath, parsed.manifest, {
          registry,
          readHostConfig,
          runClawCommand, mutateConfig, canWriteBindAllowlist, ledger, logger: api.logger,
          acknowledgeTemplateRisk: opts.acknowledgeTemplateRisk === true,
          approvedBackings: opts.approveBacking ?? [],
        });
        if (opts.json) {
          writeJson({
            manifestPath,
            ...(presetName ? { preset: presetName } : {}),
            findings: doctor.findings,
            up: { ...upResult, ...(stamp ? { ledger: stamp } : {}) },
          });
        } else {
          reportUpHuman(upResult, stamp, api.logger);
        }
        throwOnUpFailure(upResult);
      });
}

function registerAdopt(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, runClawCommand, registry, readHostConfig } = ctx;
    command
      .command("adopt")
      .description("Write a squad manifest from a native team: the coordinator and its subagents.allowAgents (or --specialist / --solo), attached as host members")
      .requiredOption("--coordinator <agent-id>", "The team's coordinator agent id")
      .requiredOption("--id <squad-id>", "Squad id")
      .option("--specialist <agent-id>", "Explicit specialist host agent id to include (repeatable)", collectOption, [])
      .option("--solo", "Adopt just the coordinator as a 1-member squad when no specialists are configured", false)
      .option("--name <name>", "Squad display name")
      .option("--json", "Print JSON", false)
      .action(async (opts: { coordinator: string; id: string; specialist?: string[]; solo?: boolean; name?: string; json?: boolean }) => {
        const coordinator = opts.coordinator.trim();
        const delegation = await readHostDelegation(runClawCommand);
        if (!(coordinator in delegation)) {
          throw new Error(`adopt: ${JSON.stringify(coordinator)} is not in agents.entries`);
        }
        const explicit = (opts.specialist ?? []).map((id) => id.trim()).filter((id) => id && id !== coordinator);
        let specialists: string[];
        if (explicit.length) {
          specialists = [...new Set(explicit)];
        } else if (opts.solo) {
          specialists = [];
        } else {
          const allow = delegation[coordinator] ?? [];
          if (allow.includes("*")) {
            throw new Error(`adopt: ${coordinator} allows any agent (subagents.allowAgents "*"); pass --specialist <id> (repeatable) or --solo to choose explicit members`);
          }
          specialists = allow.filter((id) => id !== coordinator);
          if (!specialists.length) {
            throw new Error(`adopt: ${coordinator} has no subagents.allowAgents; pass --specialist <id> (repeatable) or --solo to adopt just ${coordinator}`);
          }
        }
        const created = await createSquad(
          { registry, run: runClawCommand, hostConfig: readHostConfig() },
          { id: opts.id, name: opts.name, members: [{ id: coordinator, coordinator: true }, ...specialists.map((id) => ({ id }))] },
        );
        if (!created.ok) {
          throw new Error(`adopt refused:\n  ${created.errors.join("\n  ")}`);
        }
        if (opts.json) {
          writeJson({ manifestPath: created.manifestPath, members: [coordinator, ...specialists], findings: created.findings });
          return;
        }
        const suffix = specialists.length ? ` + ${specialists.join(", ")}` : " (solo)";
        api.logger.info(`Wrote squad manifest ${created.manifestPath} (${coordinator}${suffix})`);
        for (const line of formatDoctorFindings(created.findings)) api.logger.info(line);
      });
}

function registerPresets(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson } = ctx;
    command
      .command("presets")
      .description("List available squad presets")
      .option("--json", "Print JSON", false)
      .action(async (opts: { json?: boolean }) => {
        const summaries = await listPresetSummaries();
        if (opts.json) {
          writeJson(summaries);
          return;
        }
        if (!summaries.length) {
          api.logger.info("No presets found.");
          return;
        }
        for (const s of summaries) {
          const who = [s.coordinator.id, ...s.specialists.map((sp) => sp.id)].join(", ");
          const eph = s.ephemerals.length ? ` + ${s.ephemerals.length} ephemeral${s.ephemerals.length === 1 ? "" : "s"}` : "";
          const desc = s.description ? `  ${s.description}` : "";
          api.logger.info(`${s.name}  (${who}${eph})${desc}`);
        }
      });
}

function registerPlan(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, hostAcceptsBindAllowlist, registry, readHostConfig } = ctx;
    command
      .command("plan")
      .description("Show every directory, file, and agent a squad apply would create")
      .option("--manifest <path>", "Squad manifest path")
      .option("--squad <id>", "Squad id in the squads home")
      .option("--json", "Print JSON", false)
      .action(async (opts: ManifestOptions) => {
        const { manifestPath, manifest } = await loadManifest(opts, registry);
        const plan = buildSquadPlan(manifest, { manifestDir: path.dirname(manifestPath) });
        const provisioning = resolveProvisioning(manifest, plan, readHostConfig());
        const { patch: mountPatch, baseline, image, plugin } = provisioning;
        const readiness = squadReadiness(provisioning);
        if (opts.json) {
          writeJson({ ...plan, mountPatch, readiness, ...(baseline && !plugin.policy ? { creationPolicy: baseline } : {}), ...(image && !plugin.from ? { creationImage: image } : {}) });
          return;
        }
        for (const line of formatSquadPlan(plan)) {
          api.logger.info(line);
        }
        if (image && !plugin.from) {
          api.logger.info(`Set the image for new OpenShell sandboxes across this Gateway to ${image}`);
        }
        if (baseline && !plugin.policy) {
          api.logger.info(`Set a deny-by-default network policy for new OpenShell sandboxes across this Gateway at ${baseline}`);
        }
        const createdIds = plan.actions.flatMap((action) =>
          action.kind === "agent" || action.kind === "template" ? [action.agentId] : [],
        );
        if (createdIds.length) {
          api.logger.info("");
          api.logger.info(`Create ${createdIds.join(", ")} as host agents: openclaw clawsquads up`);
        }
        if (!isEmptyMemberConfigPatch(mountPatch)) {
          api.logger.info("");
          api.logger.info(
            "Member tools, delegation and sandbox settings",
          );
          api.logger.info(formatMemberConfigPatch(mountPatch));
          if (patchHasPendingBindAllowlist(mountPatch) && !(await hostAcceptsBindAllowlist())) {
            api.logger.info(`Note: ${BIND_ALLOWLIST_PENDING_NOTE}`);
          }
        }
        if (manifest.ephemerals.length) {
          api.logger.info("");
          api.logger.info("Ephemeral profiles");
          api.logger.info(formatEphemeralProfiles(resolveEphemeralProfiles(manifest)));
          api.logger.info(`Spawn one with label "${PROFILE_LABEL_PREFIX}<id>".`);
          api.logger.info(`Note: ${PROFILE_SUPPORT_NOTE}`);
        }
        api.logger.info(readiness.columns.join(" | "));
        for (const row of readiness.rows) {
          const values = row.cells.map(cell => cell.issue ? `${cell.planned} (${cell.issue})` : cell.planned);
          api.logger.info([`${row.id} [${row.state}]`, ...values].join(" | "));
        }
      });
}

function registerExport(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, runClawCommand, registry } = ctx;
    command
      .command("export")
      .description("Write a Template package per agent member next to the manifest, for versioning and sharing")
      .option("--manifest <path>", "Squad manifest path")
      .option("--squad <id>", "Squad id in the squads home")
      .option("--out <dir>", "Export directory (default: <manifest dir>/templates)")
      .option("--build", "Also build each package into a versioned archive with templates build", false)
      .option("--archive <file>", "Also write the squad and its packages to a new .tgz file and print its sha256")
      .option("--json", "Print JSON", false)
      .action(async (opts: ManifestOptions & { out?: string; build?: boolean; archive?: string }) => {
        const { manifestPath, manifest } = await loadManifest(opts, registry);
        const result = await exportSquadTemplates(manifest, {
          manifestDir: path.dirname(manifestPath),
          outDir: opts.out ?? defaultTemplateExportDir(manifestPath),
          ...(opts.build ? { build: runClawCommand } : {}),
        });
        const archive = opts.archive?.trim() ? await archiveSquadExport(result, opts.archive.trim()) : undefined;
        if (opts.json) {
          writeJson(archive ? { ...result, archive } : result);
          return;
        }
        for (const member of result.members) {
          api.logger.info(`exported ${member.id} -> ${member.artifact ?? member.packageDir}`);
        }
        for (const skip of result.skipped) {
          api.logger.info(`skipped ${skip.id}: ${skip.reason}`);
        }
        if (!result.members.length) api.logger.info("nothing to export: no agent members");
        api.logger.info(`squad written to ${result.squadFile}`);
        if (archive) {
          api.logger.info(`archive written to ${archive.path} (${archive.files} files, ${archive.bytes} bytes)`);
          api.logger.info(`sha256 ${archive.sha256}`);
        }
      });
}

function registerImport(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, registry } = ctx;
    command
      .command("import")
      .description("File the squad an export describes as a proposal to approve in the ClawSquads tab")
      .requiredOption("--from <path>", "Directory or archive written by clawsquads export")
      .option("--dry-run", "Show the squad and every file the import would bring, and file nothing", false)
      .option("--sha256 <hex>", "Refuse an archive whose sha256 is not this")
      .option("--json", "Print JSON", false)
      .action(async (opts: { from: string; dryRun?: boolean; sha256?: string; json?: boolean }) => {
        const options = {
          importsDir: path.join(registry.squadsDir, ".imports"),
          ...(opts.sha256 !== undefined ? { sha256: opts.sha256 } : {}),
        };
        if (opts.dryRun) {
          const opened = await openSquadExport(opts.from, { ...options, keep: false });
          if (!opened.ok) {
            if (opts.json) writeJson(opened);
            throw new Error(`not imported: ${opened.errors.join("; ")}`);
          }
          const review = await reviewSquadExport(opened.dir).finally(() => opened.close(false));
          if (opts.json) writeJson(review.ok ? { ...review, dryRun: true, source: opened.source } : review);
          if (!review.ok) throw new Error(`not importable: ${review.errors.join("; ")}`);
          if (opts.json) return;
          const { squad } = review;
          api.logger.info("dry run: nothing was filed");
          api.logger.info(`source: ${opened.source.kind} ${opened.source.path}${opened.source.sha256 ? `, sha256 ${opened.source.sha256}` : ""}`);
          api.logger.info(`squad ${squad.id}${squad.name ? ` (${squad.name})` : ""}: ${review.goal}`);
          api.logger.info(`members: ${[`${squad.coordinator.id} (coordinator)`, ...squad.specialists.map((member) => member.id)].join(", ")}`);
          api.logger.info(`packages: ${review.packages.join(", ") || "none"}`);
          api.logger.info(`files (${review.files.length}):`);
          for (const file of review.files) api.logger.info(`  ${file.sha256.slice(0, 12)}  ${String(file.bytes).padStart(8)}  ${file.path}`);
          return;
        }
        const result = await importSquadSource(opts.from, {
          ...options,
          store: createSquadProposalStore(resolveSquadProposalsDir(registry.squadsDir)),
        });
        if ("sourceError" in result) {
          if (opts.json) writeJson({ ok: false, errors: result.errors });
          throw new Error(`not imported: ${result.errors.join("; ")}`);
        }
        if (opts.json) {
          writeJson(result);
          if (!result.ok) throw new Error(result.errors.join("; "));
          return;
        }
        if (!result.ok) throw new Error(`not imported: ${result.errors.join("; ")}`);
        api.logger.info(`filed proposal ${result.proposal.id} for squad ${result.proposal.squad.id}; approve it in the ClawSquads tab`);
        for (const packageDir of result.packages) api.logger.info(`member package: ${packageDir}`);
      });
}

function registerSetupSystemAgent(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, mutateConfig, runClawCommand, readHostConfig } = ctx;
    command
      .command("setup")
      .description("Set up what ClawSquads uses on this gateway")
      .command("system-agent")
      .description("Give the gateway's system agent the squad_apply tool and the apply-squad skill")
      .option("--json", "Print JSON", false)
      .action(async (opts: { json?: boolean }) => {
        const result = await setupSystemAgent({
          run: runClawCommand,
          mutateConfig: mutateConfig as SystemAgentSetupDeps["mutateConfig"],
          readHostConfig,
          liveSwapRefusal: async () => {
            const work = await gatewayActiveWork(runClawCommand);
            return work.state === "busy" ? liveSwapRefusalLine(work) : undefined;
          },
        });
        if (opts.json) {
          writeJson(result);
          if (!result.ok) process.exitCode = 1;
          return;
        }
        if (!result.ok) throw new Error(result.errors.join("; "));
        api.logger.info(`system agent ${result.agentId}: ${result.granted ? "granted squad_apply" : "squad_apply already allowed"}`);
        api.logger.info(`skill ${result.skill.state === "written" ? "written to" : "already at"} ${result.skill.path}`);
        api.logger.info("A squad plan another agent files in chat now goes to this agent, which asks you to approve it.");
      });
}
