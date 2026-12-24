import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import fs from "node:fs/promises";
import path from "node:path";
import {
  buildWorkflowRunRecord,
  readTaskRecord,
  taskRecordMarkdown,
  workflowRunRecordMarkdown,
  type TaskRecord,
  type WorkflowRunRecord,
} from "../../ledger/quality.js";
import { byStamp, compareStamps, summarize, type StampSummary } from "../../ledger/report.js";
import { createLedgerSampler, type FinishedCard } from "../../ledger/sampler.js";
import { listWorkflows } from "../../manifest/squad-manifest.js";
import { boardPortFor } from "../../workboard/adapters/index.js";
import { readBoardCards, workflowCardLinks } from "../../workflow/workflow-run.js";
import {
  loadManifest,
  parseSinceDate,
  type CliCommand,
  type CliContext,
  type LedgerBackfillOptions,
  type LedgerCompareOptions,
  type LedgerExportOptions,
  type LedgerRecordOptions,
  type LedgerReportOptions,
  type LedgerStampOptions,
} from "../helpers.js";
import { fail, failureText } from "../../values.js";

export function registerLedgerCommands(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, writeText, runClawCommand, registry, ledger } = ctx;
    const ledgerCommand = command
      .command("ledger")
      .description("Run history and version stamps: report, stamp, export, compare");

    /** Every `ledger *` subcommand starts here: an unavailable store is the one failure they share. */
    function ledgerUnavailable(): string | undefined {
      return ledger.unavailable;
    }

    ledgerCommand
      .command("report")
      .description("Summarize recorded run outcomes, per member and in total")
      .option("--member <id>", "Limit to one member")
      .option("--squad <id>", "Only runs on this squad's board")
      .option("--since <date>", "Only runs completed on/after this UTC date (YYYY-MM-DD)")
      .option("--json", "Print JSON", false)
      .action(async (opts: LedgerReportOptions) => {
        const reason = ledgerUnavailable();
        if (reason) {
          writeJson(fail(reason));
          process.exitCode = 1;
          return;
        }
        const since = parseSinceDate(opts.since);
        const allRuns = ledger.listRuns(opts.member ? { member: opts.member } : {});
        const runs = opts.squad ? allRuns.filter((run) => run.boardId === opts.squad) : allRuns;
        const stamps = ledger.listStamps(opts.member);
        const result = summarize(runs, stamps, since !== undefined ? { since } : {});
        if (opts.json) {
          writeJson(result);
          return;
        }
        api.logger.info(
          `${result.totals.runs} run(s): ${result.totals.completed} completed, ${result.totals.failed} failed`,
        );
        for (const m of result.members) {
          api.logger.info(
            `${m.member}: runs=${m.runs} completed=${m.completed} failed=${m.failed} tokens/run=${m.tokensPerRun.toFixed(1)} cost/run=${
              m.costPerRun === null ? "n/a" : m.costPerRun.toFixed(4)
            } median-duration-ms=${m.medianDurationMs}`,
          );
        }
      });

    ledgerCommand
      .command("stamp")
      .description("Record every standing member's installed skill state")
      .option("--manifest <path>", "Squad manifest path")
      .option("--squad <id>", "Squad id in the squads home")
      .option("--json", "Print JSON", false)
      .action(async (opts: LedgerStampOptions) => {
        const reason = ledgerUnavailable();
        if (reason) {
          writeJson(fail(reason));
          process.exitCode = 1;
          return;
        }
        const { manifest, manifestPath } = await loadManifest(opts, registry);
        const sampler = createLedgerSampler({
          run: runClawCommand,
          store: ledger,
          now: () => Date.now(),
          readFile: (filePath) => fs.readFile(filePath),
        });
        const stamped = await sampler.stampMembers(manifest, manifestPath);
        if (opts.json) {
          writeJson({ stamped });
          return;
        }
        for (const [member, stampId] of Object.entries(stamped)) {
          api.logger.info(`stamped ${member}: ${stampId}`);
        }
      });

    ledgerCommand
      .command("export")
      .description("Export every recorded run and stamp as JSON Lines")
      .requiredOption("--out <file>", "Output .jsonl path")
      .option("--json", "Print JSON", false)
      .action(async (opts: LedgerExportOptions) => {
        const reason = ledgerUnavailable();
        if (reason) {
          writeJson(fail(reason));
          process.exitCode = 1;
          return;
        }
        const runs = ledger.listRuns();
        const stamps = ledger.listStamps();
        const outPath = opts.out as string;
        const lines = [...runs.map((r) => JSON.stringify(r)), JSON.stringify({ stamps })];
        await fs.mkdir(path.dirname(outPath), { recursive: true });
        await fs.writeFile(outPath, `${lines.join("\n")}\n`);
        if (opts.json) {
          writeJson({ out: outPath, runs: runs.length, stamps: stamps.length });
          return;
        }
        api.logger.info(`wrote ${runs.length} run(s) and ${stamps.length} stamp(s) to ${outPath}`);
      });

    ledgerCommand
      .command("compare")
      .description("Compare a member's two latest version stamps")
      .requiredOption("--member <id>", "Member id")
      .option("--json", "Print JSON", false)
      .action(async (opts: LedgerCompareOptions) => {
        const reason = ledgerUnavailable();
        if (reason) {
          writeJson(fail(reason));
          process.exitCode = 1;
          return;
        }
        const member = opts.member as string;
        const runs = ledger.listRuns({ member });
        const stamps = ledger.listStamps(member);
        const series = byStamp(runs, stamps, member);
        if (series.length < 2) {
          throw new Error(
            `Need at least two stamps for "${member}" to compare; have ${series.length}. Run "ledger stamp" first.`,
          );
        }
        const [before, after] = series.slice(-2) as [StampSummary, StampSummary];
        const comparison = compareStamps(before, after);
        if (opts.json) {
          writeJson({ member, before, after, comparison });
          return;
        }
        const side = (summary: StampSummary): string =>
          summary.squad
            ? `${summary.stampId.slice(0, 8)} (version ${summary.squad.version}, revision ${summary.squad.rev})`
            : summary.stampId.slice(0, 8);
        api.logger.info(`${member}: ${side(before)} -> ${side(after)}: ${comparison.verdict}`);
      });

    ledgerCommand
      .command("record")
      .description("The quality record of one card, or of one run of a workflow: outcome, review, time, and tokens by member and model")
      .option("--card <id>", "A card id")
      .option("--manifest <path>", "Squad manifest path (with --workflow)")
      .option("--squad <id>", "Squad id in the squads home (with --workflow)")
      .option("--workflow <id>", "A workflow id")
      .option("--run <n>", "The workflow run number; defaults to the newest run on the board")
      .option("--md", "Print Markdown", false)
      .option("--json", "Print JSON", false)
      .option("--html <path>", "Write the workflow run as a report page to a new file (with --workflow)")
      .action(async (opts: LedgerRecordOptions) => {
        const reason = ledgerUnavailable();
        if (reason) {
          writeJson(fail(reason));
          process.exitCode = 1;
          return;
        }
        const print = (record: TaskRecord | WorkflowRunRecord, markdown: string): void => {
          if (opts.json) {
            writeJson(record);
          } else if (opts.md) {
            writeText(markdown);
          } else {
            for (const line of markdown.split("\n")) api.logger.info(line);
          }
        };
        if (opts.html && (opts.card || !opts.workflow)) throw new Error("ledger record: --html writes a workflow run: pass --workflow <id> without --card");
        if (opts.card) {
          const run = ledger.getRun(opts.card);
          if (!run) throw new Error(`ledger record: no run is recorded for card ${opts.card}`);
          const squadId = run.boardId;
          const manifest = squadId !== undefined ? registry.get(squadId)?.manifest : undefined;
          const board = squadId !== undefined
            ? await readBoardCards(runClawCommand, squadId, undefined, { board: boardPortFor(manifest, { run: runClawCommand, hostConfig: api.config }) })
            : undefined;
          if (board && !board.ok) api.logger.warn(`ledger record: workflow link not read: ${failureText(board)}`);
          const link = squadId !== undefined && board?.ok ? workflowCardLinks(squadId, board.cards).get(run.cardId) : undefined;
          const record = readTaskRecord(ledger, run, link);
          print(record, taskRecordMarkdown(record));
          return;
        }
        if (!opts.workflow) throw new Error("ledger record needs --card <id> or --workflow <id>");
        const { manifest } = await loadManifest(opts, registry);
        const workflow = listWorkflows(manifest).find((entry) => entry.id === opts.workflow);
        if (!workflow) throw new Error(`ledger record: ${manifest.id} has no workflow ${opts.workflow}`);
        const board = await readBoardCards(runClawCommand, manifest.id, undefined, {
          board: boardPortFor(manifest, { run: runClawCommand, hostConfig: api.config }),
        });
        if (!board.ok) throw new Error(`ledger record: ${failureText(board)}`);
        const links = [...workflowCardLinks(manifest.id, board.cards)].filter(([, link]) => link.workflow === workflow.id);
        const runNumber = opts.run !== undefined ? Number(opts.run) : links.reduce((latest, [, link]) => Math.max(latest, link.run), 0);
        if (!Number.isSafeInteger(runNumber) || runNumber < 1) {
          throw new Error(
            opts.run !== undefined
              ? `ledger record: --run must be a positive whole number, got ${opts.run}`
              : `ledger record: ${workflow.id} has no run on the board`,
          );
        }
        const runLinks = links.filter(([, link]) => link.run === runNumber);
        if (!runLinks.length) throw new Error(`ledger record: ${workflow.id} run ${runNumber} is not on the board`);
        if (opts.html) {
          const readReport = ctx.deps.runReport;
          if (!readReport) throw new Error("ledger record: --html needs the report page, and this command line was started without it");
          const report = await readReport({ ledger, run: runClawCommand, now: Date.now }, manifest, workflow.id, runNumber, board.cards);
          if (!report.ok) throw new Error(`ledger record: ${failureText(report)}`);
          const target = path.resolve(opts.html);
          try {
            await fs.writeFile(target, report.content, { flag: "wx", mode: 0o600 });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST") {
              throw new Error(`ledger record: ${target} already exists. Choose a new report file.`);
            }
            throw error;
          }
          api.logger.info(`Wrote ${target}`);
          return;
        }
        const tasks = runLinks.flatMap(([cardId, link]) => {
          const run = ledger.getRun(cardId);
          return run ? [readTaskRecord(ledger, run, link)] : [];
        });
        const record = buildWorkflowRunRecord({
          squad: manifest.id,
          workflow: workflow.id,
          run: runNumber,
          stepOrder: workflow.steps.map((step) => step.id),
          tasks,
        });
        print(record, workflowRunRecordMarkdown(record));
      });

    ledgerCommand
      .command("backfill")
      .description(
        "Fill in cost for runs the ledger already has tokens for, via `sessions.usage` (on demand, not on the live path)",
      )
      .option("--squad <id>", "Only runs on this squad's board")
      .option("--json", "Print JSON", false)
      .action(async (opts: LedgerBackfillOptions) => {
        const reason = ledgerUnavailable();
        if (reason) {
          writeJson(fail(reason));
          process.exitCode = 1;
          return;
        }
        const targets = ledger
          .listRuns()
          .filter((r) => r.missingCost === true && r.sessionKey !== undefined && (!opts.squad || r.boardId === opts.squad));
        const sampler = createLedgerSampler({
          run: runClawCommand,
          store: ledger,
          now: () => Date.now(),
          readFile: (filePath) => fs.readFile(filePath),
        });
        let backfilled = 0;
        const errors: string[] = [];
        for (const r of targets) {
          const card: FinishedCard = {
            id: r.cardId,
            agentId: r.member,
            status: r.status === "failed" ? "blocked" : "done",
            sessionKey: r.sessionKey as string,
            ...(r.runId !== undefined ? { runId: r.runId } : {}),
            ...(r.startedAt !== undefined ? { startedAt: r.startedAt } : {}),
            ...(r.completedAt !== undefined ? { completedAt: r.completedAt } : {}),
            ...(r.model !== undefined ? { model: r.model } : {}),
          };
          try {
            await sampler.backfillCardCost(r.boardId ?? opts.squad ?? "", card);
            backfilled += 1;
          } catch (error) {
            errors.push(`${r.cardId}: ${formatErrorMessage(error)}`);
          }
        }
        if (opts.json) {
          writeJson({ backfilled, errors });
          return;
        }
        api.logger.info(
          `ledger backfill: ${backfilled} run(s) updated${errors.length ? `, ${errors.length} error(s): ${errors.join("; ")}` : ""}`,
        );
      });
}
