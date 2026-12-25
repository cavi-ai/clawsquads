export const STYLE_AGENT_CARD_MODAL = `/* Futuristic collector trading card modal (front + flip career stats). */
dialog.agent-card-modal {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ink);
  width: min(560px, calc(100vw - 24px));
  max-width: min(560px, calc(100vw - 24px));
  max-height: min(90vh, 760px);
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
  background: color-mix(in srgb, #05070e 74%, transparent);
  backdrop-filter: blur(6px);
}
.tc-scene {
  width: 100%;
  max-height: min(90vh, 760px);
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
  padding: 18px 20px;
  max-height: min(88vh, 740px);
  overflow-y: auto;
  border-radius: calc(var(--radius-panel) + 6px);
  border: 1.5px solid color-mix(in srgb, var(--cyan) 55%, var(--gold) 25%);
  background:
    radial-gradient(120% 80% at 100% 0%, color-mix(in srgb, var(--cyan) 16%, transparent), transparent 55%),
    radial-gradient(110% 75% at 0% 100%, color-mix(in srgb, var(--gold) 14%, transparent), transparent 55%),
    var(--tile);
  box-shadow:
    0 24px 64px color-mix(in srgb, #000 58%, transparent),
    inset 0 1px 0 color-mix(in srgb, var(--ink) 18%, transparent);
}
dialog.agent-card-modal[data-tier="coordinator"] .tc-face {
  border-color: color-mix(in srgb, var(--gold) 72%, var(--cyan) 22%);
}
dialog.agent-card-modal[data-tier="ephemeral"] .tc-face {
  border-color: color-mix(in srgb, var(--cyan) 62%, var(--border-subtle) 38%);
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
}
@media (prefers-reduced-motion: no-preference) {
  .tc-scene {
    perspective: 1400px;
  }
  .tc-card {
    transform-style: preserve-3d;
    transition: transform 0.55s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .tc-card.is-flipped {
    transform: rotateY(180deg);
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
}
.tc-tier {
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.1em;
  padding: 3px 9px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--cyan) 20%, var(--bg2));
  color: var(--cyan);
  border: 1px solid color-mix(in srgb, var(--cyan) 42%, transparent);
}
.tc-tier-coordinator {
  background: color-mix(in srgb, var(--gold) 22%, var(--bg2));
  color: var(--gold);
  border-color: color-mix(in srgb, var(--gold) 52%, transparent);
}
.tc-id-badge {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--bg2) 85%, transparent);
  color: var(--dim);
  border: 1px solid var(--border-subtle);
}
.tc-num {
  margin-left: auto;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--dim);
  letter-spacing: 0.06em;
}
.tc-x {
  appearance: none;
  background: transparent;
  color: var(--dim);
  border: 1px solid transparent;
  border-radius: 8px;
  width: 30px;
  height: 30px;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
}
.tc-x:hover, .tc-x:focus-visible {
  color: var(--ink);
  border-color: var(--border-subtle);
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
  padding: 14px;
  border-radius: calc(var(--radius-panel) + 2px);
  background: color-mix(in srgb, var(--bg2) 72%, transparent);
  border: 1px solid var(--border-subtle);
}
.tc-portrait {
  flex: none;
  width: 84px;
  height: 84px;
  border-radius: 18px;
  overflow: hidden;
  display: grid;
  place-items: center;
  background: var(--tile2);
  border: 2px solid color-mix(in srgb, var(--gold) 50%, var(--cyan) 30%);
  box-shadow: 0 8px 24px color-mix(in srgb, var(--cyan) 18%, transparent);
}
.tc-portrait > :is(img, svg) {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.tc-title-block {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.tc-name {
  margin: 0;
  font-size: 24px;
  font-weight: 800;
  line-height: 1.15;
  color: var(--ink);
  overflow-wrap: anywhere;
}
.tc-role {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--cyan);
}
.tc-badges, .tc-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.tc-chip {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--ink) 8%, transparent);
  border: 1px solid var(--border-subtle);
  color: var(--ink);
}
.tc-chip-lo {
  background: color-mix(in srgb, var(--lime) 14%, var(--bg2));
  color: var(--lime);
  border-color: color-mix(in srgb, var(--lime) 38%, transparent);
}
.tc-chip-mcp {
  background: color-mix(in srgb, var(--cyan) 14%, var(--bg2));
  color: var(--cyan);
  border-color: color-mix(in srgb, var(--cyan) 36%, transparent);
}
.tc-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 13px;
  border-radius: var(--radius-panel);
  background: color-mix(in srgb, var(--bg2) 60%, transparent);
  border: 1px solid var(--border-subtle);
}
.tc-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.tc-label {
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--dim);
}
.tc-dim {
  margin: 0;
  font-size: 12px;
  color: var(--dim);
}
.tc-tools-details summary {
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  color: var(--cyan);
}
.tc-tools-scroll {
  max-height: 120px;
  overflow-y: auto;
  margin-top: 6px;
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
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--tile) 80%, transparent);
  border: 1px solid var(--border-subtle);
}
.tc-tool-list li.tc-deny {
  color: var(--red);
  border-color: color-mix(in srgb, var(--red) 45%, transparent);
}
.tc-deny-head {
  font-size: 11px;
  font-weight: 700;
  color: var(--red);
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
  padding: 8px 6px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--tile) 76%, transparent);
  border: 1px solid var(--border-subtle);
}
.tc-quick-stats b, .tc-life-grid b {
  font-size: 16px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--ink);
}
.tc-quick-stats span, .tc-life-grid span {
  font-size: 11px;
  color: var(--dim);
}
.tc-back-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}
.tc-back-name {
  font-size: 19px;
  font-weight: 800;
  color: var(--ink);
}
.tc-back-dates {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  font-size: 11px;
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
  padding: 5px 6px;
  text-align: right;
  border-bottom: 1px solid var(--border-subtle);
  white-space: nowrap;
}
.tc-seasons th:first-child, .tc-seasons td:first-child {
  text-align: left;
}
.tc-seasons th {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--dim);
}
.tc-seasons tr.tc-current-season td {
  color: var(--gold);
  font-weight: 700;
}
.tc-now {
  font-size: 9px;
  padding: 1px 4px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--gold) 22%, transparent);
  color: var(--gold);
}
.tc-persona {
  margin: 6px 0 0;
  padding: 8px;
  font-size: 11px;
  max-height: 110px;
  overflow-y: auto;
  white-space: pre-wrap;
  background: var(--bg2);
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
}
.tc-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
  padding-top: 4px;
}
.tc-actions .tc-flip-btn {
  margin-right: auto;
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
