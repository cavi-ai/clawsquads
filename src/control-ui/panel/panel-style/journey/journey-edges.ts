export const STYLE_JOURNEY_EDGES = `/* journey edge markers — a chip at the arena's edge for each fight the road has scrolled out of view. Skin tokens only. */
.jmarks { position: absolute; inset: 0; z-index: 9; pointer-events: none; }
.jmarks-col { position: absolute; top: 56px; display: flex; flex-direction: column; gap: 8px; max-width: min(46%, 270px); }
.jmarks-col.e-l { left: 10px; align-items: flex-start; }
.jmarks-col.e-r { right: 10px; align-items: flex-end; }
.jmark { display: flex; align-items: center; gap: 8px; max-width: 100%; padding: 5px 12px 5px 6px; font: inherit; text-align: left; color: var(--ink); background: color-mix(in srgb, var(--bg) 88%, transparent); border: calc(2px * var(--border-scale)) solid var(--hc); border-radius: min(999px, calc(var(--radius) * 100)); box-shadow: 0 0 12px color-mix(in srgb, var(--hc) 45%, transparent); cursor: pointer; pointer-events: auto; appearance: none; --hc: var(--cyan); }
.e-l .jmark { padding: 5px 12px 5px 10px; }
.e-r .jmark { padding: 5px 10px 5px 6px; }
.jmark:hover { background: var(--tile2); }
.jmark:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
.jmark-face { flex: none; display: grid; place-items: center; width: 30px; height: 30px; overflow: hidden; font-size: 17px; line-height: 1; background: color-mix(in srgb, var(--hc) 34%, var(--tile2)); border-radius: 50%; }
.jmark-face svg, .jmark-face img { width: 100%; height: 100%; padding: 3px; object-fit: cover; }
.jmark-face img { padding: 0; }
.jmark-txt { display: flex; flex-direction: column; min-width: 0; }
.jmark-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 800; line-height: 1.2; }
.jmark-what { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; line-height: 1.25; color: var(--dim); }
.jmark-arrow { flex: none; font-size: 22px; font-weight: 900; line-height: 1; color: var(--hc); }
.jtheater-on .jmarks-col { top: 15%; }
@media (min-width: 1600px) and (min-height: 900px) { .jtheater-on .jmarks-col { zoom: 1.25; } }
@media (min-width: 2200px) and (min-height: 1100px) { .jtheater-on .jmarks-col { zoom: 1.5; } }
@media (max-width: 720px) { .jmark-what { display: none; } }
.jmotion .jmark { animation: jmarkpulse 1.1s ease-in-out infinite alternate; }
.jmotion .e-l .jmark-arrow { animation: jmarkleft 0.55s ease-in-out infinite alternate; }
.jmotion .e-r .jmark-arrow { animation: jmarkright 0.55s ease-in-out infinite alternate; }
@keyframes jmarkpulse { from { box-shadow: 0 0 6px color-mix(in srgb, var(--hc) 30%, transparent); } to { box-shadow: 0 0 20px 2px color-mix(in srgb, var(--hc) 80%, transparent); } }
@keyframes jmarkleft { from { transform: translateX(0); } to { transform: translateX(-4px); } }
@keyframes jmarkright { from { transform: translateX(0); } to { transform: translateX(4px); } }
@media (prefers-reduced-motion: reduce) { .jmark, .jmark-arrow { animation: none !important; } }

`;
