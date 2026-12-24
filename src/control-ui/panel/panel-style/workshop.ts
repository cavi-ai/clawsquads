export const STYLE_WORKSHOP = `/* WORKSHOP: workflow suggestions and proposals with their diffs. A diff line's kind is its first character as well as its tint. */
#view-workshop .ws-top { display: flex; align-items: center; gap: 12px; margin: 0 0 16px; }
#view-workshop .ws-top .quiet { display: inline-flex; align-items: center; min-height: 36px; height: 36px; padding: 0 14px; background: var(--tile2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.625); color: var(--ink); font-size: 13px; font-weight: 600; }
#view-workshop .ws-top .quiet:hover:not(:disabled) { border-color: var(--gold); text-decoration: none; }
#view-workshop .ws-top .quiet:disabled { opacity: 0.5; cursor: default; }
#view-workshop .ws-mode, #view-workshop .ws-note { margin: 0 0 8px; font-size: 13px; }
#view-workshop .ws-count { margin: 8px 0 16px; font-size: 14px; color: var(--dim); }
#view-workshop .ws-count b { margin-right: 6px; font-size: 22px; font-weight: 800; color: var(--ink); font-variant-numeric: tabular-nums; }
#view-workshop .ws-item { margin: 0 0 16px; }
#view-workshop .ws-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 10px; margin: 0 0 4px; }
#view-workshop .ws-head h2 { margin: 0; font-size: 16px; font-weight: 700; color: var(--ink); overflow-wrap: anywhere; }
#view-workshop .ws-kind { flex: none; padding: 2px 8px; border: 1px solid var(--border-strong); border-radius: min(999px, calc(var(--radius) * 100)); font-size: 12px; font-weight: 700; color: var(--ink); }
#view-workshop .ws-meta { margin: 0 0 10px; font-size: 13px; overflow-wrap: anywhere; }
#view-workshop .ws-why { margin: 0 0 8px; padding-left: 18px; font-size: 14px; color: var(--ink); }
#view-workshop .ws-evidence, #view-workshop .ws-same { margin: 0 0 10px; font-size: 13px; overflow-wrap: anywhere; }
#view-workshop .ws-diff { max-height: 360px; margin: 0 0 12px; padding: 10px 0; overflow: auto; background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: var(--radius-panel); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.5; color: var(--ink); }
#view-workshop .ws-diff:focus-visible { outline: 2px solid var(--cyan); outline-offset: 2px; }
#view-workshop .ws-l { display: block; min-width: 0; padding: 0 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
#view-workshop .ws-file, #view-workshop .ws-hunk { color: var(--dim); }
#view-workshop .ws-add { background: color-mix(in srgb, var(--viz-good) 18%, transparent); }
#view-workshop .ws-del { background: color-mix(in srgb, var(--viz-crit) 18%, transparent); }
#view-workshop .ws-actions { display: flex; flex-wrap: wrap; gap: 8px; }
#view-workshop .ws-list[aria-busy="true"] { opacity: 0.6; pointer-events: none; }
`;
