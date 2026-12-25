import { GGUF_FAMILIES } from "../../host/catalog/gguf-discovery.js";
import { DEFAULT_TOKENS_PER_TOOL } from "../../profiles/mcp-profiler.js";
import { TAB_RULES_SOURCE } from "../../tab-rules/index.js";
import { DEFAULT_PRESET } from "../../templates/presets.js";
import { WORKBOARD_REVIEW_NOTE_LIMIT } from "../../workboard/workboard-runner.js";
import { FUN_NAME_POOLS, NAMING_THEMES, TEAM_ART_STYLES } from "../identity/art-styles.js";
import { readTabChunks } from "../tab-chunks.js";
import { RESTYLE_VIBE_PRESETS } from "./restyle-template.js";

// In-page runtime for the ClawSquads control-UI tab: browser JavaScript, plain ES2020, no imports,
// no bundler. It reads the embedded #snapshot JSON once, polls ?live=1 every 30s and renders every
// view client-side; any value that could carry manifest- or agent-authored text goes through esc()
// before it becomes innerHTML. The chunks in ./panel-app run as one script, in this order.
const PANEL_CHUNKS = [
  "core/01-squad-query",
  "core/01b-creature-face",
  "forms/02-form-for-host-agent",
  "forms/02b-preserved-work-task",
  "journey/03-card-retry-button",
  "journey/03a-journey-who-card",
  "journey/03b-journey-battle",
  "journey/03c-journey-theater",
  "journey/03d-journey-edges",
  "journey/04-journey-after-render",
  "squad/04b-empty-catalog",
  "squad/05-member-status",
  "squad/05b-away-recap-markup",
  "squad/05c-review-queue",
  "squad/05d-review-diff",
  "squad/06-render-ephemeral-facts",
  "workflows/07-render-scan-skills",
  "workflows/07b-render-workflow-proposal-review",
  "workflows/07c-workflow-width-for-chars",
  "workflows/08-render-workflow-card",
  "squad/08b-team-check-model",
  "forms/09-field-markup",
  "forms/09b-restyle-card-markup",
  "results/10-dash-task-rows",
  "results/10a-render-roi-strip",
  "drawers/10b-card-drawer",
  "drawers/10c-agent-card-modal",
  "core/11-read-form",
  "core/11b-resume-job",
  "core/11c-danger-confirm",
  "drawers/12-first-drawer-control",
  "drawers/12b-create-starter",
  "core/13-loadout-set",
  "core/13b-on-browse-click",
  "workflows/14-remember-scan-model",
  "core/14b-click-actions",
  "core/14c-keys-and-boot",
  "views/15-records",
  "views/16-workshop",
  "views/17-history",
  "views/18-skill-changes",
  "views/19-swarm-overview",
] as const;

/** Values the server owns that a chunk names as `__TAB_NAME__`. */
const PANEL_VALUES = {
  DEFAULT_PRESET,
  GGUF_FAMILIES,
  RESTYLE_VIBE_PRESETS: RESTYLE_VIBE_PRESETS.map(({ label, prompt }) => [label, prompt]),
  ART_STYLES: TEAM_ART_STYLES.map(({ id, label, emoji }) => [id, label, emoji]),
  DEFAULT_ART_STYLE: TEAM_ART_STYLES[0]!.id,
  FUN_NAMES: [...new Set(Object.values(FUN_NAME_POOLS).flat())],
  NAMING_THEMES: NAMING_THEMES.map(({ id, label, description, names }) => ({ id, label, description, names: [...names] })),
  TOKENS_PER_TOOL: DEFAULT_TOKENS_PER_TOOL,
  REVIEW_NOTE_LIMIT: WORKBOARD_REVIEW_NOTE_LIMIT,
};

// The rules the tab shares with the server (src/tab-rules) come first, as their own function
// source, so every chunk calls the same body the server runs.
export const PANEL_APP_SOURCE =
  '\n"use strict";\n' + TAB_RULES_SOURCE + readTabChunks(new URL("./panel-app/", import.meta.url), PANEL_CHUNKS, PANEL_VALUES);
