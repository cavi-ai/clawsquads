import { MEMORY_ADAPTER_HELP, MEMORY_ADAPTER_OPTIONS, PRIVATE_MEMORY_TOOLS, THINKING_VALUES, splitList } from "../../../../tab-rules/edit-model.js";
import { PANEL_NAMING_THEMES, SNAPSHOT, esc, state } from "../core/01-squad-query.js";
import { SKIN_CUSTOMIZE_SENTINEL, humanizeId } from "../core/01b-creature-face.js";
import { selectedMemberModel } from "./02-form-for-host-agent.js";
import { displayNameOf } from "../core/03-card-actions.js";
import { catalogOrLoading, isHostMember } from "../squad/04b-empty-catalog.js";
import { CHOICES } from "../workflows/08-render-workflow-card.js";
import { TEMPLATE_ROLE_REFS, catalogSandboxBackend, choiceMarkup, modelChoiceRows, runsInFieldMarkup, runsInShowsDocker, skinEditorMarkup } from "../squad/08b-team-check-model.js";
import { artStyleStudioSectionMarkup, restyleCardMarkup } from "./09b-restyle-card-markup.js";
import { catalogStock } from "../drawers/12a-welcome-view.js";
import { loadoutFieldMarkup } from "../drawers/12b-create-starter.js";
import { DIR_HINTS, dirBarMarkup } from "../core/13-loadout-set.js";
export function renderChoiceOrSkillsFieldMarkup(key, value, label, form, findingsHtml) {
  if (key === "purpose") {
    return '<label>' + esc(label) + '<textarea data-f="' + key + '">' + esc(value) + "</textarea></label>" + findingsHtml;
  }
  if (key === "template") {
    var refOptions = "";
    var refs = catalogStock().map(function (template) { return template.ref; }).concat(TEMPLATE_ROLE_REFS);
    for (var tr = 0; tr < refs.length; tr++) refOptions += '<option value="' + esc(refs[tr]) + '">';
    return (
      '<label>' + esc(label) + '<input data-f="template" list="cs-template-refs" value="' + esc(value) + '"></label>' +
      '<datalist id="cs-template-refs">' + refOptions + "</datalist>" + findingsHtml
    );
  }
  if (CHOICES[key]) {
    if (key === "model" && form.kind === "member" && !form.isNew && isHostMember(form.id)) return findingsHtml;
    var choice = CHOICES[key];
    // models is a LiveSource ({ ok, data } or { ok:false, reason }); roles and domains are plain
    // arrays the catalog always carries — both shapes feed the same select.
    var choiceSource = state.catalog && state.catalog[choice.source];
    var choiceIsList = Array.isArray(choiceSource);
    var choiceOk = !!(choiceSource && (choiceIsList || choiceSource.ok));
    var choiceData = choiceOk ? (choiceIsList ? choiceSource : choiceSource.data) : [];
    var choiceReason = choiceSource && !choiceOk ? choiceSource.reason : "loading the gateway's catalog…";
    var choiceList = [];
    if (choice.mode === "model") {
      choiceList = modelChoiceRows(choiceData, SNAPSHOT.manifest && SNAPSHOT.manifest.modelRouting);
    } else {
      for (var cl = 0; cl < choiceData.length; cl++) choiceList.push({ value: choiceData[cl], label: choiceData[cl] });
    }
    var route = state.live && state.live.matrix && state.live.matrix.routes && state.live.matrix.routes[form.id];
    var initial = "";
    if (key === "model" && form.kind === "member" && !form.isNew) {
      var selected = selectedMemberModel(form);
      if (selected) value = route && route.source === "OpenClaw default" && route.model === selected ? "" : selected;
      initial = ' data-initial-model="' + esc(value) + '"';
    }
    var automatic = route && !value ? [route.model, route.source].filter(Boolean).join(" · ") : "";
    return '<div class="field"' + initial + '><span class="lbl">' + esc(label) + "</span>" + choiceMarkup(key, value, choiceList, choiceOk, choiceReason, automatic) + "</div>" + findingsHtml;
  }
  if (key === "skills") {
    var skillsSource = state.catalog && state.catalog.skills;
    if (!skillsSource || !skillsSource.ok) {
      return (
        '<div class="field"><span class="lbl">' + esc(label) + '</span><input data-f="skills" value="' + esc(value) + '"></div>' +
        '<p class="dim">' + esc(skillsSource ? skillsSource.reason : "loading the gateway's skills…") + "</p>" + findingsHtml
      );
    }
    var selectedSkills = value ? value.split(",").map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; }) : [];
    var known = {};
    var skillBoxes = "";
    var skillList = skillsSource.data.list;
    for (var sk = 0; sk < skillList.length; sk++) {
      var skill = skillList[sk];
      known[skill.name] = 1;
      var skillChecked = selectedSkills.indexOf(skill.name) !== -1 ? " checked" : "";
      skillBoxes +=
        '<label class="chk" title="' + esc(skill.description || "") + '"><input type="checkbox" data-f="skills" value="' +
        esc(skill.name) + '"' + skillChecked + ">" + (skill.emoji ? esc(skill.emoji) + " " : "") + esc(skill.name) + "</label>";
    }
    var otherSkills = [];
    for (var so = 0; so < selectedSkills.length; so++) if (!known[selectedSkills[so]]) otherSkills.push(selectedSkills[so]);
    return (
      '<div class="field skills"><span class="lbl">' + esc(label) + "</span>" + skillBoxes +
      '<label>Other — not in this agent&#39;s catalog (comma-separated)<input data-f="skillsOther" value="' + esc(otherSkills.join(", ")) + '"></label></div>' +
      findingsHtml
    );
  }
  return null;
}

export function renderHostOrMemberFieldMarkup(key, value, label, form, findingsHtml) {
  if (key === "hostAgent") {
    var hostCatalog = catalogOrLoading();
    var hostSource = hostCatalog.agents;
    if (!hostSource.ok) {
      return '<div class="field"><span class="lbl">' + esc(label) + '</span><p class="dim">' + esc(hostSource.reason) + "</p></div>" + findingsHtml;
    }
    var available = [];
    for (var ha = 0; ha < hostSource.data.length; ha++) if (!hostSource.data[ha].inSquad) available.push(hostSource.data[ha]);
    var hostOptHtml = "";
    for (var ho = 0; ho < available.length; ho++) {
      var agent = available[ho];
      var wsParts = agent.workspace ? agent.workspace.split("/") : [];
      var wsBase = "";
      for (var wp = wsParts.length - 1; wp >= 0; wp--) if (wsParts[wp]) { wsBase = wsParts[wp]; break; }
      var hostOptLabel = agent.name + " · " + (agent.model || "default") + " · " + (wsBase || "no workspace");
      hostOptHtml += '<option value="' + esc(agent.id) + '"' + (value === agent.id ? " selected" : "") + ">" + esc(hostOptLabel) + "</option>";
    }
    var pickedAgent = null;
    for (var pa = 0; pa < available.length; pa++) if (available[pa].id === value) pickedAgent = available[pa];
    // Read-only derived facts for the chosen agent under the select: Name/emoji, Model, Workspace from the catalog entry; Role/Domain from the form's
    // derived fields. data-hostinfo spans are updated in place by the "change" listener when hostAgent changes.
    var pickedFace = pickedAgent ? ((pickedAgent.identityEmoji ? pickedAgent.identityEmoji + " " : "") + pickedAgent.name) : "Unknown";
    return (
      '<div class="field"><span class="lbl">' + esc(label) + '</span><select data-f="hostAgent">' + hostOptHtml + "</select>" +
      '<div class="kv"><span>Name</span><span data-hostinfo="name">' + esc(pickedFace) + "</span>" +
      '<span>Model</span><span data-hostinfo="model">' + esc((pickedAgent && pickedAgent.model) || "Default") + "</span>" +
      '<span>Workspace</span><span data-hostinfo="workspace">' + esc((pickedAgent && pickedAgent.workspace) || "Unknown") + "</span>" +
      '<span>Role</span><span data-hostinfo="role">' + esc(form.fields.role || "") + "</span>" +
      '<span>Domain</span><span data-hostinfo="domain">' + esc(form.fields.domain || "") + "</span></div></div>" +
      findingsHtml
    );
  }
  if (key === "owner" && form.kind === "ephemeral") {
    var team = SNAPSHOT.manifest;
    var owners = team && team.coordinator ? [team.coordinator].concat(team.specialists || []) : [];
    var ownerOptions = '<option value="">All members</option>';
    owners.forEach(function (member) {
      var blocked = member.tools && ((member.tools.deny || []).indexOf("sessions_spawn") >= 0 ||
        (member.tools.allow && member.tools.allow.indexOf("sessions_spawn") < 0));
      if (blocked && member.id !== value) return;
      var name = (member.identity && member.identity.name) || member.id;
      ownerOptions += '<option value="' + esc(member.id) + '"' + (member.id === value ? " selected" : "") + ">" + esc(name) + "</option>";
    });
    return '<label>Owner<select data-f="owner">' + ownerOptions + "</select></label>" + findingsHtml;
  }
  if (key === "memory" && form.kind === "ephemeral") {
    var sandboxOff = SNAPSHOT.manifest && SNAPSHOT.manifest.sandbox && !SNAPSHOT.manifest.sandbox.enabled;
    var memoryHelp = sandboxOff ? "Private memory requires OpenShell or Docker."
      : "For private notes, choose one owner and include " + PRIVATE_MEMORY_TOOLS.join(", ") + " in Tools allow.";
    return '<label>Memory search<select data-f="memory" aria-describedby="profile-memory-help">' +
      '<option value="">Off</option><option value="private"' + (value === "private" ? " selected" : "") +
      (sandboxOff ? " disabled" : "") + '>Private notes across runs</option></select></label>' +
      '<p class="dim" id="profile-memory-help">' + memoryHelp + "</p>" + findingsHtml;
  }
  if (key === "thinking") {
    var opts = [""].concat(THINKING_VALUES);
    var optHtml = "";
    for (var i = 0; i < opts.length; i++) {
      optHtml += '<option value="' + opts[i] + '"' + (value === opts[i] ? " selected" : "") + ">" + (opts[i] === "" ? "Default" : esc(opts[i])) + "</option>";
    }
    return '<label>' + esc(label) + '<select data-f="thinking">' + optHtml + "</select></label>" + findingsHtml;
  }
  if (key === "runtimeType") {
    var curRuntime = value === "acp" ? "acp" : "native";
    return (
      '<label>Runtime<select data-f="runtimeType">' +
      '<option value="native"' + (curRuntime === "native" ? " selected" : "") + ">Native OpenClaw</option>" +
      '<option value="acp"' + (curRuntime === "acp" ? " selected" : "") + ">ACP Agent</option>" +
      "</select></label>" +
      '<p class="dim">Match this member’s runtime in OpenClaw.</p>' + findingsHtml
    );
  }
  if (key === "acpAgent" || key === "acpBackend" || key === "acpModel" || key === "acpSwarm") {
    var activeRuntime = (state.draft && state.draft.runtimeType !== undefined) ? state.draft.runtimeType : ((form.fields && form.fields.runtimeType) || "native");
    var acpShown = activeRuntime === "acp";
    var acpAttr = ' class="field" data-acp-only="1"' + (acpShown ? "" : " hidden");
    if (key === "acpSwarm") {
      return (
        "<div" + acpAttr + ">" +
        '<label class="chk"><input type="checkbox" data-f="acpSwarm" value="1"' + (value === "1" ? " checked" : "") + ">Native Swarm sync</label>" +
        '<p class="dim">Includes the shared Swarm folder in the member’s routing context.</p></div>' + findingsHtml
      );
    }
    var acpLabels = { acpAgent: "ACP agent", acpBackend: "ACP backend", acpModel: "ACP model" };
    var acpPlaceholders = { acpAgent: "antigravity, claude-code, codex, opencode", acpBackend: "Optional (inherits host default)", acpModel: "Optional model override" };
    return (
      "<div" + acpAttr + ">" +
      "<label>" + esc(acpLabels[key]) + '<input data-f="' + key + '" value="' + esc(value) + '" placeholder="' + esc(acpPlaceholders[key]) + '" autocomplete="off"></label>' +
      "</div>" + findingsHtml
    );
  }
  if (key === "runsIn") return runsInFieldMarkup(label, value || "", findingsHtml);
  return null;
}

export function renderSquadOrAssignFieldMarkup(key, value, label, form, findingsHtml) {
  if (key === "boardAdapter") {
    var baCur = value || "";
    var baList = (SNAPSHOT && SNAPSHOT.boardAdapters) || [{ id: "openclaw", label: "OpenClaw Workboard" }, { id: "internal", label: "ClawSquads Internal Board" }];
    var baKnown = !baCur;
    var baOpts = '<option value=""' + (!baCur ? " selected" : "") + ">Auto (recommended)</option>";
    for (var bi = 0; bi < baList.length; bi++) {
      if (baList[bi].id === baCur) baKnown = true;
      baOpts += '<option value="' + esc(baList[bi].id) + '"' + (baCur === baList[bi].id ? " selected" : "") + ">" + esc(baList[bi].label || baList[bi].id) + "</option>";
    }
    if (!baKnown && baCur) baOpts += '<option value="' + esc(baCur) + '" selected>' + esc(humanizeId(baCur)) + "</option>";
    return "<label>" + esc(label) + '<select data-f="boardAdapter">' + baOpts + "</select></label>" + findingsHtml;
  }
  if (key === "workflowEngine") {
    var weCur = value || "";
    var weList = (SNAPSHOT && SNAPSHOT.workflowEngines) || [];
    var weKnown = !weCur;
    var weOpts = '<option value=""' + (!weCur ? " selected" : "") + ">Auto (default)</option>";
    for (var wi = 0; wi < weList.length; wi++) {
      if (weList[wi].id === weCur) weKnown = true;
      weOpts += '<option value="' + esc(weList[wi].id) + '"' + (weCur === weList[wi].id ? " selected" : "") + ">" + esc(weList[wi].label || weList[wi].id) + "</option>";
    }
    if (!weKnown && weCur) weOpts += '<option value="' + esc(weCur) + '" selected>' + esc(humanizeId(weCur)) + "</option>";
    return "<label>" + esc(label) + '<select data-f="workflowEngine">' + weOpts + "</select></label>" + findingsHtml;
  }
  if (key === "memoryAdapter") {
    var curAdapter = value || "knowledge";
    var adapterKnown = false;
    var adapterOptHtml = "";
    for (var ma = 0; ma < MEMORY_ADAPTER_OPTIONS.length; ma++) {
      var mOpt = MEMORY_ADAPTER_OPTIONS[ma];
      if (mOpt[0] === curAdapter) adapterKnown = true;
      adapterOptHtml += '<option value="' + esc(mOpt[0]) + '"' + (curAdapter === mOpt[0] ? " selected" : "") + ">" + esc(mOpt[1]) + "</option>";
    }
    if (!adapterKnown && curAdapter) {
      adapterOptHtml += '<option value="' + esc(curAdapter) + '" selected>' + esc(humanizeId(curAdapter)) + "</option>";
    }
    var memHelp = MEMORY_ADAPTER_HELP[curAdapter] || "Uses the selected custom memory adapter.";
    return (
      "<label>" + esc(label) + '<select data-f="memoryAdapter">' + adapterOptHtml + "</select></label>" +
      '<p class="dim" data-memory-help="1">' + esc(memHelp) + "</p>" + findingsHtml
    );
  }
  if (key === "memoryVaultPath") {
    var activeAdapter = (state.draft && state.draft.memoryAdapter !== undefined) ? state.draft.memoryAdapter : ((form.fields && form.fields.memoryAdapter) || "knowledge");
    var vaultShown = activeAdapter === "obsidian-vault";
    return (
      '<div class="field" data-obsidian-only="1"' + (vaultShown ? "" : " hidden") + ">" +
      '<label>' + esc(label) + '<input data-f="memoryVaultPath" value="' + esc(value) + '" placeholder="/path/to/vault" autocomplete="off"></label>' +
      '<p class="dim">Enter the full folder path to your Obsidian vault.</p></div>' + findingsHtml
    );
  }
  if (key === "skin") {
    var skins = SNAPSHOT.skins || [];
    var isCustomizingSkin = value === SKIN_CUSTOMIZE_SENTINEL;
    var skinOptHtml = "";
    for (var k = 0; k < skins.length; k++) {
      skinOptHtml += '<option value="' + esc(skins[k].id) + '"' + (value === skins[k].id ? " selected" : "") + ">" + esc(skins[k].label) + "</option>";
    }
    skinOptHtml += '<option value="' + SKIN_CUSTOMIZE_SENTINEL + '"' + (isCustomizingSkin ? " selected" : "") + ">Customize…</option>";
    return '<label>' + esc(label) + '<select data-f="skin">' + skinOptHtml + "</select></label>" + (typeof restyleCardMarkup === "function" ? restyleCardMarkup() : "") + (typeof artStyleStudioSectionMarkup === "function" ? artStyleStudioSectionMarkup() : "") + findingsHtml;
  }
  if (key === "skinEditor") {
    var skinFields = state.draft || form.fields;
    return skinEditorMarkup(skinFields, skinFields.skin === SKIN_CUSTOMIZE_SENTINEL, state.skinImport);
  }
  if (key === "assignMember") {
    var members = SNAPSHOT.members;
    var memberOptHtml = "";
    for (var am = 0; am < members.length; am++) {
      memberOptHtml += '<option value="' + esc(members[am].id) + '"' + (value === members[am].id ? " selected" : "") + ">" + esc(displayNameOf(members[am].id)) + "</option>";
    }
    return '<label>' + esc(label) + '<select data-f="assignMember">' + memberOptHtml + "</select></label>" + findingsHtml;
  }
  if (key === "priority") {
    var priorities = ["low", "normal", "high", "urgent"];
    var priorityOptHtml = "";
    for (var pr = 0; pr < priorities.length; pr++) {
      priorityOptHtml += '<option value="' + priorities[pr] + '"' + (value === priorities[pr] ? " selected" : "") + ">" + esc(priorities[pr]) + "</option>";
    }
    return '<label>' + esc(label) + '<select data-f="priority">' + priorityOptHtml + "</select></label>" + findingsHtml;
  }
  if (key === "notes") {
    return '<label>' + esc(label) + '<textarea data-f="notes">' + esc(value) + "</textarea></label>" + findingsHtml;
  }
  if (key === "dashboards") {
    var dashDefs = SNAPSHOT.dashboards || [];
    var selected = value ? value.split(",").map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; }) : [];
    var boxes = "";
    for (var db = 0; db < dashDefs.length; db++) {
      var dashDef = dashDefs[db];
      var isChecked = selected.indexOf(dashDef.id) !== -1 ? " checked" : "";
      boxes +=
        '<label class="chk"><input type="checkbox" data-f="dashboards" value="' + esc(dashDef.id) + '"' + isChecked + ">" +
        esc(dashDef.label) + "</label>";
    }
    return '<div class="field"><span class="lbl">' + esc(label) + "</span>" + boxes + "</div>" + findingsHtml;
  }
  return null;
}

export function renderBudgetOrToolsFieldMarkup(key, value, label, form, findingsHtml) {
  if (key === "budgetTokens") {
    return (
      '<label>' + esc(label) + '<input type="number" min="1" step="1" data-f="budgetTokens" value="' + esc(value) + '"></label>' +
      findingsHtml
    );
  }
  if (key === "budgetPeriod") {
    var periods = [["day", "The last 24 hours"], ["week", "The last 7 days"]];
    var periodHtml = "";
    for (var bp = 0; bp < periods.length; bp++) {
      periodHtml += '<option value="' + periods[bp][0] + '"' + (value === periods[bp][0] ? " selected" : "") + ">" + periods[bp][1] + "</option>";
    }
    return '<label>' + esc(label) + '<select data-f="budgetPeriod">' + periodHtml + "</select></label>" + findingsHtml;
  }
  if (key === "squadBudgetTokens") {
    return '<label>' + esc(label) + '<input type="number" min="1" step="1" data-f="squadBudgetTokens" value="' + esc(value) + '"></label>' + findingsHtml;
  }
  if (key === "squadBudgetWarnAt") {
    return '<label>' + esc(label) + '<input type="number" min="1" max="99" step="1" data-f="squadBudgetWarnAt" value="' + esc(value) + '"></label>' + findingsHtml;
  }
  if (key === "squadBudgetPeriod") {
    var squadPeriods = [["day", "The last 24 hours"], ["week", "The last 7 days"], ["month", "The last 30 days"]];
    var squadPeriodHtml = "";
    for (var sp = 0; sp < squadPeriods.length; sp++) {
      squadPeriodHtml += '<option value="' + squadPeriods[sp][0] + '"' + (value === squadPeriods[sp][0] ? " selected" : "") + ">" + squadPeriods[sp][1] + "</option>";
    }
    return '<label>' + esc(label) + '<select data-f="squadBudgetPeriod">' + squadPeriodHtml + "</select></label>" + findingsHtml;
  }
  if (key === "runTimeoutSeconds") {
    // Whole seconds, non-negative (matches squad-manifest.ts); no max and no default: empty means "inherit".
    return (
      '<label>' + esc(label) + '<input type="number" min="0" step="1" data-f="runTimeoutSeconds" value="' + esc(value) + '"></label>' +
      findingsHtml
    );
  }
  if (key === "sandboxImage" || key === "sandboxNetwork") {
    // The catalog's sandbox source (state.catalog.sandbox) reports the host's own configured
    // default image/network — offered as the one seeded option, same choiceMarkup/Custom… shape as
    // model/role/domain above, so a value the catalog does not know about is never dropped.
    var sandboxSource = state.catalog && state.catalog.sandbox;
    var sandboxOk = !!(sandboxSource && sandboxSource.ok);
    var sandboxField = key === "sandboxImage" ? "image" : "network";
    var sandboxDefault = sandboxOk ? sandboxSource.data[sandboxField] : null;
    var sandboxList = sandboxDefault ? [{ value: sandboxDefault, label: sandboxDefault + " (host default)" }] : [];
    var sandboxReason = sandboxSource && !sandboxOk ? sandboxSource.reason : "loading the gateway's catalog…";
    var dockerShown = runsInShowsDocker((form.fields && form.fields.runsIn) || "", catalogSandboxBackend());
    return (
      '<div class="field" data-docker-only="1"' + (dockerShown ? "" : " hidden") + '><span class="lbl">' + esc(label) + "</span>" +
      choiceMarkup(key, value, sandboxList, sandboxOk, sandboxReason) +
      "</div>" + findingsHtml
    );
  }
  if ((key === "toolsAllow" || key === "toolsDeny") && form.kind === "member") {
    return loadoutFieldMarkup(key, value, (state.draft && state.draft.role) || (form.fields && form.fields.role) || "") + findingsHtml;
  }
  if (key === "allowedModels") {
    var allowedList = splitList(value);
    var allowedChips = "";
    for (var amc = 0; amc < allowedList.length; amc++) allowedChips += '<span class="tag">' + esc(allowedList[amc]) + "</span>";
    return (
      '<div class="field"><span class="lbl">' + esc(label) + "</span>" +
      '<input data-f="allowedModels" value="' + esc(value) + '" placeholder="provider/model, provider/other">' +
      '<p class="dim">Comma-separated provider/model keys callers may choose per spawn via params.model.</p>' +
      (allowedChips ? "<div>" + allowedChips + "</div>" : "") +
      "</div>" + findingsHtml
    );
  }
  if (key === "toolsAllow" || key === "toolsDeny") {
    // No catalog of tool names exists, so free text stays; the meaning and parsed result are shown so the operator sees what took effect.
    var toolsHint = key === "toolsAllow"
      ? "Comma-separated tool names this member may use; empty allows every tool."
      : "Comma-separated tool names this member may never use; empty blocks none.";
    var toolsList = splitList(value);
    var toolsChips = "";
    for (var tc = 0; tc < toolsList.length; tc++) toolsChips += '<span class="tag">' + esc(toolsList[tc]) + "</span>";
    return (
      '<div class="field"><span class="lbl">' + esc(label) + "</span>" +
      '<input data-f="' + key + '" value="' + esc(value) + '">' +
      '<p class="dim">' + esc(toolsHint) + "</p>" +
      (toolsChips ? "<div>" + toolsChips + "</div>" : "") +
      "</div>" + findingsHtml
    );
  }
  if (key === "workflowsDir") {
    var wfPlaceholder = SNAPSHOT && SNAPSHOT.squad && SNAPSHOT.squad.sharedDir ? SNAPSHOT.squad.sharedDir + "/workflows" : "";
    return '<div class="field"><span class="lbl">' + esc(label) + '</span><input data-f="workflowsDir" value="' + esc(value) + '" placeholder="' + esc(wfPlaceholder) + '"><p class="dim">Default: &lt;sharedDir&gt;/workflows. Each workflow gets &lt;id&gt;/{briefs,inputs,runs}/.</p>' + dirBarMarkup(key, value, DIR_HINTS) + "</div>" + findingsHtml;
  }
  if (key === "sharedRoots" || key === "extraSharedRoots") {
    return '<label>' + esc(label) + '<input data-f="' + key + '" value="' + esc(value) + '"></label>' + dirBarMarkup(key, value, DIR_HINTS) + findingsHtml;
  }
  if (key === "avatar") {
    // The text box holds the data: URI or URL directly; the file picker beside it fills the same input via handleAvatarFileChange
    // (the "change" listener), refusing an over-limit image before save().
    return (
      '<div class="field"><span class="lbl">' + esc(label) + "</span>" +
      '<input data-f="avatar" value="' + esc(value) + '">' +
      '<div class="row"><input type="file" accept="image/*" data-avatar-file="1"></div>' +
      '<p class="dim" data-avatar-warn="1" hidden></p>' +
      "</div>" + findingsHtml
    );
  }
  if (key === "namingTheme") {
    var ntList = typeof PANEL_NAMING_THEMES !== "undefined" ? PANEL_NAMING_THEMES : [];
    var ntCur = value || "";
    var ntOpts = '<option value=""' + (!ntCur ? " selected" : "") + ">Default</option>";
    var ntKnown = !ntCur;
    for (var nti = 0; nti < ntList.length; nti++) {
      if (ntList[nti].id === ntCur) ntKnown = true;
      ntOpts += '<option value="' + esc(ntList[nti].id) + '"' + (ntCur === ntList[nti].id ? " selected" : "") + ">" + esc(ntList[nti].label) + "</option>";
    }
    if (!ntKnown && ntCur) ntOpts += '<option value="' + esc(ntCur) + '" selected>' + esc(humanizeId(ntCur)) + "</option>";
    return "<label>" + esc(label) + '<select data-f="namingTheme">' + ntOpts + "</select></label>" + findingsHtml;
  }
  if (key === "name" && (form.kind === "member" || form.kind === "ephemeral" || form.kind === "identity")) {
    var idHint = !form.isNew && form.id && (form.kind === "member" || form.kind === "ephemeral")
      ? '<p class="dim">ID stays <code>' + esc(form.id) + "</code> — sessions, cards, and history stay in sync when you rename.</p>"
      : "";
    return (
      '<div class="field"><label class="lbl" for="member-name">' + esc(label) + '</label>' +
      '<input id="member-name" data-f="name" value="' + esc(value) + '" placeholder="Personal name">' +
      idHint + "</div>" +
      findingsHtml
    );
  }
  return null;
}
