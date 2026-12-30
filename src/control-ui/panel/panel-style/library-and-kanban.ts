export const STYLE_LIBRARY_AND_KANBAN = `/* LIBRARY view — a deep-space map of the squad's memory over a glass toolbar, a grouped list and a reader. */
#view-library .lib-strip { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 12px; padding: 8px; background: color-mix(in srgb, var(--tile) 88%, transparent); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) + 6px); box-shadow: var(--shadow-soft); }
#view-library .lib-strip > .dim, #view-library .lib-strip > .warn { font-size: 12px; padding: 0 4px; }
#view-library .lib-strip input[data-lib-search] {
  flex: 1 1 240px; min-width: 200px; font: inherit; font-weight: 500; text-transform: none; letter-spacing: normal; color: var(--ink); font-size: 13px;
  padding: 9px 12px 9px 34px; background: var(--bg2) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%238b93a7' stroke-width='1.6' stroke-linecap='round'%3E%3Ccircle cx='7' cy='7' r='4.5'/%3E%3Cpath d='M10.5 10.5 14 14'/%3E%3C/svg%3E") no-repeat 11px 50% / 15px 15px;
  border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) + 2px); transition: border-color 0.15s, box-shadow 0.15s;
}
#view-library .lib-strip input[data-lib-search]::placeholder { color: var(--dim); }
#view-library .lib-strip input[data-lib-search]:focus { outline: none; border-color: var(--cyan); box-shadow: 0 0 0 3px color-mix(in srgb, var(--cyan) 24%, transparent); }
#view-library .lib-filters, #view-library .lib-views { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 2px; padding: 3px; background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: min(999px, calc(var(--radius) * 100)); }
#view-library .lib-views { margin-left: auto; }
#view-library .lib-views::before { content: "View"; padding: 0 6px 0 8px; font-size: 12px; font-weight: 700; letter-spacing: 0.08em; color: var(--dim); }
#view-library .lib-chip { font: inherit; font-size: 12px; font-weight: 600; padding: 6px 12px; color: var(--dim); background: transparent; border: 0; border-radius: min(999px, calc(var(--radius) * 100)); cursor: pointer; transition: color 0.15s, background 0.15s, box-shadow 0.15s; }
#view-library .lib-chip:hover { color: var(--ink); background: color-mix(in srgb, var(--ink) 6%, transparent); }
#view-library .lib-chip b { display: inline-block; margin-left: 6px; padding: 0 6px; font-size: 12px; line-height: 17px; color: var(--ink); background: color-mix(in srgb, var(--ink) 10%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); }
#view-library .lib-chip.on { color: var(--ink); background: linear-gradient(180deg, color-mix(in srgb, var(--cyan) 26%, var(--tile2)), color-mix(in srgb, var(--cyan) 12%, var(--tile2))); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--cyan) 50%, transparent), 0 6px 14px -8px color-mix(in srgb, var(--cyan) 70%, transparent); }
#view-library .lib-chip.on b { color: var(--bg); background: var(--cyan); }
#view-library .lib-chip.lib-view.on { background: linear-gradient(180deg, color-mix(in srgb, var(--gold) 30%, var(--tile2)), color-mix(in srgb, var(--gold) 12%, var(--tile2))); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--gold) 55%, transparent), 0 6px 14px -8px color-mix(in srgb, var(--gold) 70%, transparent); }
#view-library .lib-chip.lib-view[data-lib-matrix].on { color: #00ff41; background: linear-gradient(180deg, #032a0c, #011305); box-shadow: inset 0 0 0 1px rgba(0, 255, 65, 0.5), 0 6px 14px -8px rgba(0, 255, 65, 0.7); }
#view-library .lib-chip:focus-visible, #view-library .lib-row:focus-visible, #view-library .lib-link:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
#view-library .lib-grid { display: grid; grid-template-columns: minmax(300px, 420px) minmax(0, 1fr); gap: 16px; align-items: start; }
@media (max-width: 860px) {
  #view-library .lib-grid { grid-template-columns: 1fr; }
}
#view-library .lib-list { max-height: 72vh; overflow: auto; padding: 4px 10px 10px; background: color-mix(in srgb, var(--tile) 88%, transparent); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) + 6px); scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--ink) 20%, transparent) transparent; }
#view-library .lib-group { margin-bottom: 6px; }
#view-library .lib-owner { position: sticky; top: -4px; z-index: 1; display: flex; align-items: center; gap: 8px; margin: 0 -10px 4px; padding: 10px 12px 6px; font-size: 12px; font-weight: 700; letter-spacing: 0.02em; color: var(--ink); text-transform: none; background: color-mix(in srgb, var(--tile) 96%, transparent); backdrop-filter: blur(6px); }
#view-library .lib-owner::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: radial-gradient(circle at 35% 35%, #fff 0, var(--gold) 45%, var(--orange) 100%); box-shadow: 0 0 8px color-mix(in srgb, var(--gold) 60%, transparent); }
#view-library .lib-owner .dim { margin-left: auto; padding: 0 7px; font-size: 12px; font-weight: 700; line-height: 18px; background: color-mix(in srgb, var(--ink) 8%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); }
#view-library .lib-row { --k: var(--gold); position: relative; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 10px; align-items: center; width: 100%; text-align: left; font: inherit; font-size: 13px; color: var(--ink); background: transparent; border: 1px solid transparent; border-radius: calc(var(--radius) * 0.75 + 2px); padding: 8px 10px; margin-bottom: 2px; cursor: pointer; transition: background 0.15s, border-color 0.15s; }
#view-library .lib-row[data-kind="fact"] { --k: var(--lime); }
#view-library .lib-row[data-kind="file"], #view-library .lib-row[data-kind="clip"] { --k: var(--cyan); }
#view-library .lib-row:hover { background: color-mix(in srgb, var(--ink) 5%, transparent); border-color: var(--border-subtle); }
#view-library .lib-row.sel { background: linear-gradient(90deg, color-mix(in srgb, var(--k) 18%, transparent), color-mix(in srgb, var(--k) 3%, transparent)); border-color: color-mix(in srgb, var(--k) 45%, transparent); box-shadow: inset 3px 0 0 var(--k); }
#view-library .lib-kind { padding: 2px 8px; font-size: 12px; font-weight: 700; letter-spacing: 0.01em; line-height: 16px; white-space: nowrap; color: var(--k); background: color-mix(in srgb, var(--k) 13%, transparent); border: 1px solid color-mix(in srgb, var(--k) 32%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); }
#view-library .lib-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; white-space: normal; font-weight: 600; line-height: 1.35; overflow-wrap: anywhere; }
#view-library .lib-age { font-size: 12px; white-space: nowrap; }
#view-library .lib-empty { padding: 28px 8px; text-align: center; }
#view-library .lib-reader { max-height: 72vh; overflow: auto; padding: 20px 24px; text-transform: none; border-radius: calc(var(--radius) + 6px); scrollbar-width: thin; }
#view-library .lib-reader-head { border-bottom: 1px solid var(--border-subtle); padding-bottom: 12px; margin-bottom: 16px; }
#view-library .lib-reader-head h3 { margin: 2px 0 6px; font-size: 20px; font-weight: 800; letter-spacing: -0.01em; line-height: 1.25; }
#view-library .lib-reader-head > .dim { font-size: 12px; }
#view-library .lib-doc { max-width: 74ch; font-size: 14px; line-height: 1.7; }
#view-library .lib-doc p { margin: 0 0 12px; }
#view-library .lib-doc h3, #view-library .lib-doc h4, #view-library .lib-doc h5, #view-library .lib-doc h6 { margin: 22px 0 8px; color: var(--gold); letter-spacing: -0.005em; }
#view-library .lib-doc code { font-size: 0.9em; background: var(--tile2); padding: 1px 6px; border-radius: calc(var(--radius) * 0.5); }
#view-library .lib-doc blockquote { margin: 0 0 12px; padding: 4px 14px; background: color-mix(in srgb, var(--cyan) 6%, transparent); border-left: 3px solid var(--cyan); border-radius: 0 calc(var(--radius) * 0.5) calc(var(--radius) * 0.5) 0; }
#view-library .lib-doc blockquote p { margin: 4px 0; }
#view-library .lib-code { white-space: pre-wrap; font-size: 12px; line-height: 1.55; background: var(--bg2); border: 1px solid var(--border-subtle); padding: 12px 14px; border-radius: calc(var(--radius) * 0.75); overflow: auto; text-transform: none; }
#view-library .lib-link { font: inherit; color: var(--cyan); background: none; border: 0; padding: 0; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
#view-library .lib-space-wrap { position: relative; width: 100%; height: clamp(460px, 66vh, 760px); margin: 0 0 16px; overflow: hidden; isolation: isolate; background: radial-gradient(ellipse at 50% 45%, #111a3a 0%, #080d22 55%, #03050e 100%); border: 1px solid rgba(143, 180, 255, 0.18); border-radius: calc(var(--radius) + 10px); box-shadow: 0 30px 80px -30px rgba(0, 0, 0, 0.75), inset 0 1px 0 rgba(255, 255, 255, 0.06); }
#view-library #lib-space, #view-library #lib-rain { position: absolute; left: 0; top: 0; width: 100%; height: 100%; display: block; }
#view-library #lib-space { z-index: 1; cursor: grab; touch-action: none; }
#view-library #lib-space:active { cursor: grabbing; }
#view-library #lib-space:focus-visible { outline: 2px solid var(--gold); outline-offset: -4px; }
#view-library .lib-hud { position: absolute; z-index: 2; display: flex; gap: 8px; pointer-events: none; color: #e8edff; font-size: 12px; }
#view-library .lib-hud-card, #view-library .lib-hud-cam, #view-library .lib-hud-legend, #view-library .lib-hud-hint { background: rgba(8, 12, 28, 0.62); backdrop-filter: blur(12px) saturate(140%); -webkit-backdrop-filter: blur(12px) saturate(140%); border: 1px solid rgba(160, 190, 255, 0.16); border-radius: calc(var(--radius) + 4px); box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.05); }
#view-library .lib-hud-top { left: 14px; top: 14px; align-items: stretch; flex-wrap: wrap; max-width: calc(100% - 160px); }
#view-library .lib-hud-title { display: flex; flex-direction: column; justify-content: center; gap: 1px; padding: 8px 14px; }
#view-library .lib-hud-eyebrow { font-size: 12px; font-weight: 700; letter-spacing: 0.04em; color: #8fa3d9; }
#view-library .lib-hud-name { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 15px; font-weight: 800; letter-spacing: -0.01em; color: #fff; }
#view-library .lib-hud-stats { display: flex; align-items: center; gap: 14px; padding: 8px 14px; color: #9fb0dd; }
#view-library .lib-hud-stats b { margin-right: 2px; font-size: 14px; font-weight: 800; color: #fff; font-variant-numeric: tabular-nums; }
#view-library .lib-hud-cam { right: 14px; top: 14px; gap: 2px; padding: 3px; }
#view-library .lib-hud-btn { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; color: #dfe7ff; background: transparent; border: 0; border-radius: calc(var(--radius) + 1px); cursor: pointer; pointer-events: auto; transition: background 0.15s, color 0.15s; }
#view-library .lib-hud-btn:hover { color: #fff; background: rgba(255, 255, 255, 0.1); }
#view-library .lib-hud-btn:focus-visible { outline: 2px solid var(--gold); outline-offset: 1px; }
#view-library .lib-hud-btn svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; }
#view-library .lib-hud-legend { left: 14px; bottom: 14px; align-items: center; gap: 14px; padding: 8px 14px; color: #c7d2f2; }
#view-library .lib-hud-legend span { display: inline-flex; align-items: center; gap: 7px; }
#view-library .lk { display: inline-block; width: 9px; height: 9px; }
#view-library .lk-page { border-radius: 50%; background: var(--gold); box-shadow: 0 0 8px var(--gold); }
#view-library .lk-fact { transform: rotate(45deg) scale(0.85); background: var(--lime); box-shadow: 0 0 8px var(--lime); }
#view-library .lk-file { border-radius: calc(var(--radius) * 0.25); background: var(--cyan); box-shadow: 0 0 8px var(--cyan); }
#view-library .lib-hud-hint { right: 14px; bottom: 14px; align-items: center; gap: 6px; padding: 7px 12px; color: #9fb0dd; }
#view-library .lib-hud-hint kbd { padding: 1px 6px; font: 600 12px/16px "SF Mono", Menlo, Consolas, monospace; color: #e8edff; background: rgba(255, 255, 255, 0.07); border: 1px solid rgba(255, 255, 255, 0.16); border-bottom-width: 2px; border-radius: calc(var(--radius) * 0.6); }
#view-library .lib-hud-hint kbd:not(:first-child) { margin-left: 6px; }
@media (max-width: 720px) {
  #view-library .lib-hud-stats, #view-library .lib-hud-hint { display: none; }
}
#view-library .lib-sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0; list-style: none; }
#view-library .lib-sr img { width: 1px; height: 1px; }
#view-library .lib-rawline { display: flex; flex-wrap: wrap; gap: 10px; align-items: baseline; margin: -4px 0 12px; padding: 0 4px; font-size: 12px; }
#view-library .lib-textbtn { font: inherit; font-size: 12px; font-weight: 600; color: var(--cyan); background: none; border: 0; padding: 0; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
#view-library .lib-textbtn:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
#view-library .lib-row.raw { opacity: 0.66; }
#view-library .lib-group.raw .lib-owner { color: var(--dim); }
#view-library .lib-group.raw .lib-owner::before { background: var(--dim); box-shadow: none; }

#view-library .libsetup .row, #view-library .libsetup .chk { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; margin: 10px 0; }
#view-library .libq { border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) + 2px); margin: 12px 0; padding: 8px 14px; }
#view-library .libq legend { color: var(--gold); font-size: 13px; padding: 0 6px; }
#view-library .plan { margin: 6px 0 12px; padding-left: 20px; }
#view-library .libdetails { background: color-mix(in srgb, var(--tile) 88%, transparent); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) + 6px); padding: 0 16px; margin: 0 0 12px; }
#view-library .libdetails > summary { cursor: pointer; min-height: 44px; display: flex; align-items: center; gap: 10px; list-style: none; color: var(--ink); font-size: 14px; font-weight: 700; }
#view-library .libdetails > summary::-webkit-details-marker { display: none; }
#view-library .libdetails > summary::before { content: ""; width: 7px; height: 7px; border-right: 2px solid var(--dim); border-bottom: 2px solid var(--dim); transform: rotate(-45deg); transition: transform 0.15s; }
#view-library .libdetails[open] > summary::before { transform: rotate(45deg) translate(-2px, -2px); }
#view-library .libdetails[open] { padding-bottom: 14px; }
#view-library .lib-meta-bar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 0 0 12px; }
#view-library .lib-source-url { min-width: 0; overflow-wrap: anywhere; }
#view-library .libclip-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-top: 4px; }
@media (max-width: 860px) { #view-library .libclip-grid { grid-template-columns: minmax(0, 1fr); } }
#view-library .libclip h4 { margin: 0 0 6px; font-size: 14px; color: var(--gold); }
#view-library .libclip-kv { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 6px 8px; align-items: center; font-size: 12px; margin-top: 8px; }
#view-library .libclip-kv code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: var(--tile2); padding: 2px 6px; border-radius: calc(var(--radius) * 0.5); font-size: 12px; }
#view-library .libclip-form { display: flex; flex-direction: column; gap: 8px; }
#view-library .libclip-form label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--dim); }
#view-library .libclip-form label.chk { flex-direction: row; align-items: center; gap: 8px; color: var(--ink); }
#view-library .libclip-form input:not([type="checkbox"]), #view-library .libclip-form textarea { width: 100%; font: inherit; font-size: 13px; padding: 8px 10px; background: var(--bg2); color: var(--ink); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.75); }
#view-library .libclip-form input:not([type="checkbox"]):focus, #view-library .libclip-form textarea:focus { outline: none; border-color: var(--cyan); box-shadow: 0 0 0 3px color-mix(in srgb, var(--cyan) 22%, transparent); }
#view-library .libclip-form .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
#view-library .libclip-result { margin-top: 6px; padding: 10px 12px; background: color-mix(in srgb, var(--lime) 6%, var(--tile2)); border: 1px solid color-mix(in srgb, var(--lime) 35%, transparent); border-radius: calc(var(--radius) * 0.75); font-size: 12px; display: flex; flex-direction: column; gap: 4px; }
#view-library .libclip-msg { margin: 4px 0 0; font-size: 12px; }
#view-library .lib-status-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; padding: 10px 14px; margin-bottom: 10px; background: linear-gradient(90deg, color-mix(in srgb, var(--cyan) 7%, var(--tile)), var(--tile)); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) + 6px); font-size: 12px; }
#view-library .lib-status-bar > .dim { font-variant-numeric: tabular-nums; }
#view-library .lib-conn-pill { display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px; border-radius: min(999px, calc(var(--radius) * 100)); font-size: 12px; font-weight: 700; border: 1px solid var(--border-subtle); background: var(--bg2); color: var(--dim); white-space: nowrap; }
#view-library .lib-conn-pill.ok, #view-library .lib-conn-pill.connected { color: var(--lime); border-color: color-mix(in srgb, var(--lime) 40%, transparent); background: color-mix(in srgb, var(--lime) 10%, var(--bg2)); }
#view-library .lib-conn-pill.off { color: var(--orange); border-color: color-mix(in srgb, var(--orange) 38%, transparent); background: color-mix(in srgb, var(--orange) 10%, var(--bg2)); }
#view-library .lib-conn-pill.err, #view-library .lib-conn-pill.error { color: var(--red); border-color: color-mix(in srgb, var(--red) 42%, transparent); background: color-mix(in srgb, var(--red) 10%, var(--bg2)); }
#view-library .lib-conn-pill.checking { color: var(--dim); }
#view-library .lib-conn-toggle { white-space: nowrap; }
#view-library .lib-bar-acts { margin-left: auto; display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
#view-library .lib-connections { margin: 0 0 12px; padding: 14px 16px; background: color-mix(in srgb, var(--tile) 94%, transparent); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) + 6px); display: grid; gap: 14px; }
#view-library .lib-conn-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; color: var(--ink); }
#view-library .lib-conn-section { display: grid; gap: 8px; }
#view-library .lib-conn-section + .lib-conn-section { padding-top: 12px; border-top: 1px solid var(--border-subtle); }
#view-library .lib-conn-section-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px 12px; font-size: 13px; color: var(--ink); }
#view-library .lib-conn-section-sub { margin: 2px 0 0; font-size: 12px; color: var(--dim); line-height: 1.45; }
#view-library .lib-scope-badge { display: inline-flex; align-items: center; padding: 1px 8px; border-radius: min(999px, calc(var(--radius) * 100)); font-size: 11px; font-weight: 700; white-space: nowrap; }
#view-library .lib-scope-badge.host { color: var(--orange); border: 1px solid color-mix(in srgb, var(--orange) 42%, transparent); background: color-mix(in srgb, var(--orange) 12%, transparent); }
#view-library .lib-host-advanced { margin-top: 4px; background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) + 2px); padding: 0 12px; }
#view-library .lib-host-advanced > summary { cursor: pointer; min-height: 40px; display: flex; align-items: center; gap: 8px; list-style: none; color: var(--dim); font-size: 12.5px; font-weight: 600; }
#view-library .lib-host-advanced > summary:hover { color: var(--ink); }
#view-library .lib-host-advanced > summary::-webkit-details-marker { display: none; }
#view-library .lib-host-advanced > summary::before { content: ""; width: 6px; height: 6px; border-right: 2px solid var(--dim); border-bottom: 2px solid var(--dim); transform: rotate(-45deg); transition: transform 0.15s; }
#view-library .lib-host-advanced[open] > summary::before { transform: rotate(45deg) translate(-1px, -1px); }
#view-library .lib-host-advanced[open] { padding-bottom: 12px; }
#view-library .lib-host-advanced .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 8px 0; }
#view-library .lib-host-warning { margin: 4px 0 10px; padding: 10px 12px; font-size: 12px; line-height: 1.5; color: var(--ink); background: color-mix(in srgb, var(--orange) 10%, var(--tile)); border: 1px solid color-mix(in srgb, var(--orange) 45%, transparent); border-radius: calc(var(--radius) * 0.75); }
#view-library .lib-host-warning code { font-size: 11.5px; background: var(--bg2); padding: 1px 5px; border-radius: calc(var(--radius) * 0.4); }
#view-library .lib-clip-panel { margin: 0 0 12px; padding: 14px 16px; background: color-mix(in srgb, var(--tile) 94%, transparent); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) + 6px); display: grid; gap: 12px; }
#view-library .lib-conn-list { display: grid; gap: 8px; }
#view-library .lib-conn-row { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 10px 12px; padding: 10px 12px; background: var(--tile2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) + 2px); }
#view-library .lib-conn-dot { flex: none; width: 9px; height: 9px; margin-top: 6px; border-radius: 50%; background: var(--dim); }
#view-library .lib-conn-dot.connected { background: var(--lime); box-shadow: 0 0 8px color-mix(in srgb, var(--lime) 55%, transparent); }
#view-library .lib-conn-dot.off { background: var(--orange); }
#view-library .lib-conn-dot.error { background: var(--red); }
#view-library .lib-conn-main { flex: 1 1 260px; min-width: 0; display: grid; gap: 4px; }
#view-library .lib-conn-name { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; font-size: 13px; color: var(--ink); }
#view-library .lib-conn-detail { font-size: 12.5px; color: var(--dim); overflow-wrap: anywhere; }
#view-library .lib-conn-path { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
#view-library .lib-conn-path code { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 2px 7px; background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.5); font-size: 12px; }
#view-library .lib-conn-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; flex: none; }
#view-library .lib-conn-setup { margin-top: 10px; padding-top: 12px; border-top: 1px solid var(--border-subtle); display: grid; gap: 10px; }
@media (max-width: 720px) {
  #view-library .lib-bar-acts { margin-left: 0; }
  #view-library .lib-conn-row { flex-direction: column; }
  #view-library .lib-conn-acts { width: 100%; }
}
#view-library .lib-vault-pill { max-width: min(340px, 100%); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: var(--bg2); border: 1px solid var(--border-subtle); padding: 2px 8px; border-radius: calc(var(--radius) * 0.5); font-size: 12px; }
#view-library .lib-facets { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 0 0 12px; }
#view-library .lib-tag-row { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
#view-library .lib-tag-pill { font: inherit; font-size: 12px; font-weight: 600; padding: 3px 10px; color: var(--ink); background: color-mix(in srgb, var(--tile2) 80%, transparent); border: 1px solid var(--border-subtle); border-radius: min(999px, calc(var(--radius) * 100)); cursor: pointer; transition: border-color 0.15s, color 0.15s; }
#view-library .lib-tag-pill:hover { border-color: color-mix(in srgb, var(--gold) 50%, transparent); }
#view-library .lib-tag-pill b { margin-left: 4px; font-size: 12px; color: var(--dim); }
#view-library .lib-tag-pill.on { border-color: var(--gold); color: var(--gold); background: color-mix(in srgb, var(--gold) 10%, transparent); }
#view-library .lib-breadcrumb { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; margin-bottom: 6px; }
#view-library .lib-backlinks { margin-top: 20px; padding-top: 12px; border-top: 1px solid var(--border-subtle); }
#view-library .lib-backlinks h4 { margin: 0 0 8px; font-size: 12px; color: var(--gold); }
#view-cabinet .kanban .khead { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 14px; }
#view-cabinet .kanban .khead .quiet { display: inline-flex; align-items: center; min-height: 36px; height: 36px; padding: 0 12px; background: var(--tile2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.625); color: var(--ink); font-size: 13px; font-weight: 600; }
#view-cabinet .kanban .khead .quiet:hover { border-color: var(--gold); text-decoration: none; }
#view-cabinet .kanban .khead h2 { margin: 0; flex: 1 1 auto; }
#view-cabinet .kanban .khead h2 .dim { margin-left: 6px; font-size: 14px; font-weight: 700; }
#view-cabinet .kcols { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); gap: 14px; padding-bottom: 6px; align-items: start; }
#view-cabinet .kcol { min-width: 0; padding: 12px; max-height: 60vh; overflow-y: auto; background: color-mix(in srgb, var(--bg) 35%, var(--tile)); border: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); border-radius: calc(var(--radius) * 0.875); }
#view-cabinet .kcol.empty { opacity: 0.6; }
#view-cabinet .kcolhead { display: flex; align-items: center; margin-bottom: 10px; font-size: 13px; font-weight: 800; color: var(--ink); text-transform: none; }
#view-cabinet .kcount { font-weight: 700; color: var(--dim); white-space: pre; }
#view-cabinet .kdot { flex: none; width: 8px; height: 8px; margin-right: 8px; border-radius: 50%; background: var(--dim); }
#view-cabinet .kdot.cyan { background: var(--cyan); } #view-cabinet .kdot.gold { background: var(--gold); } #view-cabinet .kdot.hot { background: var(--hot); } #view-cabinet .kdot.lime { background: var(--lime); }
#view-cabinet .kcard { display: flex; align-items: flex-start; gap: 10px; width: 100%; text-align: left; font: inherit; color: var(--ink); background: var(--tile2); border: 1px solid transparent; border-radius: calc(var(--radius) * 0.75); padding: 10px 12px; margin-bottom: 8px; cursor: pointer; }
#view-cabinet .kcard:hover { border-color: color-mix(in srgb, var(--ink) 25%, transparent); }
#view-cabinet .kcard:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
#view-cabinet .kcard.stranded { border-color: var(--orange); }
#view-cabinet .kbody { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
#view-cabinet .kcard .ktitle { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; font-size: 14px; font-weight: 700; line-height: 1.3; }
#view-cabinet .kcard .kmeta { display: block; font-size: 12px; color: var(--dim); }
#drawer .ctitle { margin: 4px 0 8px; font-size: 15px; text-transform: none; }

`;
