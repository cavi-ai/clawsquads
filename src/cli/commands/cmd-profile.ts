import fs from "node:fs/promises";
import path from "node:path";
import { formatManifest } from "../../manifest/manifest-write.js";
import { parseRawMcpToolInput } from "../../actions/mcp-actions.js";
import { parseSquadManifest } from "../../manifest/squad-manifest.js";
import { readSquadManifest } from "../../manifest/squad-manifest-file.js";
import { withManifestUpdate, type ManifestTextWriter } from "../../manifest/squad-history.js";
import { atomicWrite } from "../../memory/fact-file.js";
import { clusterMcpTools, computeFanoutCostProof, toProposalEphemerals } from "../../profiles/mcp-profiler.js";
import { syncSquadMemberDocs } from "../../profiles/member/member-sync.js";
import {
  exportProfileViaAdapter,
  importProfileViaAdapter,
  listProfileAdapters,
} from "../../profiles/adapters/index.js";
import { exportSquadProfiles, portableProfileToEphemeral, portableProfileToSpecialist, selectPortableProfile } from "../../profiles/profile-bundle.js";
import { MAX_PROPOSAL_EPHEMERALS } from "../../squad/proposals/squad-proposals.js";
import { loadManifest, requireManifestPath, type CliCommand, type CliContext, type ManifestOptions } from "../helpers.js";

export function registerProfileCommands(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, registry } = ctx;
    command
      .command("profile-mcp")
      .description("Partition a large MCP tool list into focused ephemeral profiles")
      .requiredOption("--file <path>", "JSON tools/list, array of strings/objects, or newline/comma-separated tool names")
      .option("--max-per-profile <n>", "Maximum tools per profile (default 20)")
      .option("--max-profiles <n>", `Maximum total profiles (default ${MAX_PROPOSAL_EPHEMERALS})`)
      .option("--prefix <str>", "Optional id prefix for generated profiles")
      .option("--model <id>", "Optional model key applied to generated profiles")
      .option("--model-why <text>", "Optional rationale for the chosen model")
      .option("--squad <id>", "Squad id in the squads home (used with --write)")
      .option("--manifest <path>", "Squad manifest path (used with --write)")
      .option("--write", "Merge generated ephemerals into the squad manifest", false)
      .option("--json", "Print JSON", false)
      .action(
        async (opts: {
          file: string;
          maxPerProfile?: string;
          maxProfiles?: string;
          prefix?: string;
          model?: string;
          modelWhy?: string;
          squad?: string;
          manifest?: string;
          write?: boolean;
          json?: boolean;
        }) => {
          const raw = await fs.readFile(path.resolve(opts.file), "utf8");
          const tools = parseRawMcpToolInput(raw);
          if (tools.length === 0) {
            throw new Error("Expected at least one MCP tool name, JSON array, or tools/list object.");
          }
          const maxPerProfile = opts.maxPerProfile !== undefined ? Number(opts.maxPerProfile) : undefined;
          const maxProfiles = opts.maxProfiles !== undefined ? Number(opts.maxProfiles) : MAX_PROPOSAL_EPHEMERALS;
          const plan = clusterMcpTools(tools, {
            ...(maxPerProfile !== undefined ? { maxPerProfile } : {}),
            maxProfiles,
            ...(opts.prefix ? { prefix: opts.prefix } : {}),
          });
          const ephemerals = toProposalEphemerals(plan.profiles, {
            ...(opts.model ? { model: opts.model } : {}),
            ...(opts.modelWhy ? { modelWhy: opts.modelWhy } : {}),
          });
          let writeInfo: { written: true; manifestPath: string; added: string[]; updated: string[] } | undefined;
          if (opts.write) {
            const manifestPath = requireManifestPath(opts, registry);
            writeInfo = await withManifestUpdate(manifestPath, async (write) => {
              const current = await readSquadManifest(manifestPath);
              const existing = new Map(current.ephemerals.map((entry) => [entry.id, entry]));
              const added: string[] = [];
              const updated: string[] = [];
              for (const eph of ephemerals) {
                const previous = existing.get(eph.id);
                if (previous) updated.push(eph.id);
                else added.push(eph.id);
                existing.set(eph.id, {
                  ...previous,
                  id: eph.id,
                  purpose: eph.purpose,
                  ...(eph.thinking ? { thinking: eph.thinking } : {}),
                  ...(eph.model ? { model: eph.model } : {}),
                  ...(eph.tools ? { tools: { ...previous?.tools, ...eph.tools } } : {}),
                });
              }
              const validated = parseSquadManifest({ ...current, ephemerals: [...existing.values()] });
              if (!validated.ok) {
                throw new Error(`Updated manifest invalid:\n- ${validated.errors.join("\n- ")}`);
              }
              await write(formatManifest(validated.manifest), { actor: "cli" });
              registry.invalidate();
              await syncSquadMemberDocs(validated.manifest, () => api.config).catch(() => undefined);
              return { written: true as const, manifestPath, added, updated };
            });
          }
          const fanoutProof = computeFanoutCostProof({
            totalTools: plan.summary.totalTools,
            profileToolCounts: plan.profiles.map((p) => p.toolCount),
          });
          if (opts.json) {
            writeJson({ ...plan, fanoutProof, ephemerals, ...(writeInfo ? writeInfo : {}) });
            return;
          }
          const s = plan.summary;
          api.logger.info(
            `Partitioned ${s.totalTools} tool(s) into ${s.profileCount} profile(s) (max ${s.maxToolsPerProfile}/profile, ~${s.reductionPct}% token reduction).`,
          );
          for (const p of plan.profiles) {
            api.logger.info(`- ${p.id} (${p.toolCount}): ${p.allowPatterns.join(", ")}`);
          }
          if (writeInfo) {
            api.logger.info(
              `Wrote ${writeInfo.added.length} added, ${writeInfo.updated.length} updated ephemeral profile(s) to ${writeInfo.manifestPath}.`,
            );
          }
        },
      );

    const profileCommand = command
      .command("profile")
      .description("Export and import vendor-neutral portable squad profiles (v1)");

    profileCommand
      .command("adapters")
      .description("List registered canonical profile adapters (clawsquads, capability-v1, agent-sessions)")
      .option("--json", "Print JSON", false)
      .action((opts: { json?: boolean }) => {
        const adapters = listProfileAdapters();
        if (opts.json) {
          writeJson({ ok: true, adapters });
          return;
        }
        for (const a of adapters) {
          api.logger.info(`${a.id}${a.isDefault ? " (default)" : ""}: ${a.label} — ${a.description}`);
        }
      });

    profileCommand
      .command("export")
      .description("Export a squad's members and ephemerals as portable profile JSON")
      .option("--manifest <path>", "Squad manifest path")
      .option("--squad <id>", "Squad id in the squads home")
      .option("--format <adapter>", "Profile adapter format (clawsquads, capability-v1, agent-sessions)", "clawsquads")
      .option("--out <path>", "Output .json bundle file or directory for per-profile files")
      .option("--json", "Print JSON", false)
      .action(async (opts: ManifestOptions & { out?: string; format?: string }) => {
        const { manifest } = await loadManifest(opts, registry);
        const format = (opts.format ?? "clawsquads").trim().toLowerCase();
        const bundle = exportSquadProfiles(manifest);
        const rendered =
          format === "clawsquads"
            ? bundle
            : {
                version: 1,
                format,
                squadId: bundle.squadId,
                profiles: bundle.profiles.map((profile) => {
                  const res = exportProfileViaAdapter(profile, format);
                  if (!res.ok) throw new Error(res.errors.join("; "));
                  return res.output;
                }),
              };
        if (opts.out) {
          const outPath = path.resolve(opts.out);
          if (outPath.endsWith(".json")) {
            await atomicWrite(outPath, `${JSON.stringify(rendered, null, 2)}\n`);
          } else {
            await fs.mkdir(outPath, { recursive: true });
            const list = (rendered as { profiles: unknown[] }).profiles;
            for (let i = 0; i < bundle.profiles.length; i += 1) {
              await atomicWrite(
                path.join(outPath, `${bundle.profiles[i]!.id}.json`),
                `${JSON.stringify(list[i], null, 2)}\n`,
              );
            }
          }
          if (opts.json) {
            writeJson({ ok: true, squadId: bundle.squadId, format, count: bundle.profiles.length, out: outPath });
            return;
          }
          api.logger.info(`Exported ${bundle.profiles.length} profile(s) (${format}) for ${bundle.squadId} to ${outPath}`);
          return;
        }
        writeJson(rendered);
      });

    profileCommand
      .command("import")
      .description("Import a portable profile JSON into a squad manifest as an ephemeral or specialist")
      .requiredOption("--file <path>", "Portable profile or bundle JSON file")
      .option("--profile-id <id>", "Profile id to import from a bundle")
      .option("--format <adapter>", "Profile adapter format: auto, clawsquads, capability-v1, or agent-sessions", "auto")
      .option("--manifest <path>", "Squad manifest path")
      .option("--squad <id>", "Squad id in the squads home")
      .option("--tier <tier>", "Target tier: ephemeral or specialist", "ephemeral")
      .option("--reset-model", "Remove the existing profile's model override (omit model from the input)", false)
      .option("--reset-skills", "Remove the existing profile's skills (omit skills or supply an empty array)", false)
      .option("--write", "Write updated manifest to disk", false)
      .option("--json", "Print JSON", false)
      .action(async (opts: ManifestOptions & {
        file: string;
        profileId?: string;
        format?: string;
        tier?: string;
        resetModel?: boolean;
        resetSkills?: boolean;
        write?: boolean;
      }) => {
        const tier = opts.tier === "specialist" ? "specialist" : opts.tier === "ephemeral" ? "ephemeral" : undefined;
        if (!tier) throw new Error(`Invalid --tier ${JSON.stringify(opts.tier)}; expected "ephemeral" or "specialist".`);
        const rawText = await fs.readFile(path.resolve(opts.file), "utf8");
        const rawJson = JSON.parse(rawText) as unknown;
        let format = (opts.format ?? "auto").trim().toLowerCase();
        if (rawJson && typeof rawJson === "object" && "profiles" in rawJson && format === "auto") {
          format = "format" in rawJson && typeof rawJson.format === "string" ? rawJson.format : "clawsquads";
        }
        const suppliedResetFields = new WeakMap<object, { model: boolean; skills: boolean }>();
        const inspectResetFields = (raw: unknown) => {
          const input = raw && typeof raw === "object" ? raw : {};
          return {
            model: Object.hasOwn(input, "model"),
            skills: "skills" in input && (!Array.isArray(input.skills) || input.skills.length > 0),
          };
        };
        const parsedProfile = selectPortableProfile(rawJson, opts.profileId, (input) => {
          if (!opts.resetModel && !opts.resetSkills) return importProfileViaAdapter(input, format);

          // Capture field presence before lossy adapters drop it. Keep the parsed ID
          // available for bundle selection (e.g. a pin's name, not its fingerprint).
          const outer = inspectResetFields(input);
          const nested = input && typeof input === "object" && "format" in input &&
            input.format === "clawsquads-agent-sessions" && "profile" in input
            ? inspectResetFields(input.profile)
            : undefined;
          const result = importProfileViaAdapter(input, format);
          if (result.ok) {
            const metadata = result.adapterId === "agent-sessions" ? nested : undefined;
            suppliedResetFields.set(result.profile, {
              model: outer.model || metadata?.model === true,
              skills: outer.skills || metadata?.skills === true,
            });
          }
          return result;
        });
        if (!parsedProfile.ok) {
          throw new Error(`Invalid portable profile:\n- ${parsedProfile.errors.join("\n- ")}`);
        }
        const profile = parsedProfile.profile;
        const supplied = suppliedResetFields.get(profile);
        if (opts.resetModel && (supplied?.model || profile.model !== undefined)) {
          throw new Error("Omit model from the selected profile when using --reset-model.");
        }
        if (opts.resetSkills && (supplied?.skills || profile.skills?.length)) {
          throw new Error("Invalid portable profile:\n- Omit skills or supply [] when using --reset-skills.");
        }
        const manifestPath = requireManifestPath(opts, registry);
        const importProfile = async (write?: ManifestTextWriter) => {
          const current = await readSquadManifest(manifestPath);
          if (opts.resetModel || opts.resetSkills) {
            const entries = tier === "ephemeral" ? current.ephemerals : current.specialists;
            const target = entries.find((item) => item.id === profile.id);
            if (!target) {
              const flag = opts.resetModel ? "--reset-model" : "--reset-skills";
              throw new Error(`${flag} requires an existing ${tier} profile: ${profile.id}`);
            }
            if (opts.resetModel) delete target.model;
            if (opts.resetSkills) delete target.skills;
          }
          const next = { ...current };
          if (tier === "ephemeral") {
            const entry = portableProfileToEphemeral(profile);
            const existing = current.ephemerals.find((item) => item.id === profile.id);
            next.ephemerals = existing ? current.ephemerals.map((item) => item !== existing ? item : {
              ...existing,
              ...entry,
              ...(profile.effort ? { thinking: profile.thinking } : {}),
              purpose: profile.brief || profile.role ? entry.purpose : existing.purpose,
              ...(entry.tools ? { tools: { ...existing.tools, ...entry.tools } } : {}),
            }) : [...current.ephemerals, entry];
          } else {
            const entry = portableProfileToSpecialist(profile);
            const existing = current.specialists.find((item) => item.id === profile.id);
            next.specialists = existing ? current.specialists.map((item) => item !== existing ? item : {
              ...existing,
              ...entry,
              role: profile.role ?? existing.role,
              domain: profile.domain ?? existing.domain,
              ...(entry.tools ? { tools: { ...existing.tools, ...entry.tools } } : {}),
            }) : [...current.specialists, { source: "agent", ...entry }];
          }
          const validated = parseSquadManifest(next);
          if (!validated.ok) {
            throw new Error(`Updated manifest invalid:\n- ${validated.errors.join("\n- ")}`);
          }
          if (write) {
            await write(formatManifest(validated.manifest), { actor: "cli" });
            registry.invalidate();
            await syncSquadMemberDocs(validated.manifest, () => api.config).catch(() => undefined);
          }
        };
        if (opts.write) await withManifestUpdate(manifestPath, importProfile);
        else await importProfile();
        if (opts.json) {
          writeJson({ ok: true, id: profile.id, tier, wrote: Boolean(opts.write), manifestPath });
          return;
        }
        api.logger.info(
          `${opts.write ? "Imported" : "Validated"} ${tier} profile ${profile.id} ${opts.write ? "into" : "for"} ${manifestPath}${opts.write ? "" : " (pass --write to save)"}`,
        );
      });
}
