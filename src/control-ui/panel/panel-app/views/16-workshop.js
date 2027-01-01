import { SNAPSHOT, esc, renderTier2Bar, state } from "../core/01-squad-query.js";
import { viewHead } from "../squad/04b-empty-catalog.js";
import { errorsMarkup, clearErrors } from "../forms/09-field-markup.js";
import { JOB_LABELS, PROG, postJob, progressMarkup } from "../core/11-read-form.js";
import { confirmDanger } from "../core/11c-danger-confirm.js";
import { render } from "../drawers/12-first-drawer-control.js";
import { go } from "../core/13b-on-browse-click.js";
import { applyProposedWorkflowDraft } from "../workflows/07b-render-workflow-proposal-review.js";
import { recordsUrl } from "./15-records.js";
import { renderSkillChangesStrip, restoreSkillBlock, skillBlockKept } from "./18-skill-changes.js";
// ---------------------------------------------------------------------------------------------
// WORKSHOP: workflow suggestions and pending workflow proposals in one list. The host renders the markup
// (workshop-view.ts); the page fetches it when the view opens and posts Apply and Discard.
/** The Workshop state of the squad in view; null once another squad is picked. */
function workshopFor() {
  return state.workshop && SNAPSHOT.configured !== false && state.workshop.squad === SNAPSHOT.squad.id ? state.workshop : null;
}
/** Reads the list. A forced read keeps the list on screen until the new one arrives. */
export function ensureWorkshop(refresh, reload) {
  if (SNAPSHOT.configured === false) return;
  var shown = workshopFor();
  if (!refresh && !reload && shown) return;
  var squad = SNAPSHOT.squad.id;
  var ws = { squad: squad, loading: true, html: shown && !shown.error ? shown.html || "" : "" };
  state.workshop = ws;
  var settle = function (next) {
    if (workshopFor() !== ws) return;
    state.workshop = { squad: squad, html: next.html || "", error: next.error || "" };
    render();
  };
  fetch(recordsUrl(refresh ? "?workshop=1&refresh=1" : "?workshop=1"), { credentials: "include" })
    .then(function (r) { return r.json(); })
    .then(function (body) {
      settle(body && body.ok ? body : { error: body && body.code === "token" ? "Reload the tab to read the Workshop." : (body && body.errors && body.errors[0]) || "The Workshop could not be read." });
    })
    .catch(function (e) {
      settle({ error: "The Workshop could not be read: " + String((e && e.message) || e) });
    });
}
function renderWorkshop() {
  var ws = workshopFor();
  if (!ws || (ws.loading && !ws.html)) return '<p class="dim">Reading the Workshop…</p>';
  var recovery = state.workshopRecovery?.squad === ws.squad ? state.workshopRecovery : null;
  var waiting = !!(ws.loading || ws.busy || recovery);
  var slot = recovery ? recovery.slot : "workshop:" + ws.busyId;
  var action = recovery ? recovery.action : ws.busyAction;
  var progress = ws.busy || recovery ? progressMarkup(slot, JOB_LABELS[action], true) : "";
  var top = '<div class="ws-top"><button type="button" class="quiet" data-ws-refresh="1"' + (waiting ? " disabled" : "") + ">Refresh</button></div>";
  var body = ws.error ? '<p class="dim">' + esc(ws.error) + "</p>" : '<div class="ws-list"' + (waiting ? ' aria-busy="true"' : "") + ">" + ws.html + "</div>";
  return top + progress + errorsMarkup("workshop") + body;
}
/** The view's markup; opening the view is what reads the list. */
function workshopViewMarkup() {
  if (state.view === "#workshop") ensureWorkshop(false);
  return renderWorkshop();
}
/** Each section updates independently so skill activity leaves an open proposal diff in place. */
export function renderWorkshopInto(el) {
  var tier2 = typeof renderTier2Bar === "function" ? renderTier2Bar("workflows") : "";
  var skills = typeof renderSkillChangesStrip === "function" ? renderSkillChangesStrip() : "";
  if (!el.firstChild) el.innerHTML = '<div class="ws-header"></div><div class="ws-content"></div><div class="ws-skill-changes" hidden></div>';
  function update(part, html) {
    if (part.workshopMarkup === html) return;
    part.workshopMarkup = html;
    part.innerHTML = html;
  }
  update(el.querySelector(".ws-header"), viewHead("Workshop", "Workflow suggestions, proposals, and skill changes.") + tier2);
  update(el.querySelector(".ws-content"), workshopViewMarkup());
  var skillBlock = el.querySelector(".ws-skill-changes");
  if (skillBlock.workshopMarkup === skills) return;
  var kept = skillBlockKept(skillBlock);
  skillBlock.hidden = !skills;
  update(skillBlock, skills);
  restoreSkillBlock(kept, skillBlock);
}
/** What the danger dialog asks before a workshop item is discarded. */
function workshopDiscardAsk(title) {
  return { title: "Discard " + (title || "this suggestion") + "?", message: "It leaves the workshop. The squad's settings are not touched.", confirmLabel: "Discard" };
}
/** Asks in the danger dialog before discarding a workshop item; only its red button discards it. */
function askWorkshopDiscard(id, title, digest) {
  var ws = workshopFor();
  return confirmDanger(workshopDiscardAsk(title)).then(function (ok) {
    if (ok && ws && workshopFor() === ws) return workshopAct("workshop-item-discard", id, digest);
  });
}
async function workshopAct(action, id, digest) {
  var ws = workshopFor();
  if (!ws || ws.busy || ws.loading || state.workshopRecovery?.squad === ws.squad) return;
  ws.busy = true;
  ws.busyId = id;
  ws.busyAction = action;
  render();
  var args = { id: id };
  if (digest) args.digest = digest;
  var slot = "workshop:" + id;
  var body = await postJob(action, args, slot, "workshop");
  if (workshopFor() !== ws) return;
  delete PROG[slot];
  ws.busy = false;
  ws.busyId = "";
  ws.busyAction = "";
  if (action === "workshop-item-draft" && body && body.ok && body.proposal) {
    applyProposedWorkflowDraft(body.proposal, { sourceRevision: body.sourceRevision });
    state.workflowSessionKey = body.sessionKey || "";
    clearErrors();
    go("#workflows/add=workflow");
    return;
  }
  if (body && body.ok) ensureWorkshop(false, true);
  render();
}
document.addEventListener("click", function (ev) {
  if (!ev.target || !ev.target.closest) return;
  var apply = ev.target.closest("[data-ws-apply]");
  if (apply) {
    void workshopAct("workshop-item-apply", apply.getAttribute("data-ws-apply"), apply.getAttribute("data-ws-digest"));
    return;
  }
  var draft = ev.target.closest("[data-ws-draft]");
  if (draft) {
    void workshopAct("workshop-item-draft", draft.getAttribute("data-ws-draft"), draft.getAttribute("data-ws-digest"));
    return;
  }
  var discard = ev.target.closest("[data-ws-discard]");
  if (discard) {
    var item = discard.closest("[data-ws-item]");
    var head = item && item.querySelector("h2");
    void askWorkshopDiscard(discard.getAttribute("data-ws-discard"), head ? head.textContent : "", discard.getAttribute("data-ws-digest"));
    return;
  }
  if (ev.target.closest("[data-ws-refresh]")) {
    ensureWorkshop(true);
    render();
  }
});
