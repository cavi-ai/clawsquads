import { SNAPSHOT, esc, faceMarkup, state } from "../core/01-squad-query.js";
import { displayNameOf } from "../core/03-card-actions.js";
import { findMember } from "../squad/04b-empty-catalog.js";
import { ageWords } from "../squad/05b-away-recap-markup.js";
import { errorsMarkup, setErrors } from "./09-field-markup.js";
import { agoSaid } from "../results/10a-render-roi-strip.js";
import { post } from "../core/11-read-form.js";
import { confirmDanger } from "../core/11c-danger-confirm.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
/** GIVE WORK: posts the WORK form's task/member as an assign action, then clears the task input and refreshes live data.
 * A failed post() sets state.errors and renders; renderWorkForm() shows it inline via errorsMarkup(). */
/** The WORK task text a re-render keeps: empty once just sent, else what was typed (assign takes seconds and a poll can re-render meanwhile). */
export function preservedWorkTask(previous, justSent) {
  return justSent ? "" : previous;
}
/** The squad's live board list, or [] while the Workboard is unavailable. */
export function boardList(live) {
  return live && live.cards && live.cards.ok && live.cards.data && live.cards.data.list ? live.cards.data.list : [];
}
/** What the host's run check knows about one member ({ sandboxed, image, imagePresent }), or null. */
export function readinessOf(live, memberId) {
  var runs = live && live.runs;
  return runs && runs.ok && runs.data && runs.data[memberId] ? runs.data[memberId] : null;
}
/** The plain sentence for why an OpenShell squad cannot start work, from the member's readiness; "" when nothing blocks it. */
export function openshellBlockText(r) {
  var os = r && r.backend === "openshell" ? r.openshell : null;
  if (!os) return "";
  var start = "Work cannot start on this gateway yet. This squad runs in OpenShell, and ";
  var docs = " docs.openclaw.ai/gateway/openshell";
  if (os.enabled === false) return start + "the gateway's OpenShell plugin is turned off. Turn it on, then press Send." + docs;
  if (os.binds > 0) {
    return start + "the gateway's sandbox settings add " + os.binds + (os.binds === 1 ? " Docker bind" : " Docker binds") +
      ", which OpenShell refuses. Remove them from the gateway's sandbox settings, then press Send.";
  }
  if (os.state === "not-installed") return start + "the openshell command is not installed for the gateway. Install OpenShell, then press Send." + docs;
  if (os.state === "unreachable") return start + "the OpenShell gateway is not answering. Start it, then press Send." + docs;
  if (os.state === "outdated") return "Work cannot start on this gateway yet. OpenShell on this computer is older than this gateway needs. Update OpenShell to the newest version, then press Send." + docs;
  return "";
}
/** The calm "Runs in …" chip for where a member's work runs; "" when readiness says nothing certain. */
export function runsInChip(r) {
  if (!r) return "";
  var text = "";
  var shield = false;
  if (r.backend === "openshell" && r.openshell && r.openshell.state === "ready") {
    text = "Runs in OpenShell";
    shield = true;
  } else if (r.backend === "docker" && r.imagePresent === true) text = "Runs in a Docker sandbox";
  else if (r.sandboxed === false) text = "Runs on this computer";
  if (!text) return "";
  var glyph = shield ? shieldGlyph(12) : "";
  return '<span class="runs-in' + (shield ? " shield" : "") + '">' + glyph + esc(text) + "</span>";
}
/** The shield mark OpenShell lines carry, size px square. */
function shieldGlyph(size) {
  return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z"></path></svg>';
}
/** The actions OpenShell blocked for the squad, newest first; [] when the gateway has no such source, it failed or it found none. */
export function guardEvents() {
  var g = state.live && state.live.guard;
  return g && g.ok && g.data && Array.isArray(g.data.events) ? g.data.events : [];
}
/** The blocked actions from the last 24 hours. */
function guardRecent() {
  var now = Date.now();
  var all = guardEvents();
  var out = [];
  for (var i = 0; i < all.length; i++) if (now - all[i].at <= 24 * 3600 * 1000) out.push(all[i]);
  return out;
}
/** The program's name: the last segment of its path. */
function guardProgram(ev) {
  var path = String((ev && ev.binary) || "");
  return path.slice(path.lastIndexOf("/") + 1);
}
function guardSentence(ev, memberName) {
  if (ev.method) return memberName + " tried to send " + ev.method + " " + ev.host + (ev.path || "") + ".";
  return memberName + "'s " + guardProgram(ev) + " tried to reach " + ev.host + ":" + ev.port + ".";
}
/** OpenShell's reason as a sentence: a reason code spelled out, else the leading "endpoint host:port is " dropped, capitalised, ending in a full stop. */
function guardWhy(ev) {
  var why = String((ev && ev.reason) || "");
  if (ev && ev.method) return ev.host + " is on the approved list, but this request is not.";
  if (why === "transparent_tcp_policy_denied" || why === "policy_dns_ineligible") return "Not on this squad's approved list.";
  if (/^[a-z0-9_]+$/.test(why)) why = why.replace(/_/g, " ");
  var prefix = "endpoint " + ev.host + ":" + ev.port + " is ";
  if (why.indexOf(prefix) === 0) why = why.slice(prefix.length);
  if (!why) return "";
  why = why.charAt(0).toUpperCase() + why.slice(1);
  return /[.!?]$/.test(why) ? why : why + ".";
}
/** The events of a card: those of its own session, else its member's from its start, and up to its last update once it has stopped. An event of another card's session is never counted. */
function guardCardEvents(card) {
  var out = [];
  if (!card || !card.agentId) return out;
  var others = [];
  var cards = boardList(state.live);
  for (var c = 0; c < cards.length; c++) if (cards[c].id !== card.id && cards[c].sessionKey) others.push(cards[c].sessionKey);
  var timed = !!card.startedAt && (card.status === "running" || card.status === "review" || card.status === "blocked" || card.status === "done");
  var closed = card.status === "done" || card.status === "review" || card.status === "blocked";
  var all = guardEvents();
  for (var i = 0; i < all.length; i++) {
    var ev = all[i];
    if (ev.sessionKey && card.sessionKey && ev.sessionKey === card.sessionKey) { out.push(ev); continue; }
    if (ev.sessionKey && others.indexOf(ev.sessionKey) !== -1) continue;
    if (!timed || ev.member !== card.agentId) continue;
    if (ev.at < card.startedAt) continue;
    if (closed && card.updatedAt && ev.at > card.updatedAt) continue;
    out.push(ev);
  }
  return out;
}
function guardCountWords(n) {
  return "OpenShell blocked " + n + (n === 1 ? " action" : " actions");
}
/** The home view's line under the Runs in chip: a button that opens the list; "" when nothing was blocked in the last day. */
export function guardLineMarkup() {
  var n = guardRecent().length;
  if (!n) return "";
  return '<button type="button" class="guard-line" data-move="guard">' + shieldGlyph(12) + esc(guardCountWords(n) + " in the last day") + "</button>";
}
function guardReadinessSummary() {
  var runs = state.live && state.live.runs && state.live.runs.ok ? state.live.runs.data : null;
  if (runs) {
    for (var id in runs) {
      if (runs[id] && runs[id].backend === "openshell" && runs[id].openshell) return runs[id].openshell;
    }
  }
  return null;
}
/** One blocked action: the sentence, then its reason and how long ago; the member's face first when withFace. */
function guardRowMarkup(ev, withFace) {
  var face = withFace ? '<span class="face avatar sm">' + faceMarkup(findMember(ev.member) || { id: ev.member }) + "</span>" : "";
  var words = ageWords(ev.at, Date.now());
  var age = words === "now" ? "Just now" : words ? words + " ago" : "";
  var why = guardWhy(ev);
  var action = "";
  if (ev.decision) {
    action = '<span class="chip lo">' + (ev.decision === "allowed-once" ? "Allowed once" : "Always allowed") + "</span>";
  } else if (ev.retry === "queued") {
    action = '<span class="chip lo">Retry approved</span>';
  } else if (ev.allowable) {
    var data =
      ' data-guard-member="' + esc(ev.member) + '" data-guard-sandbox="' + esc(ev.sandbox) + '" data-guard-host="' + esc(ev.host) +
      '" data-guard-port="' + esc(ev.port) + '" data-guard-binary="' + esc(ev.binary) + '"' + (state.openshellBusy ? " disabled" : "");
    action =
      (ev.retry === "available" && ev.denialId ? '<button type="button" class="btn ghost sm" data-guard-allow="once" data-guard-denial="' + esc(ev.denialId) + '"' + data + ">Allow once</button>" : "") +
      '<button type="button" class="btn ghost sm" data-guard-allow="always"' + data + ">" + esc("Always allow for " + displayNameOf(ev.member)) + "</button>";
  }
  return (
    '<div class="guard-row">' + face + '<span class="guard-main"><span class="guard-what">' + esc(guardSentence(ev, displayNameOf(ev.member))) +
    '</span><span class="guard-why">' + esc(why && age ? why + " " + age : why || age) + "</span>" + action + "</span></div>"
  );
}
/** The card drawer's "Blocked by OpenShell" section; "" when the card was not hit. */
export function guardSectionMarkup(card) {
  var evs = guardCardEvents(card);
  if (!evs.length) return "";
  var rows = "";
  for (var i = 0; i < evs.length; i++) rows += guardRowMarkup(evs[i], false);
  return '<div class="lbl">Blocked by OpenShell</div><div class="guard-list">' + rows + "</div>";
}
/** The endpoints a member is allowed to reach, each with the button that removes it. */
function guardAllowedMarkup(memberId) {
  var manifest = SNAPSHOT && SNAPSHOT.manifest;
  if (!manifest) return "";
  var entries = [manifest.coordinator].concat(manifest.specialists || [], manifest.ephemerals || []);
  var endpoints = [];
  for (var i = 0; i < entries.length; i++) {
    if (entries[i] && entries[i].id === memberId) endpoints = (entries[i].openshellPolicy && entries[i].openshellPolicy.allowEndpoints) || [];
  }
  if (!endpoints.length) return "";
  var busy = typeof state !== "undefined" && state && state.openshellBusy ? " disabled" : "";
  var rows = "";
  for (var e = 0; e < endpoints.length; e++) {
    var ep = endpoints[e];
    var where = ep.host + ":" + ep.port;
    rows +=
      '<div class="row guard-allowed"><code>' + esc(where) + "</code>" +
      '<span class="chip">' + esc(ep.access || "read-only") + "</span>" +
      '<button type="button" class="btn danger sm" data-guard-revoke="1" data-guard-member="' + esc(memberId) +
      '" data-guard-host="' + esc(ep.host) + '" data-guard-port="' + esc(String(ep.port)) +
      '" aria-label="' + esc("Stop allowing " + where) + '"' + busy + ">Remove</button></div>";
  }
  return '<div class="lbl">Allowed endpoints</div>' + rows;
}
function guardPoliciesMarkup(openByDefault) {
  var policies = (SNAPSHOT && SNAPSHOT.openshellPolicies) || [];
  if (!policies.length) return "";
  var lintMap = {};
  var lintRows = (typeof state !== "undefined" && state && state.openshellLint) || [];
  for (var li = 0; li < lintRows.length; li++) lintMap[lintRows[li].memberId] = lintRows[li];
  var blocks = "";
  for (var i = 0; i < policies.length; i++) {
    var pol = policies[i];
    var presetChips = "";
    var presets = pol.presets || [];
    for (var pi = 0; pi < presets.length; pi++) {
      presetChips += '<span class="chip">' + esc(presets[pi]) + "</span>";
    }
    var lint = lintMap[pol.memberId];
    var lintChip = lint
      ? '<span class="chip ' + (lint.ok ? "lo" : lint.skipped ? "" : "err") + '">' + esc(lint.ok ? "lint ok" : lint.skipped ? "lint skipped" : "lint fail") + "</span>"
      : "";
    var pathLine = pol.policyPath ? '<p class="dim policy-path"><code>' + esc(pol.policyPath) + "</code></p>" : "";
    blocks +=
      '<div class="policy-item"><div class="row"><strong>' + esc(pol.memberId) + '</strong>' +
      '<span class="chip">' + esc(pol.tier) + '</span>' +
      '<span class="chip lo">' + esc(pol.networkMode) + '</span>' +
      (pol.landlock ? '<span class="chip">' + esc(pol.landlock) + "</span>" : "") +
      presetChips + lintChip +
      '<button type="button" class="btn ghost sm" data-copy="' + esc(pol.yaml) + '">Copy YAML</button></div>' +
      pathLine +
      guardAllowedMarkup(pol.memberId) +
      '<pre class="code-box"><code>' + esc(pol.yaml) + "</code></pre></div>";
  }
  return (
    '<details class="guard-policies"' + (openByDefault ? " open" : "") + '><summary>Least-privilege OpenShell policies (' +
    policies.length +
    ")</summary>" +
    blocks +
    "</details>"
  );
}
export async function runOpenShellAction(action) {
  if (state.openshellBusy) return;
  state.openshellBusy = true;
  state.openshellResult = "";
  render();
  var result = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: action, args: {} }, "drawer");
  state.openshellBusy = false;
  if (result && result.ok) {
    if (action === "openshell-policies-write") {
      state.openshellResult = "Wrote " + ((result.files && result.files.length) || 0) + " policy file(s) to " + (result.dir || "policies/");
    } else if (action === "openshell-policies-lint") {
      state.openshellLint = result.results || [];
      var failed = state.openshellLint.filter(function (r) { return !r.ok && !r.skipped; });
      var skipped = state.openshellLint.filter(function (r) { return r.skipped; });
      state.openshellResult = failed.length
        ? "Lint failed for " + failed.length + " policy file(s)."
        : skipped.length === state.openshellLint.length && skipped.length
          ? "openshell CLI not installed; lint skipped."
          : skipped.length ? "Lint skipped for " + skipped.length + " policy file(s)."
            : "All " + state.openshellLint.length + " policy file(s) passed openshell policy lint.";
    } else if (action === "openshell-policies-apply") {
      var applied = (result.applied && result.applied.length) || 0;
      var total = result.sandboxes || 0;
      var failCount = (result.failed && result.failed.length) || 0;
      state.openshellResult = total === 0
        ? "Wrote policies. No running OpenShell sandboxes found for this squad."
        : "Applied policy to " + applied + "/" + total + " sandbox(es)" + (failCount ? " (" + failCount + " failed)." : ".");
      if (failCount) setErrors(result.failed.map(function (failure) { return failure.sandbox + ": " + failure.error; }), "drawer");
    }
  }
  render();
}
/** Allows the blocked action a row's button carries, once or in the member's policy. */
export async function runGuardAllow(button) {
  if (state.openshellBusy) return;
  var args = {
    member: button.getAttribute("data-guard-member"),
    sandbox: button.getAttribute("data-guard-sandbox"),
    host: button.getAttribute("data-guard-host"),
    port: Number(button.getAttribute("data-guard-port")),
    binary: button.getAttribute("data-guard-binary"),
    denialId: button.getAttribute("data-guard-denial"),
    scope: button.getAttribute("data-guard-allow")
  };
  state.openshellBusy = true;
  state.openshellResult = "";
  render();
  var result = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "openshell-allow", args: args }, "drawer");
  state.openshellBusy = false;
  if (result && result.ok) {
    state.openshellResult = args.scope === "once" ? "Retry approved." : displayNameOf(args.member) + " may now reach " + args.host + ":" + args.port + ".";
    if (result.applyErrors) setErrors(result.applyErrors, "drawer");
    void poll();
  }
  render();
}
/** What the danger dialog asks before an allowed endpoint is taken from a member. */
function guardRevokeAsk(memberId, where) {
  return { title: "Stop allowing " + where + "?", message: displayNameOf(memberId) + " can no longer reach " + where + ". Its running OpenShell sandboxes get the narrower policy.", confirmLabel: "Remove access" };
}
/** Asks in the danger dialog before removing an allowed endpoint; only its red button removes it. */
export function askGuardRevoke(button) {
  if (state.openshellBusy) return Promise.resolve();
  var where = button.getAttribute("data-guard-host") + ":" + button.getAttribute("data-guard-port");
  return confirmDanger(guardRevokeAsk(button.getAttribute("data-guard-member"), where)).then(function (ok) {
    if (ok) return runGuardRevoke(button);
  });
}
/** Removes the allowed endpoint a row's button names, from the manifest and the member's running sandboxes. */
async function runGuardRevoke(button) {
  if (state.openshellBusy) return;
  var args = {
    member: button.getAttribute("data-guard-member"),
    host: button.getAttribute("data-guard-host"),
    port: Number(button.getAttribute("data-guard-port"))
  };
  state.openshellBusy = true;
  state.openshellResult = "";
  render();
  var result = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "openshell-revoke", args: args }, "drawer");
  state.openshellBusy = false;
  if (result && result.ok) {
    state.openshellResult = displayNameOf(args.member) + " can no longer reach " + args.host + ":" + args.port + ".";
    if (result.applyErrors) setErrors(result.applyErrors, "drawer");
    void poll();
  }
  render();
}
/** Returns the selected OpenShell network preset list (draft if edited, else manifest). */
export function activeOpenShellPresets() {
  if (state.openshellPresetsDraft) return state.openshellPresetsDraft.presets;
  var policy = SNAPSHOT && SNAPSHOT.manifest && SNAPSHOT.manifest.sandbox && SNAPSHOT.manifest.sandbox.openshellPolicy;
  return Array.isArray(policy && policy.presets) ? policy.presets.slice() : [];
}
/** Saves selected OpenShell network policy presets into the squad manifest. */
export async function saveOpenShellPresets() {
  if (state.openshellBusy || !SNAPSHOT || !SNAPSHOT.manifest) return;
  var chosen = activeOpenShellPresets().slice();
  var draft = state.openshellPresetsDraft;
  var baseDigest = draft ? draft.baseDigest : SNAPSHOT.manifestDigest;
  var squadId = SNAPSHOT.manifest.id;
  state.openshellBusy = true;
  state.openshellResult = "";
  render();
  var result = await post("/plugins/clawsquads/panel/manifest", { nonce: SNAPSHOT.nonce, openshellPresets: chosen, baseDigest: baseDigest }, "drawer");
  state.openshellBusy = false;
  if (result && result.ok && SNAPSHOT.manifest && SNAPSHOT.manifest.id === squadId) {
    state.openshellPresetsDraft = null;
    state.openshellResult = chosen.length
      ? "Network presets saved."
      : "Network presets cleared.";
  }
  render();
}
function renderGuardPresetsBlock() {
  var selected = activeOpenShellPresets();
  var busy = state.openshellBusy ? " disabled" : "";
  var options = [
    { id: "github", label: "GitHub (git/api)" },
    { id: "npm", label: "npm registry" },
    { id: "pypi", label: "PyPI" },
  ];
  var checks = "";
  for (var i = 0; i < options.length; i++) {
    var opt = options[i];
    var on = selected.indexOf(opt.id) >= 0;
    checks +=
      '<label class="guard-preset-item"><input type="checkbox" data-openshell-preset="' + esc(opt.id) + '"' +
      (on ? " checked" : "") + busy + "> <span>" + esc(opt.label) + "</span></label>";
  }
  return (
    '<div class="guard-presets">' +
    '<div class="guard-presets-head"><strong>Network policy presets</strong>' +
    '<button type="button" class="btn ghost sm" data-openshell-save-presets="1"' + busy + ">Save presets</button></div>" +
    '<div class="guard-preset-checks">' + checks + "</div></div>"
  );
}
/** The side drawer the home line opens: OpenShell readiness, policy actions, blocked actions, and YAML policies. */
export function renderGuardDrawer() {
  var evs = guardRecent();
  var rows = "";
  for (var i = 0; i < evs.length; i++) rows += guardRowMarkup(evs[i], true);
  var info = guardReadinessSummary();
  var guard = state.live && state.live.guard;
  var sandboxes = guard && guard.ok ? String(guard.data.sandboxes) : "Unavailable";
  var pluginText = info ? (info.enabled ? "enabled" : "disabled") : "unknown";
  var gwText = info ? info.state : "unknown";
  var policyText = info ? (info.policy || "Gateway default") : "Unknown";
  var busy = state.openshellBusy ? " disabled" : "";
  var statusBlock =
    '<div class="kv">' +
      '<span>Plugin</span><span>' + esc(pluginText) + "</span>" +
      '<span>Gateway</span><span>' + esc(gwText) + "</span>" +
      '<span>Configured host policy</span><code>' + esc(policyText) + "</code>" +
      '<span>Sandboxes</span><span>' + esc(sandboxes) + "</span>" +
    "</div>";
  var actions =
    '<div class="row">' +
      '<button type="button" class="btn ghost sm" data-openshell-write="1"' + busy + ">Write policies</button>" +
      '<button type="button" class="btn ghost sm" data-openshell-lint="1"' + busy + ">Lint policies</button>" +
      '<button type="button" class="btn sm" data-openshell-apply="1"' + busy + ">Apply to sandboxes</button>" +
    "</div>" +
    (state.openshellResult ? '<p class="dim guard-result">' + esc(state.openshellResult) + "</p>" : "") +
    (typeof errorsMarkup === "function" ? errorsMarkup("drawer") : "");
  return (
    '<button type="button" class="x" data-close="1" aria-label="Close">✕</button><h2>OpenShell Guard &amp; Policies</h2>' +
    statusBlock +
    actions +
    renderGuardPresetsBlock() +
    (rows ? '<div class="guard-list">' + rows + "</div>" : '<p class="dim">' +
      (guard && guard.ok ? "Nothing was blocked in the last day." : "OpenShell logs are unavailable.") + "</p>") +
    guardPoliciesMarkup(!rows)
  );
}
/** Why a Docker-sandboxed member's runs stop as they start: the host refuses a bind whose source is outside the member's workspace. "" when it does not. */
export function bindRefusedText(r) {
  if (!r || !r.bindRefused) return "";
  return "Work cannot start for this member on this gateway yet. Its Docker sandbox mounts " + r.bindRefused + ", which is outside the member's workspace, and the host refuses that mount unless sandbox.docker.dangerouslyAllowExternalBindSources is on for the member.";
}
/** The host setting that lets a member's sandbox mount a folder outside its workspace. */
export function bindSettingName(memberId) {
  return "agents.entries." + memberId + ".sandbox.docker.dangerouslyAllowExternalBindSources";
}
function compactCount(n) {
  if (n >= 1000000) return Math.round(n / 100000) / 10 + "M";
  if (n >= 1000) return Math.round(n / 1000) + "k";
  return String(Math.round(n));
}
/** A running card's trail from its member's run so far: the count of tool steps with the last tool and when it began, or thinking before the first tool; then the tokens once the host reports them. "" when the host reported nothing for the card. */
export function cardBeat(card, nowMs) {
  var a = state.live && state.live.activity ? state.live.activity[card.id] : null;
  if (!a || card.status !== "running") return "";
  var parts = [];
  if (a.tools > 0) {
    parts.push("step " + a.tools + " · " + a.tool + " · " + agoSaid(a.toolAt || a.lastAt, nowMs));
  } else if (a.thinkingSince) {
    var spent = ageWords(a.thinkingSince, nowMs);
    parts.push(spent === "now" ? "thinking" : "thinking for " + spent);
  } else {
    parts.push("last step " + agoSaid(a.lastAt, nowMs));
  }
  if (a.tokens > 0) parts.push(compactCount(a.tokens) + " tokens");
  return parts.join(" · ");
}
/** The line under the command bar for the just-sent card: { text, tone } with tone "ok" or "bad";
 * "" text when there is no card or it is over 10 minutes old. */
export function sentCardNote(sent, cards, readiness, nowMs) {
  if (!sent || !sent.id || nowMs - sent.at > 10 * 60 * 1000) return { text: "", tone: "ok" };
  var name = displayNameOf(sent.member);
  if (!sent.started) return { text: "Card created. Not started: " + (sent.startError || "the host gave no reason"), tone: "bad" };
  var card = null;
  for (var i = 0; i < (cards || []).length; i++) if (cards[i].id === sent.id) card = cards[i];
  if (!card) return { text: name + " started on it.", tone: "ok" };
  if (card.status === "running") return { text: name + " is working on it.", tone: "ok" };
  if (card.status === "review") return { text: name + " finished. It is waiting for review.", tone: "ok" };
  if (card.status === "done") return { text: name + " finished it.", tone: "ok" };
  if (card.status === "blocked") {
    var openshellWhy = openshellBlockText(readiness) || bindRefusedText(readiness);
    var why = openshellWhy
      ? " " + openshellWhy
      : readiness && readiness.imagePresent === false
        ? " This gateway runs squad work in the Docker image " + readiness.image + ", and Docker does not have it."
        : " The gateway's log has the reason.";
    return { text: name + "'s run stopped as soon as it started." + why, tone: "bad" };
  }
  if (card.status === "todo" || card.status === "ready" || card.status === "backlog") return { text: "Waiting to start.", tone: "ok" };
  return { text: name + " started on it.", tone: "ok" };
}
export function clearSentTimers() {
  for (var i = 0; i < state.sentTimers.length; i++) clearTimeout(state.sentTimers[i]);
  state.sentTimers = [];
}
/** Remember the card GIVE WORK created and read the board again at once, after 3 s and after 10 s. */
export function trackSentCard(body, memberId, title) {
  clearSentTimers();
  state.sentCard = { id: body.cardId, member: memberId, at: Date.now(), started: body.started === true, startError: body.startError || "" };
  var draft = { id: body.cardId, title: title || "", priority: "normal", agentId: memberId, createdAt: Date.now(), stranded: false };
  patchLiveCard(body.cardId, body.started === true ? "running" : "todo", draft);
  state.sentTimers = [setTimeout(poll, 3000), setTimeout(poll, 10000)];
}
/** Shows a card in its new status at once and keeps it there until a live read built after the change arrives. */
export function patchLiveCard(id, status, draft) {
  var oldPatch = state.cardPatches[id];
  state.cardPatches[id] = {
    status: status,
    at: Date.now(),
    boardAt: state.live && state.live.at || 0,
    request: state.liveRequest,
    draft: draft || (oldPatch && oldPatch.draft),
  };
  applyCardPatches();
}
export function cardRevisionOf(card) {
  return card && !card.optimistic && Number.isSafeInteger(card.updatedAt) ? card.updatedAt : undefined;
}
/** Re-applies pending changes until a newer successful board read confirms the card, or a minute passes. */
export function applyCardPatches() {
  var cards = state.live && state.live.cards;
  var list = boardList(state.live);
  for (var id in state.cardPatches) {
    var patch = state.cardPatches[id];
    var card = list.find(function (row) { return row.id === id; });
    var fresh = cards && cards.ok && !cards.staleSince && state.liveRequest > patch.request && state.live.at > patch.boardAt;
    if ((fresh && (card || !patch.draft)) || Date.now() - patch.at > 60000) { delete state.cardPatches[id]; continue; }
    if (!cards || !cards.ok) continue;
    if (!card && patch.draft) {
      card = Object.assign({}, patch.draft);
      list.push(card);
    }
    if (!card) continue;
    card.status = patch.status;
    card.patchedAt = patch.at;
    card.optimistic = true;
    if (patch.status === "running") card.startedAt = patch.at;
  }
}
/** The Start button for a card that has not started yet; empty for any other status. */
export function cardStartButton(id, status, small) {
  if (status !== "todo" && status !== "backlog" && status !== "ready") return "";
  var busy = !!(state.cardStartBusy && state.cardStartBusy[id]);
  return '<button type="button" class="' + (small ? "btn ghost sm" : "btn") + '" data-card-start="' + esc(id) + '"' + (busy ? " disabled" : "") + ">" + (busy ? "Starting…" : "Start") + "</button>";
}
export async function startCard(id) {
  if (state.cardStartBusy[id]) return;
  state.cardStartBusy[id] = true;
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "card-start", args: { cardId: id } }, state.cardView ? "drawer" : "work");
  delete state.cardStartBusy[id];
  if (body && body.ok) {
    patchLiveCard(id, "running");
    if (state.cardDetail && state.cardDetail.id === id && state.cardDetail.card) {
      state.cardDetail.card.status = "running";
      state.cardDetail.card.patchedAt = Date.now();
      state.cardDetail.card.optimistic = true;
    }
  }
  render();
  void poll();
}
/** Removes a cancelled card from the current live list before the next poll finishes. */
export function removeLiveCard(id) {
  if (state.sentCard?.id === id) {
    state.sentCard = null;
    clearSentTimers();
  }
  if (state.cardPatches) delete state.cardPatches[id];
  var cards = state.live && state.live.cards;
  if (!cards || !cards.ok || !cards.data || !Array.isArray(cards.data.list)) return;
  cards.data.list = cards.data.list.filter(function (row) { return row && row.id !== id; });
}
export function cardCancelButton(id, status, small, cardRevision) {
  if (status === "done") return "";
  var busy = !!(state.cardCancelBusy && state.cardCancelBusy[id]);
  var running = status === "running";
  var intent = running ? ' data-archive-running title="Remove from the board. The run may continue."' : "";
  if (Number.isSafeInteger(cardRevision)) intent += ' data-card-revision="' + cardRevision + '"';
  var label = running ? (busy ? "Archiving…" : "Archive") : (busy ? "Cancelling…" : "Cancel");
  return '<button type="button" class="btn ghost c-cancel' + (small ? " sm" : "") + '" data-card-cancel="' + esc(id) + '"' + intent + (busy ? " disabled" : "") + ">" + label + "</button>";
}
/** The Approve button in a review card's drawer. */
export function cardApproveButton(id) {
  var busy = !!(state.cardApproveBusy && state.cardApproveBusy[id]);
  return '<button type="button" class="btn" data-card-approve="' + esc(id) + '"' + (busy ? " disabled" : "") + ">" + (busy ? "Approving…" : "Approve") + "</button>";
}
