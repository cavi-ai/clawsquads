export const STYLE_HOME_CAMP = `/* Home
   The SQUAD view: header, camp scene, command bar, Right now, the crew and quiet actions. */
.marquee #proposal-chip { margin: 0 0 14px; }
.home-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin: 0 0 18px; }
.home-head .hh-text { min-width: 0; flex: 1 1 320px; }
.home-head .hh-name { margin: 0; font-family: var(--font-content); font-size: 34px; font-weight: 900; line-height: 1.1; color: var(--ink); letter-spacing: -0.01em; text-transform: none; text-shadow: none; overflow-wrap: anywhere; }
.home-head .hh-line { margin: 8px 0 0; font-family: var(--font-content); font-size: 16px; line-height: 1.4; color: color-mix(in srgb, var(--ink) 82%, var(--dim)); }
.runs-in { display: inline-flex; align-items: center; gap: 6px; margin-top: 10px; font-family: var(--font-content); font-size: 13px; font-weight: 600; color: var(--dim); background: var(--tile2); border: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); padding: 6px 14px; }
.runs-in svg { flex: none; }
.runs-in.shield svg { color: var(--gold); }
.guard-line { display: flex; align-items: center; gap: 6px; width: fit-content; max-width: 100%; margin: 8px auto 0; appearance: none; font: inherit; font-family: var(--font-content); font-size: 13px; font-weight: 600; color: var(--ink); background: var(--tile2); border: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); padding: 6px 14px; cursor: pointer; }
.guard-line { background: color-mix(in srgb, var(--orange) 14%, var(--tile2)); border-color: color-mix(in srgb, var(--orange) 45%, transparent); }
.guard-line svg { flex: none; color: var(--orange); }
.guard-line:hover { border-color: var(--gold); }
.guard-line:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
.guard-list { display: flex; flex-direction: column; gap: 8px; margin: 10px 0; }
.guard-row { display: flex; align-items: center; gap: 10px; padding: 8px 10px; background: var(--tile2); border-radius: calc(var(--radius) * 0.75); }
.guard-row .face.avatar.sm { width: 32px; height: 32px; max-width: 32px; max-height: 32px; overflow: hidden; flex: none; border: 0; border-radius: 50%; background: var(--bg2); font-size: 18px; }
.guard-row .face.avatar.sm svg, .guard-row .face.avatar.sm img { width: 100%; height: 100%; max-width: 100%; max-height: 100%; padding: 4px; object-fit: cover; }
.guard-row .face.avatar.sm img { padding: 0; }
.guard-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.guard-what { font-size: 13px; font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
.guard-why { font-size: 12px; color: var(--dim); overflow-wrap: anywhere; }
#drawer .form [data-runs-help] { margin: 4px 0 12px; font-size: 13px; }
.teamcheck .fix { color: var(--dim); }
#drawer .form .field[hidden] { display: none; }
.start-cta.slim { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; margin: 0 0 14px; padding: 8px 8px 8px 16px; background: var(--tile); border: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); border-radius: calc(var(--radius) * 0.875); }
.start-cta.slim .sc-text { font-size: 14px; font-weight: 700; }
.start-cta.slim > .btn { min-height: 36px; height: 36px; padding: 0 16px; border-radius: calc(var(--radius) * 0.625); font-size: 14px; }
.start-cta.slim details { margin-left: auto; font-size: 13px; color: var(--dim); }
.start-cta.slim summary { cursor: pointer; padding: 6px 8px; }
.start-cta.slim summary:hover { color: var(--ink); text-decoration: underline; }
.start-cta.slim details[open] { flex: 1 0 100%; margin-left: 0; }
.start-cta.slim code { margin: 6px 0; }
.btn.sm, .start-cta.slim .btn.sm { min-height: 32px; height: 32px; padding: 0 14px; font-size: 13px; border-radius: calc(var(--radius) * 0.625); flex: none; }
:root {
  --sky-0: color-mix(in srgb, var(--bg) 86%, black);
  --sky-1: color-mix(in srgb, var(--bg2) 70%, var(--tile2));
  --sky-2: color-mix(in srgb, var(--hot) 30%, var(--tile2));
  --sky-3: color-mix(in srgb, var(--orange) 72%, var(--bg));
  --sky-4: color-mix(in srgb, var(--gold) 50%, var(--orange));
  --hill-far: color-mix(in srgb, var(--tile2) 82%, var(--bg));
  --hill-near: color-mix(in srgb, var(--tile) 72%, var(--bg));
  --sky-ground: color-mix(in srgb, var(--bg) 78%, var(--tile));
  --sky-moon: color-mix(in srgb, var(--gold) 30%, var(--ink));
  --sky-pine: color-mix(in srgb, var(--bg) 62%, black);
  --sky-tent: color-mix(in srgb, var(--tile2) 86%, var(--hot));
}
.camp { position: relative; height: 280px; border-radius: calc(var(--radius) * 1.25); overflow: hidden; background: var(--sky-0); }
.sky-bg { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.camp .star { position: absolute; width: 2px; height: 2px; background: var(--ink); }
.camp .star.tw { animation: camp-twinkle 3s ease-in-out infinite alternate; }
.camp-moon { position: absolute; left: 86%; top: 22%; width: 36px; height: 36px; margin: -18px 0 0 -18px; border-radius: 50%; background: var(--sky-moon); }
.camp-moon::before { content: ""; position: absolute; left: 50%; top: 50%; width: 80px; height: 80px; margin: -40px 0 0 -40px; border-radius: 50%; background: var(--sky-moon); opacity: 0.14; }
.camp-ground { position: absolute; left: 0; right: 0; bottom: 0; height: 22%; }
.camp-tree { position: absolute; bottom: calc(22% - 2px); transform: translateX(-50%); display: block; }
.camp-tent { position: absolute; bottom: 9%; transform: translateX(-50%); display: block; }
.camp-glow {
  position: absolute; left: 50%; bottom: -22px; width: 560px; height: 130px; margin-left: -280px; border-radius: 50%;
  background: radial-gradient(closest-side, color-mix(in srgb, var(--orange) 34%, transparent), transparent); animation: camp-glow 2.4s ease-in-out infinite alternate;
}
.camp-fire { position: absolute; left: 50%; bottom: 30px; width: 144px; height: 112px; margin-left: -72px; }
.camp-ember { position: absolute; left: 50%; bottom: 100px; width: 3px; height: 3px; background: var(--gold); opacity: 0; animation: camp-ember 2.6s linear infinite; }
.camp-fire .fl { transform-box: fill-box; transform-origin: 50% 100%; animation: camp-flick 0.5s ease-in-out infinite alternate; }
.camp-fire .fl-a { fill: var(--orange); animation-duration: 0.5s; }
.camp-fire .fl-b { fill: var(--gold); animation-duration: 0.65s; }
.camp-fire .fl-c { fill: #fff1c1; animation-duration: 0.8s; }
.campmate { position: absolute; bottom: 34px; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 0; margin: 0; background: none; border: 0; font: inherit; color: var(--ink); cursor: pointer; }
.campmate.away { opacity: 0.45; }
.campmate:hover .cm-face { filter: drop-shadow(0 0 12px color-mix(in srgb, var(--orange) 70%, transparent)); }
.campmate:focus-visible { outline: 2px solid var(--gold); outline-offset: 4px; border-radius: calc(var(--radius) * 0.75); }
.campmate.on .cm-bubble { animation: camp-bob 0.6s steps(2) infinite alternate; }
.cm-lift { display: flex; flex-direction: column; align-items: center; gap: 12px; }
.cm-shadow { position: absolute; left: 50%; bottom: 29px; width: 64px; height: 10px; margin-left: -32px; border-radius: 50%; background: #000; opacity: 0.28; pointer-events: none; }
.camp .cm-face { position: relative; flex: none; width: 56px; height: 56px; display: grid; place-items: center; overflow: hidden; border-radius: 34%; font-size: 28px; line-height: 1; background: color-mix(in srgb, var(--tile2) 85%, var(--bg)); border: 2px solid color-mix(in srgb, var(--ink) 24%, transparent); box-shadow: 0 2px 0 var(--shadow); filter: drop-shadow(0 0 8px color-mix(in srgb, var(--orange) 32%, transparent)); }
.camp .cm-face.lead { border-color: var(--gold); box-shadow: 0 0 8px color-mix(in srgb, var(--gold) 40%, transparent), 0 2px 0 var(--shadow); }
.camp .cm-face svg, .camp .cm-face img { width: 100%; height: 100%; padding: 4px; object-fit: cover; }
.camp .cm-face img { padding: 0; }
.cm-tag { position: relative; font-family: var(--font-content); font-size: 13px; font-weight: 800; line-height: 18px; color: var(--ink); background: color-mix(in srgb, var(--bg) 78%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); padding: 2px 10px; white-space: nowrap; }
.cm-bubble { --bub: var(--cyan); position: relative; max-width: 240px; padding: 6px 12px; border-radius: calc(var(--radius) * 0.875); background: var(--bub); font-family: var(--font-content); font-size: 13px; font-weight: 700; line-height: 1.25; }
.cm-bubble .t { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; white-space: normal; text-align: center; overflow-wrap: anywhere; }
.cm-bubble::after { content: ""; position: absolute; left: 50%; bottom: -10px; margin-left: -5px; border-left: 5px solid transparent; border-right: 5px solid transparent; border-top: 10px solid var(--bub); }
.cm-bubble.hi { margin-bottom: 30px; }
.cm-bubble.hi::after { bottom: -40px; margin-left: -3px; border-left-width: 3px; border-right-width: 3px; border-top-width: 40px; }
.cm-bubble.running { --bub: var(--cyan); color: #06231f; }
.cm-bubble.review { --bub: var(--accent-fill); color: var(--on-accent); }
.cm-bubble.blocked { --bub: var(--hot); color: #2a0613; }
html.openclaw-native .cm-bubble.blocked { --bub: color-mix(in srgb, var(--red) 18%, var(--tile)); color: var(--ink); }
.camp-more { position: absolute; right: 12px; bottom: 14px; padding: 2px 10px; border-radius: min(999px, calc(var(--radius) * 100)); background: color-mix(in srgb, var(--bg) 70%, transparent); font-size: 13px; font-weight: 700; color: var(--ink); }
@keyframes camp-twinkle { from { opacity: 0.3; } to { opacity: 1; } }
@keyframes camp-glow { from { opacity: 0.7; } to { opacity: 1; } }
@keyframes camp-flick { from { transform: scaleY(0.9) rotate(-2deg); } to { transform: scaleY(1.08) rotate(2deg); } }
@keyframes camp-bob { from { transform: translateY(0); } to { transform: translateY(-4px); } }
@keyframes camp-ember { from { transform: translate(0, 0); opacity: 1; } to { transform: translate(var(--dx, 0px), -60px); opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .camp-ember { display: none; } }
.camp-baton { position: absolute; bottom: 132px; z-index: 3; width: 14px; height: 14px; margin-left: 44px; pointer-events: none; transition: left 1.1s cubic-bezier(0.45, 0, 0.25, 1); }
.camp-baton[data-side="west"] { margin-left: -58px; }
.camp-baton i { display: block; width: 100%; height: 100%; border-radius: 50%; background: radial-gradient(circle at 40% 35%, var(--ink), var(--gold) 45%, var(--orange)); box-shadow: 0 0 10px 3px color-mix(in srgb, var(--orange) 70%, transparent), 0 0 26px 8px color-mix(in srgb, var(--gold) 35%, transparent); animation: camp-baton 1.6s ease-in-out infinite alternate; }
.camp-baton.fly i { animation: camp-baton-arc 1.1s ease-in-out 1; }
@keyframes camp-baton { from { transform: translateY(0) scale(0.9); } to { transform: translateY(-5px) scale(1.1); } }
@keyframes camp-baton-arc { 0% { transform: translateY(0) scale(1); } 50% { transform: translateY(-52px) scale(1.4); } 100% { transform: translateY(0) scale(1); } }
.campmate.ask .cm-face { box-shadow: 0 0 0 2px var(--gold), 0 0 10px color-mix(in srgb, var(--gold) 60%, transparent); }
@media (prefers-reduced-motion: reduce) { .camp-baton { transition: none; } .camp-baton i, .camp-baton.fly i { animation: none; } }
.cmd { position: relative; z-index: 2; margin: -28px auto 0; width: min(860px, calc(100% - 32px)); background: var(--tile); border-radius: calc(var(--radius) * 1.25); padding: 10px 10px 10px 18px; box-shadow: 0 16px 40px color-mix(in srgb, var(--shadow) 55%, transparent); border: 1px solid rgba(255,255,255,0.10); }
.cmd:focus-within { border-color: color-mix(in srgb, var(--gold) 70%, transparent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--gold) 40%, transparent), 0 16px 40px color-mix(in srgb, var(--shadow) 55%, transparent); }
#view-fight .cmd .cmd-row input[data-work="task"]:focus-visible { outline: 2px solid var(--gold); outline-offset: 3px; }
.cmd .cmd-row { display: flex; align-items: center; gap: 12px; }
#view-fight .cmd .cmd-row input[data-work="task"], html.soft #view-fight .cmd .cmd-row input[data-work="task"] {
  flex: 1; min-width: 0; height: 56px; min-height: 56px; font: inherit; font-size: 17px; font-weight: 500; color: var(--ink); background: transparent; border: 0; border-radius: 0; padding: 0; box-shadow: none;
}
.cmd input[data-work="task"]::placeholder { color: var(--dim); font-size: clamp(14px, 2.1vw, 17px); }
.cmd .picks { display: flex; align-items: center; gap: 6px; flex: none; }
.cmd .pick { appearance: none; -webkit-appearance: none; padding: 0; border: 0; background: none; width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; cursor: pointer; opacity: 0.7; transition: opacity 0.12s; }
.cmd .pick:hover:not(:disabled) { opacity: 1; }
.cmd .pick:disabled { cursor: not-allowed; }
.cmd .pick[aria-pressed="true"] { opacity: 1; }
.cmd .pick .pick-face { width: 36px; height: 36px; border-radius: 50%; overflow: hidden; background: var(--tile2); display: grid; place-items: center; font-size: 20px; line-height: 1; }
.cmd .pick[aria-pressed="true"] .pick-face { box-shadow: 0 0 0 2px var(--gold); }
.cmd .pick .pick-face svg, .cmd .pick .pick-face img { width: 100%; height: 100%; padding: 4px; object-fit: cover; }
.cmd .pick .pick-face img { padding: 0; }
.cmd .cmd-row .btn { height: 48px; min-height: 48px; padding: 0 22px; border-radius: calc(var(--radius) * 0.875); font-size: 15px; flex: none; }
.cmd-under { width: min(860px, calc(100% - 32px)); margin: 0 auto; text-align: center; }
.cmd-note { margin: 10px 0 0; font-size: 13px; color: var(--dim); }
.cmd-note.bad { color: var(--hot); }
.cmd-under .cmd-note.bad { display: flex; align-items: flex-start; gap: 10px; margin-top: 12px; padding: 12px 14px; text-align: left; font-size: 14px; line-height: 1.45; color: var(--ink); background: color-mix(in srgb, var(--hot) 14%, var(--tile)); border: 1px solid color-mix(in srgb, var(--hot) 55%, transparent); border-radius: calc(var(--radius) * 0.875); }
.cmd-under .cmd-note.bad::before { content: "!"; flex: none; display: grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; font-weight: 900; font-size: 13px; color: var(--bg); background: var(--hot); }
.cmd-suggest { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 8px 2px 0; padding-top: 10px; border-top: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); }
.cmd-suggest[hidden] { display: none; }
.cmd-suggest .sg { appearance: none; -webkit-appearance: none; display: inline-flex; align-items: baseline; gap: 8px; padding: 6px 12px; font: inherit; font-family: var(--font-content); font-size: 13px; color: var(--dim); background: var(--tile2); border: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); cursor: pointer; }
.cmd-suggest .sg b { font-weight: 800; color: var(--gold); }
.cmd-suggest .sg:first-child { border-color: color-mix(in srgb, var(--gold) 60%, transparent); }
.cmd-suggest .sg:hover, .cmd-suggest .sg:focus-visible { color: var(--ink); border-color: var(--gold); outline: none; }
.cmd-suggest .sg-none { font-size: 13px; color: var(--dim); }
.needs { margin: 22px 0 0; }
.needs-head { display: flex; align-items: center; gap: 8px; margin: 0 2px 6px; font-size: 13px; color: var(--dim); }
.needs-head b { color: var(--ink); font-weight: 600; }
.needs-n { min-width: 20px; padding: 0 6px; line-height: 20px; text-align: center; font-size: 12px; font-weight: 700; color: var(--bg); background: var(--gold); border-radius: var(--radius); }
.needs-keys { margin-left: auto; font-size: 12px; }
.needs-keys kbd { display: inline-block; min-width: 18px; padding: 0 4px; margin: 0 5px 0 10px; line-height: 18px; text-align: center; font: inherit; font-size: 12px; color: var(--ink); background: var(--tile2); border: 1px solid color-mix(in srgb, var(--dim) 40%, transparent); border-radius: calc(var(--radius) / 2); }
@media (hover: none) { .needs-keys { display: none; } }
.needs-top { display: flex; align-items: center; gap: 12px; padding: 10px 12px 10px 14px; background: color-mix(in srgb, var(--gold) 12%, var(--tile)); border: 1px solid color-mix(in srgb, var(--gold) 55%, transparent); border-radius: var(--radius); }
.needs-top .ask-text { flex: 1; min-width: 0; font-size: 14px; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.needs-top .ask-text .dim { margin-left: 6px; font-size: 12px; }
.needs-top .btn { flex: none; }
@media (max-width: 600px) { .needs-top { flex-wrap: wrap; } .needs-top .ask-text { flex-basis: 60%; white-space: normal; } }
.needs-rest { list-style: none; margin: 6px 0 0; padding: 0; display: grid; gap: 2px; }
.budget-note { margin: 0 0 12px; padding: 8px 12px; background: color-mix(in srgb, var(--gold) 12%, var(--tile)); border: 1px solid color-mix(in srgb, var(--gold) 55%, transparent); border-radius: var(--radius); font-size: 13px; color: var(--ink); }
.budget-note.ko { background: color-mix(in srgb, var(--red) 12%, var(--tile)); border-color: color-mix(in srgb, var(--red) 55%, transparent); }
.review-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.review-item { display: flex; align-items: flex-start; gap: 12px; padding: 10px 12px; background: var(--tile); border: 1px solid color-mix(in srgb, var(--dim) 30%, transparent); border-radius: var(--radius); }
.review-item .pill { flex: none; margin-top: 2px; }
.review-text { flex: 1; min-width: 0; font-size: 13px; color: var(--ink); }
.review-text p { margin: 2px 0 4px; font-size: 14px; }
.review-text .review-err { color: var(--red); font-size: 12px; }
.review-text details { margin-top: 4px; font-size: 12px; }
.review-text details ul { margin: 4px 0 0; padding-left: 18px; }
.review-acts { flex: none; display: flex; gap: 6px; }
.review-item { flex-wrap: wrap; }
.rdiff { flex-basis: 100%; min-width: 0; display: grid; gap: 6px; }
.rdiff-file { border: 1px solid color-mix(in srgb, var(--dim) 30%, transparent); border-radius: var(--radius); overflow: hidden; }
.rdiff-name { display: block; width: 100%; padding: 6px 10px; background: var(--tile2); border: 0; font-family: var(--font-mono); font-size: 12px; color: var(--ink); text-align: left; overflow-wrap: anywhere; cursor: pointer; }
.rdiff-lines { padding: 4px 0; font-family: var(--font-mono); font-size: 12px; line-height: 1.5; }
.rdiff-lines > .btn.link { margin: 0 10px 4px; }
.rdiff-l { display: grid; grid-template-columns: 44px 20px minmax(0, 1fr); align-items: start; }
.rdiff-l code { padding-right: 10px; background: none; font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; }
.rdiff-n { padding-right: 6px; color: var(--dim); text-align: right; user-select: none; }
.rdiff-add { width: 18px; height: 18px; padding: 0; background: none; border: 0; border-radius: var(--radius); font: inherit; line-height: 18px; color: var(--dim); cursor: pointer; opacity: 0; }
.rdiff-l:hover .rdiff-add, .rdiff-add:focus-visible { opacity: 1; color: var(--ink); background: color-mix(in srgb, var(--cyan) 30%, transparent); }
@media (hover: none) { .rdiff-add { opacity: 1; } }
.rdiff-l.add { background: color-mix(in srgb, var(--viz-good) 18%, transparent); }
.rdiff-l.del { background: color-mix(in srgb, var(--viz-crit) 18%, transparent); }
.rdiff-l.hunk, .rdiff-l.meta { color: var(--dim); }
.rdiff-note { margin: 4px 10px 6px 64px; padding: 6px 10px; background: var(--tile2); border-left: 3px solid var(--gold); border-radius: var(--radius); font-family: var(--font-content); font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; }
.rdiff-note.mine, .rdiff-note.draft { border-left-color: var(--cyan); }
.rdiff-note.draft { display: flex; flex-wrap: wrap; gap: 6px; }
.rdiff-note.draft textarea { flex-basis: 100%; }
.rdiff-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.rdiff-foot .btn { margin-left: auto; }
@media (max-width: 600px) { .review-item { flex-wrap: wrap; } .review-acts { flex-basis: 100%; } }
.needs-row { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 36px; padding: 4px 12px; background: none; border: 0; border-radius: var(--radius); font: inherit; font-size: 13px; color: var(--ink); text-align: left; cursor: pointer; }
.needs-row { background: color-mix(in srgb, var(--tile2) 55%, transparent); margin-top: 4px; }
.needs-row::after { content: "›"; flex: none; font-size: 18px; line-height: 1; color: var(--dim); }
.needs-row:hover, .needs-row:focus-visible { background: var(--tile); outline: none; }
.needs-row:hover::after, .needs-row:focus-visible::after { color: var(--ink); }
.needs-row .needs-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.needs-row .dim { flex: none; font-size: 12px; }
.needs-row .pill, html.soft .needs-row .pill { min-width: 84px; padding: 2px 4px; border: 0; font-size: 13px; color: var(--ink); }
.needs-row .pill.gold i { background: var(--gold); }
.needs-row .pill.ko i, html.soft .needs-row .pill.ko i { background: var(--hot); }
.needs-more { margin: 4px 12px 0; font-size: 12px; }
.away { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 20px; margin: 0 0 14px; padding: 12px 14px 12px 16px; background: color-mix(in srgb, var(--cyan) 8%, var(--tile)); border: 1px solid color-mix(in srgb, var(--cyan) 40%, transparent); border-radius: var(--radius); }
.away-head { display: flex; align-items: baseline; gap: 8px; font-size: 14px; color: var(--ink); }
.away-head .dim { font-size: 12px; }
.away-facts { flex: 1; display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 0; padding: 0; list-style: none; font-size: 13px; color: var(--dim); }
.away-facts b { margin-right: 5px; font-size: 16px; color: var(--ink); }
.away-facts .ok b { color: var(--lime); }
.away-facts .cyan b { color: var(--cyan); }
.away-facts .ko b { color: var(--hot); }
.away-facts .gold b { color: var(--gold); }
.away-facts .dim { margin-left: 8px; font-size: 12px; }
.away-act { display: flex; gap: 8px; margin-left: auto; }
.camp-trophies { --trophy: #f2c14e; position: absolute; left: 14px; top: 12px; z-index: 2; display: flex; align-items: center; gap: 6px; padding: 6px 10px; background: color-mix(in srgb, var(--bg) 60%, transparent); border: 1px solid color-mix(in srgb, var(--trophy) 35%, transparent); border-radius: var(--radius); }
.trophy-label { margin-left: 4px; font-size: 12px; font-weight: 600; color: var(--trophy); }
.trophy { display: block; width: 18px; height: 20px; }
.trophy svg { display: block; }
.trophy .t-cup { fill: var(--trophy); }
.trophy .t-arm { fill: none; stroke: var(--trophy); stroke-width: 1.5; }
.trophy.new { animation: trophy-land 0.7s cubic-bezier(0.2, 1.4, 0.4, 1) both; }
.trophy-more { font-size: 12px; font-weight: 700; line-height: 20px; color: var(--trophy); }
@keyframes trophy-land { from { transform: translateY(-28px) scale(0.4); opacity: 0; } to { transform: none; opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .trophy.new { animation: none; } }
.hint-chips { display: flex; justify-content: center; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.hint-chips > .runs-in, .hint-chips > .guard-line { margin: 0; }
.cmd-under .prog:not(.on) { display: none; }
.hint-chips .chip.run, html.soft .hint-chips .chip.run { font-family: var(--font-content); font-size: 13px; font-weight: 600; color: var(--ink); background: var(--tile2); border: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); border-radius: min(999px, calc(var(--radius) * 100)); padding: 6px 14px; cursor: pointer; }
.hint-chips .chip.run, html.soft .hint-chips .chip.run { background: transparent; border-color: color-mix(in srgb, var(--ink) 30%, transparent); }
.hint-chips .chip.run::before { content: "▶"; margin-right: 7px; font-size: 12px; color: var(--lime); }
.hint-chips .chip.run:hover:not(:disabled) { border-color: var(--gold); }
.cmd-acts { display: flex; flex-wrap: wrap; justify-content: flex-start; gap: 8px; margin-top: 8px; }
.hint-chips .chip.run:disabled { opacity: 0.6; cursor: default; }
.cmd-results { margin-top: 8px; font-size: 13px; color: var(--dim); }
.cmd-results ul { display: inline-block; text-align: left; }
.rn { margin-top: 28px; }
.sec-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin: 0 0 12px; }
.sec-head h2 { margin: 0; padding: 0; border: 0; font-family: var(--font-content); font-size: 18px; font-weight: 800; color: var(--ink); text-transform: none; letter-spacing: 0; }
.sec-head .count { margin-left: 6px; font-weight: 700; color: var(--dim); }
.frows { display: flex; flex-direction: column; gap: 8px; }
.frow { display: flex; align-items: center; gap: 10px; height: 56px; padding: 0 14px; background: var(--tile2); border: 1px solid transparent; border-radius: calc(var(--radius) * 0.75); }
.rn .frow { display: grid; grid-template-columns: minmax(0, 1fr) 72px; }
.rn .frow > .btn.sm { justify-self: end; }
.frow:hover { border-color: color-mix(in srgb, var(--ink) 18%, transparent); }
.frow-main { appearance: none; -webkit-appearance: none; flex: 1; min-width: 0; height: 100%; display: flex; align-items: center; gap: 10px; padding: 0; background: none; border: 0; color: var(--ink); font: inherit; text-align: left; cursor: pointer; }
.frow .face.avatar.sm { width: 32px; height: 32px; max-width: 32px; max-height: 32px; overflow: hidden; flex: none; border: 0; border-radius: 50%; background: var(--bg2); font-size: 18px; }
.frow .face.avatar.sm svg, .frow .face.avatar.sm img { width: 100%; height: 100%; max-width: 100%; max-height: 100%; padding: 4px; object-fit: cover; }
.frow .face.avatar.sm img { padding: 0; }
.frow .ftitle { font-size: 15px; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.frow .fwho { font-size: 14px; color: var(--dim); white-space: nowrap; }
.frow .fgap { flex: 1; }
.frow .fbeat, .cbeat { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 13px; color: var(--cyan); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.frow .fbeat { flex: 0 1 auto; }
.frow .fbeat i, .cbeat i { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--cyan); animation: var(--anim-pulse) 1.2s ease-in-out infinite; }
.cbeat { margin: 6px 0 0; }
.frow .pill, html.soft .frow .pill { color: var(--ink); border: 0; padding: 2px 4px; font-size: 13px; }
.frow .pill i { background: var(--dim); }
.frow .pill.cyan i { background: var(--cyan); } .frow .pill.gold i { background: var(--gold); } .frow .pill.ok i { background: var(--lime); }
.frow .pill.ko i, html.soft .frow .pill.ko i { background: var(--hot); }
.frow .age { min-width: 48px; text-align: right; font-size: 13px; color: var(--dim); white-space: nowrap; }
.quiet { appearance: none; -webkit-appearance: none; background: none; border: 0; padding: 4px 0; font: inherit; font-size: 14px; font-weight: 500; color: var(--dim); cursor: pointer; }
.quiet:hover { color: var(--ink); text-decoration: underline; }
.flight-toggle { margin-top: 8px; }
.tile .card-chat { margin-top: 6px; min-height: 28px; padding: 3px 10px; font-size: 12px; align-self: flex-start; }
.oncall { display: flex; align-items: center; gap: 12px; margin-top: 14px; padding: 10px 14px; background: var(--tile); border: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); border-radius: calc(var(--radius) * 0.875); }
.oc-faces { display: flex; }
.oc-face { width: 32px; height: 32px; margin-left: -8px; border: 2px solid var(--tile); border-radius: 50%; overflow: hidden; background: var(--tile2); display: grid; place-items: center; font-size: 16px; line-height: 1; }
.oc-face:first-child { margin-left: 0; }
.oc-face svg, .oc-face img { width: 100%; height: 100%; padding: 3px; object-fit: cover; }
.oc-face img { padding: 0; }
.oc-text { flex: 1; font-size: 14px; font-weight: 700; }
.quiet-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 20px; margin-top: 32px; padding-top: 16px; border-top: 1px solid color-mix(in srgb, var(--ink) 8%, transparent); }
html .quiet-row details.teamcheck { background: none; border: 0; border-radius: 0; box-shadow: none; padding: 0; margin: 0; }
html .quiet-row details.teamcheck[open] { flex: 1 0 100%; padding: 4px 0 8px; }
.quiet-row details.teamcheck > summary { min-height: 0; padding: 4px 0; font-size: 14px; font-weight: 500; color: var(--dim); cursor: pointer; }
.quiet-row details.teamcheck > summary:hover { color: var(--ink); text-decoration: underline; }
.quiet-row details.teamcheck > summary.ko { color: var(--red); }
@media (max-width: 720px) {
  .camp { height: 268px; }
  .camp-trophies { left: 10px; top: 8px; padding: 4px 8px; }
  .campmate { bottom: 30px; }
  .camp .cm-face { width: 46px; height: 46px; font-size: 22px; }
  .cm-bubble { max-width: 164px; padding: 5px 10px; font-size: 12px; }
  .cm-bubble.hi { margin-bottom: 18px; }
  .cmd { width: calc(100% - 16px); padding: 10px 12px; }
  .cmd .cmd-row { flex-wrap: wrap; gap: 8px; }
  .cmd .picks { flex-wrap: wrap; flex: 1 1 auto; min-width: 0; }
  .cmd .cmd-row .btn { margin-left: auto; }
  #view-fight .cmd .cmd-row input[data-work="task"], html.soft #view-fight .cmd .cmd-row input[data-work="task"] { flex: 1 1 100%; height: 44px; min-height: 44px; }
  .frow .fwho { display: none; }
  .home-head h1 { font-size: 30px; }
}
@media (max-width: 480px) {
  .camp .cm-face { width: 40px; height: 40px; font-size: 20px; }
  .cm-tag { max-width: 58px; padding: 1px 4px; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
}
@media (prefers-reduced-motion: reduce) {
  .camp .star.tw, .camp-glow, .camp-fire .fl, .campmate.on .cm-bubble { animation: none; }
}

`;
