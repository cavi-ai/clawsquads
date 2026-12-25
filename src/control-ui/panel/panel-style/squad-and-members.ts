export const STYLE_SQUAD_AND_MEMBERS = `/* SQUAD view: work bar hero, roster grid, in-flight rows, secondary actions, Team check. */
.grid.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; margin: 0 0 16px; }
.grid.cards.eph { margin-top: -4px; }
.mm-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px 16px; margin: 0 0 12px; padding: 0 0 10px; border-bottom: calc(1px * var(--border-scale)) solid var(--gold); }
html.soft .mm-head { border-bottom: 1px solid var(--border-subtle); }
.mm-head-title { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 12px; }
.mm-head-sub { font-size: 12px; color: var(--dim); font-variant-numeric: tabular-nums; }
.mm-head h2, html.soft .mm-head h2 { margin: 0; padding: 0; border: 0; }
.mm-head .btn.sm { min-height: 36px; padding: 6px 12px; font-size: 13px; }
.model-suggest { container-type: inline-size; margin: 0 0 14px; padding: 12px 14px; background: color-mix(in srgb, var(--tile2) 70%, transparent); border: 1px solid var(--border-subtle); border-radius: var(--radius); }
.ms-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.ms-summary { margin: 0; font-size: 13px; line-height: 1.45; }
.ms-wrap { overflow-x: auto; max-width: 100%; }
.model-suggest table { width: 100%; border-spacing: 0; font-size: 13px; text-align: left; }
.model-suggest :is(th, td) { padding: 10px 10px; vertical-align: top; text-align: left; border-bottom: 1px solid var(--border-subtle); overflow-wrap: anywhere; }
.model-suggest thead th { color: var(--dim); font-weight: 600; font-size: 12px; padding-top: 6px; padding-bottom: 8px; }
.model-suggest tbody tr:last-child :is(th, td) { border-bottom: 0; }
.model-suggest .ms-check { width: 38px; text-align: center; vertical-align: middle; }
.model-suggest .ms-check input[type="checkbox"] { width: 16px; height: 16px; margin: 0; accent-color: var(--gold); cursor: pointer; }
.model-suggest .ms-name { display: block; font-weight: 700; color: var(--ink); line-height: 1.3; }
.model-suggest .ms-tier { display: inline-block; margin-top: 4px; font-size: 12px; color: var(--dim); }
.model-suggest .ms-model { display: block; font-weight: 600; color: var(--ink); line-height: 1.3; }
.model-suggest .ms-provider { display: block; font-size: 12px; }
.model-suggest td .chip { display: inline-block; margin-top: 4px; }
.model-suggest .ms-why { max-width: 38ch; line-height: 1.45; color: var(--ink); }
.model-suggest .chip.ok { color: var(--lime); }
.model-suggest .chip.cyan { color: var(--cyan); }
.model-suggest .chip.dim { color: var(--dim); }
.ms-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 10px; }
.ms-foot .btn.sm { min-height: 36px; padding: 6px 14px; font-size: 13px; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
@container (max-width: 720px) {
  .model-suggest thead { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
  .model-suggest :is(table, tbody) { display: block; }
  .model-suggest tbody tr { display: grid; grid-template-columns: 24px minmax(0, 1fr) minmax(0, 1fr); gap: 8px 12px; border-top: 1px solid var(--border-subtle); padding: 12px 0; }
  .model-suggest tbody :is(th, td) { min-width: 0; padding: 0; border: 0; }
  .model-suggest tbody td.ms-check { grid-row: 1; grid-column: 1; text-align: left; align-self: center; }
  .model-suggest tbody th { grid-row: 1; grid-column: 2 / -1; display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; }
  .model-suggest tbody .ms-tier { margin-top: 0; }
  .model-suggest tbody td[data-label="Current"] { grid-column: 2; }
  .model-suggest tbody td[data-label="Suggested"] { grid-column: 3; }
  .model-suggest tbody td.ms-why { grid-column: 2 / -1; max-width: none; }
  .model-suggest tbody td:not(.ms-check)::before { content: attr(data-label); display: block; color: var(--dim); font-size: 12px; font-weight: 600; margin-bottom: 2px; }
  .ms-foot { justify-content: flex-start; }
}
.member-matrix { overflow-x: auto; max-width: 100%; background: var(--tile); border: 1px solid var(--border-subtle); border-radius: var(--radius-panel); scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--ink) 28%, transparent) transparent; }
.member-matrix table { width: 100%; border-spacing: 0; font-size: 13px; text-align: left; }
.member-matrix :is(td,th) { min-width: 7.5rem; max-width: 16rem; padding: 11px 12px; vertical-align: middle; overflow-wrap: anywhere; border-bottom: 1px solid color-mix(in srgb, var(--ink) 7%, transparent); transition: background 0.12s; }
.member-matrix thead th { position: sticky; top: 0; z-index: 2; background: var(--tile2); color: var(--dim); font-size: 12px; font-weight: 700; white-space: nowrap; border-bottom: 1px solid var(--border-strong); padding: 10px 12px; }
.member-matrix tbody tr:last-child :is(td,th) { border-bottom: 0; }
.member-matrix tbody tr:nth-child(even) td, .member-matrix tbody tr:nth-child(even) th:first-child { background: color-mix(in srgb, var(--bg2) 45%, var(--tile)); }
.member-matrix tbody tr:hover td, .member-matrix tbody tr:hover th:first-child { background: color-mix(in srgb, var(--tile2) 82%, var(--tile)); }
.member-matrix th:first-child { position: sticky; left: 0; z-index: 1; min-width: 13.5rem; background: var(--tile); text-align: left; box-shadow: 1px 0 0 var(--border-subtle); }
.member-matrix thead th:first-child { z-index: 3; background: var(--tile2); }
.mm-member-head { display: flex; align-items: center; gap: 7px; }
.mm-tier-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--cyan); }
.mm-tier-dot.coordinator { background: var(--metric-warn, var(--gold)); box-shadow: 0 0 0 3px color-mix(in srgb, var(--metric-warn, var(--gold)) 20%, transparent); }
.mm-tier-dot.specialist { background: var(--cyan); }
.mm-tier-dot.ephemeral { background: var(--lime); }
#view-select .member-matrix th .btn.link.mm-member-name { flex: 1 1 auto; min-width: 0; display: inline; width: auto; padding: 0; margin: 0; min-height: 0; font-size: 13.5px; font-weight: 700; line-height: 1.3; text-align: left; color: var(--ink); text-decoration: none; white-space: normal; overflow-wrap: anywhere; }
#view-select .member-matrix th .btn.link.mm-member-name:hover { color: var(--link, var(--cyan)); text-decoration: underline; text-underline-offset: 2px; }
.mm-card-btn { appearance: none; -webkit-appearance: none; flex: none; padding: 2px 7px; font-family: var(--font-content); font-size: 12px; font-weight: 600; color: var(--dim); background: color-mix(in srgb, var(--ink) 6%, transparent); border: 1px solid var(--border-subtle); border-radius: min(999px, calc(var(--radius) * 100)); cursor: pointer; }
.mm-card-btn:hover { color: var(--ink); border-color: var(--cyan); background: color-mix(in srgb, var(--cyan) 14%, transparent); }
.mm-card-btn:focus-visible { outline: 2px solid var(--cyan); outline-offset: 2px; }
.mm-member-meta { display: flex; flex-wrap: wrap; gap: 2px 6px; margin-top: 3px; padding-left: 15px; }
.mm-member-meta span { font-size: 12px; font-weight: 500; color: var(--dim); }
.mm-member-meta span + span::before { content: "·"; margin-right: 6px; color: var(--dim); }
.mm-empty { color: color-mix(in srgb, var(--dim) 65%, transparent); font-size: 13px; }
.mm-pill { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; padding: 3px 9px; border-radius: min(999px, calc(var(--radius) * 100)); font-size: 12px; font-weight: 600; line-height: 1.3; white-space: nowrap; border: 1px solid var(--border-subtle); background: color-mix(in srgb, var(--ink) 6%, transparent); color: var(--ink); }
.mm-pill i { flex: none; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.mm-pill.teal, .mm-pill.ok { color: var(--metric-good, var(--lime)); background: color-mix(in srgb, var(--metric-good, var(--lime)) 13%, var(--bg2)); border-color: color-mix(in srgb, var(--metric-good, var(--lime)) 36%, transparent); }
.mm-pill.cyan { color: var(--link, var(--cyan)); background: color-mix(in srgb, var(--cyan) 13%, var(--bg2)); border-color: color-mix(in srgb, var(--cyan) 36%, transparent); }
.mm-pill.violet { color: var(--ink); background: color-mix(in srgb, var(--viz-s5, var(--cyan)) 16%, var(--bg2)); border-color: color-mix(in srgb, var(--viz-s5, var(--cyan)) 42%, transparent); }
.mm-pill.warn { color: var(--metric-warn, var(--orange)); background: color-mix(in srgb, var(--metric-warn, var(--orange)) 14%, var(--bg2)); border-color: color-mix(in srgb, var(--metric-warn, var(--orange)) 38%, transparent); }
.mm-pill.ko { color: var(--metric-bad, var(--red)); background: color-mix(in srgb, var(--metric-bad, var(--red)) 14%, var(--bg2)); border-color: color-mix(in srgb, var(--metric-bad, var(--red)) 38%, transparent); }
.mm-pill.dim { color: var(--dim); background: var(--bg2); }
.mm-model { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; }
.mm-model-chip { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; font-weight: 600; padding: 2px 7px; border-radius: var(--radius); background: color-mix(in srgb, var(--ink) 8%, var(--bg2)); border: 1px solid var(--border-subtle); color: var(--ink); white-space: nowrap; }
.mm-sub { display: block; font-size: 12px; color: var(--dim); }
.mm-pills { display: flex; flex-wrap: wrap; gap: 4px; }
.mm-chip { display: inline-flex; align-items: center; max-width: 14rem; padding: 2px 7px; font-size: 12px; font-weight: 500; color: var(--ink); background: color-mix(in srgb, var(--ink) 7%, transparent); border: 1px solid var(--border-subtle); border-radius: var(--radius); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mm-chip.mm-more { color: var(--dim); font-weight: 700; }
.mm-card-cell { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; }
#view-select .member-matrix td summary { padding: 0; margin: 0; min-height: 0; font: inherit; line-height: inherit; text-align: left; cursor: pointer; list-style: none; }
#view-select .member-matrix td summary::-webkit-details-marker { display: none; }
.mm-evidence-body { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; padding: 8px; background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: var(--radius); font-size: 12px; }
.mm-review-tag { font-size: 12px; font-weight: 700; color: var(--metric-warn, var(--orange)); margin-left: 4px; }
.member-matrix td button[data-card] { height: auto; max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
.member-matrix :is(th,td):nth-child(5) { min-width: 10.5rem; }
.member-matrix :is(th,td):last-child { min-width: 11.5rem; }
.readiness { container-type: inline-size; margin: 4px 0 12px; font-size: 13px; }
.readiness summary { cursor: pointer; color: var(--cyan); font-weight: 600; }
.readiness > summary { padding: 10px 0; }
.readiness > summary span { margin-left: 8px; font-weight: 500; }
.readiness table { width: 100%; table-layout: fixed; border-spacing: 0; text-align: left; line-height: 1.5; }
.readiness :is(th,td) { vertical-align: top; padding: 10px; overflow-wrap: anywhere; border-bottom: 1px solid var(--tile2); }
.readiness thead { color: var(--dim); }
.readiness th:nth-child(2) { width: 21%; }
.readiness table span { display: block; font-size: 12px; font-weight: 500; }
.readiness td details { margin: 0; }
.readiness td details[open] summary { margin-bottom: 6px; }
@container (max-width: 780px) {
  .readiness thead { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
  .readiness :is(table, tbody) { display: block; }
  .readiness tbody tr { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(12rem, 100%), 1fr)); gap: 8px 16px; border-top: 1px solid var(--tile2); padding: 12px 0; }
  .readiness tbody th { grid-column: 1 / -1; }
  .readiness tbody :is(td,th) { min-width: 0; padding: 0; border: none; }
  .readiness th span { display: inline; margin-left: 12px; }
  .readiness td::before { content: attr(data-label); color: var(--dim); font-size: 12px; }
}
button.card, #view-select .tile {
  appearance: none; -webkit-appearance: none; font: inherit; color: inherit; text-align: left; width: 100%;
  display: flex; flex-direction: column; align-items: flex-start; gap: 6px; background: var(--tile); border: calc(2px * var(--border-scale)) solid var(--tile2);
  box-shadow: var(--shadow-soft); padding: calc(16px * var(--density-scale)); cursor: pointer; border-radius: var(--radius-panel);
  transition: border-color 0.12s, transform 0.12s;
}
button.card:hover, #view-select .tile:hover { border-color: var(--gold); transform: translateY(-2px); }
.card.coordinator .face.avatar, .tile.coordinator .face.avatar { background: var(--gold); }
.card.coordinator .face.avatar:has(> svg.creature), .tile.coordinator .face.avatar:has(> svg.creature) { background: var(--tile2); box-shadow: 0 0 0 2px var(--gold); }
#view-select .tile.eph, button.card.eph { border-style: dashed; }
.card .name, .tile .name { font-size: 18px; color: var(--ink); overflow-wrap: anywhere; }
.card .role, .tile .role { font-size: 13px; color: var(--dim); text-transform: none; letter-spacing: 0; font-weight: 400; }
.card .chips, .tile .chips { display: flex; flex-wrap: wrap; gap: 6px; }
.card .meta, .tile .meta { font-size: 13px; color: var(--dim); text-transform: none; letter-spacing: 0; font-weight: 400; }
.card .pill, .tile .pill { margin-top: 4px; }
.stage-actions { margin: 0 0 16px; }
details.teamcheck { background: var(--tile); border: calc(2px * var(--border-scale)) solid var(--tile2); border-radius: var(--radius); padding: 0 16px; margin: 0 0 16px; }
details.teamcheck[open] { padding-bottom: 12px; }
details.teamcheck > summary { cursor: pointer; min-height: 44px; display: flex; align-items: center; font-family: var(--font-content); font-weight: 700; font-size: 13px; color: var(--gold); text-transform: none; }
details.teamcheck > summary:hover { color: var(--ink); }
details.teamcheck > summary.ko { color: var(--red); }
.syncblock { margin-top: 10px; }
.syncblock .row { display: flex; gap: 12px; align-items: baseline; flex-wrap: wrap; margin: 8px 0; }
.lbl { font-family: var(--font-content); font-weight: 700; font-size: 12px; color: var(--cyan); text-transform: none; }
.discover .lo-title { margin: 12px 0 6px; font-family: var(--font-content); font-weight: 700; font-size: 12px; color: var(--cyan); text-transform: none; }
#drawer .discover .card { display: block; background: var(--tile2); padding: 12px; border-radius: var(--radius); margin-bottom: 8px; }
#drawer .discover .grid.cards { display: block; }

/* Skill changes: one row per skill, its changes under the open row. */
.skill-changes .sc-lead { margin: 0 0 8px; font-size: 13px; }
.sc-item { border-top: 1px solid var(--tile2); }
.sc-row {
  appearance: none; -webkit-appearance: none; font: inherit; color: inherit; text-align: left; width: 100%; min-height: 44px; background: none; border: 0; cursor: pointer;
  display: grid; grid-template-columns: minmax(0, 2.2fr) minmax(0, 1fr) 7rem minmax(0, 1.3fr) 1rem; align-items: center; gap: 4px 16px; padding: 8px 10px;
}
.sc-row:hover .sc-skill, .sc-item.open .sc-skill { color: var(--gold); }
.sc-row:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
.sc-skill { font-weight: 700; overflow-wrap: anywhere; }
.sc-member, .sc-count, .sc-when { font-size: 13px; overflow-wrap: anywhere; }
.sc-count, .sc-when { text-align: right; font-variant-numeric: tabular-nums; }
.sc-caret { text-align: right; }
.sc-caret::before { content: "›"; display: inline-block; color: var(--dim); transition: transform 0.12s; }
.sc-item.open .sc-caret::before { transform: rotate(90deg); }
.sc-detail { display: grid; gap: 12px; margin: 0 0 12px 4px; padding: 4px 0 4px 16px; border-left: 2px solid var(--gold); }
.sc-change { display: grid; gap: 6px; min-width: 0; }
.sc-change + .sc-change { padding-top: 12px; border-top: 1px solid var(--tile2); }
.sc-change-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; }
.sc-change-head .dim { font-size: 13px; }
.sc-why { margin: 0; max-width: 72ch; line-height: 1.45; overflow-wrap: anywhere; }
.sc-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.sc-acts .btn.link { display: inline-flex; align-items: center; min-height: 36px; padding: 4px 10px; margin-left: -10px; }
.skill-changes .prog:not(.on) { display: none; }
.sc-diff { margin: 0; padding: 10px 12px; max-height: 320px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; line-height: 1.5; background: var(--tile2); border-radius: var(--radius); }
.sc-diff .add { color: var(--lime); } .sc-diff .del { color: var(--red); } .sc-diff .hunk { color: var(--dim); }
@media (max-width: 720px) {
  .sc-row { grid-template-columns: minmax(0, 1fr) 1rem; }
  .sc-row > .sc-skill, .sc-row > .sc-member, .sc-row > .sc-count, .sc-row > .sc-when { grid-column: 1; text-align: left; }
  .sc-row > .sc-caret { grid-column: 2; grid-row: 1; }
}

/* MEMBERS view: the roster tiles share the card look above; memory rows below. */
#view-select .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 220px), 1fr)); gap: 16px; }
#view-select .tile { min-width: 0; }
#view-select .tile :is(.chips, .role, .name, .chip) { min-width: 0; max-width: 100%; overflow-wrap: anywhere; white-space: normal; }
#view-select .tile .member-card-trigger {
  background: none; border: 0; border-radius: var(--radius); padding: 0; font-family: inherit;
  font-weight: inherit; text-align: inherit; cursor: pointer;
}
#view-select .tile .member-card-trigger:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
#view-select .tile .chip.review { color: var(--gold); }
#view-select .tile .pill { margin-top: 4px; }
#view-select .tile .card-chat { margin-top: auto; }
#view-select .tile .chips { margin-bottom: 6px; }
#view-select .wiring { min-width: 0; overflow: visible; }
#view-select .wirewrap { width: 100%; max-width: 100%; min-width: 0; overflow-x: auto; container: squad-wiring / inline-size; }
#view-select .wire { display: block; width: auto; max-width: 100%; height: auto; margin: 0 auto; }
#view-select .wire:is(.compact, .tablet) { display: none; }
@container squad-wiring (width < 850px) {
  #view-select .wire.wide { display: none; }
  #view-select .wire.tablet { display: block; }
}
@container squad-wiring (width < 550px) {
  #view-select .wire.tablet { display: none; }
  #view-select .wire.compact { display: block; }
}
#view-select .wire text { font-family: var(--font-content); text-transform: none; letter-spacing: 0; }
#view-select .wire-edge { fill: none; stroke: color-mix(in srgb, var(--ink) 25%, transparent); stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
#view-select .wire-edge.spawn { stroke-dasharray: 2 6; }
#view-select .wire-cap { font-size: 12px; font-weight: 600; fill: var(--dim); }
#view-select .wire-tray { fill: color-mix(in srgb, var(--ink) 4%, transparent); }
#view-select .wire-domain { font-size: 12px; font-weight: 700; fill: var(--dim); }
#view-select .wnode { cursor: pointer; }
#view-select .wnode rect { fill: var(--tile2); stroke: color-mix(in srgb, var(--ink) 10%, transparent); stroke-width: 1; }
#view-select .wnode:hover rect, #view-select .wnode:focus-visible rect { stroke: var(--gold); }
#view-select .wnode:focus { outline: none; }
#view-select .wnode:focus-visible rect { stroke-width: 2; }
#view-select .wnode.eph rect { fill: color-mix(in srgb, var(--tile2) 55%, transparent); }
#view-select .wdot { fill: var(--dim); }
#view-select .wdot.ok { fill: var(--lime); }
#view-select .wdot.off { fill: var(--hot); }
#view-select .wire-name { font-size: 15px; font-weight: 800; fill: var(--ink); }
#view-select .wnode.coordinator .wire-name { fill: var(--gold); }
#view-select .wire-role { font-size: 13px; font-weight: 600; fill: var(--ink); }
#view-select .wire-status { font-size: 12px; font-weight: 500; fill: var(--dim); }
#view-select .wnode.eph .wire-name { font-size: 14px; }
#view-select .wnode.eph .wire-role { font-size: 12px; font-weight: 500; }
#view-select .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 6px 0; }
#view-select .head-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.roster-summary { display: flex; flex-direction: column; gap: 12px; }
.rs-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 6px 12px; }
.rs-head h2 { margin: 0; padding: 0; border: 0; }
.rs-head .dim { font-size: 12px; }
.rs-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
.rs-kpi { display: flex; flex-direction: column; gap: 4px; padding: 12px 14px; background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: var(--radius); }
.rs-kpi-label { font-size: 12px; font-weight: 600; color: var(--dim); }
.rs-kpi-val { font-size: 22px; font-weight: 800; line-height: 1.1; font-variant-numeric: tabular-nums; color: var(--metric-neutral, var(--ink)); }
.rs-kpi-of { font-size: 14px; font-weight: 600; color: var(--dim); margin-left: 1px; }
.rs-kpi-bar { height: 4px; border-radius: var(--radius); background: color-mix(in srgb, var(--ink) 10%, transparent); overflow: hidden; margin-top: 2px; }
.rs-kpi-bar i { display: block; height: 100%; border-radius: var(--radius); background: var(--dim); }
.rs-kpi.rs-good .rs-kpi-val { color: var(--metric-good, var(--lime)); }
.rs-kpi.rs-good .rs-kpi-bar i { background: var(--metric-good, var(--lime)); }
.rs-kpi.rs-warn .rs-kpi-val { color: var(--metric-warn, var(--orange)); }
.rs-kpi.rs-warn .rs-kpi-bar i { background: var(--metric-warn, var(--orange)); }
.rs-kpi.rs-bad .rs-kpi-val { color: var(--metric-bad, var(--red)); }
.rs-kpi.rs-bad .rs-kpi-bar i { background: var(--metric-bad, var(--red)); }
.rs-kpi small { font-size: 12px; color: var(--dim); }
.rs-lib-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px; padding: 10px 14px; background: color-mix(in srgb, var(--tile2) 70%, var(--bg2)); border: 1px solid var(--border-subtle); border-radius: var(--radius); }
.rs-lib-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; min-width: 0; }
.rs-lib-title { font-size: 13px; font-weight: 700; color: var(--ink); }
.rs-lib-total { font-size: 12px; font-weight: 700; color: var(--link, var(--cyan)); font-variant-numeric: tabular-nums; }
.rs-scope-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.rs-scope-chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px; font-size: 12px; color: var(--ink); background: var(--tile); border: 1px solid var(--border-subtle); border-radius: min(999px, calc(var(--radius) * 100)); }
.rs-scope-chip b { color: var(--cyan); font-variant-numeric: tabular-nums; }
.rs-lib-actions { display: flex; flex-wrap: wrap; gap: 8px; }

`;
