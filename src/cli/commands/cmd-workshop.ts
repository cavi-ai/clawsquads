// `clawsquads workshop`: the Workshop's list from the terminal, one item in full, and applying or
// discarding one.
import { resolveWorkshopMode } from "../../config.js";
import { nativeAgentIds } from "../../squad/squad-registry.js";
import { createWorkflowApplier } from "../../workflow/workflow-apply.js";
import { boardPortFor } from "../../workboard/adapters/index.js";
import { isSquadSuggestionId, type SquadSuggestion } from "../../workshop/squad-suggest.js";
import {
  applyWorkshopItem,
  discardSquadSuggestion,
  discardWorkshopItem,
  findSquadSuggestion,
  findWorkshopItem,
  listWorkshop,
  type WorkshopDeps,
} from "../../workshop/workshop.js";
import type { WorkshopItem } from "../../workshop/workshop-items.js";
import { createWorkshopStore, resolveWorkshopDir } from "../../workshop/workshop-store.js";
import { refuseCommand, unknownSquadText } from "../cli-output.js";
import type { CliCommand, CliContext } from "../helpers.js";

type WorkshopOptions = { squad?: string; id?: string; json?: boolean };

const summary = (item: WorkshopItem) => ({
  id: item.id,
  source: item.source,
  kind: item.kind,
  title: item.title,
  workflowId: item.workflowId,
  steps: item.workflow.steps.length,
  replaces: item.replaces,
  ...(item.submittedBy ? { submittedBy: item.submittedBy } : {}),
  ...(item.submittedAt ? { submittedAt: item.submittedAt } : {}),
  errors: item.errors,
});

function row(item: WorkshopItem): string {
  const steps = item.workflow.steps.length;
  const facts = [`workflow ${item.workflowId}`, `${steps} ${steps === 1 ? "step" : "steps"}`, item.replaces ? "changes a workflow the squad has" : "new"];
  const refused = item.errors.length ? `; cannot be applied: ${item.errors.join("; ")}` : "";
  return `${item.id}  ${item.kind}  ${item.title} (${facts.join(", ")}${refused})`;
}

const squadRow = (suggestion: SquadSuggestion): string => `${suggestion.id}  ${suggestion.kind}  ${suggestion.title}`;

export function registerWorkshopCommands(command: CliCommand, ctx: CliContext): void {
  const { api, pluginConfig, writeJson, registry, workflowProposals, runClawCommand, ledger } = ctx;
  const mode = resolveWorkshopMode(pluginConfig);
  const readHostConfig = () => (ctx.readHostConfig ? ctx.readHostConfig() : api.config);
  const deps: WorkshopDeps = {
    registry,
    sources: {
      run: runClawCommand,
      ledger,
      activity: ledger,
      squadAgents: () => registry.list().flatMap((entry) => (entry.manifest ? nativeAgentIds(entry.manifest) : [])),
    },
    proposals: workflowProposals,
    store: createWorkshopStore(resolveWorkshopDir(pluginConfig)),
    readHostConfig,
    apply: createWorkflowApplier({
      registry,
      run: runClawCommand,
      workboardFor: (manifest) => boardPortFor(manifest, { run: runClawCommand, hostConfig: readHostConfig(), readOnly: true }),
      readHostConfig,
    }),
    actor: "cli",
  };
  const workshop = command
    .command("workshop")
    .description("Workflow and squad suggestions and pending workflow proposals for a squad: list, show, apply, discard");

  /** A refused command: errors on stdout as JSON, or one logger line each, and exit 1. */
  const fail = (opts: WorkshopOptions, errors: string[]): void => refuseCommand(ctx, opts, errors);
  /** The named squad and the item id the command needs; undefined once a refusal was reported. */
  const target = (opts: WorkshopOptions, needsId: boolean) => {
    const squadId = (opts.squad ?? "").trim();
    const manifest = registry.get(squadId)?.manifest;
    if (!manifest) {
      fail(opts, [unknownSquadText(registry, squadId)]);
      return undefined;
    }
    const itemId = (opts.id ?? "").trim();
    if (needsId && !itemId) {
      fail(opts, ["pass --id <item> (see clawsquads workshop list)"]);
      return undefined;
    }
    return { squadId, manifest, itemId };
  };

  workshop
    .command("list")
    .description("List what waits in the Workshop: pending workflow proposals, then workflow and squad suggestions")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .option("--json", "Print JSON", false)
    .action(async (opts: WorkshopOptions) => {
      const at = target(opts, false);
      if (!at) return;
      const { items, squad, notes } = await listWorkshop(deps, at.manifest);
      if (opts.json) {
        writeJson({ ok: true, squad: at.squadId, mode, items: items.map(summary), squadSuggestions: squad, notes });
        return;
      }
      const count = items.length + squad.length;
      api.logger.info(`squad ${at.squadId}: ${count} Workshop ${count === 1 ? "item" : "items"} (mode ${mode})`);
      for (const item of items) api.logger.info(row(item));
      for (const suggestion of squad) api.logger.info(squadRow(suggestion));
      for (const note of notes) api.logger.warn(note);
    });

  workshop
    .command("show")
    .description("Show one Workshop item: its reason, its evidence and its diff against the live workflow")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .requiredOption("--id <item>", "Item id from workshop list")
    .option("--json", "Print JSON", false)
    .action(async (opts: WorkshopOptions) => {
      const at = target(opts, true);
      if (!at) return;
      if (isSquadSuggestionId(at.itemId)) {
        const shown = await findSquadSuggestion(deps, at.manifest, at.itemId);
        if (!shown.ok) return fail(opts, shown.errors);
        const { suggestion } = shown;
        if (opts.json) {
          writeJson({ ok: true, squad: at.squadId, suggestion });
          return;
        }
        api.logger.info(squadRow(suggestion));
        for (const line of suggestion.why) api.logger.info(`why: ${line}`);
        if (suggestion.evidence.length) api.logger.info(`rests on: ${suggestion.evidence.join(", ")}`);
        return;
      }
      const found = await findWorkshopItem(deps, at.manifest, at.itemId);
      if (!found.ok) return fail(opts, found.errors);
      const { item } = found;
      if (opts.json) {
        writeJson({ ok: true, squad: at.squadId, item });
        return;
      }
      api.logger.info(row(item));
      for (const line of item.why) api.logger.info(`why: ${line}`);
      if (item.evidence.length) api.logger.info(`rests on: ${item.evidence.join(", ")}`);
      if (!item.diff.length) api.logger.info("the same as the workflow the squad has now");
      for (const line of item.diff) api.logger.info(line);
    });

  workshop
    .command("apply")
    .description("Save one item's workflow to the squad; the manifest it replaces is kept in history")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .requiredOption("--id <item>", "Item id from workshop list")
    .option("--json", "Print JSON", false)
    .action(async (opts: WorkshopOptions) => {
      const at = target(opts, true);
      if (!at) return;
      const result = await applyWorkshopItem(deps, at.manifest, at.itemId);
      if (!result.ok) return fail(opts, result.errors);
      const { item } = result;
      if (opts.json) {
        writeJson({ ok: true, squad: at.squadId, id: item.id, workflowId: item.workflowId, applied: true });
      } else {
        api.logger.info(`applied ${item.id}: workflow ${item.workflowId} is saved to squad ${at.squadId}`);
      }
    });

  workshop
    .command("discard")
    .description("Drop one item: a suggestion stays out of the list, a pending proposal is removed")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .requiredOption("--id <item>", "Item id from workshop list")
    .option("--json", "Print JSON", false)
    .action(async (opts: WorkshopOptions) => {
      const at = target(opts, true);
      if (!at) return;
      const result = isSquadSuggestionId(at.itemId)
        ? await discardSquadSuggestion(deps, at.manifest, at.itemId)
        : await discardWorkshopItem(deps, at.manifest, at.itemId);
      if (!result.ok) return fail(opts, result.errors);
      if (opts.json) {
        writeJson({ ok: true, squad: at.squadId, id: at.itemId, discarded: true });
      } else {
        api.logger.info(`discarded ${at.itemId} from squad ${at.squadId}`);
      }
    });
}
