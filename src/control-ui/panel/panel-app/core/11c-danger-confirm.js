import { esc } from "./01-squad-query.js";
// ---------------------------------------------------------------------------------------------
// DANGER CONFIRM: a destructive action asks in a native modal <dialog> first, as OpenClaw's own confirm
// does: the question, what the action destroys, a red button that runs it, and Cancel holding the
// keyboard. The tab's frame has no allow-modals, so window.confirm() never shows; showModal() does.
var DANGER_CONFIRM_FINISH = null;
export function cancelDangerConfirm() {
  if (DANGER_CONFIRM_FINISH) DANGER_CONFIRM_FINISH(false);
}
/** The dialog's content: the question, what the action destroys, the red button and Cancel. */
function dangerConfirmMarkup(opts) {
  return (
    '<div class="danger-confirm-card"><h2 class="danger-confirm-title" id="danger-confirm-title">' + esc(opts.title) + "</h2>" +
    '<p class="danger-confirm-sub" id="danger-confirm-sub">' + esc(opts.message) + "</p>" +
    '<div class="danger-confirm-acts"><button type="button" class="btn danger" data-danger-yes="1">' + esc(opts.confirmLabel) + "</button>" +
    '<button type="button" class="btn ghost" data-danger-no="1" autofocus>Cancel</button></div></div>'
  );
}
/** Resolves true only when the red button is pressed; Cancel, Escape and a click on the backdrop resolve false. A second ask while one dialog is open resolves false. */
export function confirmDanger(opts) {
  if (DANGER_CONFIRM_FINISH) return Promise.resolve(false);
  var opener = document.activeElement;
  var dialog = document.createElement("dialog");
  dialog.className = "danger-confirm";
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-labelledby", "danger-confirm-title");
  dialog.setAttribute("aria-describedby", "danger-confirm-sub");
  dialog.innerHTML = dangerConfirmMarkup(opts);
  return new Promise(function (resolve) {
    function finish(ok) {
      if (DANGER_CONFIRM_FINISH !== finish) return;
      DANGER_CONFIRM_FINISH = null;
      if (dialog.open) dialog.close();
      dialog.remove();
      if (opener && opener.isConnected && opener.focus) opener.focus({ preventScroll: true });
      resolve(ok);
    }
    DANGER_CONFIRM_FINISH = finish;
    var backdropPressed = false;
    // The tab's own click and key handlers must not act on what happens inside the dialog.
    dialog.addEventListener("pointerdown", function (ev) {
      backdropPressed = ev.target === dialog && ev.button === 0;
    });
    dialog.addEventListener("click", function (ev) {
      ev.stopPropagation();
      if (ev.target.closest("[data-danger-yes]")) finish(true);
      else if (ev.target.closest("[data-danger-no]")) finish(false);
      else if (ev.target === dialog && backdropPressed) finish(false);
      backdropPressed = false;
    });
    dialog.addEventListener("keydown", function (ev) { ev.stopPropagation(); });
    dialog.addEventListener("cancel", function (ev) {
      ev.preventDefault();
      finish(false);
    });
    dialog.addEventListener("close", function () { finish(false); });
    document.body.appendChild(dialog);
    try {
      dialog.showModal();
    } catch {
      finish(false);
      return;
    }
    var cancel = dialog.querySelector("[data-danger-no]");
    if (cancel) cancel.focus();
  });
}
