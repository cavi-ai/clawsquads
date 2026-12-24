export const STYLE_JOURNEY = `/* journey — the road. Skin tokens only; one stage that scrolls sideways under a pinned sky. */
#view-journey { min-width: 0; overflow-x: clip; }
.jmap { min-width: 0; }
.jhud { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; margin-bottom: 16px; }
.jbar { position: relative; flex: 1 1 320px; min-width: 200px; height: 14px; overflow: hidden; background: var(--tile2); border-radius: min(999px, calc(var(--radius) * 100)); }
.jbar i { display: block; height: 100%; border-radius: inherit; background: linear-gradient(90deg, var(--lime), var(--gold)); transition: width 0.4s ease-out; }
.jpct { flex: none; min-width: 3ch; font-family: var(--font-content); font-variant-numeric: tabular-nums; font-size: 22px; font-weight: 800; line-height: 1; text-align: right; color: var(--ink); }
.jpills { display: flex; flex-wrap: wrap; gap: 8px; }
.jpills .pill, html.soft .jpills .pill { gap: 8px; padding: 6px 12px; border: 0; border-radius: min(999px, calc(var(--radius) * 100)); background: var(--tile2); font-size: 13px; font-weight: 700; color: var(--ink); }
.jpills .jico { width: 16px; height: 16px; }
.jico { display: block; flex: none; --jc: var(--dim); }
.jico.t-cyan { --jc: var(--cyan); }
.jico.t-orange { --jc: var(--orange); }
.jico.t-red { --jc: var(--red); }
.jico .a-line { stroke-width: 1.5; }
.jstill .jreplay { display: none; }
.jlayout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-items: start; }
.jstage { min-width: 0; }
.jtabs { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; padding-bottom: 2px; }
.jtab { position: relative; flex: 1 1 200px; min-width: 170px; display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: baseline; gap: 2px 8px; padding: 8px 12px 11px; overflow: hidden; text-align: left; font: inherit; color: var(--ink); background: var(--tile); border: calc(2px * var(--border-scale)) solid transparent; border-radius: var(--radius); cursor: pointer; appearance: none; }
.jtab.on { background: var(--tile2); border-color: var(--cyan); }
.jtab:hover { border-color: var(--gold); }
.jtab:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
.jwnum { font-size: 12px; font-weight: 700; color: var(--dim); white-space: nowrap; }
.jtab.on .jwnum { color: var(--cyan); }
.jtab.won .jwnum { color: var(--gold); }
.jwname { font-family: var(--font-content); font-weight: 800; font-size: 16px; color: var(--ink); text-transform: none; line-height: 1.25; overflow-wrap: anywhere; white-space: normal; }
.jwprog { grid-column: 1 / -1; font-size: 13px; color: var(--dim); }
.jtbar { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; background: color-mix(in srgb, var(--ink) 10%, transparent); }
.jtbar i { display: block; height: 100%; background: linear-gradient(90deg, var(--lime), var(--gold)); }
.jstrip { max-width: 100%; overflow-x: auto; overflow-y: hidden; min-height: 440px; background: var(--bg2); border: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); border-radius: calc(var(--radius) * 1.25); scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--ink) 28%, transparent) transparent; }
.jtrack { position: relative; min-width: 100%; overflow: clip; background: var(--bg2); }
.jscene { position: sticky; left: 0; top: 0; height: 100%; z-index: 0; overflow: clip; pointer-events: none; }
.jscene svg { position: absolute; left: 0; top: 0; }
.jscene .star { position: absolute; width: 2px; height: 2px; background: var(--ink); }
.jlayer { will-change: transform; }
.jl-far { fill: color-mix(in srgb, var(--tile2) 62%, var(--bg)); }
.jl-mid { fill: color-mix(in srgb, var(--bg) 70%, var(--tile)); }
.jmoon { position: absolute; right: 9%; top: 30px; width: 44px; height: 44px; border-radius: 50%; background: color-mix(in srgb, var(--gold) 28%, var(--ink)); box-shadow: 0 0 34px 6px color-mix(in srgb, var(--gold) 34%, transparent); }
.jshoot { position: absolute; left: 16%; top: 11%; width: 72px; height: 2px; background: linear-gradient(90deg, transparent, var(--ink)); opacity: 0; transform: rotate(18deg); }
.jfly { position: absolute; width: 3px; height: 3px; border-radius: 50%; background: var(--gold); box-shadow: 0 0 6px 1px var(--gold); opacity: 0; }
.jground, .jroads, .jcamp { position: absolute; left: 0; top: 0; pointer-events: none; }
.jground { z-index: 1; }
.jground .tufts { fill: var(--ink); opacity: 0.12; }
.jroads { z-index: 1; overflow: visible; }
.jglow { fill: none; stroke: var(--gold); stroke-width: 28; stroke-linecap: round; opacity: 0; }
.jedge { fill: none; stroke: var(--shadow); stroke-width: 20; stroke-linecap: round; opacity: 0.55; }
.jbody { fill: none; stroke: color-mix(in srgb, var(--dim) 60%, var(--bg)); stroke-width: 14; stroke-linecap: round; }
.jdash { fill: none; stroke: var(--ink); stroke-width: 2; stroke-linecap: round; stroke-dasharray: 2 12; opacity: 0.35; }
.jseg.walked .jglow { opacity: 0.16; }
.jseg.walked .jbody { stroke: var(--gold); }
.jseg.walked .jdash { stroke: var(--bg); stroke-dasharray: 8 8; opacity: 0.5; }
.jcamp { height: 100%; z-index: 2; }
.jtent, .jfire { position: absolute; }
.jtent svg, .jfire svg { display: block; overflow: visible; }
.jfire::after { content: ""; position: absolute; left: 50%; top: 50%; width: 140px; height: 140px; margin: -70px 0 0 -70px; border-radius: 50%; background: radial-gradient(circle, color-mix(in srgb, var(--orange) 42%, transparent) 0%, transparent 66%); z-index: -1; }
.c-tent { fill: color-mix(in srgb, var(--orange) 72%, var(--bg)); }
.c-tent2 { fill: color-mix(in srgb, var(--orange) 44%, var(--bg)); }
.c-log { fill: color-mix(in srgb, var(--orange) 30%, var(--shadow)); }
.jnode, .jgate, .jsummit { --jc: var(--dim); }
.jnode.active, .jgate.active { --jc: var(--cyan); }
.jnode.cleared, .jgate.cleared, .jsummit.won { --jc: var(--gold); }
.jnode.blocked { --jc: var(--red); }
.jnode.rp-wait { --jc: var(--dim); }
.jnode { position: absolute; z-index: 3; padding: 0; margin: 0; appearance: none; background: none; border: 0; color: var(--ink); font: inherit; cursor: pointer; }
.jnode:focus-visible { outline: 3px solid var(--cyan); outline-offset: 4px; }
.jpad { display: block; width: 100%; height: 100%; transition: transform 0.15s ease-out; }
.jnode:hover .jpad { transform: translateY(-3px); }
.jnode.ahead .jpad, .jnode.rp-wait .jpad { opacity: 0.8; }
.jnode.rp-wait .jmedal { opacity: 0; }
.jart { display: block; width: 100%; height: 100%; overflow: visible; }
.a-main { fill: var(--jc); }
.a-deep { fill: color-mix(in srgb, var(--jc) 58%, var(--shadow)); }
.a-ink { fill: var(--ink); }
.a-dark { fill: var(--bg); }
.a-post { fill: color-mix(in srgb, var(--ink) 52%, var(--bg)); }
.a-mound { fill: color-mix(in srgb, var(--tile2) 78%, var(--ink)); }
.a-shade { fill: var(--shadow); opacity: 0.45; }
.a-line { fill: none; stroke: var(--jc); stroke-width: 2.5; stroke-linecap: round; }
.a-cut { fill: none; stroke: var(--bg); stroke-width: 2; stroke-linecap: round; opacity: 0.55; }
.a-ray { fill: none; stroke: var(--gold); stroke-width: 2; stroke-linecap: round; opacity: 0.5; }
.a-bush { fill: color-mix(in srgb, var(--lime) 26%, var(--bg)); }
.a-bush2 { fill: color-mix(in srgb, var(--lime) 38%, var(--bg)); }
.a-eye { fill: var(--hot); }
.a-glow { fill: var(--gold); }
.a-flame { fill: var(--orange); }
.a-flame2 { fill: var(--gold); }
.a-num { fill: var(--bg); font-family: var(--font-content); font-size: 13px; font-weight: 800; }
.jwave, .jflame { transform-box: fill-box; }
.jwave { transform-origin: left center; }
.jflame { transform-origin: center bottom; }
.jnode.active::before { content: ""; position: absolute; left: 50%; bottom: -2px; width: 84px; height: 22px; margin-left: -42px; border: 2px solid var(--cyan); border-radius: 50%; opacity: 0.5; pointer-events: none; }
.jaura { position: absolute; left: 50%; top: 50%; width: 170%; height: 170%; margin: -85% 0 0 -85%; border-radius: 50%; background: radial-gradient(circle, var(--red) 0%, transparent 62%); opacity: 0.3; z-index: -1; pointer-events: none; }
.jmedal { position: absolute; left: 100%; top: -14px; margin-left: -22px; filter: drop-shadow(0 2px 0 var(--shadow)); pointer-events: none; }
.jarrow { position: absolute; left: 50%; top: -24px; margin-left: -11px; z-index: 5; pointer-events: none; }
.jtext { position: absolute; z-index: 1; top: 100%; left: 50%; width: 170px; margin: 4px 0 0 -85px; display: flex; flex-direction: column; align-items: center; gap: 4px; text-align: center; }
.jlabel { display: block; max-width: 100%; padding: 2px 10px; font-size: 13px; font-weight: 700; line-height: 1.25; color: var(--ink); background: color-mix(in srgb, var(--bg) 78%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); text-shadow: none; }
.jl { display: block; }
.jnode.ahead .jlabel { color: var(--dim); }
.jtext .pill, html.soft .jtext .pill { padding: 2px 4px; border: 0; background: none; font-size: 13px; font-weight: 700; color: var(--ink); }
.jtext .pill i, html.soft .jtext .pill i { background: var(--dim); }
.jtext .pill.cyan i, html.soft .jtext .pill.cyan i { background: var(--cyan); }
.jtext .pill.ok i, html.soft .jtext .pill.ok i { background: var(--lime); }
.jtext .pill.ko i, html.soft .jtext .pill.ko i { background: var(--hot); }
.jtext .pill.warn i, html.soft .jtext .pill.warn i { background: var(--gold); }
.jhp { display: flex; align-items: center; gap: 6px; padding: 2px 8px; font-size: 12px; font-weight: 700; color: var(--ink); background: color-mix(in srgb, var(--bg) 78%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); white-space: nowrap; }
.jhp-bar { flex: none; width: 44px; height: 6px; overflow: hidden; background: color-mix(in srgb, var(--ink) 20%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); }
.jhp-bar i { display: block; height: 100%; background: var(--red); }
.jwhochip { display: flex; align-items: center; gap: 4px; max-width: 100%; padding: 2px 8px 2px 3px; font-size: 12px; color: var(--dim); background: color-mix(in srgb, var(--bg) 78%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); }
.jwhochip .face.avatar { width: 20px; height: 20px; font-size: 12px; flex: none; animation: none; border-width: 1px; box-shadow: none; }
.jwhoname { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.jgate, .jsummit { position: absolute; z-index: 2; pointer-events: none; }
.jgate { width: 84px; height: 96px; }
.jsummit { width: 96px; height: 112px; }
.jgate.ahead .jart { opacity: 0.8; }
.jgtext { position: absolute; top: 100%; left: 50%; width: 170px; margin: 6px 0 0 -85px; display: flex; flex-direction: column; align-items: center; gap: 2px; text-align: center; }
.jsummit .jgtext { margin-top: -22px; }
.jgname { max-width: 100%; padding: 2px 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 800; color: var(--ink); background: color-mix(in srgb, var(--bg) 78%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); }
.jgprog { padding: 1px 8px; font-size: 12px; color: var(--dim); background: color-mix(in srgb, var(--bg) 78%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); }
.jconf { position: absolute; z-index: 6; width: 0; height: 0; pointer-events: none; }
.jconf i { position: absolute; width: 6px; height: 6px; }
.jspark { position: absolute; left: -40px; top: -40px; z-index: 6; width: 12px; height: 12px; border-radius: 50%; background: var(--gold); box-shadow: 0 0 14px 4px var(--gold); pointer-events: none; }
.jside { margin-bottom: 0; }
.jwho { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 8px; }
.jwho li { min-width: 0; --jr: var(--dim); }
.jwho li.jr-run { --jr: var(--cyan); }
.jwho li.jr-review { --jr: var(--gold); }
.jwho li.jr-stop { --jr: var(--red); }
.jwho li.jr-done { --jr: var(--lime); }
.jrow { display: flex; align-items: center; gap: 10px; width: 100%; height: 100%; padding: 8px 10px; text-align: left; font: inherit; color: var(--ink); background: var(--tile2); border: calc(2px * var(--border-scale)) solid transparent; border-radius: var(--radius); box-shadow: inset 3px 0 0 var(--jr); appearance: none; }
button.jrow { cursor: pointer; }
button.jrow:hover { border-color: var(--gold); }
button.jrow:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
.jrow-main { display: flex; flex-direction: column; min-width: 0; }
.jrow-name { font-family: var(--font-content); font-weight: 700; font-size: 13px; text-transform: none; }
.jrow-card { font-size: 12px; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.jrow-do { font-size: 12px; color: var(--dim); overflow-wrap: anywhere; }
.guard-badge { position: absolute; left: -8px; top: 0; z-index: 6; display: flex; align-items: center; justify-content: center; gap: 2px; min-width: 22px; height: 22px; padding: 0 5px; font-size: 12px; font-weight: 800; line-height: 1; color: var(--bg); background: var(--gold); border-radius: min(999px, calc(var(--radius) * 100)); }
.guard-badge svg { flex: none; }
.jempty p { margin: 0 0 10px; }
.stale { border-color: var(--orange); }
.jmotion .jscene .star.tw { animation: camp-twinkle 3s ease-in-out infinite alternate; }
.jmotion .jshoot { animation: jshoot 13s ease-in infinite; }
.jmotion .jfly { animation: jfly 6s ease-in-out infinite; }
.jmotion .jflame { animation: jflick 0.7s ease-in-out infinite alternate; }
.jmotion .jaura { animation: var(--anim-pulse) 1.6s ease-in-out infinite; }
.jmotion .jarrow { animation: jbounce 0.6s ease-in-out infinite alternate; }
.jmotion .jnode.active::before { animation: jring 1.6s ease-out infinite; }
.jmotion .jnode.active .jwave { animation: jwave 1.1s ease-in-out infinite alternate; }
.jmotion .jnode.enemy.blocked .jpad { animation: jwiggle 0.45s ease-in-out infinite alternate; }
.jmotion .jnode.fresh.blocked { animation: var(--anim-victory-shake) 0.09s steps(1) 4 alternate; }
.jmotion .jnode.rp-pop .jpad, .jmotion .jnode.jlit .jpad { animation: jpop 0.6s cubic-bezier(0.2, 1.6, 0.4, 1) both; }
.jmotion .jconf i { animation: jconf 0.9s ease-out both; }
.jmotion .jstrip.jflash .jtrack::after { content: ""; position: absolute; inset: 0; z-index: 7; background: var(--ink); pointer-events: none; animation: jflash 0.7s ease-out both; }
@keyframes pulse { 0%, 100% { opacity: 0.2; transform: scale(0.9); } 50% { opacity: 0.55; transform: scale(1.08); } }
@keyframes jbounce { to { transform: translateY(8px); } }
@keyframes jbob { 0% { transform: translateY(0); } 100% { transform: translateY(-4px); } }
@keyframes jring { from { transform: scale(0.55); opacity: 0.8; } to { transform: scale(1.3); opacity: 0; } }
@keyframes jwave { from { transform: skewY(-5deg); } to { transform: skewY(5deg); } }
@keyframes jwiggle { from { transform: rotate(-5deg); } to { transform: rotate(5deg); } }
@keyframes jflick { from { transform: scale(1, 1); } to { transform: scale(0.9, 1.12); } }
@keyframes jpop { 0% { transform: scale(0.7); } 60% { transform: scale(1.2); } 100% { transform: scale(1); } }
@keyframes jfly { 0%, 100% { opacity: 0; transform: translate(0, 0); } 30% { opacity: 0.9; } 60% { opacity: 0.5; transform: translate(14px, -18px); } 80% { opacity: 0.9; } }
@keyframes jshoot { 0%, 92% { opacity: 0; transform: translate(0, 0) rotate(18deg); } 94% { opacity: 0.9; } 100% { opacity: 0; transform: translate(220px, 72px) rotate(18deg); } }
@keyframes jconf { from { transform: translate(0, 0); opacity: 1; } to { transform: translate(var(--dx), calc(var(--dy) + 70px)); opacity: 0; } }
@keyframes jflash { from { opacity: 0.6; } to { opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  .jscene .star.tw, .jshoot, .jfly, .jflame, .jaura, .jarrow, .jnode, .jnode::before, .jwave, .jpad, .jconf i, .jtrack::after { animation: none !important; }
  .jhero, .jpad, .jbar i { transition: none; }
}

`;
