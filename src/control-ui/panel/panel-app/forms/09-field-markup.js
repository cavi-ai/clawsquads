import { MEMORY_ADAPTER_HELP, MEMORY_ADAPTER_OPTIONS, PRIVATE_MEMORY_TOOLS, THINKING_VALUES, capitalize, splitList } from "../../../../tab-rules/edit-model.js";
import { PANEL_NAMING_THEMES, SNAPSHOT, esc, state } from "../core/01-squad-query.js";
import { SKIN_CUSTOMIZE_SENTINEL, humanizeId, projectsEditorMarkup } from "../core/01b-creature-face.js";
import { readyCardCount, selectedMemberModel } from "./02-form-for-host-agent.js";
import { displayNameOf } from "../core/03-card-actions.js";
import { catalogOrLoading, findEphemeral, isHostMember } from "../squad/04b-empty-catalog.js";
import { hostScanMarkup } from "../squad/06-render-ephemeral-facts.js";
import { CHOICES, DECLARED_NOT_ENFORCED, FIELD_LABELS, HIDDEN_FIELDS } from "../workflows/08-render-workflow-card.js";
import { TEMPLATE_ROLE_REFS, catalogSandboxBackend, choiceMarkup, fieldFindings, modelChoiceRows, runsInFieldMarkup, runsInShowsDocker, skinEditorMarkup } from "../squad/08b-team-check-model.js";
import { artStyleStudioSectionMarkup, restyleCardMarkup, squadSettingsExtra } from "./09b-restyle-card-markup.js";
import { progressMarkup } from "../core/11-read-form.js";
import { catalogStock } from "../drawers/12a-welcome-view.js";
import { loadoutFieldMarkup } from "../drawers/12b-create-starter.js";
import { DIR_HINTS, dirBarMarkup, stockPickerMarkup } from "../core/13-loadout-set.js";
function fieldMarkup(key, value, form) {
  var label = FIELD_LABELS[key] || key;
  var findings = fieldFindings(form.kind, form.id, key);
  var findingsHtml = "";
  for (var fi = 0; fi < findings.length; fi++) {
    findingsHtml += '<div class="finding ' + findings[fi].severity + '">' + esc(findings[fi].message) + "</div>";
  }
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
  return '<label>' + esc(label) + '<input data-f="' + key + '" value="' + esc(value) + '"></label>' + findingsHtml;
}

/** Which of a form's fields render inline ("simple") vs behind the collapsed <details> "Advanced" (renderFormFields), one rule per form shape keyed by
 * kind and (for member forms) fields.source. "id" is a token for the operator-typed-id <label>, not a real form.fields key. Pure. */
function drawerSections(form) {
  var fields = form.fields || {};
  if (form.kind === "member" && fields.source === "host") {
    // The Existing-agent form: hostAgent is the only simple field; role/domain (pre-derived) move to Advanced.
    return { simple: ["hostAgent"], advanced: ["role", "domain"] };
  }
  if (form.kind === "member" && fields.source === "template" && form.isNew) {
    return { simple: ["id", "template"], advanced: ["role", "domain"] };
  }
  if (form.kind === "member") {
    // New member / an existing member's edit form: name & emoji editable inline, id (new only), role, model stay simple.
    var simple = [];
    if (form.isNew) simple.push("id");
    if (Object.prototype.hasOwnProperty.call(fields, "name")) simple.push("name");
    if (Object.prototype.hasOwnProperty.call(fields, "emoji")) simple.push("emoji");
    simple.push("role", "model");
    if (Object.prototype.hasOwnProperty.call(fields, "toolsAllow")) simple.push("toolsAllow");
    if (Object.prototype.hasOwnProperty.call(fields, "toolsDeny")) simple.push("toolsDeny");
    var advanced = [];
    if (Object.prototype.hasOwnProperty.call(fields, "domain")) advanced.push("domain");
    if (Object.prototype.hasOwnProperty.call(fields, "extraSharedRoots")) advanced.push("extraSharedRoots");
    if (Object.prototype.hasOwnProperty.call(fields, "budgetTokens")) advanced.push("budgetTokens", "budgetPeriod");
    if (Object.prototype.hasOwnProperty.call(fields, "runtimeType")) advanced.push("runtimeType", "acpAgent", "acpBackend", "acpModel", "acpSwarm");
    return { simple: simple, advanced: advanced };
  }
  if (form.kind === "ephemeral") {
    // Keep personal identity, role, purpose and model visible. Owner and memory stay next to the explicit tool list.
    var esimple = [];
    if (form.isNew) esimple.push("id");
    if (Object.prototype.hasOwnProperty.call(fields, "name")) esimple.push("name");
    if (Object.prototype.hasOwnProperty.call(fields, "emoji")) esimple.push("emoji");
    if (Object.prototype.hasOwnProperty.call(fields, "role")) esimple.push("role");
    esimple.push("purpose", "model");
    return { simple: esimple, advanced: ["allowedModels", "domain", "thinking", "runTimeoutSeconds", "owner", "memory", "toolsAllow", "toolsDeny", "skills", "sharedRoots"] };
  }
  if (form.kind === "squad") {
    // Name, Look, Where work runs, and Memory adapter stay inline; Docker image/network and dashboards move to Advanced.
    var squadAdvanced = ["sandboxImage", "sandboxNetwork"];
    if (Object.prototype.hasOwnProperty.call(fields, "boardAdapter")) squadAdvanced.push("boardAdapter");
    if (Object.prototype.hasOwnProperty.call(fields, "workflowEngine")) squadAdvanced.push("workflowEngine");
    if (Object.prototype.hasOwnProperty.call(fields, "squadBudgetTokens")) squadAdvanced.push("squadBudgetTokens", "squadBudgetPeriod", "squadBudgetWarnAt");
    if (Object.prototype.hasOwnProperty.call(fields, "namingTheme")) squadAdvanced.push("namingTheme");
    return { simple: ["name", "skin", "runsIn", "memoryAdapter", "memoryVaultPath", "workflowsDir"], advanced: squadAdvanced.concat(["dashboards"]) };
  }
  if (form.kind === "assign") {
    // task + who stay simple (who defaults to the coordinator, see formForAssign); priority/notes move to Advanced.
    return { simple: ["task", "assignMember"], advanced: ["priority", "notes"] };
  }
  // identity (CHANGE FACE) and any other shape: unchanged, flat layout — every field simple.
  var allKeys = [];
  for (var k in fields) allKeys.push(k);
  return { simple: allKeys, advanced: [] };
}

function renderFormFields(form) {
  // The Existing-agent form's id is the chosen hostAgent, not something the operator types.
  var isHostAdd = !!(form.fields && form.fields.source === "host");
  var idField = form.isNew && !isHostAdd ? '<label>Id<input data-f="id" value="' + esc(form.id) + '"></label>' : "";
  var sections = drawerSections(form);
  function renderKeys(keys) {
    var normal = "";
    var decl = "";
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (key === "id") { normal += idField; continue; }
      if (HIDDEN_FIELDS[key]) continue;
      var html = fieldMarkup(key, form.fields[key], form);
      if (DECLARED_NOT_ENFORCED[key] && form.kind !== "member") decl += html;
      else normal += html;
    }
    if (decl) {
      normal +=
        '<div class="decl"><p class="dim cap">Tools allow creates a dedicated agent at setup and limits it to those tools.</p>' +
        decl + "</div>";
    }
    return normal;
  }
  var simpleHtml = renderKeys(sections.simple);
  var advancedHtml = renderKeys(sections.advanced);
  // The squad form's Up command block lives inside Advanced.
  if (form.kind === "squad") advancedHtml = fieldMarkup("skinEditor", form.fields.skin, form) + advancedHtml + projectsEditorMarkup(form) + squadSettingsExtra();
  var advancedBlock = advancedHtml ? "<details><summary>Advanced</summary>" + advancedHtml + "</details>" : "";
  // The Existing-agent form's escape hatch to the New member / Ephemeral tiles: /add=new (renderDrawer, addNewMarkup).
  var newAgentLink = isHostAdd
    ? '<div class="row"><button type="button" class="btn link" data-goto="/add=new">Advanced: create a new agent instead</button></div>'
    : "";
  var stockHtml = form.kind === "member" && form.isNew && form.fields && form.fields.source === "template" ? stockPickerMarkup(form.fields.template) : "";
  return stockHtml + simpleHtml + advancedBlock + newAgentLink;
}

/** Errors carry the surface that started the request ("work", "skills", "proposals", "drawer",
 * "create", "welcome", "discover"); errorsMarkup(at) renders them only there. */
export function setErrors(list, at) {
  state.errors = list;
  state.errorsAt = at || "";
}
export function clearErrors() {
  state.errors = null;
  state.errorsAt = "";
}
/** An OpenShell team-check finding as { text, fix, tail } (message, its fix, and where to press for the worker tools); null for any other finding. */
function openshellFindingParts(finding) {
  var codes = { "openshell-binds": 1, "openshell-plugin-off": 1, "openshell-image-unset": 1, "openshell-docker-fields": 1, "sandbox-worker-tools": 1 };
  if (!finding || !codes[finding.code]) return null;
  var text = capitalize(String(finding.message || "").trim());
  if (text && !/[.!?]$/.test(text)) text += ".";
  return { text: text, fix: String(finding.fix || "").trim(), tail: finding.code === "sandbox-worker-tools" ? ' Press "Start squad" to grant them.' : "" };
}
/** One team-check line: OpenShell findings as a sentence with the fix beside it, any other finding in its code form. */
export function teamCheckLine(cls, f) {
  var os = openshellFindingParts(f);
  if (os) return '<div class="' + cls + '">' + esc(os.text) + (os.fix ? ' <span class="fix">' + esc(os.fix) + "</span>" : "") + esc(os.tail) + "</div>";
  return '<div class="' + cls + '">' + esc(f.severity + " " + f.code + (f.path ? " " + f.path : "") + ": " + f.message) + "</div>";
}
/** One refused-save finding as a plain sentence: the member's name first when its path names one. */
function findingSentence(finding, manifest) {
  var os = openshellFindingParts(finding);
  if (os) return os.text + (os.fix ? " " + os.fix : "") + os.tail;
  var message = String(finding.message || "");
  var parts = String(finding.path || "").split(".");
  var list = parts[0] === "specialists" ? "specialists" : parts[0] === "ephemerals" ? "ephemerals" : "";
  var member = null;
  if (parts[0] === "coordinator") member = manifest && manifest.coordinator;
  else if (list && /^[0-9]+$/.test(parts[1] || "")) member = manifest && manifest[list] && manifest[list][Number(parts[1])];
  var text = message.replace("is not in the host catalog", "is not in this gateway's model list.");
  if (member && member.id) {
    var lower = text.toLowerCase();
    var idLower = member.id.toLowerCase();
    if (lower.indexOf('"' + idLower + '" ') === 0) text = text.slice(idLower.length + 3);
    else if (lower.indexOf(idLower + " ") === 0) text = text.slice(idLower.length + 1);
  }
  text = capitalize(text);
  if (member && member.id) return displayNameOf(member.id) + ": " + text;
  return text;
}
/** The lines a refused request shows: "Not saved." and one sentence per error finding when the
 * reply carries findings for the proposed manifest, else the reply's own errors. A refused removal
 * names who stays and each workflow step that still uses them. */
export function refusalLines(parsed, manifest) {
  if (manifest && parsed.findings && parsed.findings.length) {
    var removed = "";
    var current = SNAPSHOT && SNAPSHOT.manifest;
    var lists = ["specialists", "ephemerals"];
    for (var l = 0; current && l < lists.length; l++) {
      var before = current[lists[l]] || [];
      var after = manifest[lists[l]] || [];
      for (var b = 0; b < before.length; b++) {
        var kept = false;
        for (var a = 0; a < after.length; a++) if (after[a].id === before[b].id) kept = true;
        if (!kept && !removed) removed = before[b].id;
      }
    }
    var lines = [];
    var uses = new Set();
    for (var i = 0; i < parsed.findings.length; i++) {
      var finding = parsed.findings[i];
      if (finding.severity !== "error") continue;
      var parts = String(finding.path || "").split(".");
      var missingMember = finding.code === "workflow-unknown-runner" || finding.code === "workflow-unknown-ephemeral";
      var workflow = removed && missingMember && parts[0] === "workflows" && parts[2] === "steps" ? (manifest.workflows || [])[Number(parts[1])] : null;
      var step = workflow && workflow.steps ? workflow.steps[Number(parts[3])] : null;
      if (step && (step.ephemeral === removed || step.runner === removed)) {
        if (uses.has(step)) continue;
        uses.add(step);
        lines.push('Step "' + (step.title || step.id) + '" in ' + (workflow.name || workflow.id) + " still uses " + displayNameOf(removed) + ".");
      } else lines.push(findingSentence(finding, manifest));
    }
    if (uses.size) return [displayNameOf(removed) + " was not removed."].concat(lines, ["Give " + (uses.size === 1 ? "that step" : "those steps") + " to someone else first."]);
    if (lines.length) return ["Not saved."].concat(lines);
  }
  return parsed.errors || ["the gateway gave no reason"];
}
export function errorsMarkup(at, lines) {
  if (!lines && state.errorsAt === at) lines = state.errors;
  if (!lines || !lines.length) return "";
  var html = '<ul class="errs">';
  var hasTmp = false;
  for (var i = 0; i < lines.length; i++) {
    if (/workflow-tmp-(?:path|note-ref)|uses temporary path|workflow path repair needs/i.test(String(lines[i] || ""))) hasTmp = true;
    html += "<li>" + esc(lines[i]) + "</li>";
  }
  html += "</ul>";
  if (hasTmp) html += '<div class="row"><button type="button" class="btn sm" data-health-fix="fix-workflow-tmp:*"' + (state.healthFixBusy || (at === "drawer" && state.workflowSaveBusy) ? " disabled" : "") + ">" + (at === "drawer" && state.add === "workflow" ? "Fix workflow paths" : "Fix all workflow paths") + "</button></div>";
  return html;
}

export function renderForm(form, factsHtml, faceHtml) {
  var errsHtml = errorsMarkup("drawer");
  var title;
  if (form.kind === "squad") title = "Squad settings";
  else if (form.kind === "assign") title = "Give work";
  else if (form.kind === "identity") title = "Change face";
  else if (form.isNew) {
    title =
      form.kind !== "member" ? "Add ephemeral"
        : form.fields.source === "host" ? "Add an existing agent"
          : form.fields.source === "template" ? "Add from a Template"
            : "Add member";
  }
  else title = form.kind === "member" || form.kind === "ephemeral" ? displayNameOf(form.id) : form.id;
  var canRemove =
    !form.isNew &&
    (form.kind === "member" || form.kind === "ephemeral") &&
    form.id !== SNAPSHOT.manifest.coordinator.id;
  var removeBtn = canRemove ? '<button type="button" class="btn danger" data-remove="1">Remove</button>' : "";
  var canChangeFace = !form.isNew && (form.kind === "member" || form.kind === "ephemeral");
  var isMember = !form.isNew && form.kind === "member";
  var faceBtn = canChangeFace ? '<button type="button" class="btn ghost" data-face="' + esc(form.id) + '">Change face</button>' : "";
  var voiceBtn = !form.isNew && form.kind === "member" ? '<button type="button" class="btn ghost" data-voice="' + esc(form.id) + '">Set voice</button>' : "";
  var faceSpan = faceHtml ? '<span class="face">' + faceHtml + "</span> " : "";
  // Every lead's workspace can hold named subagents, not just the coordinator's: /add=scan:<id>.
  var scanBtn =
    !form.isNew && form.kind === "member"
      ? '<button type="button" class="btn ghost" data-goto="' +
        esc(form.id === SNAPSHOT.manifest.coordinator.id ? "/add=scan" : "/add=scan:" + form.id) +
        '">Scan skills</button>'
      : "";
  var formBlock =
    '<div class="form">' + renderFormFields(form) + "</div>" +
    (form.kind === "member" && form.isNew && form.fields.source === "host"
      ? hostScanMarkup(state.hostScan, (state.hostScan && state.hostScan.agent) || form.fields.hostAgent)
      : "") +
    errsHtml +
    '<div class="row" style="margin-top:12px">' +
    '<button type="button" class="btn" data-save="1"' + (state.saveBusy ? " disabled" : "") + ">" + (state.saveBusy ? "Saving…" : "Save") + "</button>" +
    '<button type="button" class="btn ghost" data-close="1">Cancel</button>' +
    faceBtn +
    voiceBtn +
    scanBtn +
    removeBtn +
    "</div>";
  // A member's drawer opens on what it is doing and the way to talk to it; its settings sit one click below.
  var openEdit = !!(state.openMemberEdit && state.openMemberEdit === form.id);
  if (openEdit) state.openMemberEdit = "";
  var body = isMember
    ? '<div class="mact"><button type="button" class="btn" data-first="1" data-chat-member="' + esc(form.id) + '">Chat with ' + esc(displayNameOf(form.id)) + "</button></div>" +
      '<details class="medit"' + (errsHtml || state.saveBusy || openEdit ? " open" : "") + "><summary>Edit " + esc(displayNameOf(form.id)) + "</summary>" + formBlock + "</details>"
    : formBlock;
  return (
    '<button type="button" class="x" data-close="1" aria-label="Close">✕</button>' +
    "<h2>" + faceSpan + esc(title) + "</h2>" +
    (factsHtml || "") +
    body +
    progressMarkup("save", "Saving", !!state.saveBusy)
  );
}

/** The dispatch confirm strip: states what would run and waits for an explicit click on
 * [DISPATCH] — it never fires on its own, not even on Enter (there is no [data-f] field here for
 * the drawer's open-takes-focus/Enter-saves keyboard rule to reach). */
export function renderDispatchConfirm() {
  var ready = readyCardCount(state.live);
  var readyText = ready === null ? "unknown" : String(ready);
  var resultHtml = state.moveResult ? '<p class="dim" style="margin-top:8px">' + esc(state.moveResult) + "</p>" : "";
  return (
    '<button type="button" class="x" data-close="1" aria-label="Close">✕</button>' +
    "<h2>Dispatch the board</h2>" +
    '<div class="kv"><span>Board</span><span>' + esc(SNAPSHOT.workboard.boardId) + "</span>" +
    "<span>Team</span><span>" + esc(SNAPSHOT.team.name) + "</span>" +
    "<span>Ready cards</span><span>" + esc(readyText) + "</span></div>" +
    errorsMarkup("drawer") +
    resultHtml +
    '<div class="row" style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">' +
    '<button type="button" class="btn danger" data-dispatch="1">Dispatch</button>' +
    '<button type="button" class="btn ghost" data-close="1">Cancel</button>' +
    "</div>"
  );
}

/** The read-only "who this targets" line for the CHANGE FACE drawer — there is no picker here, the
 * node the operator opened it from decides the target. Ephemeral identity supports name and emoji. */
export function identityFactsHtml(id) {
  var text = id + (findEphemeral(id) ? " · ephemeral, name & emoji" : "");
  return '<div class="kv"><span>Member</span><span>' + esc(text) + "</span></div>";
}

