import { TAB_RULES_SOURCE } from "../../tab-rules/index.js";
import { readTabModules } from "../tab-chunks.js";
import { PANEL_VALUES } from "./panel-values.js";

// In-page runtime for the ClawSquads control-UI tab: browser JavaScript ES modules, no bundler. It reads the embedded #snapshot JSON once, refreshes live data outside Library and renders every
// view client-side; any value that could carry manifest- or agent-authored text goes through esc()
// before it becomes innerHTML. The modules in ./panel-app run as one script, in this order.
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
  "squad/04c-member-matrix",
  "squad/05-member-status",
  "squad/05b-away-recap-markup",
  "squad/05c-review-queue",
  "squad/05d-review-diff",
  "squad/06-render-ephemeral-facts",
  "workflows/07-render-scan-skills",
  "workflows/07b-render-workflow-proposal-review",
  "workflows/07c-workflow-width-for-chars",
  "workflows/07d-mcp-profiler",
  "workflows/08-render-workflow-card",
  "workflows/08a-workflow-engine-compare",
  "squad/08b-team-check-model",
  "squad/08c-health-fixes",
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
  "drawers/12a-welcome-view",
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

// The rules the tab shares with the server (src/tab-rules) come first, as their own function
// source, so every module calls the same body the server runs; then the server's values.
export const PANEL_APP_SOURCE =
  '\n"use strict";\n' + TAB_RULES_SOURCE + "var PANEL_VALUES = " + JSON.stringify(PANEL_VALUES) + ";\n" +
  readTabModules(new URL("./panel-app/", import.meta.url), PANEL_CHUNKS);
