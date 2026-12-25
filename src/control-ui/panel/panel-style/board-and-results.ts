export const STYLE_BOARD_AND_RESULTS = `/* BOARD — stat tiles, kanban. The workflow graph below reuses the .node/.edge rules. */
#view-cabinet .bstats { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
@media (max-width: 900px) { #view-cabinet .bstats { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 520px) { #view-cabinet .bstats { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
#view-cabinet .btile { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 16px 18px; background: var(--tile); border: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); border-radius: calc(var(--radius) * 0.875); }
#view-cabinet .btile b { font-size: 28px; font-weight: 900; line-height: 1.1; color: var(--ink); }
#view-cabinet .btile small { font-size: 13px; color: var(--dim); }
#view-cabinet .kanban .khead h2, #view-select .wiring h2, #view-results .fin h2, #view-results .rt h2 { margin: 0 0 14px; padding: 0; border: 0; font-family: var(--font-content); font-size: 18px; font-weight: 800; color: var(--ink); }
#view-cabinet .kface { flex: none; display: grid; place-items: center; width: 24px; height: 24px; overflow: hidden; border-radius: 50%; background: var(--tile2); font-size: 14px; line-height: 1; }
#view-cabinet .kface svg, #view-cabinet .kface img { width: 100%; height: 100%; padding: 2px; object-fit: cover; }
#view-cabinet .kface img { padding: 0; }
#view-results .tbar { height: 10px; overflow: hidden; background: var(--tile2); border-radius: min(999px, calc(var(--radius) * 100)); }
#view-results .tbar i { display: block; height: 100%; border-radius: inherit; }
#view-results .tbar i.gold { background: var(--viz-s1, var(--accent)); }
#view-results .tbar i.cyan { background: var(--cyan); }
#view-cabinet svg text, #view-workflows svg text { font-family: var(--font-content); font-weight: 700; text-transform: none; letter-spacing: 0; }
#view-workflows .node rect { fill: var(--tile2); stroke: color-mix(in srgb, var(--dim) 55%, transparent); stroke-width: 1.5; rx: min(var(--radius), 14px); }
#view-workflows .node .wf-accent { stroke: none; pointer-events: none; fill: var(--viz-s1, var(--cyan)); }
#view-workflows .node .wf-accent.wf-lane-coord { fill: var(--viz-s7, #9887ef); }
#view-workflows .node .wf-accent.wf-lane-spec { fill: var(--viz-s1, #338ced); }
#view-workflows .node .wf-accent.wf-lane-eph { fill: var(--dim); opacity: 0.85; }
#view-workflows .node .wf-accent.wf-lane-gate { fill: var(--metric-warn); }
#view-workflows .node .nm { fill: var(--ink); }
#view-workflows .node.coordinator .nm { fill: var(--accent); }
#view-workflows .node.eph .nm { fill: var(--cyan); }
#view-workflows .domain-label { fill: var(--cyan); }
#view-workflows .domain rect { fill: none; stroke: var(--dim); stroke-width: 1; stroke-dasharray: 4 4; }
#view-workflows .node.coordinator rect:not(.wf-accent) { stroke: var(--accent); }
#view-workflows .node.eph rect:not(.wf-accent) { stroke: var(--cyan); stroke-dasharray: 6 4; fill: var(--bg2); }
#view-workflows .node.wf-running rect:not(.wf-accent) { stroke: var(--viz-s1, var(--cyan)); stroke-width: 2.25; }
#view-workflows .node.wf-review rect:not(.wf-accent) { stroke: var(--viz-s7, #9887ef); stroke-width: 1.75; fill: color-mix(in srgb, var(--viz-s7, #9887ef) 10%, var(--tile2)); }
#view-workflows .node.wf-done rect:not(.wf-accent) { stroke: var(--metric-good); stroke-width: 1.75; }
#view-workflows .node.wf-blocked rect:not(.wf-accent) { stroke: var(--metric-bad); stroke-width: 2; }
#view-workflows .node.wf-gate rect:not(.wf-accent) { stroke: var(--metric-warn); stroke-dasharray: 6 4; stroke-width: 1.75; fill: color-mix(in srgb, var(--metric-warn) 8%, var(--tile2)); }
#view-workflows .node.wf-click { cursor: pointer; }
#view-workflows .node.wf-click:hover rect:not(.wf-accent), #view-workflows .node.wf-click:focus rect:not(.wf-accent) { stroke: var(--ink); stroke-width: 2.5; }
#view-workflows .node.wf-click:focus { outline: none; }
#view-workflows .edge { stroke: color-mix(in srgb, var(--dim) 70%, var(--ink)); stroke-width: 2; fill: none; }
#view-workflows .edge.spawn { stroke: var(--cyan); stroke-dasharray: 8 6; }
#view-workflows .edge.edge-gate { stroke: var(--metric-warn); stroke-dasharray: 6 4; stroke-width: 2; }
#view-workflows .badge { font-size: 12px; fill: var(--dim); }
.wf-none p { margin: 0 0 12px; max-width: 60ch; color: var(--dim); }
.wfv .panel-head h2 { display: none; }
.wfv .panel-head { justify-content: flex-end; }
@media (min-width: 580px) {
  .wfv .panel { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 24px; align-items: start; }
  .wfv .panel > * { grid-column: 1 / -1; min-width: 0; }
  .wfv .panel > .panel-head { grid-column: 2; grid-row: 1; }
  .wfv .panel > .panel-head + div { grid-column: 1; grid-row: 1; }
}
.wf-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px 24px; margin: 8px 0 14px; }
.wf-title { flex: 1 1 320px; min-width: 0; }
.wf-title h3 { margin: 0 0 4px; font-family: var(--font-content); font-size: 20px; font-weight: 800; color: var(--ink); text-transform: none; letter-spacing: 0; }
.wf-title p { margin: 2px 0 0; max-width: 72ch; font-size: 14px; }
.wf-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.wf-more { position: relative; }
.wf-more > summary { list-style: none; }
.wf-more > summary::-webkit-details-marker { display: none; }
.wf-menu { position: absolute; right: 0; top: calc(100% + 6px); z-index: 5; display: flex; flex-direction: column; gap: 2px; width: min(300px, 80vw); padding: 6px; background: var(--bg2); border: 1px solid color-mix(in srgb, var(--ink) 16%, transparent); border-radius: var(--radius); box-shadow: 0 12px 32px rgba(0,0,0,0.4); }
.wf-menu button { appearance: none; -webkit-appearance: none; display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; background: none; border: 0; border-radius: calc(var(--radius) * 0.6); color: var(--ink); font: inherit; font-size: 14px; text-align: left; cursor: pointer; }
.wf-menu button:hover:not(:disabled), .wf-menu button:focus-visible { background: var(--tile2); }
.wf-menu button:disabled { opacity: 0.5; cursor: default; }
.wf-menu button span { font-size: 12px; color: var(--dim); }
.wf-menu button.danger b { color: var(--red); }
.wf-graph { overflow-x: auto; margin: 0 0 14px; padding: 2px 0 6px; }
.wf-graph svg { display: block; max-width: none; }
.wf-graph > svg { margin-inline: auto; }
#view-workflows .wf-face-wrap { display: block; width: 20px; height: 20px; margin: 0; padding: 0; }
#view-workflows .wf-face { display: grid; place-items: center; width: 20px; height: 20px; overflow: hidden; border-radius: 50%; background: var(--bg2); font-size: 12px; line-height: 1; }
#view-workflows .wf-face svg, #view-workflows .wf-face img { width: 100%; height: 100%; object-fit: cover; }
#view-workflows .wf-arrow { fill: color-mix(in srgb, var(--dim) 72%, var(--ink)); fill: context-stroke; }
#view-workflows .wf-arrow-lit { fill: var(--metric-good); }
#view-workflows .wf-arrow-gate { fill: var(--metric-warn); }
#view-workflows .edge.lit { stroke: var(--metric-good); }
#view-workflows .wf-st { font-weight: 800; }
#view-workflows .wf-glyph { font-size: 12px; font-weight: 800; pointer-events: none; fill: var(--dim); }
#view-workflows .node.wf-done .wf-st, #view-workflows .node.wf-done .wf-glyph { fill: var(--metric-good); }
#view-workflows .node.wf-running .wf-st, #view-workflows .node.wf-running .wf-glyph { fill: var(--viz-s1, var(--cyan)); }
#view-workflows .node.wf-review .wf-st, #view-workflows .node.wf-review .wf-glyph { fill: var(--viz-s7, #9887ef); }
#view-workflows .node.wf-blocked .wf-st, #view-workflows .node.wf-blocked .wf-glyph { fill: var(--metric-bad); }
#view-workflows .node.wf-gate .wf-st, #view-workflows .node.wf-gate .wf-glyph { fill: var(--metric-warn); }
#view-workflows .node.wf-done rect:not(.wf-accent) { fill: color-mix(in srgb, var(--metric-good) 10%, var(--tile2)); }
#view-workflows .node.wf-running rect:not(.wf-accent) { fill: color-mix(in srgb, var(--viz-s1, var(--cyan)) 12%, var(--tile2)); }
#view-workflows .node.wf-blocked rect:not(.wf-accent) { fill: color-mix(in srgb, var(--metric-bad) 10%, var(--tile2)); }
.wf-picker-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.wf-picker-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; }
.wf-picker-meta .wf-st-done { color: var(--metric-good); border-color: color-mix(in srgb, var(--metric-good) 40%, transparent); }
.wf-picker-meta .wf-st-run { color: var(--viz-s1, var(--cyan)); border-color: color-mix(in srgb, var(--viz-s1, var(--cyan)) 40%, transparent); }
.wf-picker-meta .wf-st-warn { color: var(--metric-warn); border-color: color-mix(in srgb, var(--metric-warn) 40%, transparent); }
.wf-picker-meta .wf-st-bad { color: var(--metric-bad); border-color: color-mix(in srgb, var(--metric-bad) 40%, transparent); }
.wf-dag-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; margin: 0 0 12px; padding: 6px 10px; font-size: 12px; color: var(--dim); background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.75); }
.wf-leg-item { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.wf-leg-bar { display: inline-block; width: 4px; height: 11px; border-radius: var(--radius); background: var(--dim); }
.wf-leg-bar.coord { background: var(--viz-s7, #9887ef); }
.wf-leg-bar.spec { background: var(--viz-s1, #338ced); }
.wf-leg-bar.gate { background: var(--metric-warn); }
.wf-leg-bar.eph { background: var(--dim); }
.wf-compare-card { margin: 8px 0 12px; padding: 12px 14px; background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: var(--radius); overflow-x: auto; }
.wf-compare-card h4 { margin: 0 0 8px; font-size: 13px; font-weight: 700; color: var(--ink); }
.wf-compare-err { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; margin: 8px 0 12px; }
.wf-compare-err-msg { flex: 1 1 220px; min-width: 0; }
#view-cabinet .rank { color: var(--gold); }
#view-cabinet .status.ready { color: var(--orange); } #view-cabinet .status.done { color: var(--lime); } #view-cabinet .status.prog { color: var(--cyan); }
#view-cabinet .ctl { display: flex; gap: 8px; margin-top: 10px; }

/* RESULTS member cards; the segmented bar is shared with BOARD's dashboards. */
.res-bar { display: flex; gap: 2px; height: 14px; overflow: hidden; background: var(--tile2); border-radius: min(999px, calc(var(--radius) * 100)); }
.res-bar i { display: block; min-width: 4px; height: 100%; background: var(--dim); }
.res-bar i.lime { background: var(--lime); } .res-bar i.hot { background: var(--hot); } .res-bar i.cyan { background: var(--cyan); } .res-bar i.gold { background: var(--gold); }
.res-legend { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 12px 0 0; padding: 0; list-style: none; font-size: 13px; color: var(--dim); }
.res-legend li { display: inline-flex; align-items: center; }
.res-legend b { margin-left: 6px; color: var(--ink); }
#view-results .res-hero { margin-bottom: 16px; padding: 18px 20px; background: var(--tile); border: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); border-radius: calc(var(--radius) * 0.875); }
#view-results .res-line { margin: 0 0 14px; font-size: 18px; line-height: 1.35; color: var(--ink); }
#view-results .res-line.dim { margin: 0; font-size: 15px; color: var(--dim); }
#view-results .res-line b { font-weight: 900; }
#view-results .res-facts { display: flex; flex-wrap: wrap; gap: 6px 24px; margin-top: 14px; font-size: 14px; color: var(--dim); }
#view-results .res-facts b { margin-right: 4px; font-size: 20px; font-weight: 900; color: var(--ink); }
#view-results .res-cap { margin: 12px 0 0; font-size: 13px; color: var(--dim); }
#view-results .res-dual { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; margin-bottom: 16px; }
#view-results .res-scope { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 16px 18px; background: var(--tile); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.875); }
#view-results .res-scope-label { font-size: 12px; font-weight: 700; color: var(--dim); text-transform: none; }
#view-results .res-scope-val { font-size: 24px; font-weight: 900; line-height: 1.15; color: var(--metric-neutral); font-variant-numeric: tabular-nums; }
#view-results .res-scope-val.muted { color: var(--dim); }
#view-results .res-scope-note { margin: 0; font-size: 13px; color: var(--dim); line-height: 1.4; }
#view-results .res-charts { margin-bottom: 16px; }
#view-results .res-charts .viz:last-child { margin-bottom: 0; }
#view-results .fin h2 .count { margin-left: 6px; font-weight: 700; color: var(--dim); }
#view-results .fin-rows { display: flex; flex-direction: column; gap: 6px; }
#view-results .fin-row { appearance: none; -webkit-appearance: none; display: grid; grid-template-columns: 32px minmax(0, 1fr) minmax(64px, 120px) 104px 104px; align-items: center; gap: 12px; min-height: 48px; padding: 6px 14px; background: var(--tile2); border: 1px solid transparent; border-radius: calc(var(--radius) * 0.75); color: var(--ink); font: inherit; text-align: left; cursor: pointer; }
#view-results .fin-row:hover { border-color: color-mix(in srgb, var(--ink) 18%, transparent); }
#view-results .fin-row:focus-visible { outline: 2px solid var(--cyan); outline-offset: 2px; }
#view-results .fin-row .face.avatar.sm, #view-results .rt-table .face.avatar.sm { width: 32px; height: 32px; max-width: 32px; max-height: 32px; overflow: hidden; flex: none; border: 0; border-radius: 50%; background: var(--bg2); font-size: 18px; }
#view-results .fin-row .face.avatar.sm svg, #view-results .fin-row .face.avatar.sm img, #view-results .rt-table .face.avatar.sm svg, #view-results .rt-table .face.avatar.sm img { width: 100%; height: 100%; max-width: 100%; max-height: 100%; padding: 4px; object-fit: cover; }
#view-results .fin-row .face.avatar.sm img, #view-results .rt-table .face.avatar.sm img { padding: 0; }
#view-results .fin-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 15px; font-weight: 600; }
#view-results .fin-who { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; color: var(--dim); }
#view-results .fin-took, #view-results .fin-when { font-size: 13px; color: var(--dim); text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
#view-results .fin .quiet { margin-top: 8px; }
@media (max-width: 720px) { #view-results .fin-row { grid-template-columns: 32px minmax(0, 1fr) 96px; } #view-results .fin-who, #view-results .fin-took { display: none; } }
#view-results .rt-fit { container-type: inline-size; overflow-x: auto; }
#view-results .rt-table { width: 100%; border-collapse: collapse; font-size: 14px; }
#view-results .rt-table th, #view-results .rt-table td { padding: 10px 12px; border-bottom: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); text-align: left; white-space: nowrap; }
#view-results .rt-table tbody tr:last-child th, #view-results .rt-table tbody tr:last-child td { border-bottom: 0; }
#view-results .rt-table thead th { font-size: 12px; font-weight: 700; color: var(--dim); }
#view-results .rt-table .num { text-align: right; font-variant-numeric: tabular-nums; }
#view-results .rt-table td.num { font-weight: 700; color: var(--ink); }
#view-results .rt-table td.bad { color: var(--hot); }
#view-results .rt-table tbody th { display: flex; align-items: center; gap: 10px; font-weight: 400; }
#view-results .rt-who { display: flex; flex-direction: column; min-width: 0; }
#view-results .rt-name { font-size: 15px; font-weight: 800; color: var(--ink); }
#view-results .rt-role { font-size: 12px; color: var(--dim); }
#view-results .rt-table .use { min-width: 180px; }
#view-results .rt-table td.use { display: flex; align-items: center; gap: 10px; }
#view-results .rt-table td.use .tbar { flex: 1; display: block; }
#view-results .rt-table td.use b { min-width: 52px; text-align: right; font-weight: 800; font-variant-numeric: tabular-nums; }
@container (max-width: 760px) {
  #view-results .rt-table thead { position: absolute; left: 0; top: 0; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
  #view-results .rt-table, #view-results .rt-table tbody { display: block; }
  #view-results .rt-table tbody tr { display: grid; grid-template-columns: repeat(auto-fit, minmax(92px, 1fr)); gap: 8px 12px; padding: 12px 0; border-bottom: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); }
  #view-results .rt-table tbody tr:last-child { border-bottom: 0; }
  #view-results .rt-table tbody th { grid-column: 1 / -1; padding: 0; border: 0; }
  #view-results .rt-table tbody td { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; min-width: 0; padding: 0; border: 0; text-align: left; white-space: normal; }
  #view-results .rt-table tbody td::before { font-size: 12px; font-weight: 600; color: var(--dim); }
  #view-results .rt-table tbody td:nth-of-type(1)::before { content: "Finished"; }
  #view-results .rt-table tbody td:nth-of-type(2)::before { content: "Stopped"; }
  #view-results .rt-table tbody td:nth-of-type(3)::before { content: "Tokens a run"; }
  #view-results .rt-table tbody td:nth-of-type(4)::before { content: "Typical time"; }
  #view-results .rt-table tbody td:nth-of-type(5)::before { content: "Tool calls a run"; }
  #view-results .rt-table tbody td:not(.use):nth-of-type(6)::before { content: "Cost a run"; }
  #view-results .rt-table tbody td.use { grid-column: 1 / -1; flex-direction: row; flex-wrap: wrap; align-items: center; gap: 6px 10px; min-width: 0; }
  #view-results .rt-table tbody td.use::before { content: "Tokens, 30 days"; flex: 1 0 100%; }
  #view-results .rt-table tbody td.use b { min-width: 0; }
}
#view-results .rt-cap { margin: 12px 0 0; font-size: 13px; color: var(--dim); }
#view-cabinet .dashboards h2 { margin: 0 0 14px; padding: 0; border: 0; font-family: var(--font-content); font-size: 18px; font-weight: 800; color: var(--ink); }
#view-cabinet .dashboards .dstats { margin-bottom: 14px; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); }
#view-cabinet .dashboards .btile { background: var(--tile2); }
#view-cabinet .dashboards .res-legend .kdot { margin-right: 6px; }
#view-cabinet .dashboards .frows { gap: 6px; }
#view-cabinet .dashboards .frow { background: var(--tile); }

/* CABINET → DASHBOARDS tray — tabs per resolved dashboard, tiles rendered by kind. */
#view-cabinet .dashboards { margin-top: 14px; }
#view-cabinet .dtabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 14px; }
#view-cabinet .dtabs .tab { padding: 6px 14px; border: 0; font-size: 13px; font-weight: 700; color: var(--ink); cursor: pointer; background: var(--tile2); border-radius: min(999px, calc(var(--radius) * 100)); }
#view-cabinet .dtabs .tab.on { background: var(--gold); color: var(--bg); }
#view-cabinet .dtiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; align-items: start; }
#view-cabinet details.dashboards > summary { display: flex; align-items: baseline; gap: 10px; cursor: pointer; list-style: none; }
#view-cabinet details.dashboards > summary::-webkit-details-marker { display: none; }
#view-cabinet details.dashboards > summary::before { content: "▸"; color: var(--dim); }
#view-cabinet details.dashboards[open] > summary::before { content: "▾"; }
#view-cabinet details.dashboards[open] > summary { margin-bottom: 14px; }
#view-cabinet details.dashboards .dsum { font-family: var(--font-content); font-size: 18px; font-weight: 800; color: var(--ink); }
#view-cabinet .tile-d { min-width: 0; padding: 16px 18px; background: var(--tile2); border: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); border-radius: calc(var(--radius) * 0.875); }
#view-cabinet .tile-d h3 { margin: 0 0 12px; font-family: var(--font-content); font-size: 15px; font-weight: 800; color: var(--ink); text-transform: none; }
#view-cabinet .tile-d .tnote, #view-cabinet .dashboards .tnote { font-size: 12px; margin: 6px 0 0; }
#view-cabinet .dbars { display: flex; flex-direction: column; gap: 4px; }
#view-cabinet .dbar-row { display: grid; grid-template-columns: 60px 1fr 40px; gap: 6px; align-items: center; font-size: 12px; }
#view-cabinet .dbar-track { background: #0b0a2a; border: calc(1px * var(--border-scale)) solid var(--ink); height: 8px; }
html.openclaw-native #view-cabinet .dbar-track { background: color-mix(in srgb, var(--ink) 8%, transparent); }
#view-cabinet .dbar-fill { background: var(--cyan); height: 100%; }
#view-cabinet .dbar-value { text-align: right; }
#view-results .dbars { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; }
#view-results .dbar-row { display: grid; grid-template-columns: 100px 1fr; gap: 6px; align-items: center; font-size: 12px; }
#view-results .dbar-value { text-align: right; }
#view-results .compare { border: calc(3px * var(--border-scale)) solid var(--ink); padding: calc(8px * var(--density-scale)); margin-top: 10px; box-shadow: calc(3px * var(--shadow-hard-scale)) calc(3px * var(--shadow-hard-scale)) 0 var(--shadow), var(--shadow-soft); background: var(--tile); border-radius: var(--radius); }
#view-results .compare h3 { margin: 0; font-size: 12px; }
#view-results .verdict-better { color: var(--metric-good); }
#view-results .verdict-worse { color: var(--metric-bad); }
#view-results .verdict-mixed { color: var(--metric-warn); }
#view-results .verdict-insufficient { color: var(--dim); }

/* Workflow grading panel */
.wfg-card { margin-top: 12px; padding: 14px 16px; background: var(--tile2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.875); display: flex; flex-direction: column; gap: 10px; }
.wfg-head, .wfg-metrics, .wfg-sug-head, .wfg-sug-act, .wfg-rate { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.wfg-score { font-family: var(--font-mono); font-size: 16px; font-weight: 800; padding: 2px 10px; border-radius: min(999px, calc(var(--radius) * 100)); background: var(--bg2); color: var(--ink); }
.wfg-score.ok { color: var(--lime); }
.wfg-score.warn { color: var(--orange); }
.wfg-score.ko { color: var(--red); }
.wfg-metrics { font-size: 13px; color: var(--dim); font-variant-numeric: tabular-nums; gap: 6px 16px; }
.wfg-metrics b { color: var(--ink); }
.wfg-metrics .bad b { color: var(--red); }
.wfg-compare { min-width: 0; }
.wfg-compare summary { cursor: pointer; font-size: 13px; overflow-wrap: anywhere; }
.wfg-compare > div { margin-top: 8px; overflow-x: auto; }
.wfg-compare table { width: 100%; font-size: 12px; font-variant-numeric: tabular-nums; border-collapse: collapse; }
.wfg-compare td, .wfg-compare th { border-top: 1px solid var(--border-subtle); padding: 7px 8px; text-align: right; white-space: nowrap; }
.wfg-compare th:first-child { min-width: 112px; text-align: left; white-space: normal; overflow-wrap: anywhere; }
.wfg-compare td, .wfg-compare thead { color: var(--dim); }
.wfg-compare b { color: var(--ink); }
.wfg-summary { margin: 0; font-size: 14px; color: var(--ink); }
.wfg-rubric { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px 16px; }
.wfg-dim { display: grid; grid-template-columns: 92px 1fr 28px; align-items: center; gap: 8px; font-size: 12px; color: var(--dim); }
.wfg-dim-val { text-align: right; font-family: var(--font-mono); color: var(--ink); }
.wfg-findings-list, .wfg-findings ul { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.wfg-findings summary { cursor: pointer; font-size: 13px; font-weight: 700; color: var(--dim); }
.wfg-sugs { display: flex; flex-direction: column; gap: 8px; }
.wfg-sug { padding: 8px 10px; background: var(--tile); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.75); }
.wfg-sug p { margin: 4px 0 0; font-size: 12px; }
.wfg-sug-act { margin-left: auto; }
.wfg-rate input[type="number"] { width: 92px; }
.wfg-rate input[type="text"] { flex: 1 1 220px; min-width: 0; }

`;
