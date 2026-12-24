export const STYLE_SWARM_OVERVIEW = `/* SWARM OVERVIEW: native outcome threads, worker roster, board feed, and screenshot timeline. */
#view-workflows .sw-panel { margin-top: 20px; scroll-margin-top: 64px; }
#view-workflows .sw-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px 16px; padding-bottom: 14px; border-bottom: 1px solid var(--border-subtle); }
#view-workflows .sw-head-main { min-width: 0; flex: 1 1 320px; }
#view-workflows .sw-eyebrow { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-bottom: 6px; }
#view-workflows .sw-goal { margin: 0; border: 0; padding: 0; font-family: var(--font-content); font-size: 20px; font-weight: 800; line-height: 1.25; color: var(--ink); overflow-wrap: anywhere; }
#view-workflows .sw-meta { margin: 4px 0 0; font-size: 13px; color: var(--dim); }
#view-workflows .sw-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; flex: 0 0 auto; }
#view-workflows .sw-actions .btn { white-space: nowrap; flex-shrink: 0; }
#view-workflows .sw-run-pick { min-height: 44px; max-width: 220px; padding: 6px 10px; background: var(--bg2); color: var(--ink); border: 1px solid var(--border-strong); border-radius: calc(var(--radius) * 0.75); font-family: var(--font-content); font-size: 13px; font-weight: 600; }
#view-workflows .sw-badge { display: inline-flex; align-items: center; gap: 6px; padding: 2px 10px; border-radius: min(999px, calc(var(--radius) * 100)); background: color-mix(in srgb, var(--cyan) 14%, var(--tile2)); color: var(--ink); font-size: 12px; font-weight: 700; white-space: nowrap; flex-shrink: 0; }
#view-workflows .sw-badge-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--cyan); flex: none; }
#view-workflows .sw-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin: 14px 0; }
#view-workflows .sw-kpi { padding: 10px 12px; background: color-mix(in srgb, var(--bg2) 65%, var(--tile)); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.75); min-width: 0; }
#view-workflows .sw-kpi strong { display: block; font-size: 20px; font-weight: 800; line-height: 1.15; color: var(--ink); font-variant-numeric: tabular-nums; }
#view-workflows .sw-kpi span { display: block; margin-top: 2px; font-size: 12px; color: var(--dim); white-space: nowrap; }
#view-workflows .sw-sec-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin: 16px 0 8px; }
#view-workflows .sw-sec-title { margin: 0; font-size: 13px; font-weight: 700; color: var(--dim); }
#view-workflows .sw-sec-count { font-size: 12px; color: var(--dim); font-variant-numeric: tabular-nums; white-space: nowrap; }
#view-workflows .sw-threads { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px; align-items: start; }
#view-workflows .sw-thread { padding: 12px 14px; background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.85); min-width: 0; display: flex; flex-direction: column; gap: 8px; }
#view-workflows .sw-thread-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
#view-workflows .sw-thread-title { margin: 0; font-size: 15px; font-weight: 700; line-height: 1.3; color: var(--ink); overflow-wrap: anywhere; }
#view-workflows .sw-thread-sum { margin: 0; font-size: 13px; line-height: 1.4; color: var(--dim); }
#view-workflows .sw-prog-row { display: flex; align-items: center; gap: 8px; }
#view-workflows .sw-prog { flex: 1 1 auto; height: 8px; background: var(--tile2); border-radius: var(--radius); overflow: hidden; }
#view-workflows .sw-prog i { display: block; height: 100%; background: var(--cyan); border-radius: inherit; }
#view-workflows .sw-prog.is-done i { background: var(--lime); }
#view-workflows .sw-prog.is-blocked i { background: var(--red); }
#view-workflows .sw-prog-num { font-size: 12px; font-weight: 700; color: var(--ink); font-variant-numeric: tabular-nums; white-space: nowrap; flex-shrink: 0; }
#view-workflows .sw-task-list { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
#view-workflows .sw-task-chip { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; padding: 2px 8px; border-radius: min(999px, calc(var(--radius) * 100)); background: var(--tile); border: 1px solid var(--border-subtle); font-size: 12px; color: var(--ink); }
#view-workflows .sw-task-chip b { font-weight: 600; overflow-wrap: anywhere; }
#view-workflows .sw-st { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: min(999px, calc(var(--radius) * 100)); font-size: 12px; font-weight: 700; white-space: nowrap; flex-shrink: 0; background: var(--tile2); color: var(--ink); }
#view-workflows .sw-st-glyph { font-size: 12px; line-height: 1; }
#view-workflows .sw-st.is-working { background: color-mix(in srgb, var(--cyan) 16%, var(--tile2)); color: var(--ink); }
#view-workflows .sw-st.is-working .sw-st-glyph { color: var(--cyan); }
#view-workflows .sw-st.is-done { background: color-mix(in srgb, var(--lime) 16%, var(--tile2)); color: var(--ink); }
#view-workflows .sw-st.is-done .sw-st-glyph { color: var(--lime); }
#view-workflows .sw-st.is-blocked { background: color-mix(in srgb, var(--red) 18%, var(--tile2)); color: var(--ink); }
#view-workflows .sw-st.is-blocked .sw-st-glyph { color: var(--red); }
#view-workflows .sw-st.is-waiting { background: var(--tile2); color: var(--dim); }
#view-workflows .sw-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--dim); }
#view-workflows .sw-dot.is-working { background: var(--cyan); }
#view-workflows .sw-dot.is-done { background: var(--lime); }
#view-workflows .sw-dot.is-blocked { background: var(--red); }
#view-workflows .sw-roster { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; padding: 0; list-style: none; }
#view-workflows .sw-worker { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 10px; background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: min(999px, calc(var(--radius) * 100)); font-size: 13px; color: var(--ink); }
#view-workflows .sw-worker-name { font-weight: 700; white-space: nowrap; }
#view-workflows .sw-worker-meta { padding: 1px 6px; border-radius: min(999px, calc(var(--radius) * 100)); background: var(--tile2); font-size: 12px; color: var(--dim); white-space: nowrap; flex-shrink: 0; }
#view-workflows .sw-section { margin-top: 16px; }
#view-workflows .sw-section .sw-sec-head { margin: 0 0 8px; }
#view-workflows .sw-feed { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; align-items: start; margin: 0; padding: 0; list-style: none; }
#view-workflows .sw-msg { padding: 10px 12px; background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.75); min-width: 0; }
#view-workflows .sw-msg-top { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-bottom: 4px; }
#view-workflows .sw-seq { font-family: var(--font-mono); font-size: 12px; font-weight: 700; color: var(--dim); font-variant-numeric: tabular-nums; white-space: nowrap; flex-shrink: 0; }
#view-workflows .sw-author { font-size: 13px; font-weight: 700; color: var(--ink); white-space: nowrap; }
#view-workflows .sw-time { margin-left: auto; font-size: 12px; color: var(--dim); font-variant-numeric: tabular-nums; white-space: nowrap; }
#view-workflows .sw-msg-body { margin: 0; font-size: 13px; line-height: 1.45; color: var(--ink); overflow-wrap: anywhere; }
#view-workflows .sw-msg-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 6px; }
#view-workflows .sw-mention { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: min(999px, calc(var(--radius) * 100)); background: color-mix(in srgb, var(--gold) 15%, var(--tile2)); color: var(--ink); font-size: 12px; font-weight: 600; white-space: nowrap; flex-shrink: 0; }
#view-workflows .sw-shot-link { display: inline-flex; align-items: center; gap: 5px; min-height: 28px; padding: 2px 8px; border: 1px solid var(--border-strong); border-radius: calc(var(--radius) * 0.65); background: var(--tile); color: var(--ink); font-family: var(--font-content); font-size: 12px; font-weight: 600; cursor: pointer; }
#view-workflows .sw-shot-link:hover { border-color: var(--gold); }
#view-workflows .sw-timeline { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px; align-items: start; }
#view-workflows .sw-shot-card { display: flex; flex-direction: column; width: 100%; padding: 0; overflow: hidden; text-align: left; background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.85); color: var(--ink); font-family: var(--font-content); cursor: pointer; transition: border-color 0.12s; }
#view-workflows .sw-shot-card:hover { border-color: var(--gold); }
#view-workflows .sw-shot-frame { position: relative; width: 100%; aspect-ratio: 16 / 9; background: var(--tile2); overflow: hidden; display: flex; align-items: center; justify-content: center; }
#view-workflows .sw-shot-frame img { width: 100%; height: 100%; object-fit: cover; display: block; }
#view-workflows .sw-shot-miss { font-size: 12px; color: var(--dim); padding: 8px; text-align: center; }
#view-workflows .sw-shot-cap { padding: 8px 10px; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
#view-workflows .sw-shot-title { font-size: 13px; font-weight: 700; color: var(--ink); overflow-wrap: anywhere; }
#view-workflows .sw-shot-meta { font-size: 12px; color: var(--dim); font-variant-numeric: tabular-nums; }
#view-workflows .sw-empty { padding: 18px 14px; background: var(--bg2); border: 1px dashed var(--border-strong); border-radius: calc(var(--radius) * 0.85); display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
#view-workflows .sw-empty p { margin: 0; font-size: 14px; color: var(--dim); max-width: 560px; }
#view-workflows .sw-err { margin: 12px 0 0; padding: 10px 12px; border: 1px solid var(--red); border-radius: calc(var(--radius) * 0.75); background: color-mix(in srgb, var(--red) 12%, var(--bg2)); color: var(--ink); font-size: 13px; }
#swarm-shot-modal { width: min(1080px, calc(100% - 32px)); max-width: none; max-height: 92vh; padding: 0; border: 0; background: transparent; }
#swarm-shot-modal::backdrop { background: color-mix(in srgb, var(--bg) 82%, transparent); }
#swarm-shot-modal .sw-modal-box { width: 100%; max-width: 1080px; max-height: 92vh; display: flex; flex-direction: column; gap: 12px; padding: 16px; background: var(--tile); border: 1px solid var(--border-strong); border-radius: var(--radius-panel); box-shadow: var(--shadow-soft); overflow: hidden; }
#swarm-shot-modal .sw-modal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
#swarm-shot-modal .sw-modal-title { margin: 0; font-size: 16px; font-weight: 800; color: var(--ink); overflow-wrap: anywhere; }
#swarm-shot-modal .sw-modal-meta { margin: 2px 0 0; font-size: 13px; color: var(--dim); }
#swarm-shot-modal .sw-modal-img-wrap { flex: 1 1 auto; min-height: 160px; max-height: calc(92vh - 150px); background: var(--bg); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.75); display: flex; align-items: center; justify-content: center; overflow: auto; }
#swarm-shot-modal .sw-modal-img-wrap img { max-width: 100%; max-height: calc(92vh - 160px); width: auto; height: auto; display: block; }
#swarm-shot-modal .sw-modal-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
@media (max-width: 900px) {
  #view-workflows .sw-feed { grid-template-columns: 1fr; }
  #view-workflows .sw-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 640px) {
  #view-workflows .sw-actions { width: 100%; }
  #view-workflows .sw-time { margin-left: 0; }
}
`;
