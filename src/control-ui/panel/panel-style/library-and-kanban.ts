export const STYLE_LIBRARY_AND_KANBAN = `/* LIBRARY view — orbital diagram of the squad's memory scopes, wiki pages and shared files. */
#view-library .lib-strip { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 12px; }
#view-library .lib-strip .item { padding: 4px 10px; border: calc(3px * var(--border-scale)) solid var(--cyan); color: var(--cyan); box-shadow: calc(4px * var(--shadow-hard-scale)) calc(4px * var(--shadow-hard-scale)) 0 var(--shadow), var(--shadow-soft); font-size: 12px; }
#view-library .lib-strip .item b { color: var(--gold); }
#view-library .lib-strip input[data-lib-search] {
  font: inherit; font-weight: 400; text-transform: none; letter-spacing: normal; background: var(--bg2); color: var(--ink);
  border: calc(2px * var(--border-scale)) solid var(--ink); padding: calc(6px * var(--density-scale)) calc(8px * var(--density-scale)); font-size: 13px; border-radius: var(--radius);
}
#view-library .lib-strip input[data-lib-search]:focus {
  outline: none; border-color: var(--gold); box-shadow: 0 0 0 2px color-mix(in srgb, var(--gold) 35%, transparent);
}
#view-library .lib-grid { display: grid; grid-template-columns: minmax(280px, 400px) minmax(0, 1fr); gap: 14px; align-items: start; }
@media (max-width: 860px) {
  #view-library .lib-grid { grid-template-columns: 1fr; }
}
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
#view-library .lib-chip { font: inherit; font-size: 12px; padding: 4px 10px; color: var(--cyan); background: transparent; border: calc(2px * var(--border-scale)) solid var(--cyan); border-radius: var(--radius); cursor: pointer; }
#view-library .lib-chip b { color: var(--gold); }
#view-library .lib-chip.on { background: var(--cyan); color: var(--bg); }
#view-library .lib-chip.on b { color: var(--bg); }
#view-library .lib-filters, #view-library .lib-views { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
#view-library .lib-views { margin-left: auto; padding-left: 12px; border-left: 1px solid color-mix(in srgb, var(--ink) 14%, transparent); }
#view-library .lib-views::before { content: "View"; font-size: 12px; color: var(--dim); }
#view-library .lib-chip.lib-view { color: var(--ink); border-style: dashed; border-color: color-mix(in srgb, var(--ink) 34%, transparent); }
#view-library .lib-chip.lib-view.on { background: var(--gold); border-style: solid; border-color: var(--gold); color: var(--bg); }
#view-library .lib-chip:focus-visible, #view-library .lib-row:focus-visible, #view-library .lib-link:focus-visible { outline: 3px solid var(--gold); outline-offset: 2px; }
#view-library .lib-list { max-height: 72vh; overflow: auto; padding-right: 4px; }
#view-library .lib-group { margin-bottom: 12px; }
#view-library .lib-owner { font-size: 12px; color: var(--gold); text-transform: none; letter-spacing: 0; margin: 0 0 6px; }
#view-library .lib-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 8px; align-items: baseline; width: 100%; text-align: left; font: inherit; font-size: 12px; color: var(--ink); background: var(--tile); border: calc(1px * var(--border-scale)) solid transparent; border-radius: var(--radius); padding: 6px 8px; margin-bottom: 4px; cursor: pointer; }
#view-library .lib-row:hover { border-color: var(--dim); }
#view-library .lib-row.sel { border-color: var(--gold); background: var(--tile2); }
#view-library .lib-kind { font-size: 12px; color: var(--cyan); text-transform: none; }
#view-library .lib-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; white-space: normal; line-height: 1.3; overflow-wrap: anywhere; }
#view-library .lib-age { font-size: 12px; white-space: nowrap; }
#view-library .lib-empty { padding: 16px 4px; }
#view-library .lib-reader { max-height: 72vh; overflow: auto; text-transform: none; }
#view-library .lib-reader-head h3 { margin: 0 0 4px; font-size: 16px; }
#view-library .lib-reader-head { border-bottom: calc(1px * var(--border-scale)) solid var(--dim); padding-bottom: 8px; margin-bottom: 10px; }
#view-library .lib-doc { font-size: 13px; line-height: 1.55; }
#view-library .lib-doc h3, #view-library .lib-doc h4, #view-library .lib-doc h5, #view-library .lib-doc h6 { margin: 14px 0 6px; color: var(--gold); }
#view-library .lib-doc code { background: var(--tile2); padding: 0 4px; border-radius: var(--radius); }
#view-library .lib-doc blockquote { margin: 0 0 10px; padding: 2px 12px; border-left: calc(3px * var(--border-scale)) solid var(--cyan); }
#view-library .lib-doc blockquote p { margin: 4px 0; }
#view-library .lib-code { white-space: pre-wrap; font-size: 12px; background: var(--tile2); padding: 8px; border-radius: var(--radius); overflow: auto; text-transform: none; }
#view-library .lib-link { font: inherit; color: var(--cyan); background: none; border: 0; padding: 0; text-decoration: underline; cursor: pointer; }
#view-library .lib-space-wrap { position: relative; width: 100%; height: clamp(420px, 62vh, 680px); margin: 0 0 14px; overflow: hidden; background: var(--bg2); border: calc(4px * var(--border-scale)) solid var(--ink); border-radius: var(--radius); }
#view-library #lib-space, #view-library #lib-rain { position: absolute; left: 0; top: 0; width: 100%; height: 100%; display: block; }
#view-library #lib-space { z-index: 1; cursor: grab; touch-action: none; }
#view-library #lib-space:active { cursor: grabbing; }
#view-library #lib-space:focus-visible { outline: 3px solid var(--gold); outline-offset: -6px; }
#view-library .lib-sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0; list-style: none; }
#view-library .lib-sr img { width: 1px; height: 1px; }
#view-library .lib-rawline { display: flex; flex-wrap: wrap; gap: 10px; align-items: baseline; margin: -4px 0 12px; font-size: 12px; }
#view-library .lib-textbtn { font: inherit; font-size: 12px; color: var(--cyan); background: none; border: 0; padding: 0; text-decoration: underline; cursor: pointer; }
#view-library .lib-textbtn:focus-visible { outline: 3px solid var(--gold); outline-offset: 2px; }
#view-library .lib-row.raw { opacity: 0.7; }
#view-library .lib-group.raw .lib-owner { color: var(--dim); }

#view-library .libsetup .row, #view-library .libsetup .chk { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; margin: 10px 0; }
#view-library .libq { border: calc(1px * var(--border-scale)) solid var(--tile2); border-radius: var(--radius); margin: 12px 0; padding: 8px 14px; }
#view-library .libq legend { color: var(--gold); font-size: 13px; padding: 0 6px; }
#view-library .plan { margin: 6px 0 12px; padding-left: 20px; }
#view-library .libdetails { background: var(--tile); border: calc(2px * var(--border-scale)) solid var(--tile2); border-radius: var(--radius); padding: 0 16px; margin: 0 0 16px; }
#view-library .libdetails > summary { cursor: pointer; min-height: 40px; display: flex; align-items: center; gap: 8px; list-style: none; color: var(--ink); font-size: 14px; font-weight: 600; }
#view-library .libdetails > summary::-webkit-details-marker { display: none; }
#view-library .libdetails > summary::before { content: "▸"; color: var(--dim); }
#view-library .libdetails[open] > summary::before { content: "▾"; }
#view-library .libdetails[open] { padding-bottom: 12px; }
#view-library .lib-meta-bar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 0 0 10px; }
#view-library .lib-source-url { min-width: 0; overflow-wrap: anywhere; }
#view-library .libclip-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-top: 4px; }
@media (max-width: 860px) { #view-library .libclip-grid { grid-template-columns: minmax(0, 1fr); } }
#view-library .libclip h4 { margin: 0 0 6px; font-size: 14px; color: var(--gold); }
#view-library .libclip-kv { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 6px 8px; align-items: center; font-size: 12px; margin-top: 8px; }
#view-library .libclip-kv code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: var(--tile2); padding: 2px 6px; border-radius: calc(var(--radius) * 0.5); font-size: 12px; }
#view-library .libclip-form { display: flex; flex-direction: column; gap: 8px; }
#view-library .libclip-form label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--dim); }
#view-library .libclip-form label.chk { flex-direction: row; align-items: center; gap: 8px; color: var(--ink); }
#view-library .libclip-form input:not([type="checkbox"]), #view-library .libclip-form textarea { width: 100%; font: inherit; font-size: 13px; padding: 6px 8px; background: var(--bg2); color: var(--ink); border: 1px solid color-mix(in srgb, var(--ink) 16%, transparent); border-radius: calc(var(--radius) * 0.5); }
#view-library .libclip-form .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
#view-library .libclip-result { margin-top: 6px; padding: 8px 10px; background: var(--tile2); border: 1px solid color-mix(in srgb, var(--lime) 35%, transparent); border-radius: calc(var(--radius) * 0.625); font-size: 12px; display: flex; flex-direction: column; gap: 4px; }
#view-library .libclip-msg { margin: 4px 0 0; font-size: 12px; }
#view-library .lib-status-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; margin-bottom: 10px; background: var(--tile); border: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); border-radius: calc(var(--radius) * 0.75); font-size: 12px; }
#view-library .lib-vault-pill { max-width: min(340px, 100%); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: var(--tile2); padding: 2px 8px; border-radius: calc(var(--radius) * 0.5); font-size: 12px; }
#view-library .lib-facets { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 0 12px; }
#view-library .lib-tag-row { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
#view-library .lib-tag-pill { font: inherit; font-size: 12px; padding: 2px 8px; color: var(--ink); background: var(--tile2); border: 1px solid color-mix(in srgb, var(--ink) 16%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); cursor: pointer; }
#view-library .lib-tag-pill.on { border-color: var(--gold); color: var(--gold); font-weight: 700; }
#view-library .lib-breadcrumb { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; margin-bottom: 6px; }
#view-library .lib-backlinks { margin-top: 16px; padding-top: 10px; border-top: 1px solid color-mix(in srgb, var(--ink) 12%, transparent); }
#view-library .lib-backlinks h4 { margin: 0 0 6px; font-size: 12px; color: var(--gold); }

`;
