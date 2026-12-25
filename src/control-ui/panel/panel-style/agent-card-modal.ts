export const STYLE_AGENT_CARD_MODAL = `/* Futuristic collectible holographic trading card modal (front + flip career stats). */
dialog.agent-card-modal {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ink);
  width: min(560px, calc(100vw - 24px));
  max-width: min(560px, calc(100vw - 24px));
  max-height: min(92vh, 780px);
  overflow: visible;
  font-family: var(--font-content);
}
dialog.agent-card-modal[open] {
  display: block;
}
dialog.agent-card-modal:modal {
  overscroll-behavior: contain;
}
dialog.agent-card-modal::backdrop {
  overflow: hidden;
  overscroll-behavior: contain;
  background: color-mix(in srgb, var(--bg) 78%, transparent);
  backdrop-filter: blur(8px);
}
.tc-scene {
  --foil-a: var(--cyan);
  --foil-b: var(--ink);
  --foil-c: var(--viz-s5, var(--hot));
  --mx: 28%;
  --my: 18%;
  --rx: 0deg;
  --ry: 0deg;
  width: 100%;
  max-height: min(92vh, 780px);
}
dialog.agent-card-modal[data-tier="coordinator"] .tc-scene {
  --foil-a: var(--metric-warn, var(--gold));
  --foil-b: color-mix(in srgb, var(--ink) 88%, var(--gold));
  --foil-c: var(--orange);
}
dialog.agent-card-modal[data-tier="ephemeral"] .tc-scene {
  --foil-a: var(--metric-good, var(--lime));
  --foil-b: var(--cyan);
  --foil-c: var(--viz-s5, var(--cyan));
}
.tc-scout [data-card-stats="models"] { display: contents; }
.tc-card {
  position: relative;
  display: grid;
  width: 100%;
}
.tc-face {
  grid-area: 1 / 1;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px;
  max-height: min(90vh, 760px);
  overflow-y: auto;
  overflow-x: hidden;
  border-radius: calc(var(--radius-panel) + 8px);
  border: 2px solid transparent;
  background:
    linear-gradient(160deg, color-mix(in srgb, var(--foil-a) 13%, var(--tile)) 0%, var(--tile) 48%, color-mix(in srgb, var(--foil-c) 14%, var(--bg2)) 100%) padding-box,
    linear-gradient(135deg, var(--foil-a), var(--foil-b) 42%, var(--foil-c) 78%, var(--foil-a)) border-box;
  box-shadow:
    0 28px 72px color-mix(in srgb, var(--shadow) 64%, transparent),
    0 0 40px color-mix(in srgb, var(--foil-a) 26%, transparent),
    inset 0 1px 0 color-mix(in srgb, var(--foil-b) 42%, transparent);
}
.tc-face::before {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  border-radius: inherit;
  background:
    repeating-linear-gradient(135deg, color-mix(in srgb, var(--ink) 4%, transparent) 0 1px, transparent 1px 14px),
    radial-gradient(480px circle at var(--mx) var(--my), color-mix(in srgb, var(--foil-a) 16%, transparent), transparent 46%);
  opacity: 0.9;
}
.tc-holo {
  position: absolute;
  inset: 0;
  pointer-events: none;
  border-radius: inherit;
  background:
    radial-gradient(280px circle at var(--mx) var(--my), color-mix(in srgb, var(--foil-a) 22%, color-mix(in srgb, var(--ink) 14%, transparent)), transparent 58%),
    linear-gradient(115deg, transparent 22%, color-mix(in srgb, var(--foil-b) 10%, transparent) 46%, color-mix(in srgb, var(--foil-c) 14%, transparent) 56%, transparent 78%);
  mix-blend-mode: screen;
  opacity: 0.55;
}
.tc-face > :not(.tc-holo) {
  position: relative;
  z-index: 1;
}
.tc-back {
  display: none;
}
.tc-card.is-flipped .tc-front {
  display: none;
}
.tc-card.is-flipped .tc-back {
  display: flex;
}
@media (prefers-reduced-motion: reduce) {
  .tc-card { transition: none; }
  .tc-face::before { --mx: 28%; --my: 18%; }
  .tc-holo { display: none; }
}
@media (prefers-reduced-motion: no-preference) {
  .tc-scene {
    perspective: 1400px;
  }
  .tc-card {
    transform-style: preserve-3d;
    transform: rotateX(var(--rx)) rotateY(var(--ry));
    transition: transform 0.22s ease-out;
  }
  .tc-card.is-flipped {
    transform: rotateY(180deg);
    transition: transform 0.58s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .tc-face,
  .tc-card.is-flipped .tc-front,
  .tc-card.is-flipped .tc-back {
    display: flex;
    backface-visibility: hidden;
    -webkit-backface-visibility: hidden;
  }
  .tc-back {
    transform: rotateY(180deg);
  }
  .tc-card:not(.is-flipped) .tc-back {
    pointer-events: none;
  }
  .tc-card.is-flipped .tc-front {
    pointer-events: none;
  }
}
.tc-chrome {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-bottom: 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--foil-a) 28%, var(--border-subtle));
}
.tc-tier {
  font-size: 12px;
  font-weight: 800;
  padding: 3px 10px;
  border-radius: min(999px, calc(var(--radius) * 100));
  background: color-mix(in srgb, var(--foil-a) 20%, var(--bg2));
  color: var(--foil-b);
  border: 1px solid color-mix(in srgb, var(--foil-a) 58%, transparent);
  box-shadow: 0 0 12px color-mix(in srgb, var(--foil-a) 22%, transparent);
}
.tc-tier-coordinator {
  color: var(--foil-b);
}
.tc-id-badge {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  padding: 2px 8px;
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--bg) 70%, transparent);
  color: var(--dim);
  border: 1px solid var(--border-subtle);
}
.tc-num {
  margin-left: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--foil-b);
}
.tc-x {
  appearance: none;
  background: color-mix(in srgb, var(--bg) 60%, transparent);
  color: var(--dim);
  border: 1px solid var(--border-subtle);
  border-radius: 50%;
  width: 30px;
  height: 30px;
  cursor: pointer;
  font-size: 13px;
  line-height: 1;
}
.tc-x:hover, .tc-x:focus-visible {
  color: var(--ink);
  border-color: var(--foil-a);
}
.tc-num + .tc-x,
.tc-id-badge + .tc-x {
  margin-left: auto;
}
.tc-num + .tc-x {
  margin-left: 0;
}
.tc-hero {
  display: flex;
  gap: 16px;
  align-items: center;
  padding: 16px;
  border-radius: calc(var(--radius-panel) + 2px);
  background:
    radial-gradient(120% 100% at 0% 0%, color-mix(in srgb, var(--foil-a) 16%, transparent), transparent 60%),
    color-mix(in srgb, var(--bg2) 82%, transparent);
  border: 1px solid color-mix(in srgb, var(--foil-a) 32%, var(--border-subtle));
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--ink) 8%, transparent);
}
.tc-portrait {
  flex: none;
  width: 92px;
  height: 92px;
  border-radius: calc(var(--radius-panel) + 2px);
  overflow: hidden;
  display: grid;
  place-items: center;
  font-size: 46px;
  border: 2px solid transparent;
  background:
    linear-gradient(145deg, color-mix(in srgb, var(--foil-a) 22%, var(--tile2)), var(--bg2)) padding-box,
    linear-gradient(135deg, var(--foil-b), var(--foil-a), var(--foil-c)) border-box;
  box-shadow: 0 10px 28px color-mix(in srgb, var(--foil-a) 32%, transparent);
}
.tc-portrait > :is(img, svg) {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.tc-portrait > .face {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  font-size: 46px;
  animation: none;
}
.tc-title-block {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.tc-name {
  margin: 0;
  font-size: 26px;
  font-weight: 800;
  line-height: 1.1;
  color: var(--ink);
  overflow-wrap: anywhere;
  text-shadow: 0 2px 14px color-mix(in srgb, var(--foil-a) 25%, transparent);
}
.tc-role {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--foil-b);
}
.tc-ovr {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-width: 60px;
  padding: 8px 10px;
  border-radius: var(--radius-panel);
  border: 1.5px solid color-mix(in srgb, var(--foil-a) 55%, transparent);
  background: color-mix(in srgb, var(--bg) 72%, transparent);
  text-align: center;
}
.tc-ovr b {
  font-size: 20px;
  font-weight: 800;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: var(--foil-b);
}
.tc-ovr span {
  font-size: 12px;
  font-weight: 700;
  color: var(--dim);
  margin-top: 3px;
}
.tc-ovr-elite { border-color: color-mix(in srgb, var(--metric-good, var(--lime)) 65%, transparent); }
.tc-ovr-elite b { color: var(--metric-good, var(--lime)); }
.tc-ovr-good { border-color: color-mix(in srgb, var(--foil-a) 65%, transparent); }
.tc-ovr-warn { border-color: color-mix(in srgb, var(--metric-warn, var(--orange)) 65%, transparent); }
.tc-ovr-warn b { color: var(--metric-warn, var(--orange)); }
.tc-badges, .tc-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.tc-chip {
  font-size: 12px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: min(999px, calc(var(--radius) * 100));
  background: color-mix(in srgb, var(--ink) 8%, transparent);
  border: 1px solid var(--border-subtle);
  color: var(--ink);
}
.tc-chip-lo {
  background: color-mix(in srgb, var(--metric-good, var(--lime)) 15%, var(--bg2));
  color: var(--metric-good, var(--lime));
  border-color: color-mix(in srgb, var(--metric-good, var(--lime)) 40%, transparent);
}
.tc-chip-mcp {
  background: color-mix(in srgb, var(--cyan) 14%, var(--bg2));
  color: var(--link, var(--cyan));
  border-color: color-mix(in srgb, var(--cyan) 38%, transparent);
}
.tc-chip-rule {
  background: color-mix(in srgb, var(--metric-warn, var(--orange)) 14%, var(--bg2));
  color: var(--metric-warn, var(--orange));
  border-color: color-mix(in srgb, var(--metric-warn, var(--orange)) 40%, transparent);
}
.tc-chip-skill {
  background: color-mix(in srgb, var(--foil-c) 16%, var(--bg2));
  color: var(--ink);
  border-color: color-mix(in srgb, var(--foil-c) 45%, transparent);
}
.tc-chip-time {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: var(--dim);
}
.tc-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--radius-panel);
  background: color-mix(in srgb, var(--bg2) 74%, transparent);
  border: 1px solid color-mix(in srgb, var(--foil-a) 16%, var(--border-subtle));
}
.tc-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.tc-label {
  font-size: 12px;
  font-weight: 800;
  color: var(--dim);
}
.tc-dim {
  margin: 0;
  font-size: 12px;
  color: var(--dim);
}
.tc-tools-details summary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--tile) 85%, transparent);
  border: 1px solid var(--border-subtle);
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  color: var(--link, var(--cyan));
}
.tc-tools-scroll {
  max-height: 120px;
  overflow-y: auto;
  margin-top: 8px;
}
.tc-tool-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.tc-tool-list li {
  font-size: 12px;
  padding: 2px 6px;
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--tile) 85%, transparent);
  border: 1px solid var(--border-subtle);
}
.tc-tool-list li.tc-deny {
  color: var(--metric-bad, var(--red));
  border-color: color-mix(in srgb, var(--metric-bad, var(--red)) 45%, transparent);
}
.tc-deny-head {
  font-size: 12px;
  font-weight: 700;
  color: var(--metric-bad, var(--red));
  margin: 6px 0 3px;
}
.tc-quick-stats, .tc-life-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.tc-quick-stats > div, .tc-life-grid > div {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 2px;
  padding: 10px 8px;
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--bg) 52%, var(--tile));
  border: 1px solid color-mix(in srgb, var(--foil-a) 22%, var(--border-subtle));
  box-shadow: inset 0 -2px 0 color-mix(in srgb, var(--foil-a) 45%, transparent);
}
.tc-quick-stats b, .tc-life-grid b {
  font-size: 18px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--ink);
}
.tc-quick-stats span, .tc-life-grid span {
  font-size: 12px;
  color: var(--dim);
}
.tc-meter {
  width: 100%;
  height: 4px;
  margin-top: 3px;
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--ink) 12%, transparent);
  overflow: hidden;
}
.tc-meter i {
  display: block;
  height: 100%;
  border-radius: var(--radius);
}
.tc-meter-good i { background: var(--metric-good, var(--lime)); }
.tc-meter-warn i { background: var(--metric-warn, var(--orange)); }
.tc-meter-bad i { background: var(--metric-bad, var(--red)); }
.tc-back-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}
.tc-back-name {
  font-size: 20px;
  font-weight: 800;
  color: var(--ink);
}
.tc-back-dates {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  font-size: 12px;
  color: var(--dim);
  font-variant-numeric: tabular-nums;
}
.tc-table-wrap {
  overflow-x: auto;
  max-height: 180px;
}
.tc-seasons {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.tc-seasons th, .tc-seasons td {
  padding: 6px;
  text-align: right;
  border-bottom: 1px solid var(--border-subtle);
  white-space: nowrap;
}
.tc-seasons th:first-child, .tc-seasons td:first-child {
  text-align: left;
}
.tc-seasons th {
  font-size: 12px;
  color: var(--dim);
}
.tc-seasons tr.tc-current-season td {
  background: color-mix(in srgb, var(--foil-a) 12%, transparent);
  color: var(--foil-b);
  font-weight: 700;
}
.tc-now {
  font-size: 12px;
  padding: 1px 5px;
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--foil-a) 24%, transparent);
  color: var(--foil-b);
}
.tc-persona {
  margin: 6px 0 0;
  padding: 8px;
  font-size: 12px;
  max-height: 110px;
  overflow-y: auto;
  white-space: pre-wrap;
  background: var(--bg2);
  border-radius: var(--radius);
  border: 1px solid var(--border-subtle);
}
.tc-season-row {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 6px;
}
.tc-season-row > div {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 7px 4px;
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--bg) 45%, var(--tile));
  border: 1px solid var(--border-subtle);
}
.tc-season-row b {
  font-size: 14px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--ink);
}
.tc-season-row span {
  font-size: 12px;
  color: var(--dim);
}
.tc-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
  margin-top: auto;
  padding-top: 8px;
}
dialog.agent-card-modal .tc-actions .tc-flip-btn {
  margin-right: auto;
  background: linear-gradient(135deg, var(--foil-a), var(--foil-c));
  color: var(--bg);
  border-color: transparent;
  font-weight: 800;
  text-shadow: none;
  box-shadow: 0 6px 18px color-mix(in srgb, var(--foil-a) 30%, transparent);
}
dialog.agent-card-modal .tc-actions .tc-flip-btn:hover {
  filter: brightness(1.08);
}
@media (max-width: 480px) {
  .tc-hero {
    flex-direction: column;
    align-items: flex-start;
  }
  .tc-quick-stats, .tc-life-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
`;
