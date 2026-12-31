import { SNAPSHOT, esc, squadTitle, state } from "./01-squad-query.js";
import { humanizeId } from "./01b-creature-face.js";
import { actionBody } from "../forms/02-form-for-host-agent.js";
import { clearSentTimers, patchLiveCard, removeLiveCard, trackSentCard } from "../forms/02b-preserved-work-task.js";
import { findMember } from "../squad/04b-empty-catalog.js";
import { commandRead } from "../squad/05-member-status.js";
import { currentWorkMember } from "../squad/05b-away-recap-markup.js";
import { runWorkflowStart } from "../workflows/07c-workflow-width-for-chars.js";
import { setErrors } from "../forms/09-field-markup.js";
import { openCard } from "../drawers/10b-card-drawer.js";
import { post, toast } from "./11-read-form.js";
import { confirmDanger } from "./11c-danger-confirm.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
import { go } from "./13b-on-browse-click.js";

/** The Try again button for a blocked card; small in a Right now row. */
export function cardRetryButton(id, small) {
  var busy = !!(state.cardRetryBusy && state.cardRetryBusy[id]);
  return '<button type="button" class="' + (small ? "btn ghost sm" : "btn") + '" data-card-retry="' + esc(id) + '"' + (busy ? " disabled" : "") + ">" + (busy ? "Starting…" : "Try again") + "</button>";
}

/** Moves a card that waits for review to done; on success the drawer closes. */
export async function approveCard(id) {
  if (state.cardApproveBusy[id]) return;
  state.cardApproveBusy[id] = true;
  var at = state.cardView === id ? "drawer" : "work";
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "card-approve", args: { cardId: id } }, at);
  delete state.cardApproveBusy[id];
  if (body && body.ok) patchLiveCard(id, "done");
  if (body && body.ok && state.cardView === id) go(state.view);
  else render();
  void poll();
}

/** Sends a card that waits for review back to its member with the typed note; on success the drawer reloads the card. */
export async function returnCard(id) {
  if (state.returnBusy) return;
  var note = String(state.returnNote || "").trim();
  if (!note) {
    setErrors(["Say what should change before sending it back."], "drawer");
    render();
    return;
  }
  state.returnBusy = true;
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "card-return", args: { cardId: id, note: note } }, "drawer");
  state.returnBusy = false;
  if (body && body.ok) {
    state.returnFor = "";
    state.returnNote = "";
    if (body.started === false) setErrors(["It is back in To do but did not start: " + body.startError], "drawer");
    patchLiveCard(id, body.started === false ? "todo" : "running");
    toast("Sent back to " + (state.cardDetail && state.cardDetail.card && state.cardDetail.card.agentId ? displayNameOf(state.cardDetail.card.agentId) : "its member") + ".", "ok");
  }
  if (body && body.ok && state.cardView === id) openCard(id);
  else render();
  void poll();
}

/** Removes an archived card from the live list and keeps a submitted approval decision pending. */
export async function cancelCard(id, archiveRunning = false, expectedUpdatedAt = NaN) {
  if (state.cardCancelBusy[id]) return;
  var request = Symbol();
  state.cardCancelBusy[id] = request;
  var at = state.cardView === id ? "drawer" : "work";
  var squad = SNAPSHOT.squad?.id;
  render();
  var args = { cardId: id, ...(archiveRunning ? { archiveRunning: true } : {}), ...(Number.isSafeInteger(expectedUpdatedAt) ? { expectedUpdatedAt } : {}) };
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "card-cancel", args: args }, at);
  if (state.cardCancelBusy[id] !== request || SNAPSHOT.squad?.id !== squad) return;
  if (body?.discardConfirmationRequired) {
    if (!Number.isSafeInteger(expectedUpdatedAt)) {
      setErrors(["Refresh the workflow card before confirming cancellation."], at);
    } else {
      var confirmed = await confirmDanger({
        title: "Cancel this workflow step?",
        message: "This cancels the held step and its dependent cards and deletes their worktrees and unmerged commits.",
        confirmLabel: "Cancel and discard branches",
      });
      if (state.cardCancelBusy[id] !== request || SNAPSHOT.squad?.id !== squad) return;
      if (confirmed) {
        body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "card-cancel", args: { ...args, confirm: true } }, at);
        if (state.cardCancelBusy[id] !== request || SNAPSHOT.squad?.id !== squad) return;
      }
    }
  }
  delete state.cardCancelBusy[id];
  var archived = body?.ok && body.archived;
  if (archived) {
    removeLiveCard(id);
    toast(body.archivedRunning ? "Card archived. Its run may continue." : "Card cancelled.", "ok");
  }
  if (body?.ok && body.decisionSent) toast("Cancellation requested.", "ok");
  if (archived && state.cardView === id) go(state.view);
  else render();
  void poll();
}

/** Puts a stopped card back in To do and starts it; an open drawer reloads the card. */
export async function retryCard(id) {
  if (state.cardRetryBusy[id]) return;
  state.cardRetryBusy[id] = true;
  render();
  var at = state.cardView ? "drawer" : "work";
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "card-retry", args: { cardId: id } }, at);
  delete state.cardRetryBusy[id];
  if (body && body.ok && body.started === false) setErrors(["It is back in To do but did not start: " + body.startError], at);
  if (body && body.ok) patchLiveCard(id, body.started === false ? "todo" : "running");
  if (body && body.ok && state.cardView === id) openCard(id);
  else render();
  void poll();
}

/** Submits the Squad command bar: assigns a task to a member or starts a workflow. */
export async function giveWork() {
  if (state.workBusy) return;
  var input = document.querySelector('[data-work="task"]');
  var cmd = commandRead(input ? input.value : "");
  if (cmd.kind !== "task" && !cmd.pick) {
    setErrors([cmd.kind === "member" ? "Choose a member for this task." : "Choose a workflow to run."], "work");
    render();
    return;
  }
  if (cmd.kind === "workflow") {
    if (cmd.task) {
      setErrors(["Use the workflow command without a task."], "work");
      render();
      return;
    }
    state.workJustSent = true;
    void runWorkflowStart(cmd.pick.id);
    return;
  }
  var named = cmd.kind === "member" ? cmd.pick.id : "";
  var task = cmd.task;
  if (!task) {
    if (named) {
      setErrors(["Enter a task for " + cmd.pick.name + "."], "work");
      render();
    }
    return;
  }
  if (named) state.workMember = named;
  var form = { fields: { assignMember: named || currentWorkMember(), task: task, priority: "normal", notes: "" } };
  var built = actionBody("assign", form);
  state.sentCard = null;
  clearSentTimers();
  state.workBusy = true;
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: built.action, args: built.args }, "work");
  state.workBusy = false;
  if (!body || !body.ok) { render(); return; }
  if (body.cardId) trackSentCard(body, form.fields.assignMember, task);
  // The captured element may be detached (a poll re-rendered the form mid-request): clear through the render's own preservation.
  state.workJustSent = true;
  render();
  void poll();
}

/** Ephemerals use their configured name. Standing members prefer the gateway name, then their
 * snapshot name. Humanise the id when there is no display name. */
export function displayNameOf(id) {
  var ephs = (SNAPSHOT && SNAPSHOT.ephemerals) || [];
  for (var i = 0; i < ephs.length; i++) {
    var eph = ephs[i];
    if (eph.id === id) return (eph.identity && eph.identity.name) || humanizeId(id);
  }
  var g = state.live && state.live.gateway && state.live.gateway.ok ? state.live.gateway.data[id] : null;
  var m = SNAPSHOT.members ? findMember(id) : null;
  var name =
    (g && g.identity && g.identity.name) ||
    (m && (m.displayName || (m.identity && m.identity.name))) ||
    "";
  return name && name !== id ? name : humanizeId(id);
}

/** Announces a squad that just came up via a quiet toast. */
export function announceSquadReady() {
  toast("Squad ready: " + squadTitle(SNAPSHOT), "ok");
}

/** True when reduced motion is requested by the visitor or the active skin disables animation. */
export function prefersReducedMotion() {
  if (typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return true;
  if (typeof getComputedStyle === "function" && typeof document !== "undefined" && document.documentElement) {
    return getComputedStyle(document.documentElement).getPropertyValue("--anim-pulse").trim() === "none";
  }
  return false;
}

/** Looks up a card by id from the latest live board snapshot, or null. */
export function liveCardById(cardId) {
  var list = state.live && state.live.cards && state.live.cards.ok ? state.live.cards.data.list || [] : [];
  for (var i = 0; i < list.length; i++) if (list[i].id === cardId) return list[i];
  return null;
}
