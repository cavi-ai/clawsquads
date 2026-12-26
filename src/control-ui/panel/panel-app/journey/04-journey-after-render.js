import { PANEL_VALUES } from "../../panel-values.js";
import { PANEL_NAMING_THEMES, SNAPSHOT, enterSquad, esc, replaceSnapshot, state } from "../core/01-squad-query.js";
import { humanizeId } from "../core/01b-creature-face.js";
import { JOURNEY_BANNER_RANK, displayNameOf, journeyMotionOn } from "./03-card-retry-button.js";
import { journeyDrawerOpen, journeyMoments, journeyParallax, journeyPlace, journeyPlayMoments, journeyReplayStart, journeyShowWorld } from "./03a-journey-who-card.js";
import { journeyBattleAfterRender } from "./03b-journey-battle.js";
import { journeyCameraStep, journeyTheaterOn, journeyTheaterSet } from "./03c-journey-theater.js";
import { JOURNEY_FOCUS_QUIET, journeyEdgeGo, journeyEdgesSync } from "./03d-journey-edges.js";
import { catalogOrLoading, isStrandedSquad } from "../squad/04b-empty-catalog.js";
import { errorsMarkup, setErrors } from "../forms/09-field-markup.js";
import { post, progressMarkup } from "../core/11-read-form.js";
import { render } from "../drawers/12-first-drawer-control.js";
import { askAgentMarkup } from "../drawers/12a-welcome-view.js";
import { openStartStep, proposalsMarkup, startStepMarkup } from "../drawers/12b-create-starter.js";
import { DIR_HINTS, dirBarMarkup } from "../core/13-loadout-set.js";
/** After the rebuild: positions, scroll, the one-off moments, the fight's beat, the blocked-shake ledger, focus. */
export function journeyAfterRender(ctx) {
  var view = document.getElementById("view-journey");
  if (!view) return;
  if (state.view !== "#journey") return;
  journeyPlace(view, true);
  var strips = view.querySelectorAll(".jstrip");
  for (var i = 0; i < strips.length; i++) {
    var id = strips[i].getAttribute("data-strip");
    var saved = state.journeyScroll[id];
    if (saved === undefined) saved = journeyLeadLeft(strips[i]);
    strips[i].scrollLeft = saved;
    state.journeyScroll[id] = strips[i].scrollLeft;
    journeyParallax(strips[i]);
  }
  var pending = state.journeyPending || [];
  state.journeyPending = [];
  journeyPlayMoments(view, journeyMoments(pending, journeyMotionOn()));
  journeyBattleAfterRender(view, pending);
  journeyEdgesSync(view);
  var blocked = view.querySelectorAll(".jnode.blocked");
  for (var b = 0; b < blocked.length; b++) state.journeySeenBlocked[blocked[b].getAttribute("data-card")] = true;
  var want = ctx.focus || (!journeyDrawerOpen() ? state.journeyReturn : null);
  if (!journeyDrawerOpen()) state.journeyReturn = null;
  if (want) {
    var nodes = view.querySelectorAll(".jnode");
    for (var f = 0; f < nodes.length; f++) {
      if (nodes[f].getAttribute("data-card") === want) { nodes[f].focus({ preventScroll: true }); break; }
    }
  } else if (ctx.theaterButton && !journeyDrawerOpen()) {
    var theaterButton = view.querySelector("[data-jtheater]");
    if (theaterButton) theaterButton.focus({ preventScroll: true });
  }
}
/** Where the road starts scrolled: its card in play a third of the way in, else a stopped one, the next one up, the first. */
export function journeyLeadLeft(strip) {
  var lead = strip.querySelector(".jnode.active") || strip.querySelector(".jnode.blocked") || strip.querySelector(".jnode.ahead") || strip.querySelector(".jnode");
  return lead ? Math.max(0, lead.offsetLeft - strip.clientWidth / 3) : 0;
}
/** The one banner a poll's events earn: the highest-ranked event; an appearing enemy is quiet (no fanfare). */
export function journeyBanner(events) {
  for (var r = 0; r < JOURNEY_BANNER_RANK.length; r++) {
    for (var i = 0; i < events.length; i++) {
      if (events[i].type !== JOURNEY_BANNER_RANK[r]) continue;
      var e = events[i];
      var title = String(e.title || e.cardId).slice(0, 60);
      var who = e.memberId ? " · " + displayNameOf(e.memberId) : "";
      if (e.type === "boss-defeated") return { title: "BOSS DEFEATED", sub: title + who, quiet: false };
      if (e.type === "level-clear") return { title: "LEVEL CLEAR", sub: title + who, quiet: false };
      if (e.type === "enemy-defeated") return { title: "BUG SQUASHED", sub: title + who, quiet: false };
      return { title: "ENEMY AHEAD", sub: title + who, quiet: true };
    }
  }
  return null;
}
/** Left/Right step to the previous/next node, Home/End to the first/last; focus scrolls it into view. Escape leaves the theater. */
function onJourneyKeydown(ev) {
  if (ev.key === "Escape" && journeyTheaterOn() && !journeyDrawerOpen()) {
    ev.preventDefault();
    journeyTheaterSet(false);
    return;
  }
  var node = ev.target && ev.target.closest ? ev.target.closest(".jnode") : null;
  if (!node || ev.altKey || ev.ctrlKey || ev.metaKey) return;
  var nodes = document.querySelectorAll("#view-journey .jnode");
  var at = -1;
  for (var i = 0; i < nodes.length; i++) if (nodes[i] === node) at = i;
  var to = ev.key === "ArrowLeft" ? at - 1 : ev.key === "ArrowRight" ? at + 1 : ev.key === "Home" ? 0 : ev.key === "End" ? nodes.length - 1 : -1;
  if (to < 0 || to >= nodes.length) {
    if (ev.key === "ArrowLeft" || ev.key === "ArrowRight" || ev.key === "Home" || ev.key === "End") ev.preventDefault();
    return;
  }
  ev.preventDefault();
  nodes[to].focus();
}
function onJourneyFocusin(ev) {
  if (JOURNEY_FOCUS_QUIET) return;
  var node = ev.target && ev.target.closest ? ev.target.closest(".jnode") : null;
  if (node && node.scrollIntoView) node.scrollIntoView({ block: "nearest", inline: "nearest" });
}
/** Scrolls the card's node to the middle of its strip and focuses it; false when it is not drawn. */
function journeyFocusNode(cardId) {
  var nodes = document.querySelectorAll("#view-journey .jnode");
  for (var i = 0; i < nodes.length; i++) {
    if (nodes[i].getAttribute("data-card") !== cardId) continue;
    var strip = nodes[i].closest ? nodes[i].closest(".jstrip") : null;
    if (strip) strip.scrollLeft = Math.max(0, nodes[i].offsetLeft + nodes[i].offsetWidth / 2 - strip.clientWidth / 2);
    if (nodes[i].scrollIntoView) nodes[i].scrollIntoView({ block: "nearest", inline: "nearest" });
    nodes[i].focus({ preventScroll: true });
    return true;
  }
  return false;
}
function onJourneyClick(ev) {
  var target = ev.target && ev.target.closest ? ev.target : null;
  if (!target) return;
  var row = target.closest("[data-jfocus]");
  if (row) {
    journeyFocusNode(row.getAttribute("data-jfocus"));
    return;
  }
  var edge = target.closest("[data-jmark]");
  if (edge) {
    var view = document.getElementById("view-journey");
    if (view) journeyEdgeGo(view, edge.getAttribute("data-jmark"));
    return;
  }
  var tab = target.closest("[data-jworld]");
  if (tab) {
    journeyShowWorld(tab.getAttribute("data-jworld"));
    return;
  }
  if (target.closest("[data-jtheater]")) {
    journeyTheaterSet(!journeyTheaterOn());
    return;
  }
  if (target.closest("[data-jreplay]")) journeyReplayStart();
}
function onJourneyResize() {
  var view = document.getElementById("view-journey");
  if (!view || state.view !== "#journey") return;
  journeyPlace(view, false);
  if (!state.journeyReplay) journeyCameraStep(view, Date.now(), true);
  journeyEdgesSync(view);
}
document.addEventListener("keydown", onJourneyKeydown);
document.addEventListener("focusin", onJourneyFocusin);
document.addEventListener("click", onJourneyClick);
if (typeof window !== "undefined" && window.addEventListener) window.addEventListener("resize", onJourneyResize);
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// CREATE view: the New squad form (preset, derived-or-typed id, advanced directories). Reuses post()/replaceSnapshot();
// the server side is create-squad.ts behind the nonce-gated action route.
export function kebab(text) {
  return String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}
/** "<squadsDir>/<id or the placeholder>" — the CREATE view's Files-preview home directory. Only the
 * preview line (a fallback placeholder id, "<id>", reads naturally there) uses that fallback;
 * deriveCreateDirs below never writes it into an editable field's actual value. */
function squadHome(id) {
  return (SNAPSHOT.squadsDir || "") + "/" + (id || "<id>");
}
export function createDraft() {
  // No preset preselected: the members checklist is the primary path; members/coordinator start empty
  // and fill in check order via toggleMember/setCoordinator.
  if (!state.create) {
    state.create = {
      preset: "", name: "", id: "", idEdited: false, advanced: false, skin: "", memberNames: {},
      // One "edited" flag per derived field (id/sharedDir/privateRoot) — a single shared flag would
      // freeze all three the moment the operator typed over any one of them.
      sharedDir: "", sharedDirEdited: false, privateRoot: "", privateRootEdited: false,
      members: [], coordinator: "",
    };
  }
  return state.create;
}
/** The CREATE draft's derived id/home/sharedDir/privateRoot: id falls back to kebab(name) unless idEdited;
 * sharedDir/privateRoot fall back to <home>/shared and <home>/private unless edited. Pure; shared by renderCreate and the input-preview listener. */
export function deriveCreateDirs(draft) {
  var id = draft.idEdited ? draft.id : kebab(draft.name);
  var dirsBase = id ? (SNAPSHOT.squadsDir || "") + "/" + id : "";
  return {
    id: id,
    home: squadHome(id),
    sharedDir: draft.sharedDirEdited ? draft.sharedDir : (dirsBase ? dirsBase + "/shared" : ""),
    privateRoot: draft.privateRootEdited ? draft.privateRoot : (dirsBase ? dirsBase + "/private" : ""),
  };
}
/** The last path segment of a workspace dir, for the Members checklist's meta line — display only,
 * unrelated to deriveDomain()'s server-side domain derivation (host-member-derive.ts). */
export function workspaceBasename(workspace) {
  if (!workspace) return "no workspace";
  var parts = String(workspace).split("/");
  return parts[parts.length - 1] || String(workspace);
}
/** New draft with id added to or removed from members per checked (check order). The coordinator becomes the first
 * remaining member when it is unchecked or unset. */
export function toggleMember(draft, id, checked) {
  var members = (draft.members || []).slice();
  var idx = members.indexOf(id);
  if (checked && idx === -1) members.push(id);
  if (!checked && idx !== -1) members.splice(idx, 1);
  var coordinator = draft.coordinator || "";
  var leaderGone = (!checked && coordinator === id) || !coordinator;
  if (leaderGone) coordinator = draft.preset ? "" : members[0] || "";
  return Object.assign({}, draft, { members: members, coordinator: coordinator });
}
/** New draft with id as coordinator; id is added to members first when it was not already checked — the
 * coordinator radio doubles as a checkbox so picking a coordinator is never blocked on checking them first. */
export function setCoordinator(draft, id) {
  var members = (draft.members || []).slice();
  if (members.indexOf(id) === -1) members.push(id);
  return Object.assign({}, draft, { members: members, coordinator: id });
}
/** Returns the first verified local model key from the catalog, or "" if none is available. */
function recommendedLocalModel(catalog) {
  var modelsSrc = catalog && catalog.models;
  if (!modelsSrc || !modelsSrc.ok || !Array.isArray(modelsSrc.data)) return "";
  for (var i = 0; i < modelsSrc.data.length; i++) {
    var m = modelsSrc.data[i];
    if (m && m.local === true && m.available === true && m.key) return m.key;
  }
  return "";
}
/** One row per catalog agent for the Members checklist: id/label/meta for display, disabled+reason
 * when the agent already belongs to a squad, missingWorkspace warning when unset, checked/coordinator
 * from the current draft. */
function memberRows(catalog, draft) {
  var agentsSource = catalog && catalog.agents;
  if (!agentsSource || !agentsSource.ok) return [];
  var members = draft.members || [];
  var coordinator = draft.coordinator || "";
  var rows = [];
  for (var i = 0; i < agentsSource.data.length; i++) {
    var a = agentsSource.data[i];
    var missingWorkspace = !a.workspace;
    rows.push({
      id: a.id,
      label: (a.identityEmoji ? a.identityEmoji + " " : "") + a.name,
      meta: (a.model || "default model") + " · " + workspaceBasename(a.workspace),
      disabled: !!a.inSquad,
      reason: a.inSquad ? "in " + a.inSquad : "",
      missingWorkspace: missingWorkspace,
      checked: members.indexOf(a.id) !== -1,
      coordinator: coordinator === a.id,
    });
  }
  return rows;
}
/** The create-squad action args from a CREATE draft: supports pure host checklist, pure preset,
 * AND hybrid preset + hostOverrides/members without dropping roleModels/memberNames/skin/namingTheme.
 * Auto-selects the first verified local model from the catalog for prefer-local / local-only when available. */
export function createArgs(draft, suggestedLocal) {
  var id = String(draft.id || "").trim();
  var preset = draft.preset || "";
  var members = draft.members || [];
  if (!preset && !members.length) {
    return { errors: ["pick at least one agent, or a preset under Start from"] };
  }
  if (!id) {
    return { errors: ["id is required"] };
  }
  var memberRoles = draft.memberRoles && typeof draft.memberRoles === "object" ? draft.memberRoles : {};
  var memberDomains = draft.memberDomains && typeof draft.memberDomains === "object" ? draft.memberDomains : {};
  if (preset) {
    var args = { preset: preset, id: id, name: draft.name || "" };
    var chosenLocal = draft.localModel || suggestedLocal;
    if (draft.roleModels && Object.keys(draft.roleModels).length) args.roleModels = { ...draft.roleModels };
    if (draft.modelRouting && draft.modelRouting !== "current") {
      if (!chosenLocal && !args.roleModels) return { errors: ["Choose a local model or set a model for each role."] };
      args.modelRouting = draft.modelRouting;
      if (chosenLocal) args.localModel = chosenLocal;
    } else {
      if (draft.coordinatorModel) args.coordinatorModel = draft.coordinatorModel;
      if (draft.specialistModel) args.specialistModel = draft.specialistModel;
    }
    if (draft.backend) args.backend = draft.backend;
    if (draft.skin && String(draft.skin).trim()) args.skin = String(draft.skin).trim();
    if (draft.namingTheme && String(draft.namingTheme).trim()) args.namingTheme = String(draft.namingTheme).trim();
    var hostLead = draft.coordinator || (preset !== "starter-squad" ? draft.lead : "");
    if (hostLead) args.coordinator = hostLead;
    if (draft.hostOverrides && typeof draft.hostOverrides === "object" && Object.keys(draft.hostOverrides).length) {
      args.hostOverrides = { ...draft.hostOverrides };
    }
    if (members.length) {
      var hybridMembers = [];
      for (var hm = 0; hm < members.length; hm++) {
        var hId = members[hm];
        if (hId === hostLead) continue;
        var hEntry = { id: hId, source: "host" };
        if (memberRoles[hId]) hEntry.role = memberRoles[hId];
        if (memberDomains[hId]) hEntry.domain = memberDomains[hId];
        hybridMembers.push(hEntry);
      }
      if (hybridMembers.length) args.members = hybridMembers;
    }
    if (draft.memberNames && typeof draft.memberNames === "object") {
      var customNames = {};
      var nameKeys = Object.keys(draft.memberNames);
      for (var nk = 0; nk < nameKeys.length; nk++) {
        var roleKey = nameKeys[nk];
        var roleName = String(draft.memberNames[roleKey] || "").trim();
        if (roleName) customNames[roleKey] = roleName;
      }
      if (Object.keys(customNames).length) args.memberNames = customNames;
    }
    if (draft.sharedDir) args.sharedDir = draft.sharedDir;
    if (draft.privateRoot) args.privateRoot = draft.privateRoot;
    return args;
  }
  var coordinator = draft.coordinator || members[0];
  var memberArgs = [];
  for (var i = 0; i < members.length; i++) {
    var mId = members[i];
    var mArg = { id: mId, coordinator: mId === coordinator };
    if (memberRoles[mId]) mArg.role = memberRoles[mId];
    if (memberDomains[mId]) mArg.domain = memberDomains[mId];
    memberArgs.push(mArg);
  }
  var out = { id: id, name: draft.name || "", members: memberArgs };
  if (draft.backend) out.backend = draft.backend;
  if (draft.modelRouting && draft.modelRouting !== "current") {
    out.modelRouting = draft.modelRouting;
  }
  if (draft.sharedDir) out.sharedDir = draft.sharedDir;
  if (draft.privateRoot) out.privateRoot = draft.privateRoot;
  return out;
}
export function modelRoutingFields(attr, draft, managed) {
  var mode = draft.modelRouting || "current";
  var html = '<label>Use local models?<select ' + attr + '="modelRouting">' +
    '<option value="current"' + (mode === "current" ? " selected" : "") + '>Keep current routing</option>' +
    '<option value="prefer-local"' + (mode === "prefer-local" ? " selected" : "") + '>Prefer local · cloud allowed</option>' +
    '<option value="local-only"' + (mode === "local-only" ? " selected" : "") + '>Local only</option></select></label>';
  if (mode === "current" || !managed) return html;
  var catalog = state.catalog && state.catalog.models;
  var local = catalog && catalog.ok ? catalog.data.filter(function (m) { return m.local === true && m.available === true; }) : [];
  if (local.length) {
    var selectedLocal = draft.localModel || local[0].key;
    html += '<label>Local model<select ' + attr + '="localModel"><option value="">Auto (' + esc(local[0].key) + ')</option>' +
      local.map(function (m) {
        return '<option value="' + esc(m.key) + '"' + (selectedLocal === m.key ? " selected" : "") + '>' + esc(m.key) + (m.key === local[0].key ? " · auto" : "") + '</option>';
      }).join("") + "</select></label>";
  } else {
    html += '<p class="dim">No verified local model. Choose llama.cpp in <code>openclaw onboard</code>.</p>';
  }
  html += '<button type="button" class="btn ghost sm" data-models-recheck' + (state.recheckingModels ? " disabled" : "") + '>' +
    (state.recheckingModels ? "Checking…" : "Recheck OpenClaw models") + "</button>";
  if (state.modelCheckError) html += '<p role="alert">Could not read the OpenClaw model catalog.</p>';
  var lookup = state.ggufDiscovery || {};
  html += '<details data-keep="gguf"' + (lookup.family ? ' open' : '') + '><summary>Find a GGUF model</summary>' +
    '<p>Choose llama.cpp in <code>openclaw onboard</code> for a hardware recommendation.</p>' +
    '<div class="row"><select data-gguf-family aria-label="Model family">' +
      PANEL_VALUES.GGUF_FAMILIES.map(function (family) {
        return '<option' + (lookup.family === family ? " selected" : "") + '>' + family + '</option>';
      }).join("") + '</select><button type="button" class="btn ghost sm" data-gguf-search' + (lookup.busy ? " disabled" : "") + '>' +
      (lookup.busy ? "Searching…" : "Search Hugging Face") + '</button></div>';
  if (lookup.error) html += '<p role="alert">' + esc(lookup.error) + '</p>';
  if (lookup.rows) {
    if (!lookup.rows.length) html += '<p>No matching GGUF models.</p>';
    html += lookup.rows.map(function (row) {
      var facts = [row.parameters ? (row.parameters / 1e9).toFixed(1) + "B" : "", row.quantization, row.reportedBytes ? (row.reportedBytes / 1e9).toFixed(1) + " GB reported" : "", row.task, row.license || "Check license"];
      return '<p><a target="_blank" rel="noopener noreferrer" href="' + esc(row.url) + '">' + esc(row.id) + '</a><br><span class="dim">' +
        esc(facts.filter(Boolean).join(" · ")) + '</span></p>';
    }).join("");
  }
  html += "</details>";
  return html;
}
export function explicitSetupModelFields(draft, preset, attr) {
  if (!preset || !preset.coordinator) return "";
  var mode = draft.modelRouting || "current";
  var modelsSrc = state.catalog && state.catalog.models;
  var available = modelsSrc && modelsSrc.ok ? modelsSrc.data.filter(function (m) {
    return m.available === true && (mode !== "local-only" || m.local === true);
  }) : [];
  var advice = state.catalog && state.catalog.roleAdvice && state.catalog.roleAdvice[preset.name] || {};
  var roles = [preset.coordinator].concat(preset.specialists || [], preset.ephemerals || []);
  var hostDefault = available.find(function (m) { return m.isDefault; });
  var opts = function (selected, automatic, pick) {
    var html = '<option value="">' + esc(automatic) + "</option>";
    if (selected && !available.some(function (m) { return m.key === selected; })) {
      html += '<option selected disabled value="' + esc(selected) + '">' + esc(selected) + ' · unavailable</option>';
    }
    return html + available.map(function (m) {
      var label = m.key + (m.local ? " · local" : "") + (pick && pick.key === m.key ? " · suggested" : "");
      return '<option value="' + esc(m.key) + '"' + (selected === m.key ? " selected" : "") + ">" + esc(label) + "</option>";
    }).join("");
  };
  var rows = roles.map(function (role, i) {
    var title = role.role || role.id.replace(/[-_]/g, " ");
    title = title.charAt(0).toUpperCase() + title.slice(1);
    var tier = !i ? "Coordinator" : role.memory ? "Private memory" : role.purpose ? "On demand" : "Specialist";
    if (role.owner) tier += " · " + role.owner;
    if (role.delegates) tier += " → " + role.delegates.join(", ");
    var heading = "<span><strong>" + esc(title) + "</strong><small>" + esc(tier) + "</small></span>";
    var hostLead = draft.coordinator || draft.lead;
    if (!i && hostLead) return '<div class="role-pick">' + heading + '<span>' + esc(hostLead) + ' · Host model</span></div>';
    var hint = advice[role.id];
    var best = hint && hint[mode];
    var selected = draft.roleModels && draft.roleModels[role.id];
    var group = mode === "current" ? (i ? draft.specialistModel : draft.coordinatorModel) : draft.localModel;
    var automatic = group || (role.purpose ? "OpenClaw spawn settings" : hostDefault ? "OpenClaw · " + hostDefault.key : "OpenClaw default");
    var selectedModel = available.find(function (m) { return m.key === (selected || group); });
    var supported = selectedModel && String(selectedModel.input || "").toLowerCase().split(/[+,\s]+/);
    var missing = hint && hint.inputs.length > 1 && supported && hint.inputs.some(function (input) { return !supported.includes(input); });
    var note = best && best.key !== (selected || group) ? "Suggested · " + best.key + " · " + best.reason
      : hint && hint.inputs.length > 1 && (!best || missing) ? "Unverified input · " + hint.inputs.join(" + ") : "";
    return '<label class="role-pick">' + heading + '<span><select data-role-model="' + esc(role.id) + '" aria-label="Model for ' + esc(title) + '">' +
      opts(selected, automatic, best) + "</select>" + (note ? "<small>" + esc(note) + "</small>" : "") + "</span></label>";
  });
  var defaults = mode === "current" && available.length && roles.length > 1
    ? '<label class="role-pick"><strong>Specialists and profiles</strong><select ' + attr + '="specialistModel">' +
      opts(draft.specialistModel, "Use OpenClaw settings") + "</select></label>" : "";
  return '<details class="role-models" data-keep="role-models-' + esc(preset.name) + '"><summary>Models by role · ' + roles.length +
    "</summary>" + defaults + rows.join("") + "</details>";
}
function presetPersonalizationFields(draft, preset) {
  if (!preset || !preset.coordinator) return "";
  var skins = SNAPSHOT.createSkins || [];
  var skinOpts = '<option value=""' + (!draft.skin ? " selected" : "") + ">Preset default</option>";
  for (var si = 0; si < skins.length; si++) {
    skinOpts += '<option value="' + esc(skins[si].id) + '"' + (draft.skin === skins[si].id ? " selected" : "") + ">" + esc(skins[si].label) + "</option>";
  }
  var themes = typeof PANEL_NAMING_THEMES !== "undefined" ? PANEL_NAMING_THEMES : [];
  var themeOpts = '<option value=""' + (!draft.namingTheme ? " selected" : "") + ">Choose theme…</option>";
  for (var ti = 0; ti < themes.length; ti++) {
    themeOpts += '<option value="' + esc(themes[ti].id) + '"' + (draft.namingTheme === themes[ti].id ? " selected" : "") + ">" + esc(themes[ti].label) + "</option>";
  }
  var roles = [preset.coordinator].concat(preset.specialists || [], preset.ephemerals || []);
  var namesMap = draft.memberNames || {};
  var roleInputs = "";
  for (var ri = 0; ri < roles.length; ri++) {
    var role = roles[ri];
    var label = role.role || humanizeId(role.id);
    label = label.charAt(0).toUpperCase() + label.slice(1);
    var tier = ri === 0 ? "Coordinator" : role.purpose ? "Helper" : "Specialist";
    var prefix = role.emoji ? esc(role.emoji) + " " : "";
    roleInputs +=
      '<label class="preset-name-field">' +
      '<span class="preset-name-head"><strong>' + prefix + esc(label) + '</strong><small>' + esc(tier) + "</small></span>" +
      '<input type="text" maxlength="80" data-member-name="' + esc(role.id) + '" value="' + esc(namesMap[role.id] || "") + '" placeholder="Personal name (e.g. Atlas)">' +
      "</label>";
  }
  return (
    '<details class="preset-personalize" data-keep="personalize-' + esc(preset.name) + '" open>' +
    "<summary>Personalize look &amp; names (optional)</summary>" +
    '<div class="preset-personalize-body">' +
    '<label>Look<select data-f="skin">' + skinOpts + "</select></label>" +
    '<div class="preset-theme-row" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap">' +
    '<label style="flex:1;min-width:160px">Naming theme<select data-f="namingTheme">' + themeOpts + "</select></label>" +
    '<button type="button" class="btn ghost sm" data-generate-theme-names="1">🎲 Generate themed names</button>' +
    "</div>" +
    '<p class="dim">Personal names stay separate from roles — you can rename any member later without changing its ID.</p>' +
    '<div class="preset-names">' + roleInputs + "</div>" +
    "</div></details>"
  );
}
export function newSandboxField(attribute, selected, attached) {
  var options = [["openshell", "OpenShell"], ["docker", "Docker"], ["off", "Off"]];
  var label = attached ? "Sandbox for new agents" : "Sandbox";
  return '<label>' + label + '<select ' + attribute + '>' + options.map(function (option) {
    return '<option value="' + option[0] + '"' + ((selected || "openshell") === option[0] ? " selected" : "") + ">" + option[1] + "</option>";
  }).join("") + "</select></label>";
}
export function renderCreate() {
  var d = createDraft();
  var presets = SNAPSHOT.presets || [];
  var optHtml = '<option value=""' + (d.preset === "" ? " selected" : "") + ">Agents on this gateway</option>";
  for (var i = 0; i < presets.length; i++) {
    var p = presets[i];
    var desc = p.description || [p.coordinator.id].concat(p.specialists.map(function (l) { return l.id + (l.domain ? " (" + l.domain + ")" : ""); })).join(", ");
    optHtml += '<option value="' + esc(p.name) + '"' + (d.preset === p.name ? " selected" : "") + ">" + esc(p.name) + " — " + esc(desc) + "</option>";
  }
  var presetSelected = d.preset !== "";
  var derivedDirs = deriveCreateDirs(d);
  var id = derivedDirs.id;
  var home = derivedDirs.home;
  var squadsHtml = "";
  var squads = SNAPSHOT.configured === false ? [] : SNAPSHOT.squads || [];
  for (var s = 0; s < squads.length; s++) {
    // Readable squads switch in place. Unreadable entries open the file diagnostics.
    squadsHtml += squads[s].problem
      ? '<a class="tile squad-tile broken" href="?squad-problems=1"><div class="name">' + esc(squads[s].name || squads[s].id) + '</div><div class="role">' + esc("Can't open: " + squads[s].problem.summary) + "</div></a>"
      : '<button type="button" class="tile squad-tile" data-switch="' + esc(squads[s].id) + '"><div class="name">' + esc(squads[s].name || squads[s].id) + '</div><div class="role">Open this squad</div></button>';
  }
  // Explain why the current squad landed on New squad when its members are missing on the host.
  var strandedHtml = isStrandedSquad(SNAPSHOT, state.live)
    ? '<p class="dim">' + esc(SNAPSHOT.manifest.id) + " has no agents on this gateway</p>"
    : "";
  // Members checklist: loading (state.catalog null), agents source not ok, or one row per agent (memberRows()).
  // Loading is read off the raw state.catalog because catalogOrLoading()'s stub always reports ok:false.
  var catalog = catalogOrLoading();
  var agentsSource = catalog.agents;
  var membersHtml;
  if (!state.catalog) {
    membersHtml =
      progressMarkup("catalog", "Loading the gateway's agents", true) +
      '<div class="row"><button type="button" class="btn ghost" data-refresh-catalog="1">Refresh</button></div>';
  } else if (!agentsSource.ok) {
    membersHtml =
      '<p class="dim">' + esc(agentsSource.reason) + "</p>" +
      '<p class="dim">Pick a preset above instead.</p>' +
      '<div class="row"><button type="button" class="btn ghost" data-refresh-catalog="1">Refresh</button></div>';
  } else {
    var rows = memberRows(catalog, d);
    if (!rows.length) {
      membersHtml = '<p class="dim">This gateway has no agents yet. Pick a preset above instead.</p>';
    } else {
      var rowsHtml = "";
      for (var r = 0; r < rows.length; r++) {
        var row = rows[r];
        rowsHtml +=
          '<div class="mrow' + (row.disabled ? " off" : "") + (row.missingWorkspace ? " warn-ws" : "") + '">' +
          '<label class="chk"><input type="checkbox" data-f="member" value="' + esc(row.id) + '"' +
          (row.checked ? " checked" : "") + (row.disabled ? " disabled" : "") + "></label>" +
          '<label class="radio"><input type="radio" name="create-coordinator" data-f="coordinator" value="' + esc(row.id) + '"' +
          (row.coordinator ? " checked" : "") + (row.disabled ? " disabled" : "") + "> coordinator</label>" +
          '<span class="mname">' + esc(row.label) + "</span>" +
          '<span class="mmeta">' + esc(row.meta) +
          (row.missingWorkspace ? ' <span class="badge-warn">missing workspace</span>' : "") +
          (row.reason ? ' <span class="badge-dim">' + esc(row.reason) + "</span>" : "") +
          "</span></div>";
      }
      membersHtml = '<div class="mem-list">' + rowsHtml + "</div>";
    }
  }
  var presetObj = presetSelected ? presets.find(function (p) { return p.name === d.preset; }) : null;
  var stepperHtml =
    '<ol class="create-steps" aria-label="Squad creation steps">' +
    '<li class="is-active"><span>1</span> Goal &amp; preset</li>' +
    '<li class="' + (presetSelected || d.members.length ? "is-active" : "") + '"><span>2</span> Roster</li>' +
    '<li class="' + ((presetSelected || d.members.length) && id ? "is-active" : "") + '"><span>3</span> Routing &amp; launch</li>' +
    "</ol>";
  return (
    (state.up && state.up.proposalId ? startStepMarkup(state.up, "") : "") +
    (typeof proposalsMarkup === "function" ? proposalsMarkup() : "") +
    '<div class="create-options">' +
    (typeof askAgentMarkup === "function" ? '<section class="panel w-choice">' + askAgentMarkup() + "</section>" : "") +
    '<section class="panel create"><h2>New squad</h2>' + stepperHtml + '<div class="form">' +
    '<div class="create-step-head"><strong>Step 1 · Goal &amp; preset</strong></div>' +
    '<label>Name<input data-f="name" value="' + esc(d.name) + '" placeholder="Alpha Squad"></label>' +
    (presets.length ? '<label>Start from<select data-f="preset">' + optHtml + "</select></label>" : "") +
    '<p class="dim" data-create-files>Files: ' + esc(home) + "/{squad.json, shared, private}</p>" +
    strandedHtml +
    '<div class="create-step-head"><strong>Step 2 · Roster</strong> <span class="dim">' +
    (presetSelected ? "Preset slots active — optionally check existing gateway agents to attach alongside the preset." : "Pick gateway agents to form the squad.") +
    "</span></div>" +
    '<div class="field"><span class="lbl">' + (presetSelected ? "Attach existing host agents (hybrid)" : "Members") + "</span>" + membersHtml + "</div>" +
    (presetSelected && typeof presetPersonalizationFields === "function" ? presetPersonalizationFields(d, presetObj) : "") +
    '<div class="create-step-head"><strong>Step 3 · Routing &amp; launch</strong></div>' +
    newSandboxField('data-f="backend"', d.backend, !presetSelected) +
    modelRoutingFields("data-f", d, presetSelected) +
    (presetSelected ? explicitSetupModelFields(d, presetObj, "data-f") : "") +
    errorsMarkup("create") +
    '<div class="row"><button type="button" class="btn" data-create="1"' + (state.createBusy ? " disabled" : "") + ">" + (state.createBusy ? "Creating…" : "Create &amp; start") + "</button></div>" +
    progressMarkup("create", "Creating the squad", !!state.createBusy) +
    '<details' + (d.advanced ? " open" : "") + "><summary>Advanced</summary>" +
    '<label>Id<input data-f="id" value="' + esc(id) + '"></label>' +
    '<label>Shared dir<input data-f="sharedDir" value="' + esc(derivedDirs.sharedDir) + '"></label>' +
    dirBarMarkup("sharedDir", derivedDirs.sharedDir, DIR_HINTS) +
    '<label>Private root<input data-f="privateRoot" value="' + esc(derivedDirs.privateRoot) + '"></label>' +
    dirBarMarkup("privateRoot", derivedDirs.privateRoot, DIR_HINTS) +
    "</details>" +
    "</div></section></div>" +
    (squads.length ? '<section class="panel"><h2>Existing squads</h2><div class="grid">' + squadsHtml + "</div></section>" : "")
  );
}
/** A squad created from the empty-install shell (CREATE only) needs the full shell: reopen the frame on it, carrying the given hash. */
export function reopenOnSquad(id, hash) {
  var u = new URL(location.href);
  u.searchParams.set("squad", id);
  u.hash = hash;
  location.replace(u.toString());
}
export async function submitCreate() {
  var d = createDraft();
  d.coordinatorModel = "";
  d.specialistModel = "";
  var inputs = document.querySelectorAll("#view-create [data-f]");
  for (var i = 0; i < inputs.length; i++) {
    var el = inputs[i];
    // member/coordinator are checkbox/radio inputs sharing one data-f value across many rows — they are
    // kept on the draft live by toggleMember/setCoordinator (the change listener below), not read back
    // wholesale here the way the plain text/select fields are.
    if (el.type === "checkbox" || el.type === "radio") continue;
    d[el.dataset.f] = el.value;
  }
  var nameInputs = document.querySelectorAll("#view-create [data-member-name]");
  if (nameInputs.length) {
    var nextNames = {};
    for (var ni = 0; ni < nameInputs.length; ni++) {
      var roleId = nameInputs[ni].getAttribute("data-member-name");
      var custom = String(nameInputs[ni].value || "").trim();
      if (roleId && custom) nextNames[roleId] = custom;
    }
    d.memberNames = nextNames;
  }
  var built = createArgs(d, d.preset ? recommendedLocalModel(state.catalog) : "");
  if (built.errors) {
    setErrors(built.errors, "create");
    render();
    return;
  }
  if (state.createBusy) return;
  state.createBusy = true;
  render();
  var parsed = await post(location.pathname + "/action", { nonce: SNAPSHOT.nonce, action: "create-squad", args: built }, "create");
  state.createBusy = false;
  if (!parsed || !parsed.ok) {
    if (parsed && parsed.findings) setErrors((state.errors || []).concat(parsed.findings.filter(function (f) { return f.severity === "warn"; }).map(function (f) { return "warn " + f.code + " " + f.path + ": " + f.message; })), "create");
    render();
    return;
  }
  state.create = null;
  if (SNAPSHOT.configured === false) {
    reopenOnSquad(parsed.snapshot.squad.id, "#fight&up=1");
    return;
  }
  replaceSnapshot(parsed.snapshot);
  enterSquad();
  void openStartStep("");
}
