import { formForArchetype, formForEphemeral, formForHostAgent, formForMember, formForSquad, splitList } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, esc, replaceSnapshot, squadQuery, state } from "./01-squad-query.js";
import { CUSTOM_SENTINEL, existingLeadDomains, squadFormWithProjects } from "./01b-creature-face.js";
import { formForAssign, formForIdentity, formForTemplate, hostAddPick } from "../forms/02-form-for-host-agent.js";
import { catalogOrLoading, findEphemeral, findMember } from "../squad/04b-empty-catalog.js";
import { findArchetype, hasUsableHostAgent } from "../squad/06-render-ephemeral-facts.js";
import { clearErrors, refusalLines, setErrors } from "../forms/09-field-markup.js";
import { applySkin } from "./11b-resume-job.js";
import { render } from "../drawers/12-first-drawer-control.js";
import { syncMemoryAdapter, syncWfHash } from "./13b-on-browse-click.js";
/** Every [data-f] input in the drawer, keyed by its data-f attribute. A checkbox group sharing one data-f (dashboards, skills) collapses to a
 * comma-joined list of the checked values. A CHOICES select's Custom… sentinel resolves to its sibling [data-f-custom] value, so only this function
 * ever sees the sentinel. skillsOther stays in place: currentForm() reads only base.fields' keys, and applyDraft() needs it to restore the Other input's text. */
export function readForm() {
  var drawer = document.getElementById("drawer");
  var inputs = drawer.querySelectorAll("[data-f]");
  var out = {};
  var initialModel;
  var checkboxGroups = {};
  for (var i = 0; i < inputs.length; i++) {
    var el = inputs[i];
    var key = el.dataset.f;
    if (key === "model") initialModel = el.parentElement?.dataset?.initialModel;
    if (el.type === "checkbox") {
      if (!checkboxGroups[key]) checkboxGroups[key] = [];
      if (el.checked) checkboxGroups[key].push(el.value);
      continue;
    }
    // A radio group (the customize editor's shape rows) shares one data-f name across several
    // inputs — only the checked one names the value; an unchecked sibling must never overwrite it.
    if (el.type === "radio") {
      if (el.checked) out[key] = el.value;
      continue;
    }
    out[key] = el.value;
  }
  for (var group in checkboxGroups) {
    out[group] = checkboxGroups[group].join(", ");
  }
  var customInputs = drawer.querySelectorAll("[data-f-custom]");
  for (var c = 0; c < customInputs.length; c++) {
    var custom = customInputs[c];
    var ckey = custom.dataset.fCustom;
    if (out[ckey] === CUSTOM_SENTINEL) out[ckey] = custom.value;
  }
  // A refresh must not turn the displayed OpenClaw model into a pending edit.
  if (initialModel !== undefined && out.model === initialModel) delete out.model;
  if (Object.prototype.hasOwnProperty.call(out, "skillsOther")) {
    out.skills = (checkboxGroups.skills || []).concat(splitList(out.skillsOther)).join(", ");
  }
  return out;
}

/** Restores state.draft (captured by render() before it rebuilds the drawer) into the fresh inputs, so a re-render never wipes what the operator typed.
 * A CHOICES select whose draft value is not among its rebuilt options selects Custom… and hands the value to its [data-f-custom], as readForm() would produce. */
export function applyDraft() {
  if (!state.draft) return;
  var drawer = document.getElementById("drawer");
  var inputs = drawer.querySelectorAll("[data-f]");
  for (var i = 0; i < inputs.length; i++) {
    var el = inputs[i];
    var key = el.dataset.f;
    if (!Object.prototype.hasOwnProperty.call(state.draft, key)) continue;
    if (el.readOnly && key.indexOf("wfStepId") === 0) continue;
    if (el.type === "checkbox") {
      var list = state.draft[key]
        ? state.draft[key].split(",").map(function (s) { return s.trim(); })
        : [];
      el.checked = list.indexOf(el.value) !== -1;
    } else if (el.type === "radio") {
      el.checked = el.value === state.draft[key];
    } else if (el.tagName === "SELECT") {
      var draftValue = state.draft[key];
      var hasOption = false;
      for (var oi = 0; oi < el.options.length; oi++) {
        if (el.options[oi].value === draftValue) { hasOption = true; break; }
      }
      var customEl = drawer.querySelector('[data-f-custom="' + key + '"]');
      if (!hasOption && customEl) {
        el.value = CUSTOM_SENTINEL;
        customEl.hidden = false;
        customEl.value = draftValue;
      } else {
        el.value = draftValue;
      }
    } else {
      el.value = state.draft[key];
    }
  }
  if (typeof syncMemoryAdapter === "function") syncMemoryAdapter();
  if (typeof syncMemberRuntime === "function") syncMemberRuntime();
}

/** Shows ACP fields when the member Runtime select is set to ACP. */
export function syncMemberRuntime() {
  if (typeof document === "undefined") return;
  var sel = document.querySelector('#drawer [data-f="runtimeType"]');
  if (!sel) return;
  var isAcp = sel.value === "acp";
  var boxes = document.querySelectorAll("#drawer [data-acp-only]");
  for (var i = 0; i < boxes.length; i++) boxes[i].hidden = !isAcp;
}

/** The NodeForm the drawer is currently showing, with live DOM values merged over the base
 * (state.node / state.add) form — including the operator-typed id for a new node, or (the
 * Existing-agent form) the currently chosen hostAgent standing in for one.
 * @returns {(import("../../../../tab-rules/edit-model.js").NodeForm & { editModel?: string }) | null} */
export function currentForm() {
  if (state.cardView) return null;
  var base = null;
  var pick = state.add ? hostAddPick() : "";
  if (state.move === "assign") {
    base = formForAssign();
  } else if (state.move === "identity") {
    base = state.faceFor ? formForIdentity(state.faceFor) : null;
  } else if (state.add === "host" || pick || (state.add === "*" && hasUsableHostAgent(state.catalog))) {
    base = formForHostAgent(catalogOrLoading(), existingLeadDomains(SNAPSHOT.manifest), pick, hostAddPick("role"));
  } else if (state.add === "template") {
    base = formForTemplate();
  } else if (state.add) {
    if (state.add === "*" || state.add === "new" || state.add === "shape:specialist" || state.add === "shape:ephemeral") return null;
    var archetype = findArchetype(state.add);
    if (archetype) base = formForArchetype(archetype);
  } else if (state.node === "squad") {
    base = squadFormWithProjects(formForSquad(SNAPSHOT));
  } else if (state.node) {
    if (findMember(state.node)) base = formForMember(SNAPSHOT, state.node);
    else if (findEphemeral(state.node)) base = formForEphemeral(SNAPSHOT, state.node);
  }
  if (!base || (pick && !base.id)) return null;
  var live = readForm();
  /** @type {Record<string, string>} */
  var fields = {};
  for (var key in base.fields) {
    fields[key] = live[key] !== undefined ? live[key] : base.fields[key];
  }
  var id = base.id;
  if (fields.source === "host") id = fields.hostAgent || "";
  else if (base.isNew && live.id !== undefined) id = live.id;
  var changed = base.kind === "member" && !base.isNew && live.model !== undefined;
  return { kind: base.kind, id: id, isNew: base.isNew, fields: fields, ...(changed ? { editModel: live.model } : {}) };
}

/** Hands the browser a file to save. */
export function saveFile(name, content, mime) {
  var url = URL.createObjectURL(new Blob([content], { type: mime }));
  var a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function () { URL.revokeObjectURL(url); }, 0);
}

/** navigator.clipboard is absent in the sandboxed control-UI frame; fall back to selecting the
 * matching <code> node's text so the operator can still copy it manually. Never throws. */
export function copyText(text) {
  function selectCode() {
    try {
      var codes = document.querySelectorAll("code");
      for (var i = 0; i < codes.length; i++) {
        if (codes[i].textContent === text) {
          var range = document.createRange();
          range.selectNodeContents(codes[i]);
          var sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          return;
        }
      }
    } catch (e) { /* best effort */ }
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(selectCode);
      return;
    }
  } catch (e) { /* fall back to selection */ }
  selectCode();
}

/**
 * Fetches a fresh write nonce from the gateway-authenticated GET `?snapshot=1` route so a POST
 * that hit a 401 `{ code: "nonce" }` can transparently retry once without losing the page state.
 */
export async function refreshSessionNonce(stale) {
  if (typeof SNAPSHOT === "undefined" || !SNAPSHOT || !SNAPSHOT.readToken) return false;
  var squad = SNAPSHOT.configured === false ? undefined : SNAPSHOT.squad && SNAPSHOT.squad.id;
  try {
    var r = await fetch(location.pathname + "?snapshot=1" + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" });
    if (!r.ok) return false;
    var fresh = await r.json();
    if (!fresh || typeof fresh !== "object" || typeof fresh.nonce !== "string" || !fresh.nonce) return false;
    if ((stale && stale()) || (squad && SNAPSHOT.squad && SNAPSHOT.squad.id !== squad)) return false;
    SNAPSHOT.nonce = fresh.nonce;
    if (typeof fresh.readToken === "string" && fresh.readToken) SNAPSHOT.readToken = fresh.readToken;
    state.sessionExpired = false;
    return true;
  } catch (e) {
    return false;
  }
}
/** Reloads the panel session: refreshes the nonce in place when possible, else reloads the tab. */
export async function reloadPanelSession() {
  var ok = await refreshSessionNonce();
  if (ok) {
    clearErrors();
    if (state.workflowEngineCompare) {
      for (var wfId in state.workflowEngineCompare) {
        if (Object.prototype.hasOwnProperty.call(state.workflowEngineCompare, wfId)) {
          state.workflowEngineCompare[wfId].sessionExpired = false;
        }
      }
    }
    render();
    return;
  }
  if (typeof location !== "undefined" && typeof location.reload === "function") location.reload();
}

/**
 * POSTs a nonce-gated body to one of the panel's action routes (manifest edit or action route), applies the response's next nonce and,
 * on success, its refreshed snapshot. On `401 { code: "nonce" }`, refreshes the nonce once via GET `?snapshot=1` and retries.
 * Returns the parsed body (null on an unreachable gateway); on failure it has already set state.errors and rendered, so the caller need only bail out.
 */
export async function post(path, body, at, stale, _retried) {
  body.squad = SNAPSHOT.configured === false ? undefined : SNAPSHOT.squad.id;
  // A manifest save names the manifest it was made from; the gateway refuses it when the squad has changed since.
  var manifestSave = path === "/plugins/clawsquads/panel/manifest";
  if (manifestSave && body.baseDigest === undefined) body.baseDigest = SNAPSHOT.manifestDigest;
  var r;
  try {
    r = await fetch(path, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify(body),
    });
  } catch (e) {
    if ((body.squad && body.squad !== SNAPSHOT.squad?.id) || (stale && stale())) return null;
    setErrors(["could not reach the gateway: " + String((e && e.message) || e)], at);
    render();
    return null;
  }
  var parsed;
  try {
    parsed = await r.json();
  } catch (e) {
    parsed = { ok: false, errors: ["HTTP " + r.status] };
  }
  if (body.squad && body.squad !== SNAPSHOT.squad?.id) return null;
  // One-shot transparent recovery when a stale/evicted write nonce triggers 401 { code: "nonce" }.
  if (!_retried && r.status === 401 && parsed && parsed.code === "nonce" && (!stale || !stale())) {
    var refreshedNonce = await refreshSessionNonce(stale);
    if (body.squad && body.squad !== SNAPSHOT.squad?.id) return null;
    if (stale && stale()) return null;
    if (refreshedNonce) {
      return post(path, Object.assign({}, body, { nonce: SNAPSHOT.nonce }), at, stale, true);
    }
  }
  // Even a discarded request may have consumed the nonce still on this page.
  if (typeof parsed?.nonce === "string" && parsed.nonce && SNAPSHOT.nonce === body.nonce) SNAPSHOT.nonce = parsed.nonce;
  if (stale && stale()) return null;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.ok !== "boolean" ||
      (parsed.ok && (r.status < 200 || r.status >= 300 ||
        (r.status === 202 && (body.async !== true || typeof parsed.jobId !== "string" || !parsed.jobId.trim())))) ||
      (parsed.snapshot != null && (typeof parsed.snapshot !== "object" || Array.isArray(parsed.snapshot))) ||
      (parsed.errors != null && (!Array.isArray(parsed.errors) || !parsed.errors.every(function (line) { return typeof line === "string"; }))) ||
      (parsed.findings != null && (!Array.isArray(parsed.findings) || !parsed.findings.every(function (item) { return item && typeof item === "object"; })))) {
    parsed = { ok: false, errors: ["Invalid gateway response (HTTP " + r.status + ")."] };
  }
  if (!parsed.ok) {
    if (body.action === "card-cancel" && parsed.discardConfirmationRequired === true) return parsed;
    if (parsed.code === "nonce") {
      state.sessionExpired = true;
      if (typeof toast === "function") {
        toast("Session expired. Reload to continue.", "err", { label: "Reload session", run: function () { void reloadPanelSession(); } });
      }
    }
    var reasons = (parsed.errors || []).filter(function (line) { return line.trim(); });
    if (!reasons.length) {
      var message = [parsed.message, parsed.error, parsed.error?.message].find(function (line) { return typeof line === "string" && line.trim(); });
      reasons = [message || "The gateway refused the request (HTTP " + r.status + ")."];
    }
    parsed.errors = reasons;
    var refreshed = (parsed.code === "conflict" || parsed.code === "identity-sync" || parsed.code === "model-sync") && !!parsed.snapshot;
    if (refreshed) {
      replaceSnapshot(parsed.snapshot);
      applySkin(SNAPSHOT.skin);
      state.projectRows = null;
      state.openshellPresetsDraft = null;
    }
    setErrors(refusalLines(parsed, body.manifest), at);
    render(refreshed && state.add !== "workflow");
    return parsed;
  }
  state.sessionExpired = false;
  // create-squad's snapshot is a different squad: the caller swaps it in with replaceSnapshot() instead of merging it.
  if (parsed.snapshot && body.action !== "create-squad" && body.action !== "remove-squad") {
    replaceSnapshot(parsed.snapshot);
    applySkin(SNAPSHOT.skin);
  }
  clearErrors();
  if (manifestSave && Array.isArray(parsed.warnings)) {
    var warnings = parsed.warnings.filter(function (line) { return typeof line === "string" && line.trim(); });
    if (warnings.length) toast(warnings.join(" "), "err");
  }
  return parsed;
}

// ---- Progress + jobs --------------------------------------------------------------------------
// One progress component for every wait: an indeterminate bar (determinate once the server reports step/of) with a label and elapsed seconds.
// Its slot is always in the markup (hidden when idle), so it never moves the layout. Long actions run as server jobs: the action route answers
// { jobId } at once, the page polls ?job=<id> with backoff, and the id rides the hash (&job=) so a re-render or frame reload re-attaches.
export var PROG = {};
/** @type {ReturnType<typeof setInterval> | 0} */
var PROG_TIMER = 0;
function progressText(p) {
  var secs = Math.max(0, Math.floor((Date.now() - p.startedAt) / 1000));
  return p.label + (p.of ? " " + p.step + "/" + p.of : "") + " · " + secs + "s";
}
function progressWidth(p) {
  return p.of ? Math.max(4, Math.min(100, Math.round((p.step / p.of) * 100))) : 0;
}
/** The progress slot for one wait. busy=false renders the empty placeholder of the same height. */
export function progressMarkup(slot, label, busy) {
  if (!busy) {
    if (PROG[slot]) delete PROG[slot];
    return '<div class="prog" data-prog-idle="' + esc(slot) + '" aria-hidden="true"></div>';
  }
  var p = PROG[slot];
  if (!p) p = PROG[slot] = { startedAt: Date.now(), step: 0, of: 0, label: label };
  p.label = label;
  if (!PROG_TIMER) PROG_TIMER = setInterval(tickProgress, 1000);
  var det = progressWidth(p);
  return (
    '<div class="prog on" data-prog="' + esc(slot) + '" role="progressbar" aria-busy="true" aria-label="' + esc(label) + '"' +
    (p.of ? ' aria-valuemin="0" aria-valuemax="' + p.of + '" aria-valuenow="' + p.step + '"' : "") + ">" +
    '<div class="prog-bar"><i' + (det ? ' class="det" style="width:' + det + '%"' : "") + "></i></div>" +
    '<span class="prog-label">' + esc(progressText(p)) + "</span></div>"
  );
}
/** Refreshes every shown progress slot's elapsed seconds and bar in place — no re-render. */
function tickProgress() {
  var els = document.querySelectorAll("[data-prog]");
  for (var i = 0; i < els.length; i++) {
    var p = PROG[els[i].getAttribute("data-prog")];
    if (!p) continue;
    var label = els[i].querySelector(".prog-label");
    if (label) label.textContent = progressText(p);
    var bar = els[i].querySelector(".prog-bar i");
    if (bar) {
      var det = progressWidth(p);
      bar.className = det ? "det" : "";
      bar.style.width = det ? det + "%" : "";
    }
    if (p.of) {
      els[i].setAttribute("aria-valuemax", String(p.of));
      els[i].setAttribute("aria-valuenow", String(p.step));
    }
  }
  if (!els.length && PROG_TIMER) {
    clearInterval(PROG_TIMER);
    PROG_TIMER = 0;
  }
}
/** A transient notice in the fixed corner stack: it never takes layout space. kind is ok|err; err
 * stays until dismissed. action is { label, run } for a button inside it. */
export function toast(text, kind, action) {
  var host = document.getElementById("toasts");
  if (!host) {
    host = document.createElement("div");
    host.id = "toasts";
    host.setAttribute("role", "status");
    host.setAttribute("aria-live", "polite");
    document.body.appendChild(host);
  }
  var el = document.createElement("div");
  el.className = "toast " + (kind === "err" ? "err" : "ok");
  var span = document.createElement("span");
  span.textContent = text;
  el.appendChild(span);
  if (action) {
    var go_ = document.createElement("button");
    go_.type = "button";
    go_.className = "btn ghost";
    go_.textContent = action.label;
    go_.addEventListener("click", function () { action.run(); el.remove(); });
    el.appendChild(go_);
  }
  var x = document.createElement("button");
  x.type = "button";
  x.className = "x";
  x.setAttribute("aria-label", "Dismiss");
  x.textContent = "✕";
  x.addEventListener("click", function () { el.remove(); });
  el.appendChild(x);
  host.appendChild(el);
  if (kind !== "err") setTimeout(function () { el.remove(); }, 15000);
}
function sleepMs(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}
/** Wait before poll n: quick at first, backing off to every 5s. */
function jobPollDelay(n) {
  return Math.min(5000, 400 + n * 400);
}
/** Polls ?job=<id> until it leaves "running"; step/of land in the progress slot. Resolves with the
 * job, a resumable failure if the gateway stops answering, or null for a detached request. */
export async function waitJob(id, slot, onJob, squadId, action, stale, resultSquadId = squadId) {
  var n = 0;
  var bad = 0;
  for (;;) {
    if (stale && stale()) return null;
    if (squadId && SNAPSHOT.squad?.id !== squadId) return { state: "failed", errors: ["the active squad changed"] };
    var job = null;
    try {
      var r = await fetch(location.pathname + "?job=" + encodeURIComponent(id) + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" });
      if (r.status === 401) return { state: "failed", resumable: true, errors: ["session expired, reload the tab to pick this job back up"] };
      if (r.status === 404) return { state: "failed", errors: ["the job is no longer available"] };
      if (r.status !== 200) throw new Error("HTTP " + r.status);
      var reply = await r.json();
      if (!reply || !["running", "done", "failed"].includes(reply.state)) throw new Error("Invalid job state");
      var resultSquad = reply.result?.snapshot?.squad?.id;
      if ((reply.id && reply.id !== id) || (action && reply.action && reply.action !== action) ||
          (resultSquadId && resultSquad && resultSquad !== resultSquadId)) {
        return { state: "failed", errors: ["The gateway returned a different job or squad."] };
      }
      job = reply;
      bad = 0;
    } catch (e) {
      bad++;
      if (bad > 5) return { state: "failed", resumable: true, errors: ["lost contact with the gateway"] };
    }
    if (stale && stale()) return null;
    if (job) {
      if (onJob) onJob(job);
      if (slot && PROG[slot] && job.of) {
        PROG[slot].step = job.step || 0;
        PROG[slot].of = job.of;
        tickProgress();
      }
      if (job.state === "done" || job.state === "failed") return job;
    }
    await sleepMs(jobPollDelay(n++));
  }
}
export function setJobRef(ref) {
  state.jobRef = ref || "";
  syncWfHash();
}
export function finishJobRef(ref, job) {
  if (!job.resumable && state.jobRef === ref) setJobRef("");
}
/** Apply the finished job, keeping current credentials when the originating nonce has changed
 * or the job was resumed after a reload. */
export function jobOutcome(job, at, keepSnapshot, expectedNonce) {
  var result = job.result && typeof job.result === "object" ? job.result : {};
  var acceptCredentials = !keepSnapshot && expectedNonce !== undefined && SNAPSHOT.nonce === expectedNonce;
  var snapshot = job.state === "done" && result.snapshot;
  if (!keepSnapshot && snapshot) {
    var prevNonce = SNAPSHOT.nonce;
    var prevReadToken = SNAPSHOT.readToken;
    var { nonce, readToken, ...data } = snapshot;
    replaceSnapshot(data);
    SNAPSHOT.nonce = acceptCredentials && typeof nonce === "string" && nonce ? nonce : prevNonce;
    SNAPSHOT.readToken = acceptCredentials && typeof readToken === "string" && readToken ? readToken : prevReadToken;
    applySkin(SNAPSHOT.skin);
  }
  if (acceptCredentials && typeof result.nonce === "string" && result.nonce) SNAPSHOT.nonce = result.nonce;
  if (job.state === "done") {
    clearErrors();
    return Object.assign({}, result, { ok: true });
  }
  var errors = result.errors?.length ? result.errors : job.errors?.length ? job.errors : ["the job failed"];
  setErrors(errors, at);
  render();
  return Object.assign({}, result, { ok: false, errors: errors });
}
export var JOB_LABELS = {
  "workflow-propose": "Workflow proposal",
  "workflow-refine": "Workflow refinement",
  "workflow-repair-paths": "AI workflow path repair",
  "scan-propose": "Skill proposal",
  "workflow-start": "Workflow start",
  "workflow-approve": "Workflow approval",
  "workflow-grade": "Workflow grade",
  "grade-suggestion": "Grade suggestion",
  "scan-ephemerals": "Discover scan",
  "workshop-teach": "Skill update",
  "workshop-item-apply": "Applying workflow",
  "workshop-item-discard": "Discarding item",
  "workshop-item-draft": "Drafting workflow revision",
  "review-run": "Branch review",
  "squad-up": "Starting squad",
  "squad-proposal-approve": "Creating squad",
  "workflow-engine-run": "Workflow run",
  "workflow-engine-resume": "Workflow resume"
};
export function jobNotice(action, outcome) {
  var name = JOB_LABELS[action] || action;
  if (outcome.ok) toast(name + " finished.", "ok");
  else toast(name + " failed: " + ((outcome.errors && outcome.errors[0]) || "no reason given"), "err");
}
/** POSTs a long action. A { jobId } reply is waited on (progress in its slot, id in the hash) and
 * resolves exactly like post() does for a synchronous reply. */
export async function postJob(action, args, slot, at, detached) {
  var squadId = SNAPSHOT.squad?.id;
  var running = action === "workflow-start" || action === "workflow-approve";
  var start = running && state.workflowStart?.[args.workflowId];
  var request = action === "workflow-propose" ? state.workflowAskRequest : action === "workflow-refine" ? state.workflowRefineBusy : null;
  function stale() {
    return (detached && detached()) || squadId !== SNAPSHOT.squad?.id ||
      (running && state.workflowStart?.[args.workflowId] !== start) ||
      (action === "workflow-propose" && request !== state.workflowAskRequest) ||
      (action === "workflow-refine" && request !== state.workflowRefineBusy);
  }
  var requestNonce = SNAPSHOT.nonce;
  var body = await post("/plugins/clawsquads/panel/action", { nonce: requestNonce, action: action, args: args, async: true }, at, stale);
  if (stale()) return null;
  if (!body || !body.ok || !body.jobId) return body;
  var expectedNonce = SNAPSHOT.nonce === requestNonce ? requestNonce : body.nonce;
  var ref = body.jobId + "." + action;
  if (start) start.jobRef = ref;
  setJobRef(ref);
  var job = await waitJob(body.jobId, slot, undefined, squadId, action, stale);
  if (!job || stale()) return null;
  finishJobRef(ref, job);
  var outcome = jobOutcome(job, at, false, expectedNonce);
  jobNotice(action, outcome);
  return outcome;
}
