export const STYLE_TOKENS_AND_BASE = `/* OpenClaw Native base: the values every skin starts from before applySkin() runs. Bundled/system fonts only (panel invariant: no external assets). */
:root {
  --bg: #0e1015;
  --bg2: #13151b;
  --ink: #f4f4f5;
  --ink-body: var(--ink);
  --dim: #8b8b94;
  --gold: #ff5c5c;
  --accent: var(--gold);
  --hot: #ff7070;
  --cyan: #14b8a6;
  --lime: #22c55e;
  --red: #f87171;
  --orange: #f59e0b;
  --metric-good: var(--lime);
  --metric-warn: var(--orange);
  --metric-bad: var(--red);
  --metric-neutral: var(--ink);
  --link: color-mix(in srgb, var(--ink) 82%, var(--cyan));
  --shadow: #000000;
  --tile: #191c24;
  --tile2: #1f2330;
  --on-accent: #ffffff;
  --accent-fill: #d13c3c;
  --border-subtle: color-mix(in srgb, var(--ink) 10%, transparent);
  --border-strong: color-mix(in srgb, var(--ink) 18%, transparent);
  --font-display: "Instrument Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --font-content: "Instrument Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace;
  /* Geometry: applySkin() overrides every one of these per skin (skins.ts's resolveSkinShape); the
     values here match OpenClaw Native, so the page reads right before that script runs. */
  --radius: 8px;
  --border-scale: 0.5;
  --density-scale: 1.4;
  --case-transform: none;
  --case-tracking-scale: 0;
  --shadow-hard-scale: 0;
  /* Second layer of every converted box-shadow (see below): "none" is only legal as a whole
     box-shadow value, never as one item in a comma list, so the inactive state is an invisible
     real shadow instead — 0 offset, 0 blur, transparent. */
  --shadow-soft: 0 4px 16px rgba(0,0,0,.3);
  --tile-bevel: none;
  --anim-blink: none;
  --anim-pulse: none;
  --anim-victory-shake: none;
  --anim-bob: none;
  --radius-panel: var(--radius);
}
html:not(.openclaw-native) {
  --on-accent: #2a1c00;
  --accent: var(--gold);
  --accent-fill: var(--gold);
  --metric-good: var(--lime);
  --metric-warn: var(--orange);
  --metric-bad: var(--red);
  --metric-neutral: var(--ink);
  --link: color-mix(in srgb, var(--ink) 82%, var(--cyan));
  --font-content: "Nunito", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
}
html.openclaw-native.host-light {
  --metric-good: #15803d;
  --metric-warn: #b45309;
  --metric-bad: #b91c1c;
  --metric-neutral: var(--ink);
  --link: color-mix(in srgb, var(--ink) 86%, #0f766e);
}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--bg); color: var(--ink-body); }
/* Under a host theme, body copy takes its text color and headings keep the strong one. */
:where(html.openclaw-native) :where(h1, h2, h3, h4) { color: var(--ink); }
body {
  font-family: var(--font-content);
  font-weight: 500;
  font-size: 15px;
  letter-spacing: 0;
  text-transform: none;
  line-height: 1.5;
  min-height: 100vh;
  position: relative;
  background: var(--bg);
}
html:not(.openclaw-native) body {
  background:
    radial-gradient(ellipse at 50% 0%, color-mix(in srgb, var(--orange) 16%, transparent), transparent 60%),
    var(--bg);
}
/* DISPLAY tier: the pixel face, only for the JOURNEY percent and the victory banner, always 20px or larger.
   Every other label is the CONTENT face at 700, no case change, no tracking. */
.jpct,
#victory .v-title {
  font-family: var(--font-display);
  font-weight: 500;
  letter-spacing: calc(0.06em * var(--case-tracking-scale));
  text-transform: var(--case-transform);
  text-shadow: none;
}
nav.views a,
.btn,
.tag,
table.hs th,
.unavail,
#view-select .rail .item,
#view-select .tile .name,
#view-select .card .who .n,
#view-select .tile.sel::before,
#view-fight .card .name,
#view-cabinet .dtabs .tab,
#view-library .lib-strip .item,
#drawer .grid.arche-grid .tile .name {
  font-family: var(--font-content);
  font-weight: 700;
  letter-spacing: 0;
  text-transform: none;
}
/* CRT scanlines + vignette — only for skins that opt in via flags.scanlines (applySkin() toggles
   this class on <html>); no assets, no image, pure gradients. */
.scanlines body::after {
  content: ""; position: fixed; inset: 0; pointer-events: none; z-index: 50; mix-blend-mode: multiply;
  background:
    repeating-linear-gradient(0deg, rgba(0,0,0,0.22) 0 2px, transparent 2px 4px),
    radial-gradient(ellipse at center, transparent 60%, rgba(0,0,0,0.55) 100%);
}
.wrap { width: 100%; max-width: 1360px; margin: 0 auto; padding: 24px 24px 56px; }
@media (max-width: 800px) { .wrap { padding: 16px 16px 40px; } }
.marquee { display: flex; align-items: center; flex-wrap: wrap; gap: 0; margin: 0; min-height: 0; }
.marquee .small, .marquee .big, #squad-switch { display: none; }
.marquee .blink { margin-left: auto; color: var(--cyan); animation: var(--anim-blink) 1s steps(2, start) infinite; }
@keyframes blink { to { visibility: hidden; } }
.panel {
  background: var(--tile); border: calc(2px * var(--border-scale)) solid var(--tile2); box-shadow: var(--shadow-soft);
  padding: 16px 18px; margin-bottom: 16px; position: relative; border-radius: var(--radius-panel);
}
.panel h2 {
  margin: 0 0 12px; padding: 0 0 8px; color: var(--gold); border-bottom: calc(1px * var(--border-scale)) solid var(--gold);
  font-family: var(--font-content); font-weight: 700; text-transform: none;
  font-size: 16px; letter-spacing: 0;
}
.bar { height: 14px; background: var(--tile2); border: calc(2px * var(--border-scale)) solid var(--ink); position: relative; }
.bar i {
  display: block; height: 100%; background: linear-gradient(90deg, var(--lime), #b8ff6c);
  box-shadow: inset 0 calc(-4px * var(--shadow-hard-scale)) 0 rgba(0,0,0,0.25);
  background-size: 8px 100%;
}
.bar.hot i { background: linear-gradient(90deg, var(--gold), var(--orange)); }
.bar.ko i { background: repeating-linear-gradient(90deg, var(--red) 0 6px, #8a1010 6px 8px); }
.bar.cyan i { background: linear-gradient(90deg, var(--cyan), #9ff5ff); }
.stat { display: grid; grid-template-columns: 110px 1fr 60px; gap: 8px; align-items: center; margin: 5px 0; }
.stat .v { text-align: right; color: var(--gold); }
.ko { color: var(--red); text-shadow: 2px 2px 0 var(--shadow); }
.ok { color: var(--lime); }
.warn { color: var(--orange); }
.dim { color: var(--dim); }
.gold { color: var(--gold); }
.cyan { color: var(--cyan); }
.hot { color: var(--hot); }
.tag { display: inline-block; padding: calc(1px * var(--density-scale)) calc(6px * var(--density-scale)); border: calc(2px * var(--border-scale)) solid currentColor; font-size: 12px; margin-right: 4px; }
.badge { display: inline-block; padding: 1px 6px; border-radius: var(--radius); font-size: 0.8em; background: var(--tile); color: var(--ink); }
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 44px; padding: calc(6px * var(--density-scale)) calc(16px * var(--density-scale)); background: var(--gold); color: var(--bg); border: calc(2px * var(--border-scale)) solid var(--ink);
  box-shadow: calc(3px * var(--shadow-hard-scale)) calc(3px * var(--shadow-hard-scale)) 0 var(--shadow), var(--shadow-soft); font-size: 15px; cursor: pointer; border-radius: var(--radius); transition: transform 0.1s, filter 0.1s, border-color 0.1s;
}
.btn:hover:not(:disabled) { filter: brightness(1.1); transform: translate(-1px, -1px); }
.btn.ghost:hover:not(:disabled) { border-color: var(--gold); color: var(--gold); }
:where(button, a, select, input, textarea, summary, [tabindex]):focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
button.btn { font-family: var(--font-content); font-weight: 700; letter-spacing: 0; text-transform: none; line-height: inherit; }
button.btn:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
.btn.ghost { background: transparent; color: var(--ink); }
.btn.danger { background: var(--red); color: var(--ink); }
/* The Existing-agent form's "Advanced: create a new agent instead" escape hatch: a text link,
   so it reads as the minor path back to the Who-step tiles. */
.btn.link { background: none; border: none; box-shadow: none; padding: calc(4px * var(--density-scale)) 0; color: var(--cyan); text-decoration: underline; }
.stage-actions { display: flex; gap: 8px; flex-wrap: wrap; margin: 8px 0; }
.stage-actions select {
  font-family: var(--font-content); font-weight: 700; letter-spacing: 0; text-transform: none;
  background: var(--gold); color: var(--bg);
  border: calc(2px * var(--border-scale)) solid var(--ink); box-shadow: calc(3px * var(--shadow-hard-scale)) calc(3px * var(--shadow-hard-scale)) 0 var(--shadow), var(--shadow-soft); font-size: 12px; padding: calc(4px * var(--density-scale)) calc(8px * var(--density-scale)); cursor: pointer; border-radius: var(--radius);
}
.stage-actions select:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
/* Member face: emoji text, an avatar <img> the loader fills, or a first-letter initial. Scoped
   sizing lives with each context below; this rule alone governs how a loaded avatar image fits
   its box, everywhere a .face appears. */
.face img { width: 100%; height: 100%; object-fit: cover; }
/* Gates loadAvatars()'s canvas-quantize path (pixelateBlob() checks this class on
   document.documentElement) and the CSS fallback below on one flag: only a skin whose
   flags.pixelate is true gets the 16-bit look, including on the quantized data URL that pipeline
   produces. */
.pixelate .face img { image-rendering: pixelated; }
table.hs { width: 100%; border-collapse: collapse; font-size: 12px; }
table.hs th { text-align: left; color: var(--hot); font-size: 12px; padding: calc(3px * var(--density-scale)) calc(6px * var(--density-scale)); border-bottom: calc(2px * var(--border-scale)) solid var(--hot); }
table.hs td { padding: calc(4px * var(--density-scale)) calc(6px * var(--density-scale)); border-bottom: calc(1px * var(--border-scale)) dashed var(--border-subtle); vertical-align: top; }
table.hs td.title { text-transform: none; letter-spacing: 0; font-weight: 400; color: var(--ink); }
.foot { margin-top: 12px; color: var(--dim); font-size: 12px; display: flex; gap: 14px; flex-wrap: wrap; }

`;
