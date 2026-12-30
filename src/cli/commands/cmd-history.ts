// `clawsquads history`: the revisions kept for a squad's manifest, what changed between two of
// them, bringing one back, and raising the squad's version.
import path from "node:path";
import {
  bumpManifestVersion,
  listManifestHistory,
  readManifestRevision,
  restoreManifestRevision,
  undoManifestChange,
  type ManifestRevision,
  type ManifestRevisionMeta,
} from "../../manifest/squad-history.js";
import { readSquadManifest } from "../../manifest/squad-manifest-file.js";
import { isSquadVersionPart } from "../../manifest/squad-version.js";
import { unifiedDiff } from "../../manifest/text-diff.js";
import { boardPortFor } from "../../workboard/adapters/index.js";
import { restoreWithWorkflowScheduleCleanup } from "../../workflow/workflow-schedules.js";
import { reportManifestError, requireManifestPath, type CliCommand, type CliContext, type ManifestOptions } from "../helpers.js";

type HistoryDiffOptions = ManifestOptions & { from?: string; to?: string };
type HistoryRestoreOptions = ManifestOptions & { rev?: string };
type HistoryBumpOptions = ManifestOptions & { part?: string };

function parseRev(flag: string, value: string | undefined): number {
  const rev = Number(value);
  if (!value?.trim() || !Number.isInteger(rev) || rev < 1) {
    throw new Error(`${flag} must be a revision number, got ${JSON.stringify(value ?? "")}`);
  }
  return rev;
}

const row = (meta: ManifestRevisionMeta, current: boolean): string =>
  `${current ? "*" : " "} ${String(meta.rev).padStart(4)}  ${meta.at}  ${meta.actor.padEnd(10)}  ${meta.digest.slice(0, 12)}  ${meta.summary}`;

async function revisionOrThrow(manifestPath: string, rev?: number): Promise<ManifestRevision> {
  const revision = await readManifestRevision(manifestPath, rev);
  if (!revision) {
    throw new Error(rev === undefined ? `Squad manifest not found: ${manifestPath}` : `revision ${rev} is not kept for ${manifestPath}`);
  }
  return revision;
}

export function registerHistoryCommands(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, registry } = ctx;
  const readHostConfig = () => (ctx.readHostConfig ? ctx.readHostConfig() : api.config);
  const workboardForPath = async (manifestPath: string) => {
    const resolved = path.resolve(manifestPath);
    const manifest = registry.list().find((entry) => path.resolve(entry.path) === resolved)?.manifest
      ?? await readSquadManifest(resolved).catch(() => null);
    return boardPortFor(manifest, { run: ctx.runClawCommand, hostConfig: readHostConfig(), readOnly: true });
  };
  const history = command.command("history").description("Revisions kept for a squad's manifest and its version: list, diff, restore, undo, bump");

  history
    .command("list")
    .description("List the current revision and the kept ones, newest first")
    .option("--squad <id>", "Squad id in the squads home")
    .option("--manifest <path>", "Squad manifest path")
    .option("--json", "Print JSON", false)
    .action(async (opts: ManifestOptions) => {
      const manifestPath = requireManifestPath(opts, registry);
      const { current, revisions } = await listManifestHistory(manifestPath);
      if (!current) throw new Error(`Squad manifest not found: ${manifestPath}`);
      if (opts.json) {
        writeJson({ manifestPath, current, revisions });
        return;
      }
      api.logger.info(`${manifestPath}: revision ${current.rev}, ${revisions.length} earlier kept`);
      api.logger.info(row(current, true));
      for (const revision of revisions) api.logger.info(row(revision, false));
    });

  history
    .command("diff")
    .description("Show what changed from one revision to another (default: to the current manifest)")
    .requiredOption("--from <rev>", "Revision number to compare from")
    .option("--to <rev>", "Revision number to compare to (default: current)")
    .option("--squad <id>", "Squad id in the squads home")
    .option("--manifest <path>", "Squad manifest path")
    .option("--json", "Print JSON", false)
    .action(async (opts: HistoryDiffOptions) => {
      const manifestPath = requireManifestPath(opts, registry);
      const from = await revisionOrThrow(manifestPath, parseRev("--from", opts.from));
      const to = await revisionOrThrow(manifestPath, opts.to === undefined ? undefined : parseRev("--to", opts.to));
      const diff = unifiedDiff(from.text, to.text, { from: `revision ${from.rev}`, to: `revision ${to.rev}` });
      if (opts.json) {
        writeJson({ manifestPath, from: from.rev, to: to.rev, changed: diff.length > 0, diff });
        return;
      }
      if (!diff.length) {
        api.logger.info(`revision ${from.rev} and revision ${to.rev} are identical`);
        return;
      }
      for (const line of diff) api.logger.info(line);
    });

  history
    .command("restore")
    .description("Make a kept revision the manifest again; the manifest it replaces is kept")
    .requiredOption("--rev <n>", "Revision number to restore")
    .option("--squad <id>", "Squad id in the squads home")
    .option("--manifest <path>", "Squad manifest path")
    .option("--json", "Print JSON", false)
    .action(async (opts: HistoryRestoreOptions) => {
      const manifestPath = requireManifestPath(opts, registry);
      const rev = parseRev("--rev", opts.rev);
      try {
        const workboard = await workboardForPath(manifestPath);
        const current = await restoreWithWorkflowScheduleCleanup(ctx.runClawCommand, manifestPath, rev, (cleanup) =>
          restoreManifestRevision(manifestPath, rev, { actor: "cli", workboard, ...cleanup }),
        );
        registry.invalidate();
        if (opts.json) {
          writeJson({ ok: true, manifestPath, restored: rev, current });
          return;
        }
        api.logger.info(`restored revision ${rev} as revision ${current.rev}`);
      } catch (error) {
        reportManifestError(error);
      }
    });

  history
    .command("undo")
    .description("Restore the revision before the current one")
    .option("--squad <id>", "Squad id in the squads home")
    .option("--manifest <path>", "Squad manifest path")
    .option("--json", "Print JSON", false)
    .action(async (opts: ManifestOptions) => {
      const manifestPath = requireManifestPath(opts, registry);
      try {
        const workboard = await workboardForPath(manifestPath);
        const result = await restoreWithWorkflowScheduleCleanup(ctx.runClawCommand, manifestPath, undefined, (cleanup) =>
          undoManifestChange(manifestPath, { actor: "cli", workboard, ...cleanup }),
        );
        registry.invalidate();
        if (opts.json) {
          writeJson({ ok: true, manifestPath, ...result });
          return;
        }
        api.logger.info(`restored revision ${result.restored} as revision ${result.current.rev}`);
      } catch (error) {
        reportManifestError(error);
      }
    });

  history
    .command("bump")
    .description("Raise one part of the squad's version")
    .requiredOption("--part <part>", "major, minor or patch")
    .option("--squad <id>", "Squad id in the squads home")
    .option("--manifest <path>", "Squad manifest path")
    .option("--json", "Print JSON", false)
    .action(async (opts: HistoryBumpOptions) => {
      const manifestPath = requireManifestPath(opts, registry);
      const part = opts.part;
      if (!isSquadVersionPart(part)) throw new Error(`--part must be major, minor or patch, got ${JSON.stringify(part ?? "")}`);
      try {
        const result = await bumpManifestVersion(manifestPath, part, { actor: "cli" });
        registry.invalidate();
        if (opts.json) {
          writeJson({ ok: true, manifestPath, ...result });
          return;
        }
        api.logger.info(`version ${result.from} to ${result.to} as revision ${result.current.rev}`);
      } catch (error) {
        reportManifestError(error);
      }
    });
}
