export const STYLE_SOFT_THEME = `/* Soft surfaces: skins with shadowStyle "soft" and borderWidth "hairline" (OpenClaw Native, Campfire, Modern). applySkin() toggles
   .soft on <html>; arcade and crt keep the cabinet rules above. */
html.soft .panel, html.soft button.card, html.soft #view-select .tile, html.soft details.teamcheck, html.soft #view-library .libdetails,
html.soft .w-choice, html.soft .wtile, html.soft .ptile, html.soft #view-cabinet .kcol, html.soft #view-cabinet .tile-d,
html.soft #view-library .lib-space-wrap, html.soft #drawer, html.soft #browse .browse-box {
  background: var(--tile); border: 1px solid var(--border-subtle); border-radius: var(--radius);
  box-shadow: 0 10px 30px color-mix(in srgb, var(--shadow) 45%, transparent);
}
html.soft.host-light .panel, html.soft.host-light button.card, html.soft.host-light #view-select .tile, html.soft.host-light details.teamcheck, html.soft.host-light #view-library .libdetails,
html.soft.host-light .w-choice, html.soft.host-light .wtile, html.soft.host-light .ptile, html.soft.host-light #view-cabinet .tile-d,
html.soft.host-light #view-library .lib-space-wrap, html.soft.host-light #drawer, html.soft.host-light #browse .browse-box {
  box-shadow: 0 4px 16px rgba(0,0,0,0.08);
}
html.soft button.card:hover, html.soft #view-select .tile:hover { border-color: var(--border-strong); }
html.soft #view-cabinet .kcol { background: color-mix(in srgb, var(--bg) 35%, var(--tile)); border: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); border-radius: calc(var(--radius) * 0.875); box-shadow: none; }
html.soft #view-select .tile.eph, html.soft button.card.eph, html.soft #drawer .form .decl { border-style: solid; }
html.soft .panel h2 { color: var(--ink); border-bottom: 1px solid var(--border-subtle); }
html.soft #drawer h2 { color: var(--ink); }
html.soft table.hs th { color: var(--dim); font-size: 13px; border-bottom: 1px solid var(--border-subtle); }
html.soft table.hs td { border-bottom: 1px solid var(--border-subtle); }
html.soft .btn { background: var(--accent-fill); color: var(--on-accent); border: none; border-radius: calc(var(--radius) * 0.75); min-height: 44px; box-shadow: none; }
html.soft .btn:hover:not(:disabled) { background: var(--orange); filter: none; transform: none; }
html.soft.openclaw-native .btn:not(.ghost, .danger, .link):hover:not(:disabled) { background: var(--accent-fill); box-shadow: 0 0 0 2px var(--border-strong); }
html.soft .btn.ghost { background: var(--tile2); color: var(--ink); border: 1px solid var(--border-subtle); }
html.soft .btn.ghost:hover:not(:disabled) { background: var(--tile2); border-color: var(--gold); color: var(--ink); }
html.soft .btn.danger { background: var(--red); color: #2a0a0a; }
html.soft .btn.danger:hover:not(:disabled) { background: var(--red); filter: brightness(1.1); }
/* OpenClaw's own .btn.danger: red text on a red tint, stronger on hover. */
html.soft.openclaw-native .btn.danger { background: color-mix(in srgb, var(--red) 8%, transparent); color: var(--red); border: 1px solid transparent; }
html.soft.openclaw-native .btn.danger:hover:not(:disabled) { background: color-mix(in srgb, var(--red) 15%, transparent); filter: none; }
html.soft .btn.link { background: none; color: var(--dim); text-decoration: none; min-height: 0; padding: 4px 0; }
html.soft .btn.link:hover:not(:disabled) { background: none; color: var(--ink); text-decoration: underline; }
html.soft .chip, html.soft .tag { background: var(--tile2); border: none; border-radius: min(999px, calc(var(--radius) * 100)); padding: 2px 10px; font-size: 12px; font-weight: 600; color: var(--ink); }
html.soft .chip.lo { color: var(--lime); }
html.soft .pill, html.soft .pill.ok, html.soft .pill.warn, html.soft .pill.ko, html.soft .pill.dim, html.soft .pill.cyan { color: var(--ink); border: none; padding: 2px 4px; font-size: 12px; font-weight: 700; }
html.soft .pill i { width: 8px; height: 8px; clip-path: none; border-radius: 50%; background: var(--dim); }
html.soft .pill.ok i { background: var(--lime); } html.soft .pill.warn i { background: var(--orange); } html.soft .pill.ko i { background: var(--red); }
html.soft .pill.cyan i { background: var(--cyan); } html.soft .pill.dim i { background: var(--dim); }
html.soft :is(#drawer, #view-fight, #view-create, #view-library, #browse, .work, .w-fields) :is(input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), select, textarea),
html.soft #squad-switch {
  background-color: var(--bg2); border: 1px solid var(--border-strong); border-radius: calc(var(--radius) * 0.75); min-height: 44px; color: var(--ink);
}
html.soft textarea { min-height: 88px !important; }
html.soft :is(button, a, select, input, textarea, summary, [tabindex], .card, .tile):focus-visible { outline: 2px solid var(--gold) !important; outline-offset: 2px !important; }
html.soft .views { background: var(--bg2); border-bottom: 1px solid var(--border-subtle); }
html.soft .views a { border: 0; border-bottom: 3px solid transparent; border-radius: 0; font-size: 15px; color: var(--dim); }
html.soft .views a:hover { background: none; color: var(--ink); }
html.soft .views a.on { color: var(--ink); border-bottom-color: var(--gold); }
html.soft .views a.nav-create { border: 1px solid var(--border-strong); border-radius: calc(var(--radius) * 0.75); min-height: 34px; font-size: 13px; color: var(--ink); background: var(--tile); }
html.soft .views a.nav-create:hover { background: var(--tile2); border-color: var(--gold); color: var(--ink); }
html.soft .views a.nav-create.on { background: var(--accent-fill); border-color: var(--accent-fill); color: var(--on-accent); }
html.soft .tier2-bar { background: color-mix(in srgb, var(--bg) 45%, var(--bg2)); border: 1px solid var(--border-subtle); border-radius: var(--radius); }
html.soft .pill-subtabs { background: var(--bg); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.9); }
html.soft .sub-pill.on { background: var(--tile2); border-color: var(--border-strong); color: var(--ink); box-shadow: 0 1px 2px color-mix(in srgb, var(--shadow) 20%, transparent); }
html.soft.host-light .tier2-bar { background: color-mix(in srgb, var(--bg) 60%, var(--tile)); }
html.soft.host-light .pill-subtabs { background: color-mix(in srgb, var(--bg2) 85%, var(--bg)); }
html.soft.host-light .sub-pill.on { background: var(--tile); border-color: var(--border-strong); box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08); }
:is(.face, .wface):has(> svg.creature) { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; padding: 0; overflow: hidden; box-sizing: border-box; background: var(--tile2); border: 0; border-radius: 22%; box-shadow: none; }
:is(.face, .wface) > svg.creature { display: block; width: 100%; height: 100%; min-width: 0; min-height: 0; max-width: 100%; max-height: 100%; box-sizing: border-box; }

`;
