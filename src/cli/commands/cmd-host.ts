import path from "node:path";
import { callGatewayFromCli } from "openclaw/plugin-sdk/gateway-runtime";
import { currentBuildInfo, formatBuildInfo } from "../../build-info.js";
import { NativeVoiceSetup } from "../../host/native-voice-setup.js";
import { readProfileFlag } from "../../runners/claws-add-runner.js";
import { openshellPlugin } from "../../host/host-sandbox.js";
import { OPEN_SHELL_START_TIMEOUT_MS } from "../../host/openshell/openshell-enforce.js";
import {
  applySquadPoliciesToRunningSandboxes,
  generateMergedSquadOpenShellPolicy,
  generateSquadOpenShellPolicies,
  inspectSquadOpenShellStatus,
  lintOpenShellPolicyYaml,
  writeSquadOpenShellPolicies,
} from "../../host/openshell/openshell-policy.js";
import { resolveLedgerPath } from "../../ledger/store.js";
import { setMemberIdentity } from "../../runners/identity-set.js";
import { assertUniqueAgentClaims } from "../../squad/squad-registry.js";
import { loadManifest, type CliCommand, type CliContext, type IdentitySetOptions } from "../helpers.js";

export function registerHostCommands(command: CliCommand, ctx: CliContext): void {
  const { api, pluginConfig, writeJson, mutateConfig, runClawCommand, registry } = ctx;
    command
      .command("version")
      .description("Print the installed plugin's version and the commit its dist was built from")
      .option("--json", "Print JSON", false)
      .action((opts: { json?: boolean }) => {
        const build = currentBuildInfo();
        if (opts.json) {
          writeJson(build);
        } else {
          api.logger.info(`clawsquads ${formatBuildInfo(build)}${build.builtAt ? ` built ${build.builtAt}` : ""}`);
        }
      });

    command
      .command("openshell-policy")
      .description("Print, write, lint, or apply least-privilege OpenShell YAML policies for each squad member and tool-scoped ephemeral")
      .option("--manifest <path>", "Path to squad manifest JSON")
      .option("--squad <id>", "Squad id under the squads home")
      .option("--member <id>", "Only target this member or ephemeral id")
      .option("--write", "Write per-member policies and merged squad-policy.yaml under the plugin state directory", false)
      .option("--lint", "Validate generated policies with `openshell policy lint`", false)
      .option("--apply", "Write policies and apply to running OpenShell sandboxes (or --sandbox)", false)
      .option("--sandbox <name>", "Target a specific OpenShell sandbox when using --apply")
      .option("--json", "Print JSON", false)
      .action(
        async (opts: {
          manifest?: string;
          squad?: string;
          member?: string;
          write?: boolean;
          lint?: boolean;
          apply?: boolean;
          sandbox?: string;
          json?: boolean;
        }) => {
          const { manifest } = await loadManifest(opts, registry);
          const all = generateSquadOpenShellPolicies(manifest);
          const selected = opts.member ? all.filter((p) => p.memberId === opts.member) : all;
          if (opts.member && !selected.length) {
            throw new Error(`No member or tool-scoped ephemeral "${opts.member}" in squad "${manifest.id}".`);
          }
          const plugin = openshellPlugin(api.config);
          if (opts.sandbox && !opts.apply) throw new Error("--sandbox requires --apply");
          if (opts.apply) {
            assertUniqueAgentClaims(manifest, registry);
            const res = await applySquadPoliciesToRunningSandboxes(manifest, {
              run: runClawCommand, plugin, memberId: opts.member, sandboxName: opts.sandbox,
            });
            if (opts.json) {
              writeJson({ squadId: manifest.id, ...res });
            } else {
              api.logger.info(`Wrote ${res.written.length} polic${res.written.length === 1 ? "y" : "ies"} to ${res.dir}; applied to ${res.applied.length}/${res.sandboxes} running sandbox(es).`);
              for (const f of res.failed) api.logger.info(`failed ${f.sandbox} (${f.memberId}): ${f.error}`);
            }
            if (res.failed.length) {
              throw new Error(`openshell-policy: failed to apply ${res.failed.length} sandbox polic${res.failed.length === 1 ? "y" : "ies"}`);
            }
            return;
          }
          const written = opts.write ? await writeSquadOpenShellPolicies(manifest, opts.member) : undefined;
          const lintResults: Array<{ memberId: string; ok: boolean; skipped?: boolean; output: string }> = opts.lint
            ? await Promise.all([
                ...selected.map(async (p) => ({
                  memberId: p.memberId,
                  ...(await lintOpenShellPolicyYaml(p.yaml, plugin)),
                })),
                ...(opts.member
                  ? []
                  : [
                      lintOpenShellPolicyYaml(generateMergedSquadOpenShellPolicy(manifest).yaml, plugin).then((r) => ({
                        memberId: "squad-policy",
                        ...r,
                      })),
                    ]),
              ])
            : [];
          const lintFailed = lintResults.filter((r) => !r.ok && !r.skipped);
          if (opts.json) {
            writeJson({
              squadId: manifest.id,
              policies: selected,
              ...(written ? { written } : {}),
              ...(opts.lint ? { lint: lintResults } : {}),
            });
          } else if (written || opts.lint) {
            if (written) api.logger.info(`Wrote ${written.files.length} policy file(s) under ${written.dir}`);
            for (const r of lintResults) {
              api.logger.info(`${r.ok ? "ok" : r.skipped ? "skip" : "fail"} ${r.memberId}: ${r.output}`);
            }
          } else {
            const blocks = selected.map((p) => `# --- ${p.tier}: ${p.memberId} (${p.networkMode}) ---\n${p.yaml}`);
            api.logger.info(blocks.join("\n"));
          }
          if (lintFailed.length) {
            throw new Error(`openshell-policy lint failed: ${lintFailed.map((f) => `${f.memberId}: ${f.output}`).join("; ")}`);
          }
        },
      );

    command
      .command("openshell-verify")
      .description("Start a member's isolated check session and verify non-root OpenShell execution and policy application")
      .requiredOption("--squad <id>", "Squad id")
      .requiredOption("--member <id>", "Provisioned member id")
      .option("--json", "Print JSON", false)
      .action(async (opts: { squad: string; member: string; json?: boolean }) => {
        const result = await callGatewayFromCli("clawsquads.openshell.verify", { json: true, timeout: String(OPEN_SHELL_START_TIMEOUT_MS) },
          { squadId: opts.squad, memberId: opts.member }, { progress: false, scopes: ["operator.admin"] }) as { sandbox: string };
        if (opts.json) writeJson(result);
        else api.logger.info(`${opts.member}: non-root execution and role policy verified in ${result.sandbox}`);
      });

    command
      .command("openshell-status")
      .description("Report OpenShell CLI/daemon readiness, baseline policy alignment, and per-member sandbox drift")
      .option("--manifest <path>", "Path to squad manifest JSON")
      .option("--squad <id>", "Squad id under the squads home")
      .option("--json", "Print JSON", false)
      .action(async (opts: { manifest?: string; squad?: string; json?: boolean }) => {
        const { manifest } = await loadManifest(opts, registry);
        const status = await inspectSquadOpenShellStatus(manifest, {
          hostConfig: api.config,
          run: runClawCommand,
        });
        if (opts.json) {
          writeJson(status);
          return;
        }
        api.logger.info(`OpenShell (${status.squadId}): plugin=${status.pluginEnabled ? "enabled" : "disabled"}, cli=${status.cliState}`);
        if (status.remediation) api.logger.info(`Action: ${status.remediation}`);
        api.logger.info(
          `Baseline: ${status.baselinePolicyExists ? "present" : status.baselinePolicyUnreadable ? `unreadable (${status.baselinePolicyUnreadable})` : "missing"} (${status.baselinePolicyPath}), aligned=${status.policyAligned ? "yes" : "no"}`,
        );
        for (const member of status.members) {
          api.logger.info(
            `  - ${member.memberId} (${member.tier}, ${member.networkMode}): ${member.status}${member.sandbox ? ` [${member.sandbox}]` : ""}${member.driftDetail ? ` — ${member.driftDetail}` : ""}`,
          );
        }
      });

    command.command("voice").description("Manage native voice configuration recovery")
      .command("recover")
      .description("Restore recorded TTS settings with exclusive offline state ownership")
      .requiredOption("--member <id>", "Standing member id")
      .option("--json", "Print JSON", false)
      .action(async (opts: { member: string; json?: boolean }) => {
        if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(opts.member) || !registry.byMember(opts.member)?.manifest)
          throw new Error("Recovery requires a standing member of a configured squad");
        const profile = readProfileFlag(process.argv) ?? process.env.OPENCLAW_PROFILE ?? "default";
        const setup = new NativeVoiceSetup(runClawCommand, path.join(path.dirname(resolveLedgerPath(pluginConfig)), "voice-setups.json"), profile, mutateConfig);
        const result = await setup.restoreOffline(opts.member);
        if (opts.json) writeJson(result);
        else api.logger.info("Recorded TTS configuration restored");
      });

    const identity = command
      .command("identity")
      .description("Set a squad member's cosmetic identity");

    identity
      .command("set")
      .description(
        "Write a member's identity to the manifest, and to the host once the member is installed",
      )
      .option("--member <id>", "Member id (standing member or ephemeral profile)")
      .option("--name <name>", "Display name (standing members only)")
      .option("--emoji <emoji>", "A single emoji")
      .option(
        "--avatar <value>",
        "Data URI or https URL (provisioned members); a workspace-relative path otherwise",
      )
      .option("--theme <theme>", "Host identity theme, not the tab skin (standing members only)")
      .option("--manifest <path>", "Squad manifest path")
      .option("--squad <id>", "Squad id in the squads home")
      .option("--json", "Print JSON", false)
      .action(async (opts: IdentitySetOptions) => {
        const memberId = opts.member?.trim();
        if (!memberId) {
          throw new Error("Pass --member <id>: the squad member to update.");
        }
        const { manifestPath, manifest } = await loadManifest(opts, registry);
        const result = await setMemberIdentity(
          {
            manifest,
            manifestPath,
            memberId,
            name: opts.name,
            emoji: opts.emoji,
            avatar: opts.avatar,
            theme: opts.theme,
          },
          { run: runClawCommand },
        );
        if (!result.ok) {
          throw new Error(result.errors.join("\n"));
        }

        const report = { manifest: "written" as const, host: result.host };
        if (opts.json) {
          writeJson(report);
          return;
        }
        api.logger.info(`manifest: ${report.manifest}`);
        api.logger.info(`host: ${report.host}`);
      });
}
