export const STYLE_CREATE_AND_DIALOGS = `/* CREATE view — the "New squad" form and, below it, the existing-squads switcher list. */
.create-options { display: grid; grid-template-columns: minmax(0, 1fr); column-gap: 16px; align-items: start; }
@media (min-width: 980px) {
  .create-options:has(> .w-choice) { grid-template-columns: minmax(285px, 1fr) minmax(0, 2fr); }
}
#view-create .create-options > .w-choice { border-width: calc(2px * var(--border-scale)); padding: 16px 18px; gap: 12px; }
#view-create .create-options h4 { font-size: 16px; padding-bottom: 8px; color: var(--ink); border-bottom: calc(1px * var(--border-scale)) solid var(--border-subtle, var(--tile2)); }
.create { container-type: inline-size; min-width: 0; }
.create .form { min-width: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; }
.create .form > * { min-width: 0; grid-column: 1 / -1; margin: 0; }
.create .form > label { grid-column: auto; justify-content: flex-end; }
.create .form > label:has([data-f="modelRouting"]):nth-child(3) { grid-column: 1 / -1; }
.create .form > button { justify-self: start; }
.create [data-create-files] { overflow-wrap: anywhere; font-size: 12px; }
@container (max-width: 520px) {
  .create .form { grid-template-columns: minmax(0, 1fr); }
  .create .mrow .mmeta { grid-column: 2 / -1; }
}
#view-create .w-choice > label, #view-create .w-choice .row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
#view-create .w-choice > label select { min-width: 0; max-width: 100%; }
#view-create .w-choice > .btn { align-self: flex-start; }
#view-create .create .form > label { margin: 0; }
#view-create .create .form > label > :is(input,select) { width: 100%; min-width: 0; text-overflow: ellipsis; }
#view-create .role-models { min-width: 0; container-type: inline-size; }
#view-create .role-models > summary { cursor: pointer; font-size: 14px; font-weight: 600; }
#view-create .role-models .role-pick {
  display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); gap: 12px;
  align-items: start; border-top: 1px solid var(--tile2); margin: 0; padding: 12px 0;
  text-transform: none; letter-spacing: normal; font-size: 14px; color: var(--ink);
}
#view-create .role-pick :is(strong,span,small) { display: block; min-width: 0; overflow-wrap: anywhere; }
#view-create .role-pick small { margin-top: 4px; color: var(--dim); font-weight: 400; font-size: 12px; }
#view-create .role-pick select { width: 100%; }
#view-create .role-pick > strong { align-self: center; }
@container (max-width: 480px) {
  #view-create .role-models .role-pick { grid-template-columns: 1fr; gap: 6px; }
}
#view-create .preset-personalize { min-width: 0; container-type: inline-size; border-top: 1px solid var(--tile2); padding-top: 10px; }
#view-create .preset-personalize > summary { cursor: pointer; font-size: 14px; font-weight: 600; color: var(--ink); }
#view-create .preset-personalize-body { display: flex; flex-direction: column; gap: 10px; margin-top: 10px; min-width: 0; }
#view-create .preset-personalize-body > label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--dim); width: calc(50% - 7px); min-width: 0; }
@container (max-width: 520px) {
  #view-create .preset-personalize-body > label { width: 100%; }
}
#view-create .preset-name-field input {
  width: 100%; min-width: 0; font: inherit; font-weight: 400; text-transform: none; letter-spacing: normal;
  background: var(--bg2); color: var(--ink); border: calc(2px * var(--border-scale)) solid var(--ink);
  padding: calc(6px * var(--density-scale)) calc(8px * var(--density-scale)); font-size: 13px; border-radius: var(--radius);
}
#view-create .preset-personalize-body select:focus, #view-create .preset-name-field input:focus {
  outline: none; border-color: var(--gold); box-shadow: 0 0 0 2px color-mix(in srgb, var(--gold) 35%, transparent);
}
#view-create .preset-names { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 14px; min-width: 0; }
#view-create .preset-name-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; margin: 0; font-size: 12px; color: var(--dim); text-transform: none; letter-spacing: normal; }
#view-create .preset-name-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; min-width: 0; }
#view-create .preset-name-head strong { color: var(--ink); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#view-create .preset-name-head small { color: var(--dim); font-size: 12px; flex: none; white-space: nowrap; }
@container (max-width: 520px) {
  #view-create .preset-names { grid-template-columns: minmax(0, 1fr); }
}
details { margin: 8px 0 }
/* Members checklist: one row per gateway agent, wide enough at the frame's ~980px to hold the
   checkbox, coordinator radio, name, and model/workspace meta on a single line at 13px — the meta column
   ellipsizes instead of wrapping when it does not fit, same rule the SQUAD HUD's member names use
   (panel-app.ts's fitRow/.namecol handling) applied here with plain CSS since this row is markup,
   not measured SVG text. */
.create .field { display: flex; flex-direction: column; gap: 6px; margin: 10px 0; }
.create .field > .lbl { font-size: 12px; color: var(--dim); text-transform: none; letter-spacing: 0; }
/* CREATE's own fields: label over its control, the same shape as the drawer form. */
.create .form > label, .create .form > details > label { display: flex; flex-direction: column; gap: 4px; margin: 10px 0; font-size: 12px; color: var(--dim); }
.create .form > label input, .create .form > details > label input {
  font: inherit; font-weight: 400; text-transform: none; letter-spacing: normal; background: var(--bg2); color: var(--ink);
  border: calc(2px * var(--border-scale)) solid var(--ink); padding: calc(6px * var(--density-scale)) calc(8px * var(--density-scale)); font-size: 13px; border-radius: var(--radius);
}
.create .form > label input:focus, .create .form > label select:focus, .create .form > details > label input:focus {
  outline: none; border-color: var(--gold); box-shadow: 0 0 0 2px color-mix(in srgb, var(--gold) 35%, transparent);
}
#view-create .squad-tile { display: block; text-align: left; font: inherit; color: var(--ink); background: var(--tile2); border: calc(2px * var(--border-scale)) solid var(--ink); border-radius: var(--radius); padding: 8px 12px; }
#view-create button.squad-tile { cursor: pointer; }
#view-create a.squad-tile { text-decoration: none; }
#view-create .squad-tile:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
#view-create .squad-tile .role { color: var(--dim); font-size: 12px; }
.create .mem-list { display: flex; flex-direction: column; gap: 6px; max-height: 360px; overflow-y: auto; }
.create .mrow {
  display: grid; grid-template-columns: 18px max-content minmax(90px, 160px) 1fr; gap: 10px; align-items: center;
  background: var(--bg2); border: calc(2px * var(--border-scale)) solid var(--ink); padding: calc(6px * var(--density-scale)) calc(8px * var(--density-scale)); font-size: 13px; min-width: 0; border-radius: var(--radius);
}
.create .mrow.off { opacity: 0.5; }
.create .mrow > label { display: flex; align-items: center; }
.create .mrow input[type="checkbox"], .create .mrow input[type="radio"] { width: auto; margin: 0; flex: none; }
.create .mrow .radio { display: flex; align-items: center; gap: 4px; font-size: 12px; color: var(--dim); white-space: nowrap; }
.create .mrow .mname, .create .mrow .mmeta { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.create .mrow .mmeta { color: var(--dim); font-size: 12px; }
.create .mrow.warn-ws { border-color: color-mix(in srgb, var(--orange) 55%, var(--ink)); }
.create .badge-warn, .create .badge-dim { display: inline-block; margin-left: 6px; padding: 1px 6px; border-radius: min(999px, calc(var(--radius) * 100)); font-size: 12px; font-weight: 600; vertical-align: middle; }
.create .badge-warn { color: var(--orange); border: 1px solid color-mix(in srgb, var(--orange) 45%, transparent); background: color-mix(in srgb, var(--orange) 12%, transparent); }
.create .badge-dim { color: var(--dim); border: 1px solid var(--border-subtle); background: var(--tile2); }
.create-steps { list-style: none; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin: 0 0 14px; padding: 0; }
.create-steps li { display: flex; align-items: center; gap: 6px; padding: 6px 10px; border: 1px solid var(--border-subtle); border-radius: var(--radius-panel); background: var(--bg2); color: var(--dim); font-size: 12px; font-weight: 600; }
.create-steps li span { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 50%; background: var(--tile2); color: var(--ink); font-size: 12px; font-variant-numeric: tabular-nums; }
.create-steps li.is-active { color: var(--ink); border-color: color-mix(in srgb, var(--gold) 50%, var(--border-subtle)); }
.create-steps li.is-active span { background: var(--gold); color: var(--bg); }
.create-step-head { grid-column: 1 / -1; margin-top: 6px; padding-top: 8px; border-top: 1px solid var(--border-subtle); font-size: 13px; display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 10px; }
.create-step-head strong { color: var(--ink); }
.staffing-checks { margin: 8px 0; display: grid; gap: 4px; }
.staffing-checks .lbl { font-size: 12px; font-weight: 700; color: var(--dim); }
.staffing-check { font-size: 12px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }

/* TEAM CHECK — the doctor's findings, as a FIGHT-stage strip and per-field lines in a drawer form. */
.teamcheck { border: calc(1px * var(--border-scale)) solid var(--dim); padding:6px 10px; margin-bottom:8px }
.teamcheck .err, .finding.error { color: var(--red) }
.teamcheck .warn, .finding.warn { color: var(--orange) }
/* Warnings collapse into "N notes"; errors stay listed open above. */
.teamcheck summary { cursor: pointer; color: var(--dim); font-size: 12px; }
.finding { font-size: 12px; margin: 2px 0 6px }

/* strip + wizard — the FIGHT stage's one action strip and the ADD wizard (Who step, shape picker,
   the CHOICES fields' Custom… input, the skills checklist). The strip and its buttons need nothing
   beyond .stage-actions/.btn, already above. */
/* The Who step's and shape picker's tiles are <button>s (focusable, keyboard-activatable), so they
   need their own reset: a <button> otherwise carries its own border/background/font. Existing agent can be disabled (no eligible
   host agent, or the catalog not yet usable). */
#drawer .grid.arche-grid button.tile {
  appearance: none; -webkit-appearance: none; font: inherit; color: inherit; width: 100%;
}
#drawer .grid.arche-grid button.tile:disabled { opacity: 0.45; cursor: not-allowed; }
#drawer .grid.arche-grid button.tile:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
/* A CHOICES field's Custom… text input: a plain sibling of its <select>, not wrapped in a <label>,
   so it needs its own width — .form's flex column already gives it the shared 10px gap. */
#drawer .form input[data-f-custom] { width: 100%; }
/* The skills checklist can run long (every eligible skill plus every other skill the host knows);
   cap it so one specialist's form does not push Save off the drawer's viewport. */
#drawer .form .field.skills { max-height: 180px; overflow-y: auto; padding-right: 4px; }

/* Browse buttons on every directory input, and the in-panel folder browser they open (#browse sits
   outside #drawer so a poll's re-render never closes it). */
.dirbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 2px 0 6px; font-size: 12px; }
.dirhint { font-size: 12px; text-transform: none; letter-spacing: normal; }
.dirhint.ok { color: var(--lime); }
.dirhint.note { color: var(--dim); }
.dirhint.warn { color: var(--orange); }
.dirhint.error { color: var(--red); }
.infer { margin: 8px 0; }
.infer .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 8px 0; }
.infer-line { margin: 6px 0; word-break: break-word; overflow-wrap: anywhere; line-height: 1.5; }
.infer-scope { display: inline-flex; align-items: center; padding: 1px 7px; margin: 0 4px; border-radius: min(999px, calc(var(--radius) * 100)); font-size: 12px; font-weight: 700; color: var(--orange); border: 1px solid color-mix(in srgb, var(--orange) 42%, transparent); background: color-mix(in srgb, var(--orange) 12%, transparent); vertical-align: middle; }
.infer-edit { display: flex; flex-direction: column; gap: 8px; margin: 10px 0; padding: 12px; background: var(--bg2); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) + 2px); }
.infer-edit label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; font-weight: 600; color: var(--dim); }
.infer-edit input { width: 100%; min-width: 0; font: inherit; font-size: 13px; text-transform: none; letter-spacing: normal; padding: 8px 10px; background: var(--tile); color: var(--ink); border: 1px solid var(--border-subtle); border-radius: calc(var(--radius) * 0.75); box-sizing: border-box; }
.infer-edit input:focus { outline: none; border-color: var(--cyan); box-shadow: 0 0 0 3px color-mix(in srgb, var(--cyan) 22%, transparent); }
.infer-ok { color: var(--lime); }
.infer-confirm { border: 1px solid color-mix(in srgb, var(--orange) 60%, transparent); background: color-mix(in srgb, var(--orange) 8%, var(--bg2)); border-radius: calc(var(--radius) + 2px); padding: 12px; margin: 10px 0; display: flex; flex-direction: column; gap: 6px; }
.infer-confirm p { margin: 0; word-break: break-word; overflow-wrap: anywhere; font-size: 12.5px; line-height: 1.45; }
.infer-load { height: 6px; background: var(--tile2); overflow: hidden; position: relative; }
.infer-load[hidden] { display: block; visibility: hidden; }
.infer-load i { position: absolute; top: 0; bottom: 0; width: 35%; background: var(--cyan); animation: browse-slide 1s linear infinite; }
#browse:empty { display: none; }
#browse { position: fixed; top: 0; left: 0; right: 0; bottom: 0; z-index: 200; display: flex; align-items: center; justify-content: center; }
#browse .browse-back { position: absolute; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0, 0, 0, 0.6); }
#browse .browse-box { position: relative; width: min(560px, 94vw); max-height: 86vh; display: flex; flex-direction: column; gap: 8px; background: var(--tile); color: var(--ink); border: calc(4px * var(--border-scale)) solid var(--ink); box-shadow: calc(6px * var(--shadow-hard-scale)) calc(6px * var(--shadow-hard-scale)) 0 var(--shadow), var(--shadow-soft); border-radius: var(--radius); padding: 12px; }
#browse .browse-box:focus { outline: none; }
#browse h2 { margin: -12px -12px 4px; padding: 4px 12px; background: var(--ink); color: var(--bg); font-family: var(--font-content); font-weight: 700; text-transform: none; font-size: 12px; letter-spacing: 0; }
#browse .browse-load { height: 6px; background: var(--tile2); overflow: hidden; position: relative; }
#browse .browse-load[hidden] { display: block; visibility: hidden; }
#browse .browse-load i { position: absolute; top: 0; bottom: 0; width: 35%; background: var(--cyan); animation: browse-slide 1s linear infinite; }
@keyframes browse-slide { 0% { left: -35%; } 100% { left: 100%; } }
#browse .browse-path { display: flex; gap: 6px; align-items: center; }
#browse .browse-path input { flex: 1 1 auto; min-width: 0; font: inherit; font-size: 13px; text-transform: none; letter-spacing: normal; background: var(--bg2); color: var(--ink); border: calc(2px * var(--border-scale)) solid var(--ink); padding: calc(6px * var(--density-scale)) calc(8px * var(--density-scale)); border-radius: var(--radius); }
#browse .browse-path input:focus { outline: none; border-color: var(--gold); box-shadow: 0 0 0 2px color-mix(in srgb, var(--gold) 35%, transparent); }
#browse .browse-err { color: var(--red); font-size: 12px; }
#browse .browse-list { flex: 1 1 auto; min-height: 120px; max-height: 40vh; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; border: calc(2px * var(--border-scale)) solid var(--ink); padding: 4px; background: var(--bg2); }
#browse .browse-row { display: block; text-align: left; font: inherit; font-size: 13px; text-transform: none; letter-spacing: normal; color: var(--ink); background: transparent; border: calc(2px * var(--border-scale)) solid transparent; padding: 4px 8px; cursor: pointer; border-radius: var(--radius); }
#browse .browse-row:hover { background: var(--tile2); }
#browse .browse-row:focus-visible { outline: none; border-color: var(--gold); background: var(--tile2); }
#browse .browse-empty { margin: 6px; }
#browse .browse-hidden { display: flex; align-items: center; gap: 6px; font-size: 12px; text-transform: none; }
#browse .browse-actions { display: flex; gap: 8px; justify-content: flex-end; }
#browse button:focus-visible { outline: 3px solid var(--cyan); outline-offset: 2px; }
#browse .btn[disabled] { opacity: 0.45; cursor: default; }

/* victory — the banner poll() shows (unless the squad's ui.victory is "silent") when a card
   reaches done. Display tier throughout; fixed and centered so it reads over any view. */
#victory { position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: 999; text-align: center; pointer-events: none; background: var(--tile); border: calc(2px * var(--border-scale)) solid var(--tile2); border-radius: var(--radius); padding: 20px 32px; box-shadow: var(--shadow-soft); }
body:has(.view:not([hidden]) .panel.start) #victory { display: none; }
#victory .v-title {
  letter-spacing: calc(0.12em * var(--case-tracking-scale));
  font-size: 44px; color: var(--gold);
  animation: var(--anim-victory-shake) 0.09s steps(1) 6 alternate;
}
#victory .v-sub {
  margin-top: 8px; font-family: var(--font-content); font-weight: 700; text-transform: none;
  letter-spacing: 0; font-size: 16px; color: var(--ink);
}
#victory.quiet { top: 64px; transform: translate(-50%, 0); padding: 10px 20px; max-width: min(560px, calc(100% - 32px)); }
#victory.quiet .v-title { font-size: 16px; animation: none; }
#victory.quiet .v-sub { margin-top: 4px; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prog { min-height: 30px; margin: 6px 0 2px; visibility: hidden; }
.prog.on { visibility: visible; }
.prog .prog-bar { height: 6px; background: var(--tile2); overflow: hidden; position: relative; border-radius: var(--radius); }
.prog .prog-bar i { position: absolute; top: 0; bottom: 0; left: 0; width: 35%; background: var(--cyan); animation: browse-slide 1s linear infinite; }
.prog .prog-bar i.det { animation: none; transition: width 0.3s; }
.prog .prog-label { display: block; margin-top: 3px; font-size: 12px; color: var(--dim); text-transform: none; letter-spacing: normal; }
#toasts { position: fixed; right: 12px; bottom: 12px; z-index: 150; display: flex; flex-direction: column; gap: 8px; max-width: min(380px, calc(100vw - 24px)); }
.toast { display: flex; gap: 8px; align-items: center; padding: 8px 10px; background: var(--bg2); border: calc(2px * var(--border-scale)) solid var(--cyan); border-radius: var(--radius); font-size: 13px; text-transform: none; letter-spacing: normal; }
.toast.err { border-color: var(--red); }
.toast span { flex: 1 1 auto; }
.toast .x { position: static; flex: none; }
@media (prefers-reduced-motion: reduce) { .prog .prog-bar i { animation: none; width: 100%; opacity: 0.45; } .prog .prog-bar i.det { opacity: 1; } }
@keyframes victory-shake {
  0% { transform: translate(-3px, 0); }
  100% { transform: translate(3px, 0); }
}

/* Destructive-action confirm: OpenClaw's confirm dialog (a native modal <dialog>, its exec-approval card) in the tab's tokens. */
dialog.danger-confirm { width: min(540px, calc(100vw - 48px)); max-width: calc(100vw - 48px); max-height: calc(100dvh - 48px); margin: auto; padding: 0; border: 0; border-radius: var(--radius-panel); background: transparent; color: var(--ink); overflow: auto; box-shadow: var(--shadow-soft); }
dialog.danger-confirm::backdrop { background: color-mix(in srgb, var(--bg) 82%, transparent); backdrop-filter: blur(4px); }
.danger-confirm-card { display: flex; flex-direction: column; padding: 20px; background: color-mix(in srgb, var(--red) 5%, var(--bg)); border: 1px solid color-mix(in srgb, var(--red) 45%, var(--border-subtle, var(--tile2))); border-radius: var(--radius-panel); }
.danger-confirm-title { margin: 0; padding: 0; border: 0; background: none; font-family: var(--font-content); font-size: 14px; font-weight: 600; line-height: 1.4; letter-spacing: 0; text-transform: none; color: var(--ink); overflow-wrap: anywhere; }
.danger-confirm-sub { margin: 4px 0 0; font-size: 13px; line-height: 1.45; color: var(--dim); white-space: pre-line; overflow-wrap: anywhere; }
.danger-confirm-acts { margin-top: 16px; display: flex; flex-wrap: wrap; gap: 8px; }
`;
