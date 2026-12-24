export const STYLE_JOURNEY_THEATER = `/* journey theater — the road alone on the whole tab between two bars, and the cut-ins that cross it. Skin tokens only. */
html:has(#view-journey:not([hidden]) .jtheater-on) { overflow: hidden; }
html:has(#view-journey:not([hidden]) .jtheater-on) .views, #view-journey:has(.jtheater-on) > :not(.jmap) { visibility: hidden; }
.jtheaterbtn[aria-pressed="true"] { border-color: var(--gold); color: var(--gold); }
.jtheater-on { position: fixed; inset: 0; z-index: 70; display: flex; flex-direction: column; background: var(--bg); }
.jtheater-on .jhud { flex: none; margin: 0; padding: 12px 20px; border-bottom: 1px solid color-mix(in srgb, var(--ink) 12%, transparent); }
.jth-title { flex: none; max-width: 28ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--font-content); font-size: 18px; font-weight: 800; color: var(--ink); }
.jtheater-on .jlayout { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; align-items: stretch; gap: 0; }
.jtheater-on .jstage { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.jtheater-on .jarena { flex: 1 1 auto; min-height: 0; overflow: hidden; background: var(--bg2); }
.jtheater-on .jarena::after { content: ""; position: absolute; inset: 0; z-index: 8; pointer-events: none; background: radial-gradient(ellipse at 50% 46%, transparent 58%, color-mix(in srgb, var(--shadow) 62%, transparent) 100%); }
.jtheater-on .jstrip { width: calc(100% / var(--jk, 1)); max-width: none; height: 440px; min-height: 0; transform: scale(var(--jk, 1)); transform-origin: 0 0; border: 0; border-radius: 0; scrollbar-width: none; }
.jtheater-on .jbosshud { z-index: 9; top: 18px; gap: 12px; padding: 8px 18px; }
.jtheater-on .jbh-name { font-size: 16px; }
.jtheater-on .jbh-bar i { width: 28px; height: 10px; }
.jth { flex: none; display: flex; align-items: stretch; gap: 16px; min-width: 0; padding: 12px 20px 14px; background: var(--bg); border-top: 1px solid color-mix(in srgb, var(--ink) 12%, transparent); }
.jth-party { flex: 1 1 auto; min-width: 0; display: flex; gap: 8px; overflow-x: auto; scrollbar-width: none; }
.jth-party li { flex: 0 1 270px; min-width: 170px; }
.jth-party .jrow-do { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; overflow-wrap: normal; }
.jth-party .jrow { gap: 12px; padding: 8px 12px 10px; }
.jth-log { flex: 0 1 440px; min-width: 0; justify-content: center; }
.jth-log .jlrow { padding: 4px 10px; }
.jth-log .jl-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; overflow-wrap: normal; }
@media (max-width: 980px) {
  .jtheater-on .jhud { gap: 8px; padding: 8px 12px; }
  .jtheater-on .jbar { min-width: 80px; }
  .jth { flex-direction: column; gap: 6px; max-height: 44%; overflow-y: auto; padding: 8px 12px; }
  .jth-party, .jth-log { flex: none; }
}
@media (min-width: 1600px) and (min-height: 900px) { .jtheater-on .jhud, .jtheater-on .jth, .jtheater-on .jbosshud { zoom: 1.25; } }
@media (min-width: 2200px) and (min-height: 1100px) { .jtheater-on .jhud, .jtheater-on .jth, .jtheater-on .jbosshud { zoom: 1.5; } }
.jcut { position: absolute; inset: 0; z-index: 10; display: grid; align-items: center; overflow: hidden; pointer-events: none; border-radius: calc(var(--radius) * 1.25); --cs: 1; --hc: var(--gold); --jc: var(--cyan); }
.jcut.f-enemy, .jcut.f-boss { --jc: var(--red); }
.jcut.k-ko { --jc: var(--gold); }
.jtheater-on .jcut { border-radius: 0; --cs: max(1, calc(var(--jk, 1.6) * 0.62)); }
.jcut::before { content: ""; position: absolute; inset: 0; background: color-mix(in srgb, var(--bg) 64%, transparent); }
.jcut-band { position: relative; margin: 0 -20px; display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; height: calc(132px * var(--cs)); background: color-mix(in srgb, var(--bg) 92%, transparent); box-shadow: 0 -3px 0 var(--ink), 0 3px 0 var(--ink); }
.jcut-side { position: relative; display: flex; align-items: center; gap: calc(16px * var(--cs)); height: 100%; min-width: 0; overflow: hidden; }
.jcut-side::before { content: ""; position: absolute; inset: 0; opacity: 0.28; background-image: linear-gradient(90deg, transparent, var(--ink), transparent), linear-gradient(90deg, transparent, var(--ink), transparent), linear-gradient(90deg, transparent, var(--ink), transparent); background-size: 240px 2px, 170px 1px, 300px 2px; background-repeat: repeat-x; background-position: 0 20%, 60px 56%, 120px 84%; }
.jcut-l { justify-content: flex-end; margin-right: -16px; padding: 0 calc(54px * var(--cs)) 0 calc(24px * var(--cs) + 20px); clip-path: polygon(0 0, 100% 0, calc(100% - 34px) 100%, 0 100%); background: linear-gradient(90deg, color-mix(in srgb, var(--hc) 8%, var(--bg)), color-mix(in srgb, var(--hc) 38%, var(--bg))); border-top: 3px solid var(--hc); border-bottom: 3px solid var(--hc); }
.jcut-r { justify-content: flex-start; margin-left: -16px; padding: 0 calc(24px * var(--cs) + 20px) 0 calc(54px * var(--cs)); clip-path: polygon(34px 0, 100% 0, 100% 100%, 0 100%); background: linear-gradient(270deg, color-mix(in srgb, var(--ink) 3%, var(--bg)), color-mix(in srgb, var(--ink) 16%, var(--bg))); border-top: 3px solid var(--jc); border-bottom: 3px solid var(--jc); }
.jcut.k-ko .jcut-r { background: linear-gradient(270deg, color-mix(in srgb, var(--gold) 8%, var(--bg)), color-mix(in srgb, var(--gold) 36%, var(--bg))); }
.jcut-txt { position: relative; display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.jcut-l .jcut-txt { align-items: flex-end; text-align: right; }
.jcut-name { max-width: 100%; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; font-family: var(--font-content); font-size: calc(24px * var(--cs)); font-weight: 900; line-height: 1.12; color: var(--ink); }
.jcut-sub { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: max(12px, calc(13px * var(--cs))); font-weight: 700; color: var(--dim); }
.jcut-face { position: relative; flex: none; display: grid; place-items: center; width: calc(80px * var(--cs)); height: calc(80px * var(--cs)); overflow: hidden; font-size: calc(42px * var(--cs)); line-height: 1; color: var(--bg); background: color-mix(in srgb, var(--hc) 34%, var(--tile2)); border: 3px solid var(--hc); border-radius: 30%; box-shadow: 0 4px 0 var(--shadow); }
.jcut-face svg, .jcut-face img { width: 100%; height: 100%; padding: 6px; object-fit: cover; }
.jcut-face img { padding: 0; }
.jcut-art { position: relative; flex: none; display: block; width: calc(88px * var(--cs)); height: calc(88px * var(--cs)); filter: drop-shadow(0 4px 0 var(--shadow)); }
.jcut-mid { position: relative; z-index: 1; display: grid; place-items: center; width: calc(92px * var(--cs)); height: calc(92px * var(--cs)); font-family: var(--font-content); font-size: calc(40px * var(--cs)); font-weight: 900; font-style: italic; line-height: 1; letter-spacing: -0.02em; color: var(--bg); background: var(--gold); border: 3px solid var(--ink); border-radius: 50%; box-shadow: 0 0 0 calc(6px * var(--cs)) color-mix(in srgb, var(--gold) 30%, transparent), 0 0 36px color-mix(in srgb, var(--gold) 60%, transparent); }
.jcut.k-ko .jcut-mid { width: auto; height: auto; padding: 0 calc(10px * var(--cs)); font-size: calc(76px * var(--cs)); letter-spacing: 0; color: var(--gold); background: none; border: 0; border-radius: 0; box-shadow: none; text-shadow: 0 calc(5px * var(--cs)) 0 var(--shadow), 0 0 32px color-mix(in srgb, var(--gold) 55%, transparent); }
@media (max-width: 720px) {
  .jcut, .jtheater-on .jcut { --cs: 0.74; }
  .jcut-side { gap: 6px; }
  .jcut-l { padding: 0 30px 0 28px; }
  .jcut-r { padding: 0 28px 0 30px; }
  .jcut-face, .jcut-art { width: 42px; height: 42px; }
  .jcut-name { overflow-wrap: anywhere; }
  .jcut.k-ko .jcut-mid { font-size: 40px; }
}
.jmotion .jcut::before { animation: jcutdim 2.6s ease-out both; }
.jmotion .jcut-band { animation: jcutband 2.6s linear both; }
.jmotion .jcut-l { animation: jcutl 2.6s linear both; }
.jmotion .jcut-r { animation: jcutr 2.6s linear both; }
.jmotion .jcut-mid { animation: jcutmid 2.6s linear both; }
.jmotion .jcut-l::before { animation: jcutrush 0.5s linear infinite; }
.jmotion .jcut-r::before { animation: jcutrush 0.5s linear infinite reverse; }
@keyframes jcutdim { 0% { opacity: 0; } 8% { opacity: 1; } 86% { opacity: 1; } 100% { opacity: 0; } }
@keyframes jcutband { 0% { transform: scaleY(0); animation-timing-function: cubic-bezier(0.2, 0.8, 0.2, 1); } 8% { transform: scaleY(1); } 90% { transform: scaleY(1); animation-timing-function: ease-in; } 100% { transform: scaleY(0); } }
@keyframes jcutl { 0%, 5% { transform: translateX(-104%); animation-timing-function: cubic-bezier(0.1, 0.8, 0.2, 1); } 17% { transform: translateX(0); } 86% { transform: translateX(16px); animation-timing-function: ease-in; } 96%, 100% { transform: translateX(-104%); } }
@keyframes jcutr { 0%, 5% { transform: translateX(104%); animation-timing-function: cubic-bezier(0.1, 0.8, 0.2, 1); } 17% { transform: translateX(0); } 86% { transform: translateX(-16px); animation-timing-function: ease-in; } 96%, 100% { transform: translateX(104%); } }
@keyframes jcutmid { 0%, 15% { opacity: 0; transform: scale(3.4) rotate(-16deg); animation-timing-function: ease-in; } 22% { opacity: 1; transform: scale(0.88) rotate(4deg); } 26% { transform: scale(1.1) rotate(-2deg); } 30% { transform: scale(1) rotate(0deg); } 86% { opacity: 1; transform: scale(1) rotate(0deg); } 94%, 100% { opacity: 0; transform: scale(0.6) rotate(0deg); } }
@keyframes jcutrush { to { background-position: 240px 20%, 230px 56%, 420px 84%; } }
@media (prefers-reduced-motion: reduce) {
  .jcut, .jcut *, .jcut::before, .jcut-side::before { animation: none !important; }
}

`;
