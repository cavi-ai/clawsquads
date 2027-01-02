export const STYLE_PROPOSALS_AND_LOADOUT = `/* welcome, start step, proposed squads, loadouts. Skin tokens only; every grid shrinks, nothing forces a width. */
.welcome, .start, .start-cta, .prop { min-width: 0; margin-bottom: 14px; }
.welcome .w-title, .prop .w-title { margin: 4px 0 6px; font-family: var(--font-content); font-weight: 700; font-size: 22px; color: var(--gold); text-transform: none; overflow-wrap: anywhere; }
.prop-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; margin-bottom: 6px; }
.prop-kind { font-weight: 700; }
.prop-kind.is-upgrade { color: var(--cyan); border-color: color-mix(in srgb, var(--cyan) 45%, transparent); background: color-mix(in srgb, var(--cyan) 12%, var(--bg2)); }
.prop-dismiss { margin-left: auto; }
.prop .prop-title { margin: 4px 0 8px; padding: 0; border: 0; font-family: var(--font-content); font-weight: 800; font-size: 20px; line-height: 1.25; color: var(--ink); text-transform: none; overflow-wrap: anywhere; }
.prop-goal { margin: 0 0 10px; font-size: 13.5px; line-height: 1.55; color: var(--ink); max-width: 72ch; overflow-wrap: anywhere; }
.prop-goal-more, .prop-full-roster { margin: 10px 0; padding: 0 12px; background: var(--tile2); border: 1px solid var(--border-subtle); border-radius: var(--radius); }
.prop-goal-more > summary, .prop-full-roster > summary { cursor: pointer; padding: 8px 0; font-size: 13px; font-weight: 600; color: var(--link); }
.prop-goal-more > p { margin: 0 0 10px; font-size: 13px; line-height: 1.55; color: var(--ink-body); }
.prop-full-roster[open] > summary { border-bottom: 1px solid var(--border-subtle); margin-bottom: 8px; }
.prop-warnings { margin: 10px 0; }
.prop-warnings > summary { padding: 8px 0; color: var(--orange); font-size: 13px; font-weight: 600; cursor: pointer; }
.prop-actions .err { flex-basis: 100%; font-weight: 600; }
.prop-review { margin: 14px 0 0; border-top: 1px solid var(--border-subtle); padding-top: 12px; scroll-margin-block: 16px; }
.prop-review:focus-visible { outline: 2px solid var(--cyan); outline-offset: 4px; }
.prop-review h2 { font: 700 16px/1.4 var(--font-content); color: var(--ink); overflow-wrap: anywhere; text-transform: none; }
.prop-review .prog-label { color: var(--ink); font-size: 14px; }
.prop-diff { margin: 12px 0; padding: 12px 14px; background: color-mix(in srgb, var(--bg2) 70%, var(--tile2)); border: 1px solid var(--border-subtle); border-radius: var(--radius); display: flex; flex-direction: column; gap: 10px; }
.prop-diff-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.prop-diff-head h3 { margin: 0; font-size: 13px; font-weight: 700; color: var(--ink); text-transform: none; }
.prop-diff-summary { display: flex; flex-wrap: wrap; gap: 6px; }
.prop-diff-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.prop-diff-row { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 6px 12px; padding: 8px 10px; background: var(--tile); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.75); font-size: 13px; }
.prop-diff-who { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.prop-diff-change.is-added { color: var(--metric-good); border-color: color-mix(in srgb, var(--metric-good) 40%, transparent); background: color-mix(in srgb, var(--metric-good) 12%, var(--bg2)); }
.prop-diff-change.is-updated { color: var(--cyan); border-color: color-mix(in srgb, var(--cyan) 40%, transparent); background: color-mix(in srgb, var(--cyan) 12%, var(--bg2)); }
.prop-diff-change.is-removed { color: var(--red); border-color: color-mix(in srgb, var(--red) 40%, transparent); background: color-mix(in srgb, var(--red) 12%, var(--bg2)); }
.prop-diff-detail { display: flex; flex-wrap: wrap; gap: 6px 12px; font-size: 12.5px; color: var(--dim); overflow-wrap: anywhere; }
.prop-diff-empty { margin: 0; font-size: 12.5px; }
.prop .btn.sm { padding: 4px 10px; font-size: 12px; min-height: 30px; }
.pedit { display: flex; flex-direction: column; gap: 16px; margin: 12px 0 0; }
.pedit-section { display: flex; flex-direction: column; gap: 10px; }
.pedit-section-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; padding-bottom: 6px; border-bottom: 1px solid var(--border-subtle); }
.pedit-section-head h3 { margin: 0; font-size: 14px; font-weight: 700; color: var(--ink); text-transform: none; }
.pedit-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px 12px; }
.pedit-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 12px; }
@media (max-width: 720px) { .pedit-grid-3, .pedit-grid-2 { grid-template-columns: minmax(0, 1fr); } }
.pedit label { display: flex; flex-direction: column; gap: 5px; font-size: 12px; font-weight: 600; color: var(--dim); min-width: 0; }
:is(#drawer, #view-create, .pedit) :is(input:not([type="checkbox"], [type="radio"], [type="file"], [type="range"], [type="color"]), select:not([multiple]), textarea) { min-height: 38px; background-color: var(--bg2); border: 1px solid var(--border-strong); border-radius: calc(var(--radius) * 0.75); color: var(--ink); padding: 0 10px; font: inherit; font-size: 13px; width: 100%; min-width: 0; }
:is(#drawer, #view-create, .pedit) textarea { padding: 8px 10px; min-height: 72px; resize: vertical; }
:is(#drawer, #view-create, .pedit) :is(input:not([type="checkbox"], [type="radio"], [type="file"], [type="range"], [type="color"]), select:not([multiple]), textarea):focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 28%, transparent); }
.pedit select:not([multiple]) { padding-right: 34px; appearance: none; -webkit-appearance: none; cursor: pointer; background-image: linear-gradient(45deg, transparent 50%, var(--gold) 50%), linear-gradient(135deg, var(--gold) 50%, transparent 50%); background-position: calc(100% - 17px) 50%, calc(100% - 11px) 50%; background-size: 6px 6px; background-repeat: no-repeat; }
.pedit-card { display: flex; flex-direction: column; gap: 10px; padding: 12px 14px; background: var(--tile2); border: 1px solid var(--border-subtle); border-radius: var(--radius); }
.pedit-card.has-err { border-color: color-mix(in srgb, var(--red) 45%, var(--border-subtle)); }
.pedit-card.has-warn { border-color: color-mix(in srgb, var(--orange) 45%, var(--border-subtle)); }
.pedit-card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.pedit-card-title { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.pedit-card-title strong { font-size: 13.5px; color: var(--ink); overflow-wrap: anywhere; }
.pedit-id { font-family: var(--font-mono); font-size: 12px; color: var(--dim); }
.pedit-readonly { display: flex; flex-direction: column; gap: 5px; font-size: 12px; color: var(--ink); justify-content: center; }
.pedit-note { margin: 0; font-size: 12px; }
.pedit-tools { border-top: 1px solid var(--border-subtle); padding-top: 6px; }
.pedit-tools summary { cursor: pointer; font-size: 12.5px; font-weight: 600; color: var(--link); min-height: 28px; display: flex; align-items: center; gap: 6px; }
.pedit-tools-body { display: flex; flex-direction: column; gap: 10px; margin-top: 8px; }
.pedit-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding-top: 8px; border-top: 1px solid var(--border-subtle); }
.welcome .w-sub { margin: 0 0 12px; font-size: 15px; }
.unopened > .dim { margin: 0 0 4px; font-size: 14px; }
.unopened-list { list-style: none; margin: 0; padding: 0; }
.unopened-item { position: relative; min-width: 0; padding: 8px 0; border-top: 1px solid color-mix(in srgb, var(--ink) 12%, transparent); }
.unopened-item:first-child { border-top: 0; }
.unopened-item:last-child { padding-bottom: 0; }
.unopened-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; min-height: 28px; padding-right: 132px; }
.unopened-name { flex: 0 1 auto; min-width: min(14ch, 100%); font-family: var(--font-content); font-weight: 700; font-size: 15px; color: var(--ink); overflow-wrap: anywhere; }
.unopened-head .chip.err, html.soft .unopened-head .chip.err { flex: none; padding: 2px 8px; font-weight: 600; color: var(--red); border-color: color-mix(in srgb, var(--red) 55%, transparent); background: color-mix(in srgb, var(--red) 12%, transparent); }
.unopened-settings { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; }
.unopened-settings code, .unopened-file code { font-size: 12px; text-transform: none; background: var(--bg2); padding: 2px 6px; border-radius: var(--radius); overflow-wrap: anywhere; }
.unopened-tech { margin: 0; }
.unopened-tech summary { position: absolute; top: 8px; right: 0; height: 28px; display: flex; align-items: center; cursor: pointer; font-size: 12px; font-weight: 700; color: var(--dim); }
.unopened-tech summary::before { content: "▸"; margin-right: 6px; }
.unopened-tech[open] summary::before { content: "▾"; }
.unopened-tech summary::-webkit-details-marker { display: none; }
.unopened-tech summary::marker { content: ""; }
.unopened-file { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
@media (max-width: 520px) {
  .unopened-head { padding-right: 0; }
  .unopened-tech summary { position: static; }
  .unopened-file { flex-direction: column; align-items: flex-start; }
}
.unopened-file code { flex: 1; min-width: 0; }
.unopened-tech ul { margin: 8px 0 0; padding-left: 18px; font-size: 12px; color: var(--dim); overflow-wrap: anywhere; }
.unopened-open { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 12px; font-size: 13px; }
.unopened-open a { text-decoration: none; }
.w-choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: 12px; align-items: start; }
.w-choice { min-width: 0; background: var(--tile2); border: calc(3px * var(--border-scale)) solid var(--ink); border-radius: var(--radius); padding: calc(12px * var(--density-scale)); display: flex; flex-direction: column; gap: 8px; }
.w-choice h4 { margin: 0; font-family: var(--font-content); font-weight: 700; font-size: 14px; color: var(--cyan); text-transform: none; }
.w-choice p { margin: 0; }
.w-choice code, .start code, .start-cta code { display: block; font-size: 12px; text-transform: none; overflow-wrap: anywhere; word-break: break-word; background: var(--bg2); padding: 6px 8px; border-radius: var(--radius); }
.w-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 140px), 1fr)); gap: 8px; }
.w-fields label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--dim); min-width: 0; }
.w-fields input, .w-fields select { min-width: 0; font: inherit; font-size: 13px; background: var(--bg2); color: var(--ink); border: calc(2px * var(--border-scale)) solid var(--ink); border-radius: var(--radius); padding: calc(6px * var(--density-scale)) calc(8px * var(--density-scale)); }
.w-big { padding: calc(10px * var(--density-scale)) calc(16px * var(--density-scale)); font-size: 15px; }
.wtiles, .ptiles { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 112px), 1fr)); gap: 8px; }
.ptiles { grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr)); margin: 10px 0; }
.wtile, .ptile { min-width: 0; display: flex; flex-direction: column; align-items: center; gap: 3px; text-align: center; background: var(--tile); border: calc(2px * var(--border-scale)) solid var(--ink); border-radius: var(--radius); padding: calc(8px * var(--density-scale)); }
.ptile { align-items: flex-start; text-align: left; position: relative; counter-increment: slot; }
.ptiles { counter-reset: slot; }
.ptile::after { content: counter(slot); position: absolute; top: 8px; right: 10px; font-size: 12px; font-weight: 800; color: var(--dim); }
.plan-sum { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 0; }
.ptiles.reveal { perspective: 900px; }
.ptiles.reveal .ptile { animation: plan-flip 0.55s cubic-bezier(0.2, 0.7, 0.2, 1) both; transform-origin: 50% 0; backface-visibility: hidden; }
.ptiles.reveal .ptile:nth-child(2) { animation-delay: 0.12s; }
.ptiles.reveal .ptile:nth-child(3) { animation-delay: 0.24s; }
.ptiles.reveal .ptile:nth-child(4) { animation-delay: 0.36s; }
.ptiles.reveal .ptile:nth-child(5) { animation-delay: 0.48s; }
.ptiles.reveal .ptile:nth-child(6) { animation-delay: 0.6s; }
.ptiles.reveal .ptile:nth-child(n + 7) { animation-delay: 0.72s; }
@keyframes plan-flip { from { opacity: 0; transform: rotateX(-80deg); } 60% { opacity: 1; } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .ptiles.reveal .ptile { animation: none; } }
.wface { display: grid; place-items: center; width: 34px; height: 34px; font-size: 18px; color: var(--bg); background: var(--cyan); border: calc(2px * var(--border-scale)) solid var(--ink); border-radius: var(--radius); }
.wname { font-family: var(--font-content); font-weight: 700; font-size: 12px; color: var(--ink); text-transform: none; overflow-wrap: anywhere; }
.wrole, .wmeta { font-size: 12px; color: var(--dim); overflow-wrap: anywhere; }
.why { font-size: 12px; color: var(--ink); overflow-wrap: anywhere; }
.why-model { display: block; font-size: 12px; color: var(--cyan); overflow-wrap: anywhere; }
.prop-persona { width: 100%; font-size: 12px; }
.prop-persona summary { cursor: pointer; }
.prop-persona .code-box { white-space: pre-wrap; overflow-wrap: anywhere; }
.pextra { margin: 8px 0; font-size: 12px; }
.pextra h4 { margin: 6px 0 4px; font-size: 12px; color: var(--gold); }
.pextra ul { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; }
.code-box { margin: 4px 0 8px; padding: 8px; background: var(--bg2); color: var(--ink); border: calc(1px * var(--border-scale)) solid var(--dim); border-radius: var(--radius); font: 11.5px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-x: auto; max-height: 220px; }
.guard-policies, .wf-inspect, .wf-patterns, .wf-steps { margin-top: 10px; font-size: 13px; }
.guard-policies summary { cursor: pointer; color: var(--link); font-weight: 600; }
.wf-inspect, .wf-patterns, .wf-steps { background: var(--tile2); border: 1px solid var(--border-subtle); border-radius: var(--radius); overflow: hidden; }
.wf-inspect summary, .wf-patterns summary, .wf-steps summary { display: flex; align-items: center; gap: 8px; padding: 10px 14px; cursor: pointer; list-style: none; color: var(--link); font-weight: 600; font-size: 13px; transition: background 0.12s, color 0.12s; }
.wf-inspect summary:hover, .wf-patterns summary:hover, .wf-steps summary:hover { background: color-mix(in srgb, var(--ink) 5%, var(--tile2)); color: var(--ink); }
.wf-inspect summary::-webkit-details-marker, .wf-patterns summary::-webkit-details-marker, .wf-steps summary::-webkit-details-marker { display: none; }
.wf-inspect summary::marker, .wf-patterns summary::marker, .wf-steps summary::marker { content: ""; }
.wf-inspect summary::before, .wf-patterns summary::before, .wf-steps summary::before { content: ""; flex: none; width: 6px; height: 6px; border-right: 1.8px solid currentColor; border-bottom: 1.8px solid currentColor; transform: rotate(-45deg); transition: transform 0.15s ease; opacity: 0.78; margin-right: 2px; }
.wf-inspect[open] > summary::before, .wf-patterns[open] > summary::before, .wf-steps[open] > summary::before { transform: rotate(45deg); }
.wf-inspect[open] > summary, .wf-patterns[open] > summary, .wf-steps[open] > summary { border-bottom: 1px solid var(--border-subtle); color: var(--ink); }
.wf-inspect > :not(summary), .wf-patterns > :not(summary), .wf-steps > :not(summary) { margin-left: 14px; margin-right: 14px; }
.wf-inspect > :last-child, .wf-patterns > :last-child, .wf-steps > :last-child { margin-bottom: 12px; }
.wf-inspect > .row:first-of-type { margin-top: 10px; }
.wf-steps > table.hs { width: calc(100% - 28px); margin-top: 8px; }
.wf-sum-badge { margin-left: auto; padding: 2px 8px; font-size: 12px; font-weight: 600; color: var(--dim); background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: min(999px, calc(var(--radius) * 100)); white-space: nowrap; }
.policy-item { margin-top: 8px; }
.policy-path { margin: 2px 0 4px; font-size: 12px; overflow-wrap: anywhere; }
.guard-allow { margin-top: 4px; align-self: flex-start; }
.guard-result { margin: 4px 0 8px; }
.guard-presets { margin: 10px 0; padding: calc(10px * var(--density-scale)); background: var(--tile2); border: calc(1px * var(--border-scale)) solid var(--dim); border-radius: var(--radius); display: flex; flex-direction: column; gap: 8px; }
.guard-presets-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--ink); }
.guard-preset-checks { display: flex; flex-wrap: wrap; gap: 10px; }
.guard-preset-item { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--ink); cursor: pointer; }
.guard-preset-item input:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
#drawer .btn.sm { padding: 4px 10px; font-size: 12px; min-height: 28px; }
.chip.err { color: var(--red); border-color: var(--red); }
.wf-pat { display: flex; justify-content: space-between; gap: 10px; align-items: center; padding: 6px 8px; margin-top: 6px; background: var(--tile2); border-radius: var(--radius); }
.wf-pat-main p { margin: 2px 0 0; }
.wf-gates { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; }
.wf-gate-card { padding: 14px 16px; background: color-mix(in srgb, var(--metric-warn) 6%, var(--tile2)); border: 1px solid color-mix(in srgb, var(--metric-warn) 32%, var(--border-subtle)); border-left: 4px solid var(--metric-warn); border-radius: var(--radius); display: flex; flex-direction: column; gap: 8px; }
.wf-gate-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.wf-gate-lock { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: var(--radius); color: var(--metric-warn); background: color-mix(in srgb, var(--metric-warn) 16%, transparent); flex: none; }
.wf-gate-lock svg { width: 13px; height: 13px; }
.wf-gate-pill { color: var(--metric-warn) !important; background: color-mix(in srgb, var(--metric-warn) 14%, var(--bg2)) !important; border: 1px solid color-mix(in srgb, var(--metric-warn) 40%, transparent) !important; font-weight: 700 !important; }
.wf-gate-prompt { margin: 0; font-size: 14px; color: var(--ink); line-height: 1.45; }
.wf-gate-deps { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; }
.wf-gate-deps .chip { font-weight: 600; }
.wf-gate-deps .wf-dep-done { color: var(--metric-good); background: color-mix(in srgb, var(--metric-good) 12%, var(--bg2)); border: 1px solid color-mix(in srgb, var(--metric-good) 35%, transparent); }
.wf-gate-deps .wf-dep-run { color: var(--viz-s1, var(--cyan)); background: color-mix(in srgb, var(--viz-s1, var(--cyan)) 12%, var(--bg2)); border: 1px solid color-mix(in srgb, var(--viz-s1, var(--cyan)) 35%, transparent); }
.wf-gate-deps .wf-dep-bad { color: var(--metric-bad); background: color-mix(in srgb, var(--metric-bad) 12%, var(--bg2)); border: 1px solid color-mix(in srgb, var(--metric-bad) 35%, transparent); }
.wf-gate-deps .wf-dep-todo { color: var(--dim); background: var(--bg2); border: 1px solid var(--border-subtle); }
.wf-gate-actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 2px; }
.wf-gate-hint { font-size: 13px; color: var(--dim); }
.wf-gate-card .btn:disabled, html.soft .wf-gate-card .btn:disabled { background: var(--tile); color: var(--dim); border: 1px solid var(--border-strong); opacity: 1; box-shadow: none; cursor: not-allowed; }
.roi-strip .roi-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; align-items: stretch; }
.roi-strip .roi-item { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; min-width: 0; padding: 14px 16px; background: var(--tile2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.875); }
.roi-strip .roi-top { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.roi-strip .roi-val { font-size: 24px; font-weight: 800; line-height: 1.1; color: var(--metric-neutral); font-variant-numeric: tabular-nums; }
.roi-strip .roi-val.roi-good { color: var(--metric-good); }
.roi-strip .roi-val.roi-warn { color: var(--metric-warn); }
.roi-strip .roi-val.roi-bad { color: var(--metric-bad); }
.roi-strip .roi-val.roi-neutral { color: var(--metric-neutral); }
.roi-strip .roi-badge { display: inline-flex; align-items: center; padding: 2px 8px; font-size: 12px; font-weight: 700; border-radius: min(999px, calc(var(--radius) * 100)); line-height: 1.3; }
.roi-strip .roi-badge.good { color: var(--metric-good); background: color-mix(in srgb, var(--metric-good) 14%, var(--bg2)); border: 1px solid color-mix(in srgb, var(--metric-good) 35%, transparent); }
.roi-strip .roi-badge.neutral { color: var(--dim); background: var(--bg2); border: 1px solid var(--border-subtle); }
.roi-strip .roi-item .dim { font-size: 12.5px; line-height: 1.4; }
.chip { display: inline-block; max-width: 100%; padding: 1px 6px; font-size: 12px; color: var(--ink); background: var(--bg2); border: calc(1px * var(--border-scale)) solid var(--dim); border-radius: var(--radius); overflow-wrap: anywhere; text-transform: none; letter-spacing: 0; font-weight: 400; }
.chip.lo { color: var(--lime); border-color: var(--lime); }
button.chip-btn { font-family: inherit; cursor: pointer; }
.srows { list-style: none; margin: 8px 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.srow { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) auto; gap: 8px; align-items: baseline; padding: 4px 6px; background: var(--tile2); border-radius: var(--radius); font-size: 12px; }
.srow .sname { overflow-wrap: anywhere; color: var(--ink); }
.srow .show { overflow-wrap: anywhere; color: var(--dim); }
.sstate { font-size: 12px; white-space: nowrap; }
.sstate.ok { color: var(--lime); } .sstate.ko { color: var(--red); } .sstate.warn { color: var(--orange); } .sstate.dim { color: var(--dim); }
.risk { border: calc(2px * var(--border-scale)) solid var(--orange); border-radius: var(--radius); padding: 8px; margin: 8px 0; font-size: 12px; }
.risk ul { margin: 6px 0; padding-left: 18px; overflow-wrap: anywhere; }
.risk label.chk { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.err { color: var(--red); font-size: 13px; overflow-wrap: anywhere; }
.pfind { list-style: none; margin: 12px 0; padding: 0; display: flex; flex-direction: column; gap: 8px; font-size: 13px; overflow-wrap: anywhere; }
.prop-issue { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px 12px; padding: 10px 12px; background: var(--tile2); border: 1px solid var(--border-subtle); border-left: 3px solid var(--dim); border-radius: calc(var(--radius) * 0.75); line-height: 1.45; color: var(--ink); }
.prop-issue.is-err { border-left-color: var(--red); background: color-mix(in srgb, var(--red) 7%, var(--tile2)); }
.prop-issue.is-warn { border-left-color: var(--orange); background: color-mix(in srgb, var(--orange) 7%, var(--tile2)); }
.prop-issue-main { flex: 1 1 260px; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.prop-issue-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 8px; }
.prop-issue-more { font-size: 12px; color: var(--dim); }
.prop-issue-more ul { margin: 6px 0 0; padding-left: 18px; display: flex; flex-direction: column; gap: 3px; }
.prop-issue code { font-family: var(--font-mono); font-size: 12px; padding: 1px 6px; border-radius: calc(var(--radius) * 0.5); background: var(--bg2); border: 1px solid var(--border-subtle); color: var(--ink); }
.pfind li.ko { color: var(--red); } .pfind li.warn { color: var(--orange); }
.wfproposals .wfpending > div { display: flex; align-items: center !important; gap: 8px 12px; flex-wrap: wrap; }
.wfproposals .wfpending > div > span:last-child { margin-left: auto; align-items: center; }
#proposal-chip { margin-left: auto; font-family: var(--font-content); font-weight: 700; font-size: 12px; text-transform: none; color: var(--bg); background: var(--orange); border: calc(2px * var(--border-scale)) solid var(--ink); border-radius: var(--radius); padding: 2px 10px; cursor: pointer; }
#proposal-chip[hidden] { display: none; }
.welcome .row, .start .row, .start-cta .row, .prop .row, #drawer .loadout .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 6px 0; }
.w-choice button:focus-visible, .start button:focus-visible, .start-cta button:focus-visible, .prop button:focus-visible, #proposal-chip:focus-visible, #drawer .loadout button:focus-visible, #drawer .grid.arche-grid button.tile:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
.w-fields input:focus-visible, .w-fields select:focus-visible, .start input:focus-visible, #drawer .loadout .tok-in:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
#drawer .grid.arche-grid button.tile[aria-pressed="true"] { border-color: var(--gold); }
#drawer .loadout .lo-title { margin: 6px 0 2px; font-family: var(--font-content); font-weight: 700; font-size: 12px; color: var(--cyan); text-transform: none; }
#drawer .loadout .suggest, #drawer .loadout .tokg-t { display: flex; flex-wrap: wrap; gap: 6px; }
#drawer .loadout .toks { display: flex; flex-direction: column; gap: 8px; }
#drawer .loadout .tokg { display: grid; grid-template-columns: 84px minmax(0, 1fr); gap: 8px; align-items: start; }
#drawer .loadout .tokg > .tokg-t:only-child { grid-column: 1 / -1; }
#drawer .loadout .tokg-n { padding-top: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 700; color: var(--dim); }
#drawer .loadout .tok { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; padding: 1px 2px 1px 8px; font-size: 12px; background: var(--bg2); border: calc(1px * var(--border-scale)) solid var(--ink); border-radius: var(--radius); }
#drawer .loadout .tok-n { overflow-wrap: anywhere; }
#drawer .loadout .tok-x { cursor: pointer; background: none; border: 0; color: var(--ink); font: inherit; font-size: 12px; padding: 2px 6px; }
#drawer .loadout .tok-in { width: 100%; min-width: 0; }
.node .badge.lo, text.badge.lo { fill: var(--lime); }
.dash-designer { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; padding: calc(12px * var(--density-scale)); background: var(--tile2); border: calc(2px * var(--border-scale)) solid var(--ink); border-radius: var(--radius); }
.dash-designer-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.dash-designer-label { font-family: var(--font-content); font-weight: 700; font-size: 13px; color: var(--ink); text-transform: none; }
.dash-designer-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.dash-designer-input { flex: 1 1 240px; min-width: 0; font: inherit; font-size: 13px; color: var(--ink); background: var(--bg2); border: calc(2px * var(--border-scale)) solid var(--ink); border-radius: var(--radius); padding: calc(7px * var(--density-scale)) calc(10px * var(--density-scale)); }
.dash-designer-input::placeholder { color: var(--dim); }
.dash-designer-input:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
.dash-designer-status { margin: 0; font-size: 12px; color: var(--dim); overflow-wrap: anywhere; }
.dash-designer-status.ok { color: var(--lime); }
.dash-designer-status.err { color: var(--red); }
/* Workflow phase editor, restyle template, and team art-style avatar studio */
.wf-review-meta { display: flex; flex-direction: column; gap: 6px; margin: 0 0 12px; padding: 10px 12px; background: color-mix(in srgb, var(--tile2) 70%, var(--bg2)); border: 1px solid var(--border-subtle, var(--dim)); border-radius: calc(var(--radius) * 0.75); font-weight: 400; line-height: 1.5; overflow-wrap: anywhere; }
.wf-review-meta p { margin: 0; font-size: 13px; }
.wf-review-goal { color: var(--ink-body, var(--ink)); }
.wf-review-project { color: var(--dim); font-size: 12px; }
.wf-stepper { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 4px 0 12px; padding: 8px; background: var(--bg2); border: 1px solid var(--border-subtle, var(--dim)); border-radius: var(--radius); }
.wf-phase-pill { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; font: inherit; font-size: 12px; font-weight: 600; color: var(--dim); background: var(--tile2); border: 1px solid transparent; border-radius: calc(var(--radius) * 0.75); cursor: pointer; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wf-phase-pill:hover { color: var(--ink); border-color: var(--border-strong, var(--dim)); }
.wf-phase-pill.on { color: var(--ink); border-color: color-mix(in srgb, var(--gold) 65%, var(--border-strong, var(--dim))); background: color-mix(in srgb, var(--gold) 12%, var(--tile2)); }
.wf-stepper-meta { margin-left: auto; display: flex; gap: 6px; align-items: center; }
.wf-phase-card { padding: 12px 14px; margin-top: 8px; background: var(--bg2); border: 1px solid var(--border-subtle, var(--dim)); border-radius: var(--radius); display: flex; flex-direction: column; gap: 10px; }
.wf-phase-fields { display: flex; flex-direction: column; gap: 10px; }
.wf-phase-fields[hidden] { display: none; }
.wf-folder-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
.wf-folder-line { margin: 2px 0 0; font-size: 12px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.wf-phase-card.wf-step-focus { border-color: var(--border-strong, var(--dim)); background: color-mix(in srgb, var(--tile2) 78%, var(--bg2)); border-left: 3px solid color-mix(in srgb, var(--gold) 55%, var(--border-strong, var(--dim))); }
.wf-phase-card textarea { min-height: 68px; line-height: 1.5; }
.wf-phase-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.wf-phase-title-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.wf-phase-summary { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; text-align: left; padding: 10px 12px; margin-top: 6px; font: inherit; font-size: 13px; color: var(--ink); background: var(--bg2); border: 1px solid var(--border-subtle, var(--dim)); border-radius: var(--radius); cursor: pointer; }
.wf-phase-summary:hover { border-color: var(--border-strong, var(--dim)); }
.wf-phase-summary-main { display: flex; flex-direction: column; gap: 6px; min-width: 0; flex: 1 1 auto; }
.wf-phase-summary-copy { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; min-width: 0; line-height: 1.4; }
.wf-phase-summary-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; font-size: 12px; }
.wf-phase-edit { flex: none; padding: 3px 10px; font-size: 12px; font-weight: 600; color: var(--dim); background: var(--tile2); border: 1px solid var(--border-subtle, var(--dim)); border-radius: calc(var(--radius) * 0.75); }
.wf-phase-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
@media (max-width: 560px) { .wf-phase-grid { grid-template-columns: 1fr; } }
.wf-step-adv { margin: 2px 0 0; padding-top: 8px; border-top: 1px solid var(--border-subtle, var(--dim)); }
.wf-step-adv summary { cursor: pointer; font-size: 12px; font-weight: 600; color: var(--dim); }
.wf-step-adv-body { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.wf-step-io { display: grid; gap: 8px; margin: 4px 0 0; padding: 10px 12px; background: color-mix(in srgb, var(--tile2) 60%, var(--bg2)); border: 1px solid var(--border-subtle, var(--dim)); border-radius: calc(var(--radius) * 0.75); }
.wf-step-io > div { display: grid; grid-template-columns: 68px minmax(0, 1fr); gap: 8px 10px; align-items: baseline; }
.wf-step-io dt { margin: 0; color: var(--dim); font-size: 12px; font-weight: 700; }
.wf-step-io dd { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; min-width: 0; margin: 0; font-size: 12px; font-weight: 400; color: var(--ink-body, var(--ink)); line-height: 1.45; }
.wf-step-io .cfile, #view-workflows .cfile, .wf-folder-bar .cfile, .wf-folder-line .cfile { display: inline-block; margin: 0; padding: 2px 7px; border-radius: calc(var(--radius) * 0.5); background: color-mix(in srgb, var(--ink) 8%, transparent); border: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); color: var(--ink); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; font-weight: 500; word-break: break-all; }
.wf-step-io-text { display: block; color: var(--ink-body, var(--ink)); overflow-wrap: anywhere; }
.wf-needs-pills { display: flex; flex-wrap: wrap; gap: 6px; }
.wf-refine-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 10px; background: var(--tile2); border: 1px solid var(--border-subtle, var(--dim)); border-radius: calc(var(--radius) * 0.75); }
.wf-refine-bar--whole { margin-top: 12px; }
.wf-refine-bar input { flex: 1 1 200px; min-width: 0; }
.wf-drawer-actions { position: sticky; bottom: -16px; margin: 14px -16px -16px; padding: 12px 16px; background: var(--tile); border-top: 1px solid var(--border-subtle, var(--dim)); display: flex; flex-wrap: wrap; align-items: center; gap: 8px; z-index: 2; }
.studio-card { margin: 10px 0; padding: 12px; background: var(--bg2); border: 1px solid var(--border-subtle, var(--dim)); border-radius: var(--radius); display: flex; flex-direction: column; gap: 8px; }
.studio-card h4 { margin: 0; font-size: 13px; font-weight: 700; color: var(--ink); text-transform: none; }
.style-pills { display: flex; flex-wrap: wrap; gap: 6px; }
.style-pill { padding: 4px 10px; font: inherit; font-size: 12px; font-weight: 600; color: var(--dim); background: var(--tile2); border: 1px solid var(--border-subtle, var(--dim)); border-radius: min(999px, calc(var(--radius) * 100)); cursor: pointer; }
.style-pill:hover { color: var(--ink); border-color: var(--border-strong, var(--dim)); }
.style-pill.on { color: var(--ink); border-color: var(--gold); background: color-mix(in srgb, var(--gold) 14%, var(--tile2)); }
.studio-preview { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.studio-brief { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.studio-member { display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px; background: var(--tile2); border-radius: var(--radius); font-size: 12px; }
.studio-member .face.avatar.sm { width: 24px; height: 24px; }
@media (max-width: 860px) { .srow { grid-template-columns: minmax(0, 1fr) auto; } .srow .show { grid-column: 1 / -1; order: 3; } }
`;
