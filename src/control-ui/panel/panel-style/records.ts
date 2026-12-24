export const STYLE_RECORDS = `/* RECORDS: task records and their charts. Series colours are fixed steps checked against every skin's tile; states carry an icon and a label. */
#view-records .rec-top { display: flex; align-items: center; gap: 12px; margin: 0 0 16px; }
#view-records .rec-top .quiet { display: inline-flex; align-items: center; min-height: 36px; height: 36px; padding: 0 14px; background: var(--tile2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.625); color: var(--ink); font-size: 13px; font-weight: 600; }
#view-records .rec-top .quiet:hover { border-color: var(--gold); text-decoration: none; }
#view-records .rec-sum { display: flex; flex-wrap: wrap; gap: 8px 28px; margin: 0 0 16px; font-size: 14px; color: var(--dim); }
#view-records .rec-sum b { margin-right: 6px; font-size: 22px; font-weight: 800; color: var(--ink); font-variant-numeric: tabular-nums; }
#view-records .rec-note { margin: 0 0 12px; font-size: 13px; }
#view-records .rec-fit { overflow-x: auto; }
#view-records .rec-table { width: 100%; border-collapse: collapse; font-size: 14px; }
#view-records .rec-table th, #view-records .rec-table td { padding: 10px 12px; border-bottom: 1px solid var(--border-subtle); text-align: left; font-weight: 400; white-space: nowrap; }
#view-records .rec-table tbody tr:last-child th, #view-records .rec-table tbody tr:last-child td { border-bottom: 0; }
#view-records .rec-table thead th { font-size: 12px; font-weight: 700; color: var(--dim); }
#view-records .rec-table .num { text-align: right; font-variant-numeric: tabular-nums; }
#view-records .rec-open { appearance: none; -webkit-appearance: none; max-width: 420px; padding: 0; overflow: hidden; border: 0; background: none; color: var(--ink); font: inherit; font-weight: 700; text-align: left; text-overflow: ellipsis; cursor: pointer; }
#view-records .rec-open:hover { text-decoration: underline; }
#view-records .rec-open:focus-visible { outline: 2px solid var(--cyan); outline-offset: 2px; }
#view-records .rec-end { display: inline-flex; align-items: center; gap: 6px; }
#view-records .rec-facts { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px 24px; margin: 0; }
#view-records .rec-facts dt { font-size: 12px; font-weight: 700; color: var(--dim); }
#view-records .rec-facts dd { margin: 2px 0 0; font-size: 14px; color: var(--ink); overflow-wrap: anywhere; }
:root { --viz-s1: #338ced; --viz-s2: #e76624; --viz-s3: #00a888; --viz-s7: #9887ef; --viz-good: #0aac23; --viz-warn: #fbb315; --viz-crit: #dc3c3d; --viz-on-mark: #0e1015; --viz-on-crit: #ffffff; --viz-rest: color-mix(in srgb, var(--ink) 30%, var(--tile)); }
.viz { min-width: 0; margin: 0 0 16px; padding: 16px; background: var(--tile); border: 1px solid var(--border-subtle); border-radius: var(--radius-panel); }
.viz figcaption { display: flex; flex-direction: column; gap: 2px; margin: 0 0 12px; }
.viz-title { font-size: 16px; font-weight: 700; color: var(--ink); }
.viz-note { font-size: 13px; color: var(--dim); }
.viz-legend { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 0 0 12px; font-size: 13px; color: var(--ink); }
.viz-key { display: inline-flex; align-items: center; gap: 6px; }
.viz-key b { font-weight: 700; font-variant-numeric: tabular-nums; }
.viz-sw { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 12px; height: 12px; border-radius: min(var(--radius), 3px); background: var(--viz-rest); color: var(--viz-on-mark); font-style: normal; font-size: 12px; font-weight: 800; line-height: 1; }
.viz-sw:not(:empty) { width: 16px; height: 16px; border-radius: 50%; }
.viz-sw.viz-s1 { background: var(--viz-s1); } .viz-sw.viz-s2 { background: var(--viz-s2); } .viz-sw.viz-s3 { background: var(--viz-s3); } .viz-sw.viz-s7 { background: var(--viz-s7); }
.viz-sw.viz-good { background: var(--viz-good); } .viz-sw.viz-warn { background: var(--viz-warn); } .viz-sw.viz-crit { background: var(--viz-crit); color: var(--viz-on-crit); }
.viz-svg { display: block; width: 100%; max-width: 860px; height: auto; overflow: visible; }
.viz-svg text { font-family: var(--font-content); font-size: 12px; fill: var(--dim); pointer-events: none; }
.viz-svg .viz-label { fill: var(--ink); }
.viz-svg .viz-value { fill: var(--ink); font-weight: 700; font-variant-numeric: tabular-nums; }
.viz-svg .viz-head { font-weight: 700; }
.viz-svg .viz-hit { fill: transparent; }
.viz-svg .viz-axis { stroke: var(--border-strong); stroke-width: 1; }
.viz-svg .viz-grid { stroke: var(--border-subtle); stroke-width: 1; }
.viz-mark.viz-s1 { fill: var(--viz-s1); background: var(--viz-s1); } .viz-mark.viz-s2 { fill: var(--viz-s2); background: var(--viz-s2); }
.viz-mark.viz-s3 { fill: var(--viz-s3); background: var(--viz-s3); } .viz-mark.viz-s7 { fill: var(--viz-s7); background: var(--viz-s7); }
.viz-mark.viz-good { fill: var(--viz-good); background: var(--viz-good); } .viz-mark.viz-warn { fill: var(--viz-warn); background: var(--viz-warn); }
.viz-mark.viz-crit { fill: var(--viz-crit); background: var(--viz-crit); } .viz-mark.viz-rest { fill: var(--viz-rest); background: var(--viz-rest); }
.viz-mark:hover { filter: brightness(1.15); }
.viz-seg { display: flex; gap: 2px; height: 28px; overflow: hidden; border-radius: min(var(--radius), 4px); }
.viz-seg i { display: block; min-width: 4px; height: 100%; }
.viz-data { margin-top: 12px; font-size: 13px; }
.viz-data summary { width: fit-content; color: var(--dim); cursor: pointer; }
.viz-table { margin-top: 8px; border-collapse: collapse; font-size: 13px; }
.viz-table th, .viz-table td { padding: 6px 16px 6px 0; border-bottom: 1px solid var(--border-subtle); text-align: left; font-weight: 400; white-space: nowrap; }
.viz-table thead th { font-size: 12px; font-weight: 700; color: var(--dim); }
.viz-table .num { padding: 6px 0 6px 16px; text-align: right; font-variant-numeric: tabular-nums; }
.viz-empty { margin: 0; font-size: 14px; color: var(--dim); }
.viz-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 0 16px; }
#viz-tip { position: fixed; z-index: 80; max-width: 300px; padding: 6px 10px; border: 1px solid var(--border-strong); border-radius: min(var(--radius), 6px); background: var(--bg2); color: var(--ink); font-size: 12px; line-height: 1.35; pointer-events: none; box-shadow: var(--shadow-soft); }
#viz-tip[hidden] { display: none; }
`;
