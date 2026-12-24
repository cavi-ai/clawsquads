export const STYLE_JOURNEY_BATTLE = `/* journey battle — fighters, foes, effects, the boss bar, the party stats and the battle log. Skin tokens only. */
.jarena { position: relative; min-width: 0; }
.jbosshud { position: absolute; z-index: 5; left: 50%; top: 12px; transform: translateX(-50%); display: flex; align-items: center; gap: 10px; max-width: calc(100% - 24px); padding: 6px 14px; white-space: nowrap; background: color-mix(in srgb, var(--bg) 82%, transparent); border: 1px solid color-mix(in srgb, var(--red) 55%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); pointer-events: none; }
.jbh-tag { display: flex; flex: none; align-items: center; gap: 5px; font-size: 12px; font-weight: 800; color: var(--red); }
.jbh-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; font-size: 13px; font-weight: 800; color: var(--ink); }
.jbh-bar { display: flex; flex: 0 1 auto; min-width: 0; gap: 3px; }
.jbh-bar i { width: 20px; min-width: 0; height: 8px; border-radius: calc(var(--radius) * 0.15); background: color-mix(in srgb, var(--ink) 18%, transparent); }
.jbh-bar i.on { background: linear-gradient(180deg, var(--hot), var(--red)); box-shadow: 0 0 8px color-mix(in srgb, var(--red) 55%, transparent); }
.jbh-left { flex: none; font-size: 12px; color: var(--dim); }
.jico.t-gold { --jc: var(--gold); }
.jico.t-lime { --jc: var(--lime); }
.jico .a-thin { fill: none; stroke: var(--jc); stroke-width: 1; stroke-linecap: round; }
.jnode.review { --jc: var(--gold); }
.jfoe { transform-box: fill-box; transform-origin: center bottom; }
.jfoehp .jhp-bar i { background: linear-gradient(90deg, var(--cyan), var(--lime)); }
.jhero { position: absolute; z-index: 4; width: 64px; height: 96px; pointer-events: none; transition: opacity 0.25s ease-out; --hc: var(--cyan); }
.jhero.rp-off { opacity: 0; }
.jplate { position: absolute; left: 50%; top: 0; transform: translateX(-50%); max-width: 104px; padding: 0 7px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 700; line-height: 16px; color: var(--ink); background: color-mix(in srgb, var(--bg) 84%, transparent); border: 1px solid color-mix(in srgb, var(--hc) 70%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); }
.jhero.lead .jplate { border-color: var(--gold); box-shadow: 0 0 8px color-mix(in srgb, var(--gold) 40%, transparent); }
.jh-flip { position: absolute; left: 0; top: 18px; width: 64px; height: 78px; }
.jhero.left .jh-flip { transform: scaleX(-1); }
.jh-rig { position: absolute; left: 0; top: 0; width: 64px; height: 78px; transform-origin: 50% 94%; }
.jh-body { position: absolute; left: 0; top: 0; width: 64px; height: 78px; overflow: visible; }
.jh-head { position: absolute; left: 14px; top: 0; display: grid; place-items: center; width: 36px; height: 36px; overflow: hidden; font-size: 20px; line-height: 1; color: var(--bg); background: color-mix(in srgb, var(--hc) 34%, var(--tile2)); border: 2px solid var(--hc); border-radius: 34%; box-shadow: 0 2px 0 var(--shadow); }
.jh-head svg, .jh-head img { width: 100%; height: 100%; padding: 3px; object-fit: cover; }
.jh-head img { padding: 0; }
.jhero.left .jh-head { transform: scaleX(-1); }
.h-shadow { fill: var(--shadow); opacity: 0.5; }
.h-tunic { fill: var(--hc); }
.h-belt { fill: color-mix(in srgb, var(--hc) 45%, var(--shadow)); }
.h-cape { fill: color-mix(in srgb, var(--hc) 52%, var(--shadow)); }
.h-leg { fill: color-mix(in srgb, var(--ink) 34%, var(--bg)); }
.h-boot { fill: color-mix(in srgb, var(--hc) 38%, var(--shadow)); }
.h-arm { fill: color-mix(in srgb, var(--hc) 76%, var(--ink)); }
.h-arm2 { fill: color-mix(in srgb, var(--hc) 58%, var(--shadow)); }
.h-steel { fill: color-mix(in srgb, var(--ink) 88%, var(--cyan)); }
.h-gold { fill: var(--gold); }
.h-wood { fill: color-mix(in srgb, var(--orange) 58%, var(--shadow)); }
.h-orb { fill: var(--hc); filter: drop-shadow(0 0 4px var(--hc)); }
.h-shield { fill: color-mix(in srgb, var(--ink) 72%, var(--hc)); }
.h-boss { fill: var(--hc); }
.h-bow { fill: none; stroke: color-mix(in srgb, var(--orange) 58%, var(--shadow)); stroke-width: 3; stroke-linecap: round; }
.h-string { fill: none; stroke: var(--ink); stroke-width: 1; opacity: 0.7; }
.jh-leg, .jh-arm { transform-box: view-box; }
.jh-leg-a { transform-origin: 27.5px 55px; }
.jh-leg-b { transform-origin: 36.5px 55px; }
.jh-arm { transform-origin: 42px 36px; transform: rotate(-24deg); }
.jhero.c-bow .jh-arm { transform: rotate(-40deg); }
.jhero.s-fight .jh-arm { transform: rotate(-58deg); }
.jhero.s-fight.c-bow .jh-arm { transform: rotate(-88deg); }
.jhero.s-stunned .jh-arm { transform: rotate(16deg); }
.jhero.s-rest .jh-arm { transform: rotate(-66deg); }
.jhero.c-staff .jh-arm { transform: rotate(-82deg); }
.jhero.s-stunned.c-staff .jh-arm { transform: rotate(-60deg); }
.jhero.s-stunned .jh-rig { transform: rotate(-14deg); }
.jhero.s-rest .jh-rig { transform: translateY(13px); }
.jhero.s-rest .jh-leg { transform: rotate(-78deg); }
.jhero.s-rest .h-shadow { opacity: 0; }
.jh-emote { position: absolute; left: 50%; top: -24px; z-index: 2; pointer-events: none; }
.e-bang { width: 20px; height: 20px; margin-left: -10px; display: grid; place-items: center; font-size: 14px; font-weight: 800; line-height: 1; color: var(--bg); background: var(--gold); border-radius: 50%; box-shadow: 0 0 10px color-mix(in srgb, var(--gold) 70%, transparent); }
.e-stars { top: -15px; width: 44px; height: 12px; margin-left: -22px; }
.e-stars i { position: absolute; left: 50%; top: 0; margin-left: -6px; font-style: normal; font-size: 12px; line-height: 12px; color: var(--gold); }
.e-stars i:nth-child(1) { transform: translateX(-16px); }
.e-stars i:nth-child(3) { transform: translateX(16px); }
.e-zz { top: 14px; width: 24px; height: 20px; margin-left: 24px; }
.e-zz i { position: absolute; left: 0; bottom: 0; font-style: normal; font-size: 12px; font-weight: 800; line-height: 1; color: var(--dim); }
.e-zz i:nth-child(2) { left: 9px; bottom: 9px; opacity: 0.7; }
.jfx { position: absolute; left: 0; top: 0; width: 100%; height: 100%; z-index: 6; overflow: visible; pointer-events: none; }
.jfx > span { position: absolute; }
.jslash { width: 72px; height: 72px; margin: -36px 0 0 -36px; opacity: 0; transform: scaleX(var(--sx, 1)); }
.jslash.big { width: 104px; height: 104px; margin: -52px 0 0 -52px; }
.jslash svg { display: block; width: 100%; height: 100%; overflow: visible; }
.jslash path { fill: var(--ink); filter: drop-shadow(0 0 6px var(--hc)); }
.jring { width: 28px; height: 28px; margin: -14px 0 0 -14px; border: 3px solid var(--hc); border-radius: 50%; opacity: 0; box-shadow: 0 0 14px 2px var(--hc); }
.jring.big { width: 44px; height: 44px; margin: -22px 0 0 -22px; }
.jward { width: 84px; height: 84px; margin: -42px 0 0 -42px; border: 3px solid var(--hc); border-radius: 50%; opacity: 0; background: radial-gradient(circle, color-mix(in srgb, var(--hc) 30%, transparent) 0%, transparent 70%); box-shadow: 0 0 18px 2px var(--hc); }
.jspk { width: 5px; height: 5px; margin: -2px 0 0 -2px; background: var(--hc); border-radius: 30%; opacity: 0; }
.jbolt { width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 50%; background: var(--ink); box-shadow: 0 0 12px 4px var(--hc); }
.jbolt.arrow { width: 26px; height: 3px; margin: -1px 0 0 -13px; border-radius: 30%; background: linear-gradient(90deg, transparent, var(--ink) 40%); box-shadow: none; }
.jfloat { z-index: 7; transform: translate(-50%, -100%); padding: 1px 9px; white-space: nowrap; font-size: 13px; font-weight: 800; color: var(--ink); background: color-mix(in srgb, var(--bg) 84%, transparent); border: 1px solid var(--dim); border-radius: min(999px, calc(var(--radius) * 100)); }
.jfloat.t-gold { color: var(--gold); border-color: var(--gold); }
.jfloat.t-cyan { color: var(--cyan); border-color: var(--cyan); }
.jbelow { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 16px; align-items: start; }
.jbelow > .panel { margin-bottom: 0; }
.jbelow > .panel:only-child { grid-column: 1 / -1; }
@media (max-width: 980px) { .jbelow { grid-template-columns: minmax(0, 1fr); } }
.jport { position: relative; flex: none; display: block; }
.jport .face.avatar.sm { width: 40px; height: 40px; font-size: 21px; border-color: var(--hc); background: color-mix(in srgb, var(--hc) 34%, var(--tile)); }
.jlv { position: absolute; left: 50%; bottom: -7px; transform: translateX(-50%); padding: 0 5px; white-space: nowrap; font-size: 12px; font-weight: 800; line-height: 14px; color: var(--bg); background: var(--hc); border-radius: min(999px, calc(var(--radius) * 100)); }
.jside .jwho { grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); }
.jside .jrow { gap: 12px; padding: 10px 12px 12px; }
.jrow-stats { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin-top: 3px; font-size: 12px; color: var(--dim); }
.jrow-stats .jico { width: 13px; height: 13px; }
.jlog { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.jlog li { min-width: 0; --jr: var(--dim); }
.jlog li.jl-run { --jr: var(--cyan); }
.jlog li.jl-review { --jr: var(--gold); }
.jlog li.jl-stop { --jr: var(--red); }
.jlog li.jl-done { --jr: var(--lime); }
.jlog li.jl-guard { --jr: var(--orange); }
.jlrow { display: flex; align-items: center; gap: 9px; width: 100%; padding: 6px 10px; text-align: left; font: inherit; color: var(--ink); background: var(--tile2); border: calc(2px * var(--border-scale)) solid transparent; border-radius: var(--radius); box-shadow: inset 3px 0 0 var(--jr); appearance: none; }
button.jlrow { cursor: pointer; }
button.jlrow:hover { border-color: var(--gold); }
button.jlrow:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
.jl-text { flex: 1 1 auto; min-width: 0; font-size: 13px; overflow-wrap: anywhere; }
.jl-age { flex: none; font-size: 12px; color: var(--dim); white-space: nowrap; }
.jmotion .jhero .jh-rig { animation: jbob 1.3s ease-in-out infinite alternate; }
.jmotion .jhero.s-fight .jh-rig { animation: jbob 0.46s ease-in-out infinite alternate; }
.jmotion .jhero.s-stunned .jh-rig { animation: jdaze 1.1s ease-in-out infinite alternate; }
.jmotion .jhero.s-rest .jh-rig { animation: jdoze 2.2s ease-in-out infinite alternate; }
.jmotion .jhero.walking .jh-rig { animation: jbob 0.14s ease-in-out infinite alternate; }
.jmotion .jhero.walking .jh-leg-a { animation: jstep 0.28s ease-in-out infinite alternate; }
.jmotion .jhero.walking .jh-leg-b { animation: jstep 0.28s ease-in-out infinite alternate-reverse; }
.jmotion .jhero.lead .h-cape { animation: jcape 1.6s ease-in-out infinite alternate; transform-box: fill-box; transform-origin: right top; }
.jmotion .h-orb { animation: jorb 1.4s ease-in-out infinite alternate; }
.jmotion .e-bang { animation: jbounce 0.6s ease-in-out infinite alternate; }
.jmotion .e-stars i { animation: jorbit 1.2s ease-in-out infinite alternate; }
.jmotion .e-stars i:nth-child(2) { animation-delay: -0.8s; }
.jmotion .e-stars i:nth-child(3) { animation-delay: -1.6s; }
.jmotion .e-zz i { animation: jzz 2.4s ease-out infinite; }
.jmotion .e-zz i:nth-child(2) { animation-delay: -1.2s; }
.jmotion .jnode.active .jfoe { animation: jbreathe 1.1s ease-in-out infinite alternate; }
.jmotion .jnode.review .jfoe { animation: jbreathe 2.2s ease-in-out infinite alternate; }
.jmotion .jnode.review .a-ray { animation: jglint 1.4s ease-in-out infinite alternate; }
.jmotion .jbh-bar i.on { animation: jglint 1.2s ease-in-out infinite alternate; }
.jmotion .jslash { animation: jslash 0.34s ease-out both; }
.jmotion .jring { animation: jringout 0.44s ease-out both; }
.jmotion .jward { animation: jwardout 0.85s ease-out both; }
.jmotion .jspk { animation: jspk 0.56s ease-out both; }
.jmotion .jfloat { animation: jfloat 1.4s ease-out both; }
.jmotion .jstrip.jquake .jtrack { animation: jquake 0.3s linear both; }
@keyframes jdaze { from { transform: rotate(-14deg); } to { transform: rotate(-8deg) translateX(-2px); } }
@keyframes jdoze { from { transform: translateY(13px) scaleY(1); } to { transform: translateY(13px) scaleY(0.96); } }
@keyframes jstep { from { transform: rotate(-30deg); } to { transform: rotate(30deg); } }
@keyframes jcape { from { transform: skewX(0deg); } to { transform: skewX(7deg); } }
@keyframes jorb { from { opacity: 0.75; } to { opacity: 1; } }
@keyframes jorbit { from { transform: translateX(-16px) scale(0.7); opacity: 0.5; } to { transform: translateX(16px) scale(1.1); opacity: 1; } }
@keyframes jzz { 0% { opacity: 0; transform: translate(0, 0); } 30% { opacity: 0.9; } 100% { opacity: 0; transform: translate(8px, -14px); } }
@keyframes jbreathe { from { transform: scale(1, 1); } to { transform: scale(1.04, 0.95); } }
@keyframes jglint { from { opacity: 0.45; } to { opacity: 1; } }
@keyframes jslash { 0% { opacity: 0; transform: scaleX(var(--sx, 1)) rotate(-46deg) scale(0.6); } 30% { opacity: 1; } 100% { opacity: 0; transform: scaleX(var(--sx, 1)) rotate(30deg) scale(1.12); } }
@keyframes jringout { 0% { opacity: 0.95; transform: scale(0.4); } 100% { opacity: 0; transform: scale(2.4); } }
@keyframes jwardout { 0% { opacity: 0; transform: scale(0.6); } 25% { opacity: 1; transform: scale(1); } 100% { opacity: 0; transform: scale(1.25); } }
@keyframes jspk { 0% { opacity: 1; transform: translate(0, 0) scale(1.3); } 100% { opacity: 0; transform: translate(var(--dx), calc(var(--dy) + 22px)) scale(0.5); } }
@keyframes jfloat { 0% { opacity: 0; transform: translate(-50%, -60%); } 15% { opacity: 1; transform: translate(-50%, -100%); } 75% { opacity: 1; } 100% { opacity: 0; transform: translate(-50%, -240%); } }
@keyframes jquake { 0%, 100% { transform: translate(0, 0); } 25% { transform: translate(-3px, 1px); } 50% { transform: translate(3px, -1px); } 75% { transform: translate(-2px, 1px); } }
@media (prefers-reduced-motion: reduce) {
  .jhero *, .jfx *, .jfoe, .jbh-bar i { animation: none !important; }
  .jhero { transition: none; }
}

`;
