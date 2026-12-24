// A report page is one HTML document with its styles inside it: it opens from a file, an email or a
// chat with nothing to fetch and no script. Its charts are the Records view's, drawn on the server.
import { esc } from "../panel/panel-html.js";
import { STYLE_RECORDS } from "../panel/panel-style/records.js";

/** The inks and surfaces the Records rules read, at the tab's own base values, with fonts the reader already has. */
export const REPORT_TOKENS = `:root { color-scheme: dark; --bg: #0e1015; --bg2: #13151b; --ink: #f4f4f5; --dim: #8b8b94; --tile: #191c24; --cyan: #14b8a6; --radius: 8px; --radius-panel: 8px; --border-subtle: color-mix(in srgb, var(--ink) 10%, transparent); --border-strong: color-mix(in srgb, var(--ink) 18%, transparent); --font-content: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
`;

const REPORT_LAYOUT = `html, body { margin: 0; background: var(--bg); color: var(--ink); }
body { font-family: var(--font-content); font-size: 15px; line-height: 1.5; }
#view-records { box-sizing: border-box; max-width: 980px; margin: 0 auto; padding: 32px 20px 48px; }
#view-records * { box-sizing: border-box; }
.rep-head { margin: 0 0 20px; }
.rep-head h1 { margin: 0; font-size: 26px; line-height: 1.2; overflow-wrap: anywhere; }
.rep-head p, .rep-foot { margin: 4px 0 0; font-size: 13px; color: var(--dim); }
.panel { margin: 0 0 16px; padding: 16px; background: var(--tile); border: 1px solid var(--border-subtle); border-radius: var(--radius-panel); }
.panel h2 { margin: 0 0 12px; font-size: 16px; }
.dim { color: var(--dim); }
#view-records .rec-table .rep-task { min-width: 180px; white-space: normal; overflow-wrap: anywhere; }
@media (max-width: 640px) { .viz { overflow-x: auto; } .viz-svg { width: 600px; max-width: none; } }
`;

export function reportPage(parts: { title: string; subtitle: string; body: string; footer: string }): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${esc(parts.title)}</title><style>${REPORT_TOKENS}${STYLE_RECORDS}${REPORT_LAYOUT}</style></head>` +
    `<body><main id="view-records"><header class="rep-head"><h1>${esc(parts.title)}</h1><p>${esc(parts.subtitle)}</p></header>` +
    `${parts.body}<p class="rep-foot">${esc(parts.footer)}</p></main></body></html>\n`
  );
}
