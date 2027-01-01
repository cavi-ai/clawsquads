export const STYLE_CHROME_AND_DRAWER = `/* Shell chrome: the in-frame view switcher and drawer (replaces the mockups' page-switcher .switch). */
/* Left padding clears the host's floating shell controls (about 70px) that overlay the frame's top-left corner. */
.views { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 6px 16px 6px 80px; background: var(--bg2); border-bottom: calc(2px * var(--border-scale)) solid var(--gold); font-size: 13px; position: sticky; top: 0; z-index: 60; }
.views a { display: inline-flex; align-items: center; min-height: 40px; color: var(--dim); text-decoration: none; padding: 0 11px; border: calc(2px * var(--border-scale)) solid transparent; border-radius: var(--radius); }
.views a:hover { color: var(--ink); background: var(--tile); }
.views a.on { color: var(--gold); border-color: var(--gold); }
.views a[data-needs]::after { content: attr(data-needs); min-width: 18px; margin-left: 7px; padding: 0 5px; line-height: 18px; text-align: center; font-family: var(--font-content); font-size: 12px; font-weight: 700; letter-spacing: 0; color: var(--bg); background: var(--gold); border-radius: var(--radius); }
.views .upd[data-live]::before { content: ""; display: inline-block; width: 7px; height: 7px; margin-right: 7px; border-radius: 50%; background: var(--lime); animation: var(--anim-pulse) 1.6s ease-in-out infinite; }
.views .upd { margin-left: auto; font-family: var(--font-content); font-weight: 500; text-transform: none; letter-spacing: 0; color: var(--dim); font-size: 12px; }
.views a.nav-create { margin-left: auto; min-height: 32px; padding: 0 12px; border: 1px solid var(--border-strong); border-radius: var(--radius); color: var(--ink); background: var(--tile); font-size: 13px; white-space: nowrap; }
.views a.nav-create:hover { border-color: var(--gold); color: var(--ink); background: var(--tile2); }
.views a.nav-create.on { border-color: var(--gold); color: var(--gold); }
.views a.nav-create + .upd { margin-left: 12px; }
.views .ver { margin-left: 12px; font-family: var(--font-content); font-weight: 500; text-transform: none; letter-spacing: 0; color: var(--dim); font-size: 12px; white-space: nowrap; }
.tier2-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px; margin: 0 0 16px; padding: 8px 12px; background: color-mix(in srgb, var(--bg) 55%, var(--bg2)); border: 1px solid var(--border-subtle); border-radius: var(--radius); }
.pill-subtabs { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 3px; background: var(--bg); border: 1px solid var(--border-subtle); border-radius: var(--radius); }
.sub-pill { appearance: none; -webkit-appearance: none; display: inline-flex; align-items: center; gap: 7px; min-height: 32px; padding: 4px 12px; background: transparent; border: 1px solid transparent; border-radius: calc(var(--radius) * 0.75); color: var(--dim); font-family: var(--font-content); font-size: 13px; font-weight: 600; cursor: pointer; white-space: nowrap; transition: background 0.12s, color 0.12s, border-color 0.12s; }
.sub-pill:hover { color: var(--ink); background: color-mix(in srgb, var(--tile) 60%, transparent); }
.sub-pill.on { background: var(--tile2); border-color: var(--border-strong); color: var(--ink); }
.sub-pill .sub-count { display: inline-flex; align-items: center; justify-content: center; min-width: 20px; height: 18px; padding: 0 6px; border-radius: min(999px, calc(var(--radius) * 100)); font-size: 12px; font-weight: 700; line-height: 1; color: var(--ink); background: color-mix(in srgb, var(--ink) 12%, transparent); }
.sub-pill .sub-count.warn { color: var(--bg); background: var(--orange); }
.sub-pill .sub-count.accent { color: var(--on-accent); background: var(--accent-fill); }
.sub-pill .sub-count.shared { color: var(--cyan); background: color-mix(in srgb, var(--cyan) 14%, transparent); }
.tier2-meta { font-size: 12px; color: var(--dim); white-space: nowrap; }
.shared-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; align-items: start; margin-top: 12px; }
.shared-card { display: flex; flex-direction: column; gap: 8px; padding: 14px; background: var(--tile2); border: 1px dashed color-mix(in srgb, var(--cyan) 55%, transparent); border-radius: var(--radius); }
.shared-card.outbound { border-style: solid; border-color: color-mix(in srgb, var(--gold) 45%, transparent); }
.shared-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.shared-card-head b { font-size: 15px; color: var(--ink); }
.shared-card-meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.shared-chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px; border-radius: min(999px, calc(var(--radius) * 100)); font-size: 12px; font-weight: 600; color: var(--cyan); background: color-mix(in srgb, var(--cyan) 12%, transparent); border: 1px dashed color-mix(in srgb, var(--cyan) 55%, transparent); }
.shared-chip.out { color: var(--ink); background: var(--tile); border-style: solid; border-color: color-mix(in srgb, var(--gold) 45%, transparent); }
.shared-card-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--dim); }
.staffing-view-summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin: 0 0 14px; }
.staffing-stat { display: flex; flex-direction: column; gap: 2px; padding: 12px 14px; background: var(--tile2); border: 1px solid var(--border-subtle); border-radius: var(--radius); }
.staffing-stat b { font-size: 22px; font-weight: 800; line-height: 1.1; color: var(--ink); }
.staffing-stat.err b { color: var(--red); }
.staffing-stat.warn b { color: var(--orange); }
.staffing-stat.ok b { color: var(--lime); }
.staffing-stat small { font-size: 12px; color: var(--dim); }
.staffing-view-panel .staffing-checks { margin-top: 12px; }
.staffing-view-panel .syncblock { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--border-subtle); }
.health-groups { display: grid; gap: 12px; margin-top: 12px; }
.health-group { border: 1px solid var(--border-subtle); border-left: 3px solid var(--orange); border-radius: var(--radius); background: var(--tile2); overflow: hidden; }
.health-group.err { border-left-color: var(--red); }
.health-group.warn { border-left-color: var(--orange); }
.health-group-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 10px 14px; padding: 12px 14px; border-bottom: 1px solid var(--border-subtle); background: color-mix(in srgb, var(--bg) 35%, var(--tile2)); }
.health-group-meta { flex: 1 1 260px; min-width: 0; }
.health-group-title { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 14px; font-weight: 700; color: var(--ink); }
.health-group-count { display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 20px; padding: 0 7px; border-radius: min(999px, calc(var(--radius) * 100)); font-size: 12px; font-weight: 700; color: var(--bg); background: var(--orange); font-variant-numeric: tabular-nums; }
.health-group.err .health-group-count { background: var(--red); }
.health-group-hint { margin: 4px 0 0; font-size: 12.5px; line-height: 1.45; color: var(--dim); max-width: 72ch; }
.health-group-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; flex: none; }
.health-items { display: grid; }
.health-item { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 14px; padding: 10px 14px; border-top: 1px solid color-mix(in srgb, var(--ink) 7%, transparent); }
.health-item:first-child { border-top: 0; }
.health-item-body { flex: 1 1 260px; min-width: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 10px; font-size: 13px; line-height: 1.45; color: var(--ink); }
.health-target { display: inline-flex; align-items: center; padding: 1px 8px; border-radius: min(999px, calc(var(--radius) * 100)); font-size: 12px; font-weight: 700; color: var(--ink); background: color-mix(in srgb, var(--ink) 10%, var(--tile)); border: 1px solid var(--border-subtle); white-space: nowrap; }
.health-msg { color: var(--dim); overflow-wrap: anywhere; }
.health-item-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; flex: none; }
.teamcheck-fix-link { margin-top: 10px; }
.ws-skill-changes { margin-top: 16px; }
.sc-home-bar { margin: 12px 0; }
.sc-home-link { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border: 1px solid var(--border-subtle); border-radius: min(999px, calc(var(--radius) * 100)); background: var(--tile); color: var(--ink); font-size: 13px; font-weight: 600; text-decoration: none; }
.sc-home-link:hover { border-color: var(--gold); color: var(--gold); }
.members-shared-note { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; padding: 10px 14px; background: color-mix(in srgb, var(--cyan) 8%, var(--tile)); border: 1px dashed color-mix(in srgb, var(--cyan) 45%, transparent); border-radius: var(--radius); font-size: 13px; color: var(--ink); }
@media (max-width: 720px) {
  .views { padding: 6px 12px; }
  .views a, .views .upd, .views .ver { flex: none; }
  .views a { padding: 0 10px; min-height: 34px; }
  .views a.nav-create { margin-left: 0; }
  .views a.nav-create + .upd { margin-left: 0; }
  .views .upd { margin-left: 0; }
  .views .ver { margin-left: auto; }
  .tier2-bar { padding: 8px; }
  .pill-subtabs { width: 100%; }
  .sub-pill { flex: 1 1 auto; justify-content: center; padding: 4px 10px; font-size: 12px; }
  .staffing-view-summary { grid-template-columns: 1fr; }
  .health-group-head, .health-item { flex-direction: column; align-items: stretch; }
  .health-group-meta, .health-item-body { flex-basis: auto; }
  .health-group-acts, .health-item-acts { justify-content: flex-start; }
}
.view[hidden] { display: none !important; }
/* #drawer, not .drawer: the shell markup gives the panel an id, not a class. */
#drawer:empty { display: none; }
#drawer { position: fixed; top: 60px; right: 0; bottom: 0; width: min(440px, 92vw); background: var(--tile); border-left: 1px solid var(--border-strong); box-shadow: calc(-6px * var(--shadow-hard-scale)) 0 0 var(--shadow), -12px 0 36px color-mix(in srgb, var(--shadow) 55%, transparent), 0 0 0 100vmax color-mix(in srgb, var(--shadow) 42%, transparent); padding: 16px; overflow: auto; z-index: 90; border-radius: var(--radius) 0 0 0; }
#drawer.wf-wide { width: min(640px, 95vw); }
/* Sits on the h2 bar so it takes the bar's own text color. */
#drawer .x { position: absolute; top: 10px; right: 10px; z-index: 2; cursor: pointer; background: none; border: 1px solid transparent; border-radius: var(--radius); color: var(--ink); font: inherit; font-size: 15px; line-height: 20px; padding: 4px 8px; }
#drawer .x:hover { border-color: var(--border-subtle); background: color-mix(in srgb, var(--ink) 8%, transparent); }
#drawer .x:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
#drawer h2 {
  margin: -16px -16px 12px; padding: 14px 48px 12px 16px; background: var(--tile2); color: var(--gold);
  border-bottom: 1px solid var(--border-subtle);
  font-family: var(--font-content); font-weight: 700; text-transform: none;
  font-size: 15px; letter-spacing: 0;
}
#drawer .kv { display: grid; grid-template-columns: minmax(0, 32%) minmax(0, 1fr); gap: 8px 12px; font-size: 13px; margin: 12px 0; }
#drawer .kv > :nth-child(odd) { color: var(--dim); }
#drawer .kv > * { overflow-wrap: anywhere; margin: 0; }
#drawer .row:has(> [data-save]):has(> [data-face]) { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
#drawer .cstory { margin: 0; color: var(--dim); font-size: 13px; line-height: 1.4; }
#drawer:has(.cdraw) { width: min(480px, 94vw); padding: 16px 18px 20px; }
#drawer .cdraw { display: flex; flex-direction: column; gap: 16px; }
#drawer .cdraw > * { margin: 0; }
#drawer .ctop { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; min-height: 26px; padding-right: 32px; }
#drawer .cpill { --c: var(--dim); display: inline-flex; align-items: center; gap: 7px; padding: 4px 11px 4px 9px; border-radius: var(--radius); font-size: 12px; font-weight: 700; color: var(--ink); background: color-mix(in srgb, var(--c) 16%, var(--tile2)); border: 1px solid color-mix(in srgb, var(--c) 45%, transparent); }
#drawer .cpill i { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--c); box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 22%, transparent); }
#drawer .cpill.cyan { --c: var(--cyan); } #drawer .cpill.gold { --c: var(--gold); } #drawer .cpill.hot { --c: var(--hot); } #drawer .cpill.lime { --c: var(--lime); }
#drawer .cchip { display: inline-flex; align-items: center; padding: 3px 9px; border-radius: var(--radius); font-size: 12px; font-weight: 600; color: var(--dim); background: var(--tile2); border: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); }
#drawer .cchip.eph { color: var(--ink); border-style: dashed; border-color: color-mix(in srgb, var(--cyan) 55%, transparent); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
#drawer .cdraw h2 { margin: 0; padding: 0; background: none; color: var(--ink); font-size: 20px; font-weight: 800; line-height: 1.25; letter-spacing: -0.01em; overflow-wrap: anywhere; }
#drawer .cowner { display: flex; gap: 12px; align-items: center; padding: 12px; background: var(--tile2); border-radius: calc(var(--radius) * 0.875); }
#drawer .cface { flex: none; display: grid; place-items: center; width: 40px; height: 40px; overflow: hidden; border-radius: var(--radius); background: color-mix(in srgb, var(--ink) 8%, transparent); font-size: 22px; line-height: 1; }
#drawer .cface img, #drawer .cface svg { display: block; width: 100%; height: 100%; object-fit: cover; }
#drawer .cwho { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
#drawer .cwho b { font-size: 14px; font-weight: 700; color: var(--ink); }
#drawer .cdraw .cbeat { margin: 0; }
#drawer .csec { display: flex; flex-direction: column; gap: 6px; }
#drawer .csec > .lbl { margin: 0; color: var(--dim); font-size: 0.75rem; font-weight: 700; letter-spacing: 0.01em; }
#drawer .csec .guard-list { margin: 0; }
#drawer .cprose { font-family: var(--font-content); font-size: 0.875rem; font-weight: 400; line-height: 1.65; color: var(--ink-body); text-wrap: pretty; overflow-wrap: anywhere; text-transform: none; }
#drawer .cprose strong, #drawer .cprose b { font-weight: 700; color: var(--ink); }
#drawer .cprose > :first-child { margin-top: 0; }
#drawer .cprose > :last-child { margin-bottom: 0; }
#drawer .cprose p, #drawer .cprose ul, #drawer .cprose ol { margin: 0 0 10px; max-width: 65ch; }
#drawer .cprose ul, #drawer .cprose ol { padding-left: 20px; }
#drawer .cprose li { margin: 2px 0; }
#drawer .cprose :is(h3, h4, h5, h6) { margin: 12px 0 6px; padding: 0; background: none; color: var(--ink); font-size: 0.875rem; font-weight: 800; }
#drawer .cprose code { display: inline; margin: 0; padding: 1px 6px; border-radius: calc(var(--radius) * 0.5); background: color-mix(in srgb, var(--ink) 8%, transparent); border: 1px solid color-mix(in srgb, var(--ink) 11%, transparent); color: var(--ink); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.8rem; font-weight: 500; word-break: break-word; }
#drawer .cprose code.cpath { color: color-mix(in srgb, var(--cyan) 72%, var(--ink)); }
#drawer .cprose code.cagent { color: color-mix(in srgb, var(--gold) 78%, var(--ink)); }
#drawer .cprose .cchip.eph { display: inline-flex; vertical-align: baseline; padding: 1px 7px; font-size: 0.78rem; font-weight: 600; line-height: 1.4; }
#drawer .cprose pre { margin: 0 0 10px; padding: 10px 12px; overflow: auto; border-radius: var(--radius); background: color-mix(in srgb, var(--ink) 7%, transparent); font-size: 0.78rem; }
#drawer .canswer { max-height: 320px; overflow: auto; padding: 14px 16px; background: var(--tile2); border: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); border-left: 3px solid var(--gold); border-radius: calc(var(--radius) * 0.75); }
#drawer .canswer.hot { border-left-color: var(--hot); }
#drawer .canswer.lime { border-left-color: var(--lime); }
#drawer .canswer.cyan { border-left-color: var(--cyan); }
#drawer .cbrief { padding: 14px 16px; background: color-mix(in srgb, var(--tile2) 72%, var(--bg2)); border: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); border-radius: calc(var(--radius) * 0.75); }
#drawer .cbrief ol, #drawer .cbrief ul { display: flex; flex-direction: column; gap: 10px; margin: 10px 0; padding-left: 20px; }
#drawer .cbrief ol > li, #drawer .cbrief ul > li { margin: 0; }
#drawer .cbrief ol > li + li, #drawer .cbrief ul > li + li { padding-top: 10px; border-top: 1px solid color-mix(in srgb, var(--ink) 7%, transparent); }
#drawer .cbrief-lead { margin: 0 0 10px; color: var(--ink-body); }
#drawer .cbrief-kv { display: flex; flex-direction: column; gap: 0; margin: 0; }
#drawer .cbrief-kv > div { display: flex; flex-direction: column; gap: 3px; padding: 8px 0; }
#drawer .cbrief-kv > div:first-child { padding-top: 0; }
#drawer .cbrief-kv > div:last-child { padding-bottom: 0; }
#drawer .cbrief-kv > div + div { border-top: 1px solid color-mix(in srgb, var(--ink) 7%, transparent); }
#drawer .cbrief-kv dt { color: var(--dim); font-size: 0.75rem; font-weight: 700; line-height: 1.3; }
#drawer .cbrief-kv dd { margin: 0; color: var(--ink-body); font-size: 0.875rem; font-weight: 400; line-height: 1.55; overflow-wrap: anywhere; }
#drawer .cbrief-kv dd p { margin: 0 0 6px; }
#drawer .cbrief-list { margin: 4px 0 0; padding-left: 18px; display: flex; flex-direction: column; gap: 5px; }
#drawer .cbrief-list li { margin: 0; }
#drawer .cbrief-more { margin-top: 10px; padding-top: 6px; border-top: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); }
#drawer .cbrief-more > summary { min-height: 28px; padding: 2px 28px 2px 0; font-size: 0.78rem; font-weight: 600; color: var(--dim); }
#drawer .cbrief-more[open] > summary { margin-bottom: 8px; color: var(--ink); }
#drawer .cbrief-more-body { display: flex; flex-direction: column; gap: 6px; }
#drawer .cbrief-json { display: flex; flex-direction: column; gap: 8px; margin: 6px 0; padding: 10px 12px; background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.75); }
#drawer .cbrief-dl { min-width: 0; }
#drawer .cbrief-raw { margin-top: 4px; padding-top: 6px; border-top: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); }
#drawer .cbrief-raw > summary { min-height: 26px; padding: 2px 28px 2px 0; font-size: 0.75rem; font-weight: 600; color: var(--dim); }
#drawer .cbrief-raw[open] > summary { margin-bottom: 6px; color: var(--ink); }
#drawer .cbrief-raw-acts { display: flex; justify-content: flex-end; margin-bottom: 6px; }
#drawer .cbrief-raw pre.lib-code { margin: 0; max-height: 220px; overflow: auto; }
.hist-diff { margin: 8px 0; padding: 8px 0; max-height: 320px; overflow: auto; background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.75); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.5; text-transform: none; letter-spacing: 0; }
.hist-line { padding: 1px 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
.hist-line:empty::after { content: " "; }
.hist-line.hist-add { color: var(--lime); background: color-mix(in srgb, var(--lime) 10%, transparent); }
.hist-line.hist-del { color: var(--red); background: color-mix(in srgb, var(--red) 10%, transparent); }
.hist-line.hist-hunk { color: var(--cyan); background: color-mix(in srgb, var(--cyan) 8%, transparent); }
.hist-line.hist-ctx { color: var(--dim); }
#drawer .cspec { display: grid; margin: 0; overflow: hidden; background: color-mix(in srgb, var(--tile2) 60%, var(--bg2)); border: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); border-radius: calc(var(--radius) * 0.75); }
#drawer .cspec > div { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 12px; align-items: baseline; padding: 10px 12px; }
#drawer .cspec > div + div { border-top: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); }
#drawer .cspec dt { color: var(--dim); font-size: 0.75rem; font-weight: 700; }
#drawer .cspec dd { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; min-width: 0; margin: 0; font-size: 0.8125rem; font-weight: 400; color: var(--ink-body); line-height: 1.45; text-transform: none; }
#drawer .cspec dd small { color: var(--dim); font-size: 0.75rem; }
#drawer .cspec dd.ccheck { display: block; color: var(--ink-body); overflow-wrap: anywhere; }
#drawer .cspec .cfile { display: inline-block; margin: 0; padding: 2px 7px; border-radius: calc(var(--radius) * 0.5); background: color-mix(in srgb, var(--ink) 8%, transparent); border: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); color: var(--ink); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.78rem; font-weight: 500; word-break: break-all; }
#drawer .cact { display: flex; flex-wrap: wrap; gap: 8px; }
.btn.ghost.c-cancel:hover:not(:disabled), .btn.ghost.c-cancel:focus-visible { border-color: color-mix(in srgb, var(--hot) 55%, transparent); color: var(--hot); }
#drawer .mlede { margin: 2px 0 12px; font-size: 14px; color: var(--dim); }
#drawer .mstats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin: 0 0 12px; }
#drawer .mstat { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 10px 12px; background: var(--tile2); border-radius: calc(var(--radius) * 0.75); }
#drawer .mstat b { font-size: 16px; font-weight: 800; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#drawer .mstat small { font-size: 12px; color: var(--dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#drawer .mstat.ok b { color: var(--lime); }
#drawer .mstat.ko b, #drawer .mstat.warn b { color: var(--orange); }
#drawer .mnow { appearance: none; -webkit-appearance: none; display: flex; flex-direction: column; gap: 2px; width: 100%; margin: 0 0 8px; padding: 10px 12px; border: 0; border-left: 3px solid var(--cyan); background: color-mix(in srgb, var(--cyan) 10%, var(--tile2)); border-radius: calc(var(--radius) * 0.5); font: inherit; text-align: left; cursor: pointer; }
#drawer .mnow:hover { background: color-mix(in srgb, var(--cyan) 16%, var(--tile2)); }
#drawer .mnow:focus-visible { outline: 2px solid var(--cyan); outline-offset: 2px; }
#drawer .mnow.idle { border-left-color: var(--dim); background: var(--tile2); }
#drawer .mnow.ask { border-left-color: var(--gold); background: color-mix(in srgb, var(--gold) 10%, var(--tile2)); }
#drawer .mnow.done { border-left-color: var(--lime); background: var(--tile2); }
#drawer .mact { display: flex; flex-wrap: wrap; gap: 8px; margin: 4px 0 12px; }
#drawer details.medit { margin: 0; border-top: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); }
#drawer details.medit > summary { cursor: pointer; font-size: 14px; font-weight: 700; color: var(--ink); }
#drawer details.medit[open] > summary { margin-bottom: 4px; }
#drawer .mnow small { font-size: 12px; color: var(--dim); }
#drawer .mnow span { font-size: 14px; font-weight: 700; color: var(--ink); }
#drawer details.mmore { margin: 0 0 12px; }
#drawer details.mmore summary { cursor: pointer; font-size: 13px; color: var(--dim); }
#drawer .creturn { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; padding: 12px; background: var(--tile2); border-radius: calc(var(--radius) * 0.75); }
#drawer .creturn textarea { width: 100%; min-height: 72px; resize: vertical; font: inherit; font-size: 14px; }
#drawer .creturn p { margin: 0; font-size: 12px; }
#drawer .cskill { padding-top: 12px; border-top: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); }
#drawer .cskill-note { margin: 0; font-size: 12px; line-height: 1.45; }
#drawer .teach { display: flex; flex-direction: column; gap: 8px; padding: 12px; background: var(--tile2); border: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); border-radius: calc(var(--radius) * 0.75); }
#drawer .teach .form { display: flex; flex-direction: column; gap: 10px; margin-top: 4px; }
#drawer .teach .field { display: flex; flex-direction: column; gap: 4px; }
#drawer .teach select, #drawer .teach input, #drawer .teach textarea { width: 100%; box-sizing: border-box; font: inherit; font-size: 13px; text-transform: none; letter-spacing: normal; }
#drawer .teach textarea { min-height: 84px; resize: vertical; }
#drawer details.chist { padding-top: 12px; border-top: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); }
#drawer details.chist summary { cursor: pointer; color: var(--dim); font-size: 12px; font-weight: 700; }
#drawer .cevents { list-style: none; margin: 12px 0 0; padding: 0; font-size: 13px; text-transform: none; }
#drawer .cevents li { position: relative; display: flex; justify-content: space-between; gap: 12px; padding: 0 0 12px 20px; }
#drawer .cevents li::before { content: ""; position: absolute; left: 4px; top: 12px; bottom: -4px; width: 1px; background: color-mix(in srgb, var(--ink) 16%, transparent); }
#drawer .cevents li:last-child { padding-bottom: 0; }
#drawer .cevents li:last-child::before { display: none; }
#drawer .cevents li i { position: absolute; left: 0; top: 5px; width: 9px; height: 9px; box-sizing: border-box; border-radius: 50%; background: var(--tile); border: 2px solid var(--dim); }
#drawer .cevents li:first-child i { background: var(--cyan); border-color: var(--cyan); }
#drawer .cevents time { color: var(--dim); font-size: 12px; white-space: nowrap; }
#drawer code { display: block; text-transform: none; font-size: 12px; margin: 6px 0; word-break: break-all; }
#drawer p code { display: inline; margin: 0; }
#drawer .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 8px 0; }
#drawer h2 .face { display: inline-block; width: 16px; height: 16px; vertical-align: middle; overflow: hidden; }

/* Settings window: the form renderDrawer() switches to when a node, "squad", or an add-member
   archetype is selected. */
#drawer .form { display: flex; flex-direction: column; gap: 10px; margin: 10px 0; }
#drawer .form label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--dim); min-width: 0; }
#drawer .form input, #drawer .form textarea {
  font: inherit; font-weight: 400; text-transform: none; letter-spacing: normal; background: var(--bg2); color: var(--ink);
  border: calc(2px * var(--border-scale)) solid var(--ink); padding: calc(6px * var(--density-scale)) calc(8px * var(--density-scale)); font-size: 13px; border-radius: var(--radius);
}
#drawer .form input:focus, #drawer .form select:focus, #drawer .form textarea:focus {
  outline: none; border-color: var(--gold); box-shadow: 0 0 0 2px color-mix(in srgb, var(--gold) 35%, transparent);
}
#drawer .form textarea { min-height: 56px; resize: vertical; }
#drawer .form .decl { border: calc(2px * var(--border-scale)) dashed var(--dim); padding: 8px; display: flex; flex-direction: column; gap: 10px; }
#drawer .form .decl .cap { margin: 0 0 2px; font-size: 12px; }
#drawer .form .field { display: flex; flex-direction: column; gap: 6px; }
#drawer .form .field .lbl { font-size: 12px; color: var(--dim); }
#drawer .form .field label.chk { flex-direction: row; align-items: center; gap: 6px; font-size: 12px; color: var(--ink); text-transform: none; }
#drawer .form .field input[type="checkbox"] { width: auto; flex: none; padding: 0; }
/* One inset and one indicator for all form choices, including fields in Advanced. */
.home-head .hh-switch, select[data-workflow-pick], #drawer select:not([multiple]), #view-create select:not([multiple]) {
  font-family: var(--font-content); font-size: 14px; font-weight: 700; letter-spacing: 0; text-transform: none;
  height: 40px; min-height: 40px; min-width: 0; max-width: 100%; padding: 0 36px 0 14px;
  color: var(--ink); background-color: var(--tile); border: 1px solid color-mix(in srgb, var(--ink) 12%, transparent);
  border-radius: calc(var(--radius) * 0.75); box-shadow: none; appearance: none; -webkit-appearance: none;
  text-overflow: ellipsis; cursor: pointer;
  background-image: linear-gradient(45deg, transparent 50%, var(--gold) 50%), linear-gradient(135deg, var(--gold) 50%, transparent 50%);
  background-position: calc(100% - 19px) 50%, calc(100% - 13px) 50%; background-size: 6px 6px; background-repeat: no-repeat;
}
.home-head .hh-switch:hover, select[data-workflow-pick]:hover, #drawer select:not([multiple]):hover, #view-create select:not([multiple]):hover { background-color: var(--tile2); }
:is(#drawer, #view-create) :is(label, .form) select:not([multiple]) { width: 100%; }
:is(#drawer, #view-create) select:not([multiple]) {
  background-color: var(--bg2); background-origin: border-box;
  border: calc(2px * var(--border-scale)) solid var(--ink); border-radius: var(--radius);
}
:is(#drawer, #view-create) .form input:not([type="checkbox"], [type="radio"], [type="file"], [type="range"], [type="color"]) {
  width: 100%; min-width: 0; min-height: 40px; padding-inline: 14px;
}
#drawer .form > details { margin: 0; }
#drawer .form > details:not([class]) > :not(summary) { margin-block: 0 10px; }
#drawer details > summary, #view-create .form details > summary {
  position: relative; display: flex; align-items: center; gap: 6px; min-height: 40px; padding: 6px 36px 6px 0;
  list-style: none; cursor: pointer; font-size: 14px; font-weight: 700; overflow-wrap: anywhere;
}
#drawer details > summary::-webkit-details-marker, #view-create .form details > summary::-webkit-details-marker { display: none; }
#drawer details > summary::after, #view-create .form details > summary::after {
  content: ""; position: absolute; top: 50%; right: 13px; transform: translateY(-50%);
  border-inline: 6px solid transparent; border-top: 6px solid var(--gold); pointer-events: none;
}
#drawer details[open] > summary::after, #view-create .form details[open] > summary::after { transform: translateY(-50%) rotate(180deg); }
@media (forced-colors: active) {
  .home-head .hh-switch, select[data-workflow-pick], #drawer select:not([multiple]), #view-create select:not([multiple]) {
    appearance: auto; background-image: none; padding-right: 14px;
  }
}
.errs { color: var(--red); font-size: 13px; line-height: 1.45; margin: 12px 0; padding: 10px 14px 10px 28px; background: color-mix(in srgb, var(--red) 10%, var(--bg2)); border: 1px solid color-mix(in srgb, var(--red) 35%, transparent); border-radius: calc(var(--radius) * 0.75); overflow-wrap: anywhere; }
.panel-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
.panel-head h2 { margin: 0; padding: 0; border: 0; }
.mcp-lede { margin: 0 0 14px; font-size: 13px; line-height: 1.45; }
.mcp-section { display: flex; flex-direction: column; gap: 10px; margin: 0 0 14px; padding: 12px; background: color-mix(in srgb, var(--bg2) 65%, var(--tile)); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.9); }
.mcp-sec-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.mcp-sec-title { display: inline-flex; align-items: center; gap: 7px; font-size: 13px; font-weight: 700; color: var(--ink); }
.mcp-count { display: inline-flex; align-items: center; justify-content: center; min-width: 20px; height: 18px; padding: 0 6px; border-radius: min(999px, calc(var(--radius) * 100)); font-size: 12px; font-weight: 700; color: var(--ink); background: color-mix(in srgb, var(--ink) 12%, transparent); }
.mcp-loading { margin: 2px 0; font-size: 13px; }
.mcp-err-line { margin: 2px 0; font-size: 13px; color: var(--red); }
.mcp-srv-list { display: flex; flex-direction: column; gap: 8px; }
.mcp-srv-card { display: flex; align-items: center; gap: 10px; padding: 10px 12px; background: var(--tile2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.8); transition: border-color 0.12s, background 0.12s; }
.mcp-srv-card:hover:not(.disabled) { border-color: var(--border-strong); background: color-mix(in srgb, var(--ink) 4%, var(--tile2)); }
.mcp-srv-card.selected { border-color: color-mix(in srgb, var(--gold) 65%, var(--border-strong)); background: color-mix(in srgb, var(--gold) 8%, var(--tile2)); }
.mcp-srv-card.disabled { opacity: 0.62; }
.mcp-srv-main { flex: 1 1 auto; display: flex; align-items: flex-start; gap: 10px; min-width: 0; cursor: pointer; }
.mcp-srv-main input[type="checkbox"] { flex: none; margin: 3px 0 0; width: 16px; height: 16px; accent-color: var(--gold); cursor: pointer; }
.mcp-srv-body { flex: 1 1 auto; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.mcp-srv-top { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.mcp-srv-top strong { font-size: 13px; font-weight: 700; color: var(--ink); overflow-wrap: anywhere; }
.mcp-srv-badges { display: inline-flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.mcp-srv-sub { font-size: 12px; color: var(--dim); overflow-wrap: anywhere; }
.mcp-srv-btn { flex: none; white-space: nowrap; }
.mcp-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: min(999px, calc(var(--radius) * 100)); font-size: 12px; font-weight: 600; line-height: 1.25; color: var(--dim); background: color-mix(in srgb, var(--ink) 8%, transparent); border: 1px solid color-mix(in srgb, var(--ink) 12%, transparent); white-space: nowrap; }
.mcp-pill.squad { color: var(--gold); background: color-mix(in srgb, var(--gold) 12%, transparent); border-color: color-mix(in srgb, var(--gold) 40%, transparent); }
.mcp-pill.ok { color: var(--metric-good); background: color-mix(in srgb, var(--metric-good) 12%, transparent); border-color: color-mix(in srgb, var(--metric-good) 38%, transparent); }
.mcp-pill.err { color: var(--red); background: color-mix(in srgb, var(--red) 12%, transparent); border-color: color-mix(in srgb, var(--red) 38%, transparent); }
.mcp-plugins { margin-top: 2px; border-top: 1px solid var(--border-subtle); padding-top: 6px; }
.mcp-plugins > summary { min-height: 32px; font-size: 12px; font-weight: 700; color: var(--dim); }
.mcp-plugin-grid { display: flex; flex-wrap: wrap; gap: 6px; padding: 4px 0 2px; }
.mcp-plugin-btn { gap: 7px; }
.mcp-plugin-btn strong { font-size: 12px; color: var(--ink); }
.mcp-controls { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 12px; margin: 0 0 12px; }
.mcp-controls label { display: flex; flex-direction: column; gap: 5px; font-size: 12px; font-weight: 600; color: var(--dim); min-width: 0; }
.mcp-controls input { width: 100%; min-width: 0; min-height: 40px; padding: 6px 12px; font: inherit; font-size: 13px; color: var(--ink); background: var(--bg2); border: calc(2px * var(--border-scale)) solid var(--border-strong); border-radius: var(--radius); }
.mcp-controls input:focus { outline: none; border-color: var(--gold); box-shadow: 0 0 0 2px color-mix(in srgb, var(--gold) 30%, transparent); }
.mcp-action-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 0 14px; }
.mcp-manual { margin: 0 0 12px; padding: 0 12px; background: color-mix(in srgb, var(--bg2) 55%, var(--tile)); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.85); }
.mcp-manual > summary { min-height: 40px; font-size: 13px; font-weight: 700; color: var(--ink); }
.mcp-manual-body { display: flex; flex-direction: column; gap: 8px; padding: 0 0 12px; }
.mcp-manual-body .lbl { font-size: 12px; color: var(--dim); }
.mcp-manual-body textarea { width: 100%; min-height: 112px; resize: vertical; padding: 10px 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.45; color: var(--ink); background: var(--bg2); border: calc(2px * var(--border-scale)) solid var(--border-strong); border-radius: var(--radius); }
.mcp-manual-body textarea:focus { outline: none; border-color: var(--gold); box-shadow: 0 0 0 2px color-mix(in srgb, var(--gold) 30%, transparent); }
.mcp-manual-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.mcp-results { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border-subtle); }
.mcp-probe-strip { display: flex; flex-wrap: wrap; gap: 6px; }
.mcp-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 0; }
.mcp-kpi { display: flex; flex-direction: column; gap: 2px; padding: 10px; background: var(--tile2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.75); }
.mcp-kpi b { font-size: 20px; font-weight: 800; line-height: 1.1; color: var(--gold); }
.mcp-kpi.good b { color: var(--metric-good); }
.mcp-kpi span { font-size: 12px; color: var(--dim); }
.mcp-savings-bar { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; background: var(--tile2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.75); }
.mcp-savings-bar p { margin: 0; font-size: 12px; }
.mcp-savings-track { height: 8px; width: 100%; overflow: hidden; border-radius: min(999px, calc(var(--radius) * 100)); background: color-mix(in srgb, var(--metric-good) 24%, var(--bg2)); }
.mcp-savings-fill { display: block; height: 100%; border-radius: inherit; background: var(--gold); }
.mcp-bulk-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.mcp-bulk-btns { display: inline-flex; gap: 6px; }
.mcp-rows { display: flex; flex-direction: column; gap: 8px; }
.mcp-row { padding: 10px 12px; background: var(--tile2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.8); transition: border-color 0.12s; }
.mcp-row:hover { border-color: var(--border-strong); }
.mcp-row label.chk { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 13px; color: var(--ink); cursor: pointer; }
.mcp-row label.chk input[type="checkbox"] { accent-color: var(--gold); width: 15px; height: 15px; }
.mcp-purpose { margin: 4px 0 6px; font-size: 12px; }
.mcp-row > details > summary { min-height: 28px; font-size: 12px; font-weight: 600; color: var(--dim); padding-block: 2px; }
.mcp-tools { margin: 4px 0 0; padding-left: 18px; max-height: 160px; overflow: auto; font-size: 12px; }
.mcp-tools code { display: inline; margin: 0; }
.mcp-save-row { position: sticky; bottom: -16px; margin: 4px -16px -16px; padding: 12px 16px; background: var(--tile); border-top: 1px solid var(--border-subtle); display: flex; justify-content: flex-end; }
@media (max-width: 560px) {
  .mcp-controls { grid-template-columns: 1fr; }
  .mcp-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

/* Archetype picker grid, opened in the drawer from SELECT's "?" tile. Same tile look as the SELECT
   view's roster grid, sized down for the drawer's width. */
#drawer .grid.arche-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; margin: 10px 0; }
#drawer .grid.arche-grid .tile {
  aspect-ratio: 1 / 1.05; background: var(--tile2); border: calc(3px * var(--border-scale)) solid var(--ink); box-shadow: calc(4px * var(--shadow-hard-scale)) calc(4px * var(--shadow-hard-scale)) 0 var(--shadow), var(--shadow-soft);
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; padding: calc(4px * var(--density-scale));
  cursor: pointer; text-align: center; border-radius: var(--radius);
}
#drawer .grid.arche-grid .tile .face {
  width: 34px; height: 34px; display: grid; place-items: center; font-size: 18px; color: var(--bg);
  background: var(--cyan); border: calc(2px * var(--border-scale)) solid var(--ink);
}
#drawer .grid.arche-grid .tile .name { font-size: 12px; }
#drawer .grid.arche-grid .tile .role { font-size: 12px; color: var(--dim); }

/* Views share one rhythm: a 22px heading, panels on tile surfaces, a grid that uses the width. */
.vhead { margin: 0 0 16px; }
.vhead h1 { margin: 0; font-family: var(--font-content); font-weight: 800; font-size: 24px; color: var(--ink); text-transform: none; letter-spacing: 0; }
.vhead p { margin: 4px 0 0; font-size: 13px; }
.degraded { border: calc(2px * var(--border-scale)) solid var(--orange); border-radius: var(--radius); background: var(--bg2); padding: 10px 14px; margin: 0 0 16px; }
.degraded p { margin: 0; color: var(--ink); }
.degraded details { margin: 6px 0 0; }
.degraded summary { cursor: pointer; color: var(--orange); font-size: 13px; }
pre.mono, .mono { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; text-transform: none; letter-spacing: 0; white-space: pre-wrap; overflow-wrap: anywhere; margin: 6px 0 0; color: var(--dim); }
.link { color: var(--cyan); font-size: 13px; text-decoration: underline; text-underline-offset: 3px; }
.link:hover { color: var(--gold); }
.phead { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; border-bottom: calc(1px * var(--border-scale)) solid var(--tile2); padding-bottom: 8px; }
.phead h2 { margin: 0; padding: 0; border: 0; }
.pill { display: inline-flex; align-items: center; gap: 6px; padding: 2px 10px; font-family: var(--font-content); font-weight: 700; font-size: 12px; letter-spacing: 0; text-transform: none; border: calc(2px * var(--border-scale)) solid currentColor; border-radius: var(--radius); text-shadow: none; white-space: nowrap; }
.pill i { width: 8px; height: 8px; clip-path: circle(50%); background: currentColor; flex: none; }
.pill.ok { color: var(--lime); } .pill.warn { color: var(--orange); } .pill.ko { color: var(--red); } .pill.dim { color: var(--dim); } .pill.cyan { color: var(--cyan); }
.face.avatar { width: 72px; height: 72px; display: grid; place-items: center; overflow: hidden; font-size: 34px; color: var(--bg); background: var(--cyan); border: calc(2px * var(--border-scale)) solid var(--ink); border-radius: var(--radius); box-shadow: var(--tile-bevel); animation: var(--anim-bob) 1.2s steps(1, end) infinite; }
.face.avatar.sm { width: 28px; height: 28px; font-size: 15px; animation: none; }
@keyframes avatar-bob { 0% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
@media (prefers-reduced-motion: reduce) { .face.avatar { animation: none; } }

`;
