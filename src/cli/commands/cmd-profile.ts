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
import { exportSquadProfiles, portableProfileToEphemeral, portableProfileToSpecialist, selectPortableProfile, type PortableProfile } from "../../profiles/profile-bundle.js";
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
              const { failures } = await syncSquadMemberDocs(validated.manifest, () => api.config);
              for (const failure of failures) api.logger.warn(`Member docs not updated: ${failure}`);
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
      .description("List registered canonical profile adapters (clawsquads, capability-v1, agent-sessions, cavi-producer)")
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
      .option("--format <adapter>", "Profile adapter format (clawsquads, capability-v1, agent-sessions, cavi-producer)", "clawsquads")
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
      .description("Import portable profile JSON file(s) into a squad manifest as ephemerals or specialists")
      .option("--file <path>", "Portable profile or bundle JSON file")
      .option("--dir <path>", "Directory of profile JSON files to import in sorted order")
      .option("--profile-id <id>", "Profile id to import from a bundle")
      .option("--format <adapter>", "Profile adapter format: auto, clawsquads, capability-v1, agent-sessions, or cavi-producer", "auto")
      .option("--owner <agentId>", "Optional owner agent id applied to imported ephemerals")
      .option("--domain <domain>", "Optional domain applied to imported ephemerals/specialists")
      .option("--model <model>", "Optional model override applied to imported profiles")
      .option("--manifest <path>", "Squad manifest path")
      .option("--squad <id>", "Squad id in the squads home")
      .option("--tier <tier>", "Target tier: ephemeral or specialist", "ephemeral")
      .option("--reset-model", "Remove the existing profile's model override (omit model from the input)", false)
      .option("--reset-skills", "Remove the existing profile's skills (omit skills or supply an empty array)", false)
      .option("--write", "Write updated manifest to disk", false)
      .option("--json", "Print JSON", false)
      .action(async (opts: ManifestOptions & {
        file?: string;
        dir?: string;
        profileId?: string;
        format?: string;
        owner?: string;
        domain?: string;
        model?: string;
        tier?: string;
        resetModel?: boolean;
        resetSkills?: boolean;
        write?: boolean;
      }) => {
        const tier = opts.tier === "specialist" ? "specialist" : opts.tier === "ephemeral" ? "ephemeral" : undefined;
        if (!tier) throw new Error(`Invalid --tier ${JSON.stringify(opts.tier)}; expected "ephemeral" or "specialist".`);
        if (Boolean(opts.file) === Boolean(opts.dir)) {
          throw new Error("Pass exactly one of --file <path> or --dir <path>.");
        }
        if (opts.resetModel && opts.model) {
          throw new Error("Pass either --model or --reset-model.");
        }
        const inspectResetFields = (raw: unknown) => {
          const input = raw && typeof raw === "object" ? raw : {};
          return {
            model: Object.hasOwn(input, "model"),
            skills: "skills" in input && (!Array.isArray(input.skills) || input.skills.length > 0),
          };
        };
        const rawSources: Array<{ label: string; raw: unknown }> = [];
        if (opts.dir) {
          if (opts.profileId) throw new Error("--profile-id cannot be used with --dir.");
          const dirPath = path.resolve(opts.dir);
          const entries = (await fs.readdir(dirPath)).filter((name) => name.endsWith(".json")).sort();
          if (!entries.length) throw new Error(`No .json profile files found in ${dirPath}.`);
          for (const file of entries) {
            rawSources.push({ label: file, raw: JSON.parse(await fs.readFile(path.join(dirPath, file), "utf8")) as unknown });
          }
        } else {
          const rawText = await fs.readFile(path.resolve(opts.file!), "utf8");
          rawSources.push({ label: opts.file!, raw: JSON.parse(rawText) as unknown });
        }
        const suppliedResetFields = new WeakMap<object, { model: boolean; skills: boolean }>();
        const parsedProfiles: PortableProfile[] = [];
        for (const source of rawSources) {
          let format = (opts.format ?? "auto").trim().toLowerCase();
          if (source.raw && typeof source.raw === "object" && "profiles" in source.raw && format === "auto") {
            format = "format" in source.raw && typeof source.raw.format === "string" ? source.raw.format : "clawsquads";
          }
          const parsedProfile = selectPortableProfile(source.raw, opts.profileId, (input) => {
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
            throw new Error(`Invalid portable profile (${source.label}):\n- ${parsedProfile.errors.join("\n- ")}`);
          }
          const profile = parsedProfile.profile;
          const supplied = suppliedResetFields.get(profile);
          if (opts.resetModel && (supplied?.model || profile.model !== undefined)) {
            throw new Error("Omit model from the selected profile when using --reset-model.");
          }
          if (opts.resetSkills && (supplied?.skills || profile.skills?.length)) {
            throw new Error("Invalid portable profile:\n- Omit skills or supply [] when using --reset-skills.");
          }
          parsedProfiles.push(profile);
        }
        const manifestPath = requireManifestPath(opts, registry);
        const importProfiles = async (write?: ManifestTextWriter) => {
          const current = await readSquadManifest(manifestPath);
          const next = { ...current, ephemerals: [...current.ephemerals], specialists: [...current.specialists] };
          for (const profile of parsedProfiles) {
            if (opts.resetModel || opts.resetSkills) {
              const entries = tier === "ephemeral" ? next.ephemerals : next.specialists;
              const target = entries.find((item) => item.id === profile.id);
              if (!target) {
                const flag = opts.resetModel ? "--reset-model" : "--reset-skills";
                throw new Error(`${flag} requires an existing ${tier} profile: ${profile.id}`);
              }
              if (opts.resetModel) delete target.model;
              if (opts.resetSkills) delete target.skills;
            }
            if (tier === "ephemeral") {
              const entry = portableProfileToEphemeral(profile);
              const existing = next.ephemerals.find((item) => item.id === profile.id);
              const merged = {
                ...existing,
                ...entry,
                ...(entry.identity ? { identity: { ...existing?.identity, ...entry.identity } } : {}),
                ...(profile.effort ? { thinking: profile.thinking } : {}),
                ...(opts.owner ? { owner: opts.owner } : {}),
                ...(opts.domain ? { domain: opts.domain } : {}),
                ...(opts.model ? { model: opts.model } : {}),
                purpose: profile.brief || profile.role ? entry.purpose : (existing?.purpose ?? entry.purpose),
                ...(entry.tools ? { tools: { ...existing?.tools, ...entry.tools } } : {}),
              };
              next.ephemerals = existing
                ? next.ephemerals.map((item) => (item !== existing ? item : merged))
                : [...next.ephemerals, merged];
            } else {
              const entry = portableProfileToSpecialist(profile);
              const existing = next.specialists.find((item) => item.id === profile.id);
              const merged = existing
                ? {
                    ...existing,
                    ...entry,
                    role: profile.role ?? existing.role,
                    domain: opts.domain ?? profile.domain ?? existing.domain,
                    ...(opts.model ? { model: opts.model } : {}),
                    ...(entry.tools ? { tools: { ...existing.tools, ...entry.tools } } : {}),
                  }
                : {
                    source: "agent" as const,
                    ...entry,
                    ...(opts.domain ? { domain: opts.domain } : {}),
                    ...(opts.model ? { model: opts.model } : {}),
                  };
              next.specialists = existing
                ? next.specialists.map((item) => (item !== existing ? item : merged))
                : [...next.specialists, merged];
            }
          }
          const validated = parseSquadManifest(next);
          if (!validated.ok) {
            throw new Error(`Updated manifest invalid:\n- ${validated.errors.join("\n- ")}`);
          }
          if (write) {
            await write(formatManifest(validated.manifest), { actor: "cli" });
            registry.invalidate();
            const { failures } = await syncSquadMemberDocs(validated.manifest, () => api.config);
            for (const failure of failures) api.logger.warn(`Member docs not updated: ${failure}`);
          }
        };
        if (opts.write) await withManifestUpdate(manifestPath, importProfiles);
        else await importProfiles();
        const ids = parsedProfiles.map((p) => p.id);
        if (opts.json) {
          writeJson(
            opts.dir
              ? { ok: true, imported: ids, count: ids.length, tier, wrote: Boolean(opts.write), manifestPath }
              : { ok: true, id: ids[0], tier, wrote: Boolean(opts.write), manifestPath },
          );
          return;
        }
        api.logger.info(
          opts.dir
            ? `${opts.write ? "Imported" : "Validated"} ${ids.length} ${tier} profile(s) (${ids.join(", ")}) ${opts.write ? "into" : "for"} ${manifestPath}${opts.write ? "" : " (pass --write to save)"}`
            : `${opts.write ? "Imported" : "Validated"} ${tier} profile ${ids[0]} ${opts.write ? "into" : "for"} ${manifestPath}${opts.write ? "" : " (pass --write to save)"}`,
        );
      });
}
