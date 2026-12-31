import { splitList } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, esc, state, switchSquad } from "../core/01-squad-query.js";
import { modelRoutingFields, newSandboxField } from "./04-create-draft.js";
import { clearErrors, errorsMarkup } from "../forms/09-field-markup.js";
import { post, toast } from "../core/11-read-form.js";
import { confirmDanger } from "../core/11c-danger-confirm.js";
import { render } from "./12-first-drawer-control.js";
import { catalogProposals, faceChip, loadoutLabel, stockForRef } from "./12a-welcome-view.js";
import { go } from "../core/13b-on-browse-click.js";
export function isUpgradeProposal(p) {
  return Boolean(p && (p.mode === "upgrade" || (p.squad && SNAPSHOT && Array.isArray(SNAPSHOT.squads) && SNAPSHOT.squads.some(function (sq) { return sq && sq.id === p.squad.id; }))));
}
export function proposalTargetsCurrentSquad(p) {
  return Boolean(p && p.squad && SNAPSHOT && SNAPSHOT.configured !== false && SNAPSHOT.squad && p.squad.id === SNAPSHOT.squad.id);
}
export function isNewSquadProposal(p) {
  return Boolean(p && !isUpgradeProposal(p) && !proposalTargetsCurrentSquad(p));
}
function proposalMemberLoadout(m) {
  var allow = m.tools && m.tools.allow ? m.tools.allow : [];
  if (allow.length) return { mode: "narrow", count: allow.length };
  var stock = stockForRef(m.template);
  return stock && stock.tools && stock.tools.length ? { mode: "narrow", count: stock.tools.length } : { mode: "open", count: 0 };
}
function proposalProfileMarkup(profile) {
  var level = profile.thinking || profile.effort;
  return (level ? '<span class="wmeta">Thinking: ' + esc(level === "none" ? "off" : level) + "</span>" : "") +
    (profile.persona ? '<details class="prop-persona"><summary>Persona</summary><pre class="code-box" tabindex="0">' + esc(profile.persona) + "</pre></details>" : "");
}
function proposalHostModel(id) {
  var agents = state.catalog && state.catalog.agents;
  var agent = agents && agents.ok && agents.data.find(function (a) { return a.id === id; });
  if (!agent || !agent.model) return "Host model unverified";
  return "Host model · " + agent.model + " · Fallbacks · " + (agent.fallbacks ? agent.fallbacks.join(" → ") || "none" : "unverified");
}
function proposalTileMarkup(m) {
  var meta = [];
  if (m.domain) meta.push(esc(m.domain));
  if (m.delegates && m.delegates.length) meta.push("Delegates to " + esc(m.delegates.join(", ")));
  meta.push(esc(m.source === "host" ? proposalHostModel(m.id) : m.model || "host default"));
  return '<li class="ptile">' + faceChip(m.emoji, m.name || m.id) + '<span class="wname">' + esc(m.name || m.id) + '</span><span class="wrole">' + esc(m.role) + "</span>" +
    '<span class="wmeta">' + meta.join(" · ") + "</span>" + (m.modelWhy ? '<span class="why-model">Model: ' + esc(m.modelWhy) + "</span>" : "") +
    (m.template ? '<span class="chip">' + esc(m.template) + "</span>" : "") + '<span class="chip lo">' + esc(loadoutLabel(proposalMemberLoadout(m))) + "</span>" +
    (m.skills && m.skills.length ? '<span class="why-model">Skills: ' + esc(m.skills.join(", ")) + "</span>" : "") +
    proposalProfileMarkup(m) + (m.why ? '<span class="why">' + esc(m.why) + "</span>" : "") + "</li>";
}
function proposalSandboxEnabled(sb) {
  return Boolean(sb && sb.enabled !== false && (sb.enabled === true || Boolean(sb.backend)));
}
export function proposalExtrasMarkup(squad, policyOnly) {
  var html = "";
  var ephs = squad.ephemerals || [];
  var sb = squad.sandbox || {};
  var owners = [squad.coordinator].concat(squad.specialists || [], ephs).filter(Boolean);
  var grants = [];
  if (proposalSandboxEnabled(sb) && (!sb.backend || sb.backend === "openshell")) {
    var addPolicy = function (owner, policy) {
      if (!policy) return;
      var access = (policy.presets || []).concat((policy.allowEndpoints || []).map(function (ep) { return ep.host; }));
      if (access.length) grants.push(owner + " · " + access.join(", "));
      if (policy.landlock === "hard_requirement") grants.push(owner + " · Landlock required");
    };
    addPolicy("Squad", sb.openshellPolicy);
    owners.forEach(function (member) { addPolicy(member.id, member.openshellPolicy); });
    if (grants.length) html += '<p class="dim">' + (sb.backend ? "OpenShell grants" : "Grants if the Gateway uses OpenShell") + " · " + esc(grants.join(" / ")) + "</p>";
  }
  if (owners.some(function (member) { return member.source === "host"; })) html += '<p class="dim">Adopted agents keep their host sandbox settings.</p>';
  if (policyOnly) return html;
  if (ephs.length) {
    var eRows = ephs.map(function (e) {
      var count = e.tools && e.tools.allow ? e.tools.allow.length : 0;
      return "<li><strong>" + esc(e.id) + "</strong> — " + esc(e.purpose) +
        (e.owner ? ' <span class="chip">' + esc(e.owner) + (e.memory ? " · Private memory" : "") + "</span>" : "") +
        (count ? ' <span class="chip lo">' + count + (count === 1 ? " tool" : " tools") + "</span>" : "") +
        (count ? ' <span class="why-model">Dedicated agent · ' + esc(e.tools.allow.join(", ")) + "</span>" : ' <span class="why-model">Uses the caller’s agent and permissions</span>') +
        (e.model ? ' <span class="chip">' + esc(e.model) + "</span>" : "") +
        (e.backingWhy ? '<span class="why-model">Persistent backing: ' + esc(e.backingWhy) + "</span>" : "") +
        (e.modelWhy ? '<span class="why-model">Model: ' + esc(e.modelWhy) + "</span>" : "") +
        (e.skills && e.skills.length ? '<span class="why-model">Skills: ' + esc(e.skills.join(", ")) + "</span>" : "") +
        proposalProfileMarkup(e) + (e.why ? '<span class="dim"> ' + esc(e.why) + "</span>" : "") + "</li>";
    }).join("");
    var allScoped = ephs.every(function (ep) { return ep.tools && ep.tools.allow && ep.tools.allow.length; });
    html += '<div class="pextra"><h4>' + (allScoped ? "Tool-scoped profiles" : "On-call profiles") + " (" + ephs.length + ")</h4><ul>" + eRows + "</ul></div>";
  }
  var wfs = squad.workflows || [];
  if (wfs.length) {
    var wRows = wfs.map(function (wf) {
      var steps = wf.steps || [];
      var hasGate = steps.some(function (st) { return st.approval && st.approval.prompt; });
      return "<li><strong>" + esc(wf.name || wf.id) + "</strong>: " + esc(steps.map(function (st) { return st.id; }).join(" -> ")) +
        (hasGate ? ' <span class="chip">Approval gate</span>' : "") + "</li>";
    }).join("");
    html += '<div class="pextra"><h4>Proposed workflows (' + wfs.length + ")</h4><ul>" + wRows + "</ul></div>";
  }
  var projects = squad.projects || [];
  if (projects.length) {
    html += '<div class="pextra"><h4>Project folders</h4><ul>' + projects.map(function (p) {
      return "<li><strong>" + esc(p.name || p.id) + '</strong> <span class="why-model">' + esc(p.path) + "</span></li>";
    }).join("") + "</ul></div>";
  }
  return html;
}
function proposalSameJson(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
function diffItemsById(beforeList, afterList, buildEntry) {
  var beforeById = Object.create(null);
  var afterById = Object.create(null);
  var changes = [];
  var unchanged = 0;
  for (var i = 0; i < beforeList.length; i++) beforeById[beforeList[i].id] = beforeList[i];
  for (var j = 0; j < afterList.length; j++) afterById[afterList[j].id] = afterList[j];
  for (var a = 0; a < afterList.length; a++) {
    var next = afterList[a];
    var prev = beforeById[next.id];
    var diff = buildEntry(prev, next, prev ? "updated" : "added");
    if (diff) changes.push(diff);
    else unchanged++;
  }
  for (var b = 0; b < beforeList.length; b++) {
    if (!afterById[beforeList[b].id]) changes.push(buildEntry(beforeList[b], null, "removed"));
  }
  return { changes: changes, unchanged: unchanged };
}
function computeClientUpgradeDiff(proposedSquad, currentManifest) {
  if (!proposedSquad || !currentManifest) return null;
  var settingsChanged = [];
  var sandboxKey = function (sb) { return !proposalSandboxEnabled(sb) ? "off" : (sb && sb.backend) || "gateway"; };
  if ((proposedSquad.name || "") !== (currentManifest.name || "")) settingsChanged.push("name");
  if ((proposedSquad.theme || "") !== ((currentManifest.ui && currentManifest.ui.namingTheme) || "")) settingsChanged.push("theme");
  if ((proposedSquad.modelRouting || "current") !== (currentManifest.modelRouting || "current")) settingsChanged.push("modelRouting");
  if (sandboxKey(proposedSquad.sandbox) !== sandboxKey(currentManifest.sandbox)) settingsChanged.push("sandbox");
  if (!proposalSameJson(proposedSquad.projects || [], currentManifest.projects || [])) settingsChanged.push("projects");
  var memDiff = diffItemsById(
    (currentManifest.coordinator ? [currentManifest.coordinator] : []).concat(currentManifest.specialists || []),
    (proposedSquad.coordinator ? [proposedSquad.coordinator] : []).concat(proposedSquad.specialists || []),
    function (prev, next, change) {
      var item = next || prev;
      var name = (next && next.name) || (item.identity && item.identity.name) || item.id;
      if (change !== "updated") return { id: item.id, name: name, change: change, beforeModel: (prev && prev.model) || "", afterModel: (next && next.model) || "", fields: [] };
      var fields = [];
      if (name !== ((prev.identity && prev.identity.name) || prev.name || prev.id)) fields.push("name");
      if ((next.role || "") !== (prev.role || "")) fields.push("role");
      if ((next.domain || "") !== (prev.domain || "")) fields.push("domain");
      if ((next.model || "") !== (prev.model || "")) fields.push("model");
      if ((next.template || "") !== (prev.template || "")) fields.push("template");
      if (!proposalSameJson(next.tools && next.tools.allow, prev.tools && prev.tools.allow) || !proposalSameJson(next.tools && next.tools.deny, prev.tools && prev.tools.deny)) fields.push("tools");
      if (!proposalSameJson(next.skills || [], prev.skills || [])) fields.push("skills");
      if ((next.persona || "") !== (prev.persona || "")) fields.push("persona");
      return fields.length ? { id: item.id, name: name, change: "updated", beforeModel: prev.model || "", afterModel: next.model || "", fields: fields } : null;
    },
  );
  var profDiff = diffItemsById(currentManifest.ephemerals || [], proposedSquad.ephemerals || [], function (prev, next, change) {
    var item = next || prev;
    var name = (next && next.name) || (item.identity && item.identity.name) || item.id;
    var bAllow = (prev && prev.tools && prev.tools.allow) ? prev.tools.allow.length : 0;
    var aAllow = (next && next.tools && next.tools.allow) ? next.tools.allow.length : 0;
    var bDeny = (prev && prev.tools && prev.tools.deny) ? prev.tools.deny.length : 0;
    var aDeny = (next && next.tools && next.tools.deny) ? next.tools.deny.length : 0;
    if (change !== "updated") {
      return { id: item.id, name: name, change: change, beforeModel: (prev && prev.model) || "", afterModel: (next && next.model) || "", beforeToolCount: bAllow, afterToolCount: aAllow, beforeDenyCount: bDeny, afterDenyCount: aDeny, fields: [] };
    }
    var fields = [];
    if ((next.model || "") !== (prev.model || "")) fields.push("model");
    if (!proposalSameJson(next.allowedModels || [], prev.allowedModels || [])) fields.push("allowedModels");
    if (!proposalSameJson(next.tools && next.tools.allow, prev.tools && prev.tools.allow) || !proposalSameJson(next.tools && next.tools.deny, prev.tools && prev.tools.deny)) fields.push("tools");
    if ((next.purpose || "") !== (prev.purpose || "")) fields.push("purpose");
    if ((next.role || "") !== (prev.role || "")) fields.push("role");
    if ((next.persona || "") !== (prev.persona || "")) fields.push("persona");
    if ((next.isolation || "") !== (prev.isolation || "")) fields.push("isolation");
    if (!proposalSameJson(next.skills || [], prev.skills || [])) fields.push("skills");
    return fields.length ? { id: item.id, name: name, change: "updated", beforeModel: prev.model || "", afterModel: next.model || "", beforeToolCount: bAllow, afterToolCount: aAllow, beforeDenyCount: bDeny, afterDenyCount: aDeny, fields: fields } : null;
  });
  var wfDiff = diffItemsById(currentManifest.workflows || [], proposedSquad.workflows || [], function (prev, next, change) {
    var item = next || prev;
    if (change === "updated" && proposalSameJson(prev, next)) return null;
    return { id: item.id, name: item.name || item.id, change: change };
  });
  return {
    hasChanges: settingsChanged.length > 0 || memDiff.changes.length > 0 || profDiff.changes.length > 0 || wfDiff.changes.length > 0,
    settingsChanged: settingsChanged, members: memDiff.changes, profiles: profDiff.changes, workflows: wfDiff.changes,
    unchangedCounts: { members: memDiff.unchanged, profiles: profDiff.unchanged, workflows: wfDiff.unchanged },
  };
}
function diffCountLabel(items, noun, unchangedCount, unchangedFallback) {
  if (!items || !items.length) return unchangedCount ? (unchangedFallback || unchangedCount + " " + noun + (unchangedCount === 1 ? "" : "s") + " unchanged") : "";
  var first = items[0].change;
  var verb = items.every(function (item) { return item.change === first; }) ? first : "changed";
  return items.length + " " + noun + (items.length === 1 ? "" : "s") + " " + verb;
}
function loadoutWord(count) {
  return !count ? "open" : count + (count === 1 ? " tool" : " tools");
}
function changeBadge(change) {
  var cls = change === "added" ? "is-added" : change === "removed" ? "is-removed" : "is-updated";
  var label = change === "added" ? "Added" : change === "removed" ? "Removed" : "Updated";
  return '<span class="chip prop-diff-change ' + cls + '">' + label + "</span>";
}
function diffRowHtml(change, who, details) {
  return '<li class="prop-diff-row"><span class="prop-diff-who">' + changeBadge(change) + "<strong>" + esc(who) + "</strong></span>" +
    (details ? '<span class="prop-diff-detail">' + esc(details) + "</span>" : "") + "</li>";
}
function proposalUpgradeDiffMarkup(p) {
  var diff = p.upgradeDiff || (SNAPSHOT && SNAPSHOT.configured !== false && SNAPSHOT.manifest && p.squad && SNAPSHOT.squad && p.squad.id === SNAPSHOT.squad.id
    ? computeClientUpgradeDiff(p.squad, SNAPSHOT.manifest) : null);
  if (!diff) return "";
  var chips = [
    diff.settingsChanged && diff.settingsChanged.length ? "Settings changed (" + diff.settingsChanged.length + ")" : "",
    diffCountLabel(diff.members, "member", diff.unchangedCounts && diff.unchangedCounts.members, "Roster unchanged"),
    diffCountLabel(diff.profiles, "profile", diff.unchangedCounts && diff.unchangedCounts.profiles, ""),
    diffCountLabel(diff.workflows, "workflow", diff.unchangedCounts && diff.unchangedCounts.workflows, ""),
  ].filter(Boolean);
  var rows = "";
  if (diff.settingsChanged && diff.settingsChanged.length) rows += diffRowHtml("updated", "Squad settings", diff.settingsChanged.join(", "));
  (diff.members || []).forEach(function (m) {
    var d = [];
    if ((m.beforeModel || "") !== (m.afterModel || "") || (m.fields && m.fields.indexOf("model") !== -1)) d.push("Model: " + (m.beforeModel || "host default") + " → " + (m.afterModel || "host default"));
    var extra = (m.fields || []).filter(function (f) { return f !== "model"; });
    if (extra.length) d.push("Changed: " + extra.join(", "));
    rows += diffRowHtml(m.change, m.name || m.id, d.join(" · "));
  });
  (diff.profiles || []).forEach(function (pr) {
    var d = [];
    if ((pr.beforeModel || "") !== (pr.afterModel || "") || (pr.fields && pr.fields.indexOf("model") !== -1)) d.push("Model: " + (pr.beforeModel || "host default") + " → " + (pr.afterModel || "host default"));
    if ((pr.beforeToolCount || 0) !== (pr.afterToolCount || 0)) d.push("Loadout: " + loadoutWord(pr.beforeToolCount || 0) + " → " + loadoutWord(pr.afterToolCount || 0));
    if ((pr.beforeDenyCount || 0) !== (pr.afterDenyCount || 0)) d.push("Deny: " + (pr.beforeDenyCount || 0) + " → " + (pr.afterDenyCount || 0));
    var extra = (pr.fields || []).filter(function (f) { return f !== "model" && f !== "tools"; });
    if (extra.length) d.push("Changed: " + extra.join(", "));
    rows += diffRowHtml(pr.change, pr.name || pr.id, d.join(" · "));
  });
  (diff.workflows || []).forEach(function (wf) { rows += diffRowHtml(wf.change, wf.name || wf.id, "Workflow"); });
  return '<section class="prop-diff" aria-label="What changes"><div class="prop-diff-head"><h3>What changes</h3><div class="prop-diff-summary">' +
    chips.map(function (c) { return '<span class="chip">' + esc(c) + "</span>"; }).join("") + "</div></div>" +
    (rows ? '<ul class="prop-diff-list">' + rows + "</ul>" : '<p class="dim prop-diff-empty">No manifest changes compared with the active squad.</p>') + "</section>";
}
function proposalGoalMarkup(goal) {
  var text = String(goal || "").trim();
  if (!text) return "";
  if (text.length <= 320) return '<p class="prop-goal">' + esc(text) + "</p>";
  var cut = text.lastIndexOf(" ", 320);
  if (cut < 180) cut = 320;
  return '<p class="prop-goal">' + esc(text.slice(0, cut).trim()) + '…</p><details class="prop-goal-more"><summary>Read full rationale</summary><p>' + esc(text.slice(cut).trim()) + "</p></details>";
}
function parseIssueTarget(issue, squad, proposalId) {
  var msg = String((issue && issue.message) || "");
  var rawPath = issue && issue.path ? String(issue.path) : "";
  var cleanMsg = rawPath && msg.indexOf(rawPath + ": ") === 0 ? msg.slice(rawPath.length + 2) : msg;
  if (!rawPath) {
    var m = /^((?:coordinator|specialists\.\d+|ephemerals\.\d+|workflows\.\d+|members\.[a-zA-Z0-9_-]+)(?:\.[a-zA-Z0-9_.-]+)?):\s*(.+)$/.exec(msg);
    if (m) { rawPath = m[1]; cleanMsg = m[2]; }
  }
  var parts = rawPath.split(".");
  if (parts[0] === "coordinator") return { cleanMsg: cleanMsg, kind: "coordinator", index: 0, label: (squad && squad.coordinator && (squad.coordinator.name || squad.coordinator.id)) || "Coordinator", focusBase: proposalId + ":coordinator:0" };
  if (parts[0] === "specialists" && /^\d+$/.test(parts[1] || "")) {
    var si = Number(parts[1]);
    var spec = squad && squad.specialists && squad.specialists[si];
    return { cleanMsg: cleanMsg, kind: "specialist", index: si, label: (spec && (spec.name || spec.id)) || ("Specialist " + (si + 1)), focusBase: proposalId + ":specialist:" + si };
  }
  if (parts[0] === "ephemerals" && /^\d+$/.test(parts[1] || "")) {
    var ei = Number(parts[1]);
    var eph = squad && squad.ephemerals && squad.ephemerals[ei];
    return { cleanMsg: cleanMsg, kind: "ephemeral", index: ei, label: (eph && (eph.name || eph.id)) || ("Profile " + (ei + 1)), focusBase: proposalId + ":ephemeral:" + ei };
  }
  if (parts[0] === "workflows" && /^\d+$/.test(parts[1] || "")) {
    var wi = Number(parts[1]);
    var wf = squad && squad.workflows && squad.workflows[wi];
    return { cleanMsg: cleanMsg, kind: "workflow", index: wi, label: (wf && (wf.name || wf.id)) || ("Workflow " + (wi + 1)), focusBase: "" };
  }
  if (parts[0] === "members" && parts[1]) {
    var mId = parts[1];
    if (squad && squad.coordinator && squad.coordinator.id === mId) return { cleanMsg: cleanMsg, kind: "coordinator", index: 0, label: squad.coordinator.name || mId, focusBase: proposalId + ":coordinator:0" };
    var idx = ((squad && squad.specialists) || []).findIndex(function (sp) { return sp.id === mId; });
    if (idx >= 0) return { cleanMsg: cleanMsg, kind: "specialist", index: idx, label: squad.specialists[idx].name || mId, focusBase: proposalId + ":specialist:" + idx };
    return { cleanMsg: cleanMsg, kind: "member", index: -1, label: mId, focusBase: "" };
  }
  return { cleanMsg: cleanMsg, kind: "", index: -1, label: "", focusBase: "" };
}
function proposalIssuesMarkup(p) {
  var errs = (p.doctor && p.doctor.errors) || [];
  var warns = (p.doctor && p.doctor.warnings) || [];
  if (!errs.length && !warns.length) return "";
  var all = errs.map(function (item) { return { sev: "ko", issue: item }; }).concat(warns.map(function (item) { return { sev: "warn", issue: item }; }));
  var overlapGroups = Object.create(null);
  var overlapOrder = [];
  var rows = [];
  for (var i = 0; i < all.length; i++) {
    var entry = all[i];
    var info = parseIssueTarget(entry.issue, p.squad, p.id);
    if (entry.issue && entry.issue.code === "tool-deny-overlaps-wildcard" && info.label) {
      var gk = entry.sev + ":" + info.kind + ":" + info.index + ":" + info.label;
      if (!overlapGroups[gk]) { overlapGroups[gk] = { info: info, items: [], wildcards: [] }; overlapOrder.push(gk); }
      var match = /^"([^"]+)"\s+overlaps allow wildcard\s+"([^"]+)"/.exec(info.cleanMsg);
      overlapGroups[gk].items.push(match ? match[1] : info.cleanMsg);
      if (match && overlapGroups[gk].wildcards.indexOf(match[2]) === -1) overlapGroups[gk].wildcards.push(match[2]);
      continue;
    }
    rows.push({ sev: entry.sev, issue: entry.issue, info: info });
  }
  var html = rows.map(function (row) {
    var sevCls = row.sev === "ko" ? "ko is-err" : "warn is-warn";
    var sevBadge = row.sev === "ko" ? '<span class="chip err">Error</span>' : '<span class="chip">Warning</span>';
    var issue = row.issue;
    var parsed = row.info;
    if (issue && (issue.code === "model-unavailable" || issue.code === "model-unknown") && parsed.label) {
      var mm = /model\s+"([^"]+)"/.exec(parsed.cleanMsg);
      var mText = mm ? "model <code>" + esc(mm[1]) + "</code> is unavailable on this host" : esc(parsed.cleanMsg);
      var fixBtn = parsed.focusBase ? '<button type="button" class="btn ghost sm" data-prop-edit-focus="' + esc(parsed.focusBase + ":model") + '">Choose available model</button>' : "";
      return '<li class="prop-issue ' + sevCls + '"><div class="prop-issue-main"><div class="prop-issue-row">' + sevBadge + "<span><strong>" + esc(parsed.label) + "</strong> — " + mText + "</span></div></div>" + fixBtn + "</li>";
    }
    var msgHtml = parsed.label
      ? "<span><strong>" + esc(parsed.label) + "</strong> — " + esc(parsed.cleanMsg) + '</span><span class="chip">' + esc(issue.code) + "</span>"
      : "<span>" + esc(issue.code) + ": " + esc(issue.message) + "</span>";
    return '<li class="prop-issue ' + sevCls + '"><div class="prop-issue-main"><div class="prop-issue-row">' + sevBadge + msgHtml + "</div></div></li>";
  }).join("");
  for (var g = 0; g < overlapOrder.length; g++) {
    var grp = overlapGroups[overlapOrder[g]];
    var n = grp.items.length;
    var wild = grp.wildcards.length ? grp.wildcards.map(function (w) { return "<code>" + esc(w) + "</code>"; }).join(", ") : "an allow wildcard";
    var editBtn = grp.info.focusBase ? '<button type="button" class="btn ghost sm" data-prop-edit-focus="' + esc(grp.info.focusBase + ":tools") + '">Edit tools</button>' : "";
    html += '<li class="prop-issue is-warn"><div class="prop-issue-main"><div class="prop-issue-row"><span class="chip">Warning</span><span><strong>' + esc(grp.info.label) + "</strong> — " + n +
      (n === 1 ? " deny rule overlaps" : " deny rules overlap") + " an allow wildcard (" + wild + ") and take precedence over it</span></div>" +
      '<details class="prop-issue-more"><summary>View rules (' + n + ")</summary><ul>" + grp.items.map(function (it) { return "<li><code>" + esc(it) + "</code></li>"; }).join("") + "</ul></details></div>" + editBtn + "</li>";
  }
  return '<ul class="pfind">' + html + "</ul>";
}
function proposalEntityIssues(p, prefix) {
  var all = ((p && p.doctor && p.doctor.errors) || []).map(function (item) { return { sev: "error", issue: item }; })
    .concat(((p && p.doctor && p.doctor.warnings) || []).map(function (item) { return { sev: "warn", issue: item }; }));
  return all.filter(function (entry) {
    var path = (entry.issue && entry.issue.path) || "";
    var msg = String((entry.issue && entry.issue.message) || "");
    return path.indexOf(prefix) === 0 || msg.indexOf(prefix + ".") === 0 || msg.indexOf(prefix + ":") === 0;
  });
}
function proposalErrorsMarkup(squad) {
  if (typeof state === "undefined" || !state || state.errorsAt !== "proposal" || !state.errors || !state.errors.length) {
    return typeof errorsMarkup === "function" ? errorsMarkup("proposal") : "";
  }
  var labels = { modelWhy: "Model rationale", backingWhy: "Persistent backing rationale", purpose: "Purpose", why: "Identity rationale", name: "Display name", template: "Template", model: "Model" };
  var lines = state.errors.map(function (raw) {
    var s = String(raw || "");
    var m = /^(?:squad\.)?(ephemerals|specialists)\.(\d+)\.([^:]+):\s*(.+)$/.exec(s);
    if (m && squad) {
      var item = (squad[m[1]] || [])[Number(m[2])];
      var who = (item && (item.name || item.id)) || (m[1] === "ephemerals" ? "Profile " : "Specialist ") + (Number(m[2]) + 1);
      return who + " (" + (labels[m[3]] || m[3]) + "): " + m[4];
    }
    var cm = /^(?:squad\.)?coordinator\.([^:]+):\s*(.+)$/.exec(s);
    if (cm && squad && squad.coordinator) return (squad.coordinator.name || squad.coordinator.id || "Coordinator") + " (" + (labels[cm[1]] || cm[1]) + "): " + cm[2];
    return s;
  });
  return typeof errorsMarkup === "function" ? errorsMarkup("proposal", lines) : '<ul class="errs">' + lines.map(function (l) { return "<li>" + esc(l) + "</li>"; }).join("") + "</ul>";
}
function proposalModelOptions(models, draft, val) {
  var out = '<option value="">(Inherit host default)</option>';
  var found = !val;
  for (var i = 0; i < models.length; i++) {
    var m = models[i];
    if (m.key === val) found = true;
    var eligible = m.available === true && (draft.modelRouting !== "local-only" || m.local === true);
    var suffix = (m.local ? " (local)" : "") + (m.available == null ? " · unverified" : m.available ? "" : " (unavailable)");
    out += '<option value="' + esc(m.key) + '"' + (m.key === val ? " selected" : "") + (eligible ? "" : " disabled") + ">" + esc(m.key + suffix) + "</option>";
  }
  if (!found && val) out += '<option value="' + esc(val) + '" selected>' + esc(val) + " (unavailable)</option>";
  return out;
}
function proposalHostOptions(hostAgents, val) {
  var found = false;
  var out = '<option value="">Choose a host agent</option>';
  for (var i = 0; i < hostAgents.length; i++) {
    var a = hostAgents[i];
    if (a.id === val) found = true;
    out += '<option value="' + esc(a.id) + '"' + (a.id === val ? " selected" : "") + ">" + esc(a.id + (a.name && a.name !== a.id ? " (" + a.name + ")" : "")) + "</option>";
  }
  return val && !found ? out + '<option value="' + esc(val) + '" selected>' + esc(val) + " (unavailable)</option>" : out;
}
function proposalEditorMemberCard(m, idx, isCoord, models, hostAgents, draft) {
  var prefix = isCoord ? "coord" : "spec." + idx;
  var src = m.source || (m.template ? "template" : "agent");
  var idInput = src === "host" && hostAgents.length
    ? '<label>Host agent<select data-pf="' + prefix + '.id">' + proposalHostOptions(hostAgents, m.id) + "</select></label>"
    : '<label>Id<input data-pf="' + prefix + '.id" value="' + esc(m.id || "") + '" placeholder="id"></label>';
  var title = isCoord ? "Coordinator" : "Specialist " + (idx + 1);
  var modelCol = src === "host"
    ? '<div class="pedit-readonly"><span class="dim">Host model</span><span>' + esc(proposalHostModel(m.id)) + "</span></div>"
    : '<label>Model<select data-pf="' + prefix + '.model">' + proposalModelOptions(models, draft, m.model || "") + "</select></label>";
  var hasWhyModel = src !== "host" && Boolean(m.model || (m.allowedModels && m.allowedModels.length));
  return '<div class="pedit-card"><div class="pedit-card-head"><span class="pedit-card-title"><strong>' + esc(m.name || m.id || title) + '</strong><span class="chip">' + title + "</span></span>" +
    (!isCoord ? '<button type="button" class="btn ghost sm" data-prop-rm="' + idx + '">Remove</button>' : "") + '</div><div class="pedit-grid-3">' +
    '<label>Source<select data-pf="' + prefix + '.source"><option value="agent"' + (src === "agent" ? " selected" : "") + '>New agent</option><option value="template"' + (src === "template" ? " selected" : "") + '>Template</option><option value="host"' + (src === "host" ? " selected" : "") + ">Host agent</option></select></label>" +
    idInput + '<label>Display name<input data-pf="' + prefix + '.name" value="' + esc(m.name || "") + '" placeholder="Display name"></label>' +
    '<label>Role<input data-pf="' + prefix + '.role" value="' + esc(m.role || "") + '" placeholder="Role"></label>' +
    (!isCoord ? '<label>Domain<input data-pf="' + prefix + '.domain" value="' + esc(m.domain || "") + '" placeholder="Domain"></label>' : "") +
    (src === "template" ? '<label>Template<input data-pf="' + prefix + '.template" value="' + esc(m.template || "") + '"></label>' : "") + modelCol + "</div>" +
    (src !== "host" ? '<label>Identity rationale<input data-pf="' + prefix + '.why" maxlength="400" value="' + esc(m.why || "") + '"></label>' : "") +
    (hasWhyModel ? '<label>Model rationale<input data-pf="' + prefix + '.modelWhy" maxlength="600" value="' + esc(m.modelWhy || "") + '"></label>' : "") + "</div>";
}
function proposalEditorEphemeralCard(p, ephemeral, idx, models, draft) {
  var issues = proposalEntityIssues(p, "ephemerals." + idx);
  var hasModelErr = issues.some(function (it) { return it.sev === "error" && (it.issue.code === "model-unavailable" || it.issue.code === "model-unknown" || it.issue.code === "reserved-lane-model"); });
  var hasToolsIssue = issues.some(function (it) { return it.issue.code === "tool-deny-overlaps-wildcard" || String(it.issue.path || it.issue.message || "").indexOf(".tools") !== -1; });
  var focusTools = typeof state !== "undefined" && state && state.propFocus === p.id + ":ephemeral:" + idx + ":tools";
  var statusChip = hasModelErr ? '<span class="chip err">Unavailable model</span>' : hasToolsIssue ? '<span class="chip">Tool overlap</span>' : "";
  var hasAllowed = Array.isArray(ephemeral.allowedModels) && ephemeral.allowedModels.length > 0;
  var currentModel = ephemeral.model || (hasAllowed && ephemeral.allowedModels.length === 1 ? ephemeral.allowedModels[0] : "");
  var needsBacking = ephemeral.isolation === "backing" || (ephemeral.isolation !== "runtime" && (ephemeral.memory === "private" || Boolean(ephemeral.openshellPolicy)));
  var allowList = (ephemeral.tools && ephemeral.tools.allow) || [];
  var denyList = (ephemeral.tools && ephemeral.tools.deny) || [];
  var toolsSummary = "Purpose &amp; tools · " + (allowList.length ? allowList.length + " allowed" : "open loadout") + " · " + denyList.length + " denied";
  var sub = [ephemeral.role, ephemeral.name && ephemeral.name !== ephemeral.id ? ephemeral.name : ""].filter(Boolean).join(" · ");
  return '<div class="pedit-card' + (hasModelErr ? " has-err" : hasToolsIssue ? " has-warn" : "") + '" data-pedit-eph="' + idx + '"><div class="pedit-card-head">' +
    '<span class="pedit-card-title"><code class="pedit-id">eph:' + esc(ephemeral.id) + "</code>" + (sub ? '<span class="dim">' + esc(sub) + "</span>" : "") + statusChip + "</span>" +
    '<button type="button" class="btn ghost sm" data-pedit-remove-eph="' + idx + '">Remove profile</button></div><div class="pedit-grid-2">' +
    '<label>Model<select data-pf="eph.' + idx + '.model">' + proposalModelOptions(models, draft, currentModel) + "</select></label>" +
    ((ephemeral.model || hasAllowed) ? '<label>Model rationale<input data-pf="eph.' + idx + '.modelWhy" maxlength="600" value="' + esc(ephemeral.modelWhy || "") + '"></label>' : "") + "</div>" +
    (hasAllowed ? '<p class="dim pedit-note">Allowed models: <code>' + esc(ephemeral.allowedModels.join(", ")) + "</code></p>" : "") +
    (needsBacking ? '<label>Persistent backing rationale<input data-pf="eph.' + idx + '.backingWhy" maxlength="600" value="' + esc(ephemeral.backingWhy || "") + '"></label>' : "") +
    '<details class="pedit-tools"' + (hasToolsIssue || focusTools ? " open" : "") + "><summary>" + toolsSummary + '</summary><div class="pedit-tools-body">' +
    '<label>Purpose<input data-pedit="ephemeral.' + idx + '.purpose" maxlength="280" value="' + esc(ephemeral.purpose || "") + '"></label>' +
    '<label>Allowed tools<input data-pedit="ephemeral.' + idx + '.toolsAllow" value="' + esc(allowList.join(", ")) + '" placeholder="Comma-separated tool names (empty = open)"></label>' +
    '<label>Denied tools<input data-pedit="ephemeral.' + idx + '.toolsDeny" value="' + esc(denyList.join(", ")) + '" placeholder="Comma-separated denied tool names"></label>' +
    "</div></details></div>";
}
export function proposalEditorMarkup(p, draft, busy) {
  var hostAgents = typeof state !== "undefined" && state && state.catalog && state.catalog.agents && state.catalog.agents.ok ? state.catalog.agents.data : [];
  var models = typeof state !== "undefined" && state && state.catalog && state.catalog.models && state.catalog.models.ok ? state.catalog.models.data : [];
  var sb = draft.sandbox || {};
  var sbMode = proposalSandboxEnabled(sb) ? (sb.backend || "gateway") : "off";
  var memberCards = draft.coordinator ? proposalEditorMemberCard(draft.coordinator, -1, true, models, hostAgents, draft) : "";
  var specs = draft.specialists || [];
  for (var s = 0; s < specs.length; s++) memberCards += proposalEditorMemberCard(specs[s], s, false, models, hostAgents, draft);
  var ephCards = (draft.ephemerals || []).map(function (ep, e) { return proposalEditorEphemeralCard(p, ep, e, models, draft); }).join("");
  return '<div class="pedit"><section class="pedit-section"><div class="pedit-section-head"><h3>Squad settings</h3></div><div class="pedit-grid-3">' +
    '<label>Squad name<input data-pf="name" value="' + esc(draft.name || "") + '"></label>' + newSandboxField('data-pf="sandbox"', sbMode, false, true) + modelRoutingFields("data-pf", draft, false) +
    "</div>" + proposalExtrasMarkup(draft, true) + "</section>" +
    '<section class="pedit-section"><div class="pedit-section-head"><h3>Standing members</h3></div>' + memberCards + "</section>" +
    (ephCards ? '<section class="pedit-section"><div class="pedit-section-head"><h3>On-call profiles</h3></div>' + ephCards + "</section>" : "") +
    proposalErrorsMarkup(draft) + '<div class="pedit-actions"><button type="button" class="btn" data-prop-save="' + esc(p.id) + '"' + (busy ? " disabled" : "") + '>Save changes</button>' +
    '<button type="button" class="btn ghost" data-prop-cancel="1">Cancel</button></div></div>';
}
export function proposalCardMarkup(p, busy) {
  var s = p.squad || {};
  var errs = (p.doctor && p.doctor.errors) || [];
  var members = (s.coordinator ? [s.coordinator] : []).concat(s.specialists || []);
  var tiles = members.map(proposalTileMarkup).join("");
  var sb = s.sandbox || {};
  var backend = !proposalSandboxEnabled(sb) ? "Sandbox off" : sb.backend === "docker" ? "Docker sandbox" : sb.backend === "openshell" ? "OpenShell sandbox" : "Gateway default sandbox";
  var sandboxBadge = members.every(function (m) { return m.source === "host"; }) ? "" : ' <span class="chip lo">' + backend + "</span>";
  var editing = typeof state !== "undefined" && state && state.propEdit && state.propEdit.id === p.id;
  var fresh = typeof state !== "undefined" && state && !(state.planSeen && state.planSeen[p.id]);
  var isUpgrade = isUpgradeProposal(p) || proposalTargetsCurrentSquad(p);
  var counts = [members.length + (members.length === 1 ? " member" : " members")];
  if (s.modelRouting === "local-only") counts.push("Local only");
  if (s.modelRouting === "prefer-local") counts.push("Prefer local · cloud allowed");
  if ((s.ephemerals || []).length) counts.push(s.ephemerals.length + (s.ephemerals.length === 1 ? " on-call profile" : " on-call profiles"));
  if ((s.workflows || []).length) counts.push(s.workflows.length + (s.workflows.length === 1 ? " workflow" : " workflows"));
  var dismissBtn = proposalTargetsCurrentSquad(p) ? '<button type="button" class="btn ghost sm prop-dismiss" data-prop-dismiss="' + esc(p.id) + '" aria-label="Hide proposal">Hide</button>' : "";
  var rosterHtml = '<ul class="ptiles' + (fresh ? ' reveal" data-plan="' + esc(p.id) : "") + '" role="list">' + tiles + "</ul>" + proposalExtrasMarkup(s);
  var bodyHtml = editing ? proposalEditorMarkup(p, state.propEdit.squad, busy)
    : (isUpgrade ? proposalUpgradeDiffMarkup(p) + '<details class="prop-full-roster"><summary>View full proposed roster &amp; profiles</summary>' + rosterHtml + "</details>" : rosterHtml);
  var actionsHtml = editing ? "" : '<div class="row"><button type="button" class="btn w-big" data-prop-approve="' + esc(p.id) + '"' + (errs.length || busy ? " disabled" : "") + ">" +
    (isUpgrade ? "Approve upgrade" : "Approve squad") + '</button><button type="button" class="btn ghost" data-prop-edit="' + esc(p.id) + '"' + (busy ? " disabled" : "") + '>Edit plan</button>' +
    '<button type="button" class="btn danger" data-prop-reject="' + esc(p.id) + '"' + (busy ? " disabled" : "") + ">Reject</button></div>";
  return '<section class="panel prop" aria-labelledby="prop-' + esc(p.id) + '"><div class="prop-head"><span class="chip prop-kind' + (isUpgrade ? " is-upgrade" : "") + '">' +
    (isUpgrade ? "Squad upgrade" : "Proposed squad") + '</span><span class="dim">' + esc(s.name || s.id) + (s.theme ? " · " + esc(s.theme) : "") + " · proposed by " + esc(p.proposedBy || "agent") + "</span>" +
    sandboxBadge + dismissBtn + '</div><h2 class="prop-title" id="prop-' + esc(p.id) + '">' + (isUpgrade ? "Upgrade " + esc(s.name || s.id) : esc(s.name || s.id)) + "</h2>" +
    proposalGoalMarkup(p.goal) + '<p class="plan-sum">' + counts.map(function (c) { return '<span class="chip">' + esc(c) + "</span>"; }).join("") + "</p>" +
    bodyHtml + proposalIssuesMarkup(p) + actionsHtml + "</section>";
}
export function settlePlanReveal() {
  var lists = document.querySelectorAll(".ptiles.reveal[data-plan]");
  if (lists.length) {
    if (!state.planSeen) state.planSeen = {};
    for (var i = 0; i < lists.length; i++) state.planSeen[lists[i].getAttribute("data-plan")] = 1;
  }
  if (typeof state !== "undefined" && state && state.propFocus && typeof document !== "undefined") {
    var parts = String(state.propFocus).split(":");
    var map = { "ephemeral:tools": '[data-pedit="ephemeral.' + parts[2] + '.toolsAllow"]', "ephemeral:model": '[data-pf="eph.' + parts[2] + '.model"]', "coordinator:model": '[data-pf="coord.model"]', "specialist:model": '[data-pf="spec.' + parts[2] + '.model"]' };
    var sel = map[parts[1] + ":" + parts[3]] || "";
    var targetEl = sel ? document.querySelector(sel) : null;
    if (targetEl) {
      var det = targetEl.closest ? targetEl.closest("details") : null;
      if (det) det.open = true;
      if (typeof targetEl.focus === "function") targetEl.focus({ preventScroll: false });
    }
    state.propFocus = null;
  }
}
export function renderProposalsMarkup(surface) {
  var list = catalogProposals();
  if (!list.length) return "";
  var isCreateSurface = surface === "create" || SNAPSHOT.configured === false || (surface !== "fight" && typeof state !== "undefined" && state && state.view === "#create");
  var dismissed = (typeof state !== "undefined" && state && state.proposalDismissed) || {};
  var filtered = SNAPSHOT.configured === false ? list : isCreateSurface ? list.filter(isNewSquadProposal) : list.filter(function (p) {
    return proposalTargetsCurrentSquad(p) && (!dismissed[p.id] || (state.propEdit && state.propEdit.id === p.id));
  });
  return filtered.map(function (p) { return proposalCardMarkup(p, !!(typeof state !== "undefined" && state && state.up)); }).join("");
}
export function syncProposalChip() {
  var chip = document.getElementById("proposal-chip");
  if (!chip) return;
  var list = SNAPSHOT.configured === false ? [] : catalogProposals();
  chip.hidden = list.length === 0;
  if (!list.length) { chip.textContent = "0 proposed squads"; return; }
  var hereUpgrades = list.filter(proposalTargetsCurrentSquad);
  var otherUpgrades = list.filter(function (p) { return !proposalTargetsCurrentSquad(p) && isUpgradeProposal(p); });
  var newSquads = list.filter(isNewSquadProposal);
  if (hereUpgrades.length > 0) {
    var othersCount = otherUpgrades.length + newSquads.length;
    chip.textContent = hereUpgrades.length + (hereUpgrades.length === 1 ? " squad upgrade" : " squad upgrades") + (othersCount > 0 ? " · +" + othersCount : "");
    return;
  }
  if (otherUpgrades.length === 1) {
    var sq = otherUpgrades[0].squad || {};
    chip.textContent = "Upgrade · " + (sq.name || sq.id || "squad") + (newSquads.length > 0 ? " · +" + newSquads.length : "");
    return;
  }
  if (otherUpgrades.length > 1) {
    chip.textContent = otherUpgrades.length + " squad upgrades" + (newSquads.length > 0 ? " · +" + newSquads.length : "");
    return;
  }
  chip.textContent = newSquads.length + " proposed " + (newSquads.length === 1 ? "squad" : "squads");
}
export function onProposalChipClick() {
  var list = catalogProposals();
  var hereUpgrades = list.filter(proposalTargetsCurrentSquad);
  if (hereUpgrades.length > 0) {
    state.proposalOpen = true;
    if (!state.proposalDismissed) state.proposalDismissed = {};
    for (var i = 0; i < hereUpgrades.length; i++) delete state.proposalDismissed[hereUpgrades[i].id];
    go("#fight");
    return;
  }
  var otherUpgrades = list.filter(function (p) { return isUpgradeProposal(p) && !proposalTargetsCurrentSquad(p); });
  if (otherUpgrades.length > 0 && otherUpgrades[0].squad && otherUpgrades[0].squad.id) {
    state.proposalOpen = true;
    if (state.proposalDismissed) delete state.proposalDismissed[otherUpgrades[0].id];
    void switchSquad(otherUpgrades[0].squad.id);
    return;
  }
  go("#create");
}
export function dismissProposal(id) {
  if (!id) return;
  if (!state.proposalDismissed) state.proposalDismissed = {};
  state.proposalDismissed[id] = true;
  if (state.propEdit && state.propEdit.id === id) state.propEdit = null;
  render();
}
export function focusProposalEdit(spec) {
  var id = String(spec || "").split(":")[0];
  var found = id ? catalogProposals().filter(function (p) { return p.id === id; })[0] : null;
  if (!found) return;
  if (!state.propEdit || state.propEdit.id !== id) state.propEdit = { id: id, squad: JSON.parse(JSON.stringify(found.squad)) };
  state.propFocus = spec;
  render();
}
export function removeProposalEphemeral(index) {
  if (state.propEdit && Array.isArray(state.propEdit.squad.ephemerals) && index >= 0 && index < state.propEdit.squad.ephemerals.length) {
    state.propEdit.squad.ephemerals.splice(index, 1);
  }
  render();
}
export async function saveProposalEdit(id) {
  if (!state.propEdit || state.propEdit.id !== id) return;
  var parsed = await post(location.pathname + "/action", { nonce: SNAPSHOT.nonce, action: "squad-proposal-update", args: { id: id, squad: state.propEdit.squad } }, "proposal");
  if (!parsed || !parsed.ok || !parsed.proposal) { render(); return; }
  clearErrors();
  state.proposals = catalogProposals().map(function (p) { return p.id === id ? parsed.proposal : p; });
  state.propEdit = null;
  toast("Proposal updated.", "ok");
  render();
}
function applyToolCsvField(target, prop, value) {
  var list = splitList(value);
  if (list.length) {
    if (!target.tools) target.tools = {};
    target.tools[prop] = list;
    return;
  }
  if (!target.tools) return;
  delete target.tools[prop];
  if (!target.tools.allow && !target.tools.deny && !(target.tools.rules && target.tools.rules.length)) delete target.tools;
}
export function updateProposalDraftField(path, value) {
  if (!state.propEdit) return;
  var sq = state.propEdit.squad;
  if (path === "name") { sq.name = value; return; }
  if (path === "modelRouting") { sq.modelRouting = value; render(); return; }
  if (path === "sandbox") {
    sq.sandbox = Object.assign({}, sq.sandbox, { enabled: value !== "off" });
    if (value === "docker" || value === "openshell") sq.sandbox.backend = value;
    else delete sq.sandbox.backend;
    render();
    return;
  }
  var parts = path.split(".");
  var target = parts[0] === "coord" ? sq.coordinator : ((parts[0] === "eph" || parts[0] === "ephemeral") ? sq.ephemerals : sq.specialists)[Number(parts[1])];
  var key = parts[parts.length - 1];
  if (!target) return;
  if (key === "toolsAllow" || key === "toolsDeny") { applyToolCsvField(target, key === "toolsAllow" ? "allow" : "deny", value); return; }
  if (key === "source") {
    target.source = value;
    if (value !== "template") delete target.template;
    if (value === "host") { delete target.model; delete target.modelWhy; }
    render();
    return;
  }
  if (key === "id" && target.source === "host") { delete target.model; delete target.modelWhy; }
  if (key === "model") {
    var prevModel = target.model;
    if (value) target.model = value;
    else delete target.model;
    if (Array.isArray(target.allowedModels)) {
      var modelsSrc = state.catalog && state.catalog.models && state.catalog.models.ok ? state.catalog.models.data : null;
      var nextAllowed = target.allowedModels.filter(function (entry) {
        if (prevModel && entry === prevModel && entry !== value) return false;
        return modelsSrc ? modelsSrc.some(function (m) { return m && m.key === entry && m.available === true; }) : Boolean(value && entry === value);
      });
      if (nextAllowed.length) target.allowedModels = nextAllowed;
      else delete target.allowedModels;
    }
    if (!value && !(target.allowedModels && target.allowedModels.length)) delete target.modelWhy;
    render();
    return;
  }
  if (value) target[key] = value;
  else delete target[key];
  if (key === "id" && target.source === "host") render();
}
function rejectAsk(proposal) {
  var name = (proposal.squad && (proposal.squad.name || proposal.squad.id)) || "this squad";
  if (isUpgradeProposal(proposal) || proposalTargetsCurrentSquad(proposal)) {
    return { title: "Reject this upgrade?", message: "The upgrade for " + name + " is dropped from the proposals.", confirmLabel: "Reject upgrade" };
  }
  return { title: "Reject this plan?", message: "The proposed squad " + name + " is dropped from the proposals.", confirmLabel: "Reject plan" };
}
export function askRejectProposal(id) {
  var found = catalogProposals().filter(function (p) { return p.id === id; })[0];
  if (!found) return Promise.resolve();
  return confirmDanger(rejectAsk(found)).then(function (ok) { if (ok) return rejectProposal(id); });
}
async function rejectProposal(id) {
  var parsed = await post(location.pathname + "/action", { nonce: SNAPSHOT.nonce, action: "squad-proposal-reject", args: { id: id } }, "welcome");
  if (!parsed || !parsed.ok) return;
  state.proposals = catalogProposals().filter(function (p) { return p.id !== id; });
  if (!state.proposals.length) state.proposalOpen = false;
  toast("Proposal rejected.", "ok");
  render();
}
