// Renders a PanelSnapshot into one self-contained HTML document. Pure: snapshot in, string out.
//
// The document is served to a sandboxed control-UI frame under a strict CSP, so it carries its own
// inline styles and references no external script, stylesheet, or image. Every value that originates
// from the manifest or squad memory is HTML-escaped: member roles, ephemeral purposes, the squad
// name, and filesystem paths are all operator- or agent-authored text, and the panel must render
// them as text, never as markup. The initial snapshot is embedded as JSON in a
// `<script type="application/json">` tag and the in-page runtime (PANEL_APP_SOURCE) reads it once
// and re-fetches live data itself, so the shell below never touches the DOM directly.

import { currentBuildInfo, formatBuildInfo, type BuildInfo } from "../../build-info.js";
import { NAMING_THEMES } from "../identity/art-styles.js";
import { INFERENCE_APP_SOURCE } from "../inference/inference-app.js";
import { LIBRARY_APP_SOURCE } from "../library/library-app.js";
import { PANEL_APP_SOURCE } from "./panel-app.js";
import type { PanelSnapshot, SquadListItem, SquadListProblem } from "./panel-data.js";
import { PANEL_STYLE } from "./panel-style.js";

export function esc(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

/**
 * JSON that is safe to embed inside `<script type="application/json">`: no `</script`
 * sequence (which would close the tag early), no U+2028/U+2029 (which JSON permits but no JS
 * string literal parser before ES2019 does), and no bare `&` (which an HTML parser inside a
 * non-`text/html` script tag may still treat as an entity start in some parsers).
 */
function serializeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

export function serializeSnapshotForScript(snapshot: PanelSnapshot): string {
  return serializeJsonForScript(snapshot);
}

const NAMING_THEMES_SCRIPT = `<script type="application/json" id="naming-themes">${serializeJsonForScript(NAMING_THEMES)}</script>`;

function doc(title: string, head: string, body: string, htmlClass: string): string {
  return `<!doctype html>
<html lang="en" class="${htmlClass}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${PANEL_STYLE}</style>${head}</head><body>
${body}
</body></html>
`;
}

const UNOPENED_SETTINGS_SHOWN = 4;

/** One squad that does not open: its name, why in a few plain words, and the file and reader output behind a disclosure. */
function unopenedSquadMarkup(squad: SquadListItem, problem: SquadListProblem): string {
  const shown = problem.settings.slice(0, UNOPENED_SETTINGS_SHOWN);
  const more = problem.settings.length - shown.length;
  const settings = shown.length
    ? `<span class="unopened-settings">${shown.map((name) => `<code>${esc(name)}</code>`).join("")}${more > 0 ? `<span class="dim">+${more} more</span>` : ""}</span>`
    : "";
  const lines = problem.details.length ? `<ul>${problem.details.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>` : "";
  return `<li class="unopened-item"><div class="unopened-head"><span class="unopened-name">${esc(squad.name ?? squad.id)}</span><span class="chip err">${esc(problem.summary)}</span>${settings}</div><details class="unopened-tech"><summary>Technical details</summary><div class="unopened-file"><code>${esc(problem.file)}</code><button type="button" class="btn ghost sm" data-copy="${esc(problem.file)}">Copy path</button></div>${lines}</details></li>`;
}

/**
 * The notice above the Create view. A host with no squad gets none. Otherwise it names a squad id
 * nothing answers to, each squad that does not open, and the squads that do.
 */
function unopenedMarkup(snapshot: Extract<PanelSnapshot, { configured: false }>): string {
  const parts: string[] = [];
  if (snapshot.unknownSquad !== undefined) parts.push(`<h2>There is no squad named ${esc(JSON.stringify(snapshot.unknownSquad))} here</h2>`);
  const unopened = snapshot.squads.flatMap((squad) => (squad.problem ? [unopenedSquadMarkup(squad, squad.problem)] : []));
  if (unopened.length) {
    parts.push(
      `<h2>${unopened.length === 1 ? "1 squad" : `${unopened.length} squads`} can't be opened</h2><p class="dim">ClawSquads can't use ${unopened.length === 1 ? "its squad file as it is" : "their squad files as they are"}. Fix a file and its squad opens here again. You can also build a new squad below.</p><ul class="unopened-list" role="list">${unopened.join("")}</ul>`,
    );
  }
  const open = snapshot.squads.filter((squad) => !squad.problem);
  if (open.length) {
    parts.push(
      `<div class="unopened-open"><span class="dim">Open a squad</span>${open.map((squad) => `<a class="btn ghost sm" href="?squad=${encodeURIComponent(squad.id)}">${esc(squad.name ?? squad.id)}</a>`).join("")}</div>`,
    );
  }
  if (snapshot.errors?.length) parts.push(`<ul>${snapshot.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>`);
  return parts.length ? `<section class="panel unopened">${parts.join("")}</section>\n` : "";
}

/**
 * Snapshot → one self-contained, escaped HTML document for the sandboxed control-UI frame.
 *
 * Unconfigured (no manifest, or a manifest that failed to parse): the squads that do not open,
 * each with a plain reason and its diagnostics behind a disclosure, plus a `#create`-only shell (nav, one
 * `view-create` section, the drawer, the embedded snapshot, and PANEL_APP_SOURCE) so the tab's
 * runtime can offer "New squad" even with nothing configured yet.
 *
 * Configured: the arcade shell — a `.views` switcher, six empty `<section class="view">`
 * containers (every one but `view-fight` starts hidden), and the drawer — plus the embedded
 * snapshot JSON and the two runtimes (PANEL_APP_SOURCE, then LIBRARY_APP_SOURCE in the same
 * script), which render every view client-side and poll `?live=1` for gateway/Workboard/usage/
 * ledger data and `?library=1` for the LIBRARY view.
 */
export function renderPanelHtml(snapshot: PanelSnapshot, build: BuildInfo = currentBuildInfo()): string {
  const head = `<script type="application/json" id="snapshot">${serializeSnapshotForScript(snapshot)}</script>\n${NAMING_THEMES_SCRIPT}`;
  if (!snapshot.configured) {
    return doc(
      "ClawSquads",
      head,
      `<nav class="views"><a href="#create">Create</a></nav>
<div class="wrap"><div class="marquee"><span class="small">ClawSquads</span><span class="big">No squad</span></div>
${unopenedMarkup(snapshot)}<section class="view" id="view-create"></section></div>
<div id="drawer"></div>
<script>${PANEL_APP_SOURCE}${LIBRARY_APP_SOURCE}${INFERENCE_APP_SOURCE}</script>`,
      "soft openclaw-native",
    );
  }

  const title = snapshot.team.name;
  const htmlClass = snapshot.skin?.id === "openclaw" ? "soft openclaw-native" : "soft";
  return doc(
    title,
    head,
    `<nav class="views"><a href="#fight">Squad</a><a href="#journey">Journey</a><a href="#select">Members</a><a href="#workflows">Workflows</a><a href="#workshop">Workshop</a><a href="#cabinet">Board</a><a href="#results">Results</a><a href="#records">Records</a><a href="#library">Library</a><span class="upd" id="upd"></span><span class="ver" title="${esc(buildTitle(build))}">v${esc(formatBuildInfo(build))}</span></nav>
<div class="wrap"><div class="marquee"><span class="small">ClawSquads</span><span class="big">${esc(title)}</span><select id="squad-switch" aria-label="Squad"></select><button type="button" id="proposal-chip" data-proposal-chip="1" hidden></button></div>
<section class="view" id="view-fight"></section><section class="view" id="view-journey" hidden></section><section class="view" id="view-select" hidden></section><section class="view" id="view-workflows" hidden></section><section class="view" id="view-workshop" hidden></section><section class="view" id="view-cabinet" hidden></section><section class="view" id="view-results" hidden></section><section class="view" id="view-records" hidden></section><section class="view" id="view-library" hidden></section><section class="view" id="view-create" hidden></section></div>
<div id="drawer"></div>
<script>${PANEL_APP_SOURCE}${LIBRARY_APP_SOURCE}${INFERENCE_APP_SOURCE}</script>`,
    htmlClass,
  );
}

/** Hover text for the nav's version stamp: the full commit facts behind the short label. */
function buildTitle(build: BuildInfo): string {
  return `clawsquads ${build.version}, commit ${build.commit}${build.dirty ? " (uncommitted changes)" : ""}${build.builtAt ? `, built ${build.builtAt}` : ""}`;
}
