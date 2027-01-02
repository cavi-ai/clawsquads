import { PANEL_VALUES } from "../../panel-values.js";
import { PANEL_NAMING_THEMES, SNAPSHOT, esc, state } from "../core/01-squad-query.js";
import { creatureFace } from "../core/01b-creature-face.js";
import { explicitSetupModelFields, modelRoutingFields, newSandboxField, presetSandboxMode, renderCreate } from "./04-create-draft.js";
import { refreshCatalog } from "../squad/04b-empty-catalog.js";
import { clearErrors, errorsMarkup } from "../forms/09-field-markup.js";
import { post } from "../core/11-read-form.js";
import { render } from "./12-first-drawer-control.js";
import { proposalsMarkup, startStepMarkup } from "./12b-create-starter.js";
// ---------------------------------------------------------------------------------------------
// WELCOME / START / PROPOSALS / LOADOUTS — the one-click path from an empty gateway to a running squad.
// Welcome replaces the bare CREATE form while nothing is configured; the start step lists what up will
// do for each member and runs it; a proposed squad an agent filed waits as a card until it is approved
// or rejected; every member shows the tools it may use as a loadout.
export var STOCK_DOMAINS = { builder: "delivery", reviewer: "review", researcher: "research" };
var STARTER_ROLES = ["coordinator", "builder", "reviewer", "researcher"];
export var DEFAULT_PRESET = PANEL_VALUES.DEFAULT_PRESET;
export function catalogStock() {
  return state.stock || [];
}
export function catalogProposals() {
  return state.proposals || [];
}
export function toolsWord(n) {
  return n + (n === 1 ? " tool" : " tools");
}
/** "Loadout: N tools" for a narrow loadout, "Loadout: open" when the member may use every tool. */
export function loadoutLabel(loadout) {
  return loadout && loadout.mode === "narrow" ? "Loadout: " + toolsWord(loadout.count) : "Loadout: open";
}
export function stockFind(match) {
  var all = catalogStock();
  for (var i = 0; i < all.length; i++) if (match(all[i])) return all[i];
  return null;
}
/** Every tool name a stock Template carries, sorted: what the loadout fields complete to. */
export function knownToolNames() {
  var seen = {};
  var out = [];
  var all = catalogStock();
  for (var i = 0; i < all.length; i++) {
    var tools = all[i].tools || [];
    for (var t = 0; t < tools.length; t++) {
      if (seen[tools[t]]) continue;
      seen[tools[t]] = 1;
      out.push(tools[t]);
    }
  }
  return out.sort();
}
export function stockForRole(role) {
  return role ? stockFind(function (t) { return t.role === role; }) : null;
}
export function stockForRef(ref) {
  return ref ? stockFind(function (t) { return t.ref === ref; }) : null;
}
/** The members a starter squad has, one stock Template per starter role, in that order. */
function starterTiles(stock) {
  var out = [];
  for (var r = 0; r < STARTER_ROLES.length; r++) {
    for (var i = 0; i < stock.length; i++) {
      if (stock[i].role === STARTER_ROLES[r]) { out.push(stock[i]); break; }
    }
  }
  return out.length ? out : stock.slice(0, 4);
}
export function faceChip(emoji, name) {
  return '<span class="wface" aria-hidden="true">' + (emoji ? esc(emoji) : (typeof creatureFace === "function" ? creatureFace(name || "member") : esc(String(name || "?").charAt(0).toUpperCase()))) + "</span>";
}
function welcomeTileMarkup(t) {
  return (
    '<li class="wtile">' + faceChip(t.emoji, t.name) +
    '<span class="wname">' + esc(t.name) + '</span><span class="wrole">' + esc(t.role) + "</span>" +
    '<span class="chip">' + esc(toolsWord((t.tools || []).length)) + "</span></li>"
  );
}
export function welcomeDraft() {
  if (!state.welcome) state.welcome = { id: "my-squad", name: "My Squad", preset: DEFAULT_PRESET };
  var presets = Array.isArray(SNAPSHOT.presets) ? SNAPSHOT.presets : [];
  if (!presets.some(function (preset) { return preset.name === state.welcome.preset; })) {
    var selected = presets.find(function (preset) { return preset.name === DEFAULT_PRESET; }) || presets[0];
    state.welcome.preset = selected ? selected.name : "";
    delete state.welcome.backend;
    delete state.welcome.roleModels;
    delete state.welcome.specialistModel;
    delete state.welcome.lead;
  }
  var source = state.catalog && state.catalog.agents;
  if (state.welcome.lead && source && source.ok &&
      !source.data.some(function (agent) { return agent.id === state.welcome.lead && !agent.inSquad; })) {
    state.welcome.lead = "";
  }
  return state.welcome;
}
var ASK_SENTENCE = "Set up a ClawSquad to <your goal>";
/** The ask-your-agent path: pick a host agent, give it the planning tools if it lacks them, ask it in chat. */
export function askAgentMarkup() {
  var source = state.catalog && state.catalog.agents;
  var agents = source && source.ok ? source.data : [];
  var agent = null;
  var fallback = agents[0] || null;
  for (var i = 0; i < agents.length; i++) {
    if (agents[i].id === state.askAgent) agent = agents[i];
    if (agents[i].isDefault) fallback = agents[i];
  }
  agent = agent || fallback;
  var pick = "";
  var access = "";
  var handoff = "";
  var chat = "";
  if (!state.catalog) {
    pick = '<p class="dim" role="status">Loading your agents…</p>';
  } else if (source && !source.ok) {
    pick = '<p class="dim">' + esc(source.reason) + "</p>";
  } else if (agent) {
    var options = "";
    for (var j = 0; j < agents.length; j++) {
      options += '<option value="' + esc(agents[j].id) + '"' + (agents[j].id === agent.id ? " selected" : "") + ">" + esc(agents[j].name) + "</option>";
    }
    pick = '<div class="w-fields"><label>Your agent<select data-ask-agent="1">' + options + "</select></label></div>";
    var proposer = agent.proposer;
    if (proposer && proposer.ready) {
      access = '<span class="chip">Ready to plan</span>';
    } else if (proposer && proposer.blockedByDeny) {
      access = '<p class="dim">' + esc("A deny rule blocks the squad planning tools for " + agent.name + ".") + "</p>";
    } else if (proposer && proposer.blockedByGlobal) {
      access = '<p class="dim">' + esc("The gateway's global tool list blocks the squad planning tools.") + "</p>";
    } else if (proposer) {
      access =
        '<p class="dim">' + esc(agent.name) + " cannot use the squad planning tools yet.</p>" +
        '<button type="button" class="btn" data-ask-grant="' + esc(agent.id) + '"' + (state.askGrantBusy ? " disabled" : "") + ">" +
        (state.askGrantBusy ? "Giving access…" : "Give access") + "</button>";
    }
    var system = null;
    for (var k = 0; k < agents.length; k++) {
      if (agents[k].systemAgent) system = agents[k];
    }
    if (system && system.systemAgent.ready) {
      handoff = '<span class="chip">' + esc(system.name + " applies a plan you approve in chat") + "</span>";
    } else if (system) {
      handoff =
        '<p class="dim">' + esc(system.name + " is this gateway's system agent. Set it up to apply a plan you approve in chat.") + "</p>" +
        '<button type="button" class="btn" data-system-setup="1"' + (state.systemSetupBusy ? " disabled" : "") + ">" +
        (state.systemSetupBusy ? "Setting up…" : "Set up " + esc(system.name)) + "</button>";
    }
    chat = '<button type="button" class="btn" data-chat-member="' + esc(agent.id) + '">Chat with ' + esc(agent.name) + "</button>";
  }
  var askThemes = typeof PANEL_NAMING_THEMES !== "undefined" ? PANEL_NAMING_THEMES : [];
  var activeAskTheme = state.askTheme || "";
  var askThemeObj = askThemes.find(function (t) { return t.id === activeAskTheme; });
  var askThemeOpts = '<option value=""' + (!activeAskTheme ? " selected" : "") + ">Any theme</option>";
  for (var ati = 0; ati < askThemes.length; ati++) {
    askThemeOpts += '<option value="' + esc(askThemes[ati].id) + '"' + (askThemes[ati].id === activeAskTheme ? " selected" : "") + ">" + esc(askThemes[ati].label) + "</option>";
  }
  var askThemePick = askThemes.length
    ? '<div class="w-fields"><label>Naming theme<select data-ask-theme="1">' + askThemeOpts + "</select></label></div>"
    : "";
  var askSentence = ASK_SENTENCE + ". Invent a distinct personal name for each new agent and on-demand helper" +
    (askThemeObj ? " using a " + askThemeObj.id + " theme." : " using a theme that fits the goal.");
  return (
    '<h4 id="ask-title">Give your agent a squad</h4>' + pick + askThemePick +
    '<p class="dim">Pick the agent you already work with. It plans a squad around itself with themed personal names separate from roles, and you approve the plan here.</p>' +
    access + handoff + errorsMarkup("ask") +
    "<code>" + esc(askSentence) + "</code>" +
    '<div class="row"><button type="button" class="btn ghost" data-copy="' + esc(askSentence) + '">Copy</button>' + chat + "</div>"
  );
}
export async function grantAskAccess(agentId) {
  if (!agentId || state.askGrantBusy) return;
  state.askGrantBusy = true;
  clearErrors();
  render();
  var parsed = await post(location.pathname + "/action", { nonce: SNAPSHOT.nonce, action: "proposer-grant", args: { agentId: agentId } }, "ask");
  state.askGrantBusy = false;
  if (parsed && parsed.ok) refreshCatalog();
  render();
}
export async function setupSystemAgent() {
  if (state.systemSetupBusy) return;
  state.systemSetupBusy = true;
  clearErrors();
  render();
  var parsed = await post(location.pathname + "/action", { nonce: SNAPSHOT.nonce, action: "system-agent-setup", args: {} }, "ask");
  state.systemSetupBusy = false;
  if (parsed && parsed.ok) refreshCatalog();
  render();
}
/** The Welcome view: proposals first, then the three ways to begin. */
function welcomeMarkup(stock, proposalsHtml, startHtml, draft, busy, errorsHtml, catalogReady) {
  var presets = Array.isArray(SNAPSHOT.presets) ? SNAPSHOT.presets : [];
  var activePreset = draft.preset;
  var presetObj = presets.find(function (preset) { return preset.name === activePreset; });
  var presetPicker = "";
  if (presets.length > 1) {
    var ordered = [];
    for (var oi = 0; oi < presets.length; oi++) {
      if (presets[oi].name === DEFAULT_PRESET) ordered.unshift(presets[oi]);
      else ordered.push(presets[oi]);
    }
    var opts = "";
    for (var op = 0; op < ordered.length; op++) {
      var po = ordered[op];
      opts += '<option value="' + esc(po.name) + '"' + (po.name === activePreset ? " selected" : "") + ">" + esc(po.displayName || po.name) + "</option>";
    }
    presetPicker = '<div class="w-fields"><label>Preset<select data-w="preset" aria-label="Preset">' + opts + "</select></label></div>";
  }
  var choiceTitle = "Starter squad";
  var choiceDesc = "Four ready-made members with their tools already chosen.";
  var tilesHtml = "";
  var ctaText = busy ? "Creating…" : "Create starter squad";
  if (activePreset !== DEFAULT_PRESET && presetObj) {
    var pLabel = presetObj.displayName || presetObj.name;
    choiceTitle = pLabel;
    choiceDesc = presetObj.description || "Ready-made squad preset.";
    var pMembers = (presetObj.coordinator ? [presetObj.coordinator] : []).concat(presetObj.specialists || []);
    var pTiles = "";
    for (var mi = 0; mi < pMembers.length; mi++) {
      var pm = pMembers[mi];
      pTiles +=
        '<li class="wtile">' + faceChip(pm.emoji, pm.id) +
        '<span class="wname">' + esc(pm.id) + '</span><span class="wrole">' + esc(pm.role || "member") + "</span>" +
        (pm.domain ? '<span class="chip">' + esc(pm.domain) + "</span>" : "") + "</li>";
    }
    var ephNote = presetObj.ephemerals && presetObj.ephemerals.length
      ? '<p class="dim">+ ' + presetObj.ephemerals.length + (presetObj.ephemerals.length === 1 ? " on-demand specialist" : " on-demand specialists") + "</p>"
      : "";
    var hostSource = state.catalog && state.catalog.agents;
    var hostAgents = hostSource && hostSource.ok ? hostSource.data : [];
    var leadOpts = "";
    for (var hi = 0; hi < hostAgents.length; hi++) {
      var ha = hostAgents[hi];
      if (ha.inSquad) continue;
      leadOpts += '<option value="' + esc(ha.id) + '"' + (draft && draft.lead === ha.id ? " selected" : "") + ">" + esc(ha.name || ha.id) + "</option>";
    }
    var leadPicker = presetObj.coordinator && leadOpts
      ? '<div class="w-fields"><label>Lead<select data-w="lead" aria-label="Lead"><option value="">A new ' + esc(presetObj.coordinator.role || "lead") + "</option>" + leadOpts + "</select></label></div>" +
        '<p class="dim">An agent you already have keeps its identity, workspace and tools and gets this squad\'s lanes and workflows.</p>'
      : "";
    tilesHtml = (pTiles ? '<ul class="wtiles" role="list">' + pTiles + "</ul>" : "") + ephNote + leadPicker;
    ctaText = busy ? "Creating…" : "Create " + pLabel;
  } else if (activePreset === DEFAULT_PRESET) {
    var tiles = "";
    var starter = starterTiles(stock);
    for (var i = 0; i < starter.length; i++) tiles += welcomeTileMarkup(starter[i]);
    tilesHtml = tiles
      ? '<ul class="wtiles" role="list">' + tiles + "</ul>"
      : '<p class="dim" role="status">' + (catalogReady ? "The ready-made members could not be loaded." : "Loading the ready-made members…") + "</p>";
  } else {
    choiceTitle = "Preset";
    choiceDesc = "No squad preset is available.";
    ctaText = "Create squad";
  }
  return (
    '<section class="panel welcome" aria-labelledby="w-title"><h2>Welcome</h2>' +
    '<h3 class="w-title" id="w-title">Build your squad</h3>' +
    '<p class="w-sub">A squad is a small team of agents that works together. Pick how you want to begin; you can change anything later.</p>' +
    startHtml + proposalsHtml +
    '<div class="w-choices">' +
    '<section class="w-choice" aria-labelledby="ask-title">' + askAgentMarkup() + "</section>" +
    '<section class="w-choice" aria-labelledby="w-c2"><h4 id="w-c2">' + esc(choiceTitle) + "</h4>" +
    '<p class="dim">' + esc(choiceDesc) + "</p>" + presetPicker + tilesHtml +
    '<div class="w-fields"><label>Squad name<input data-w="name" value="' + esc(draft.name) + '"></label>' +
    '<label>Id<input data-w="id" value="' + esc(draft.id) + '"></label>' + newSandboxField('data-w="backend"', draft.backend || presetSandboxMode(presetObj)) +
    modelRoutingFields("data-w", draft, true) + "</div>" + explicitSetupModelFields(draft, presetObj, "data-w") + errorsHtml +
    '<button type="button" class="btn w-big" data-w-create="1"' + (busy || !activePreset ? " disabled" : "") + ">" + esc(ctaText) + "</button></section>" +
    '<section class="w-choice" aria-labelledby="w-c3"><h4 id="w-c3">Custom</h4>' +
    '<p class="dim">Choose the agents and folders yourself.</p>' +
    '<button type="button" class="btn ghost w-big" data-w-custom="1">Open the form</button></section>' +
    "</div></section>"
  );
}
export function createViewMarkup() {
  if (SNAPSHOT.configured !== false) return renderCreate();
  if (state.welcomeMode === "custom") {
    return '<div class="row"><button type="button" class="btn ghost" data-w-back="1">Back to the choices</button></div>' + renderCreate();
  }
  return welcomeMarkup(
    catalogStock(), proposalsMarkup(), state.up && !state.up.proposalId ? startStepMarkup(state.up, "") : "", welcomeDraft(), !!state.createBusy,
    errorsMarkup("welcome"), !!state.catalog,
  );
}
