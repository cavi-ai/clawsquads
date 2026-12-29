import { manifestSpecialist } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, faceMarkup, state } from "../core/01-squad-query.js";
import { humanizeId } from "../core/01b-creature-face.js";
import { workspaceBasename } from "../journey/04-journey-after-render.js";
import { findEphemeral } from "../squad/04b-empty-catalog.js";
/** The agent and optional role named by an /add=host:<id>?role=<role> link. */
export function hostAddPick(field) {
  if (!state.add || state.add.indexOf("host:") !== 0) return "";
  var target = state.add.slice(5);
  var query = target.indexOf("?");
  if (field === "role") return query < 0 ? "" : new URLSearchParams(target.slice(query + 1)).get("role") || "";
  return query < 0 ? target : target.slice(0, query);
}

/** The From-a-Template form: a specialist up creates with templates add; a host role by default. */
export function formForTemplate() {
  return {
    kind: "member",
    id: "",
    isNew: true,
    fields: { source: "template", template: "role:researcher", role: "researcher", domain: "research" },
  };
}

// ---------------------------------------------------------------------------------------------
// STRIP: the FIGHT stage's action strip. assign/dispatch POST to the nonce-gated action route;
// ADD opens the wizard drawer; SQUAD SETTINGS opens the squad form.
/** GIVE WORK form fields: assignMember defaults to the manifest coordinator, else the first member.
 * priority/notes are Advanced; task/assignMember are simple. */
export function formForAssign() {
  var coordinatorId = SNAPSHOT.manifest && SNAPSHOT.manifest.coordinator ? SNAPSHOT.manifest.coordinator.id : "";
  var firstMember = SNAPSHOT.members[0];
  var assignMember = coordinatorId || (firstMember ? firstMember.id : "");
  return {
    kind: "assign", id: "", isNew: false,
    fields: { assignMember: assignMember, task: "", priority: "normal", notes: "" },
  };
}

/** CHANGE FACE's form: memberId names the member the drawer was opened from, so id alone carries it through actionBody(). */
export function formForIdentity(memberId) {
  var fields = { name: "", emoji: "" };
  if (!findEphemeral(memberId)) fields.avatar = "";
  return {
    kind: "identity", id: memberId || "", isNew: false,
    fields: fields,
  };
}

/** The SQUAD stage's action strip, filtered to the snapshot and live data (DISPATCH BOARD needs live.cards.ok). Pure over
 * its two arguments. DESIGN WORKFLOW opens /add=workflow unconditionally so a populated squad can reach it too. */
export function stripFor(snapshot, live) {
  var defs = [
    { key: "add", label: "ADD", attr: "goto", target: "/add=*" },
    { key: "squad", label: "SETTINGS", attr: "goto", target: "/node=squad" },
    { key: "workflow", label: "DESIGN WORKFLOW", attr: "goto", target: "/add=workflow" },
    { key: "dispatch", label: "DISPATCH BOARD", attr: "move", target: "dispatch" },
  ];
  var out = [];
  for (var i = 0; i < defs.length; i++) {
    var def = defs[i];
    if (def.key === "dispatch" && !(live && live.cards && live.cards.ok)) continue;
    out.push(def);
  }
  return out;
}

/** Builds the exact { action, args } POST body (the caller adds the nonce) for one MOVES action.
 * "form" is the NodeForm assign/identity currently shows (or null for dispatch, which carries no
 * fields) — pure so it is testable without a fetch. */
export function actionBody(move, form) {
  var fields = (form && form.fields) || {};
  if (move === "assign") {
    return {
      action: "assign",
      args: {
        member: fields.assignMember || "",
        task: fields.task || "",
        priority: fields.priority || "normal",
        notes: fields.notes || undefined,
      },
    };
  }
  if (move === "identity") {
    return {
      action: "set-identity",
      args: {
        member: (form && form.id) || fields.identityMember || "",
        name: fields.name || undefined,
        emoji: fields.emoji || undefined,
        avatar: fields.avatar || undefined,
      },
    };
  }
  if (move === "dispatch") {
    return { action: "dispatch", args: { confirm: true } };
  }
  return null;
}

/** Sums "ready"-status cards across every member from the live Workboard read, or null while that
 * read is unavailable — the dispatch confirm strip's headline number. */
export function readyCardCount(live) {
  if (!live || !live.cards || !live.cards.ok) return null;
  var byMember = live.cards.data.byMember || {};
  var total = 0;
  for (var id in byMember) {
    var counts = byMember[id].counts || {};
    total += counts.ready || 0;
  }
  return total;
}

export function memberModel(member, live, catalogAgents) {
  var id = member.id;
  var gateway = live && live.gateway && live.gateway.ok && live.gateway.data[id];
  var agent = (catalogAgents || []).find(function (entry) { return entry.id === id; });
  var route = live && live.matrix && live.matrix.routes && live.matrix.routes[id];
  return (gateway && gateway.model) || (agent && agent.model) || (route && route.model) || member.model || "";
}

export function selectedMemberModel(member) {
  var agents = state.catalog && state.catalog.agents;
  return memberModel(member, state.live, agents && agents.ok ? agents.data : []);
}

/** One SQUAD/MEMBERS card's fields, pure over snapshot/live/catalogAgents. id names a member or ephemeral, null when neither has it.
 * name/model prefer live gateway data, then the catalog, then the manifest, then id/"Unknown"; workspace follows the same chain,
 * basenamed (an agent member's private workspace is <privateRoot>/<id>). */
export function memberCard(snapshot, live, catalogAgents, id) {
  var route = live && live.matrix && live.matrix.routes && live.matrix.routes[id];
  var readiness = live && live.matrix && live.matrix.readiness;
  var comparison = readiness && readiness.rows.find(function (row) { return row.id === id; });
  var member = null;
  for (var i = 0; i < snapshot.members.length; i++) {
    if (snapshot.members[i].id === id) { member = snapshot.members[i]; break; }
  }
  if (!member) {
    var eph = null;
    for (var j = 0; j < snapshot.ephemerals.length; j++) {
      if (snapshot.ephemerals[j].id === id) { eph = snapshot.ephemerals[j]; break; }
    }
    if (!eph) return null;
    var promotion = live && live.promotions && live.promotions.find(function (p) { return p.id === id; });
    var profile = snapshot.manifest && (snapshot.manifest.ephemerals || []).find(function (p) { return p.id === id; });
    var ephName = (eph.identity && eph.identity.name) || (profile && profile.identity && profile.identity.name) || "";
    var ephRole = eph.role || (profile && profile.role) || "";
    var ephPurpose = eph.purpose || (profile && profile.purpose) || "";
    var ephDomain = eph.domain || (profile && profile.domain) || "";
    return {
      id: id,
      name: ephName || humanizeId(id),
      face: faceMarkup(eph),
      kind: "ephemeral",
      role: ephRole,
      purpose: ephPurpose,
      domain: ephDomain,
      loadout: eph.loadout || null,
      isolation: (profile && profile.isolation) || (eph.applied && eph.applied.agentId ? "backing" : "runtime"),
      skills: (profile && profile.skills) || [],
      persona: (profile && profile.persona) || "",
      toolsAllow: (profile && profile.tools && profile.tools.allow) || [],
      toolsDeny: (profile && profile.tools && profile.tools.deny) || [],
      agentId: (eph.applied && eph.applied.agentId) || "",
      ...(comparison ? { readiness: comparison.state } : {}),
      line1: ephRole || ephPurpose,
      model: (eph.applied && eph.applied.model) || (route && (route.model || route.source)) || "Checking model",
      ...(route ? { modelSource: route.source } : {}),
      ...(profile && profile.memory ? { hybrid: true } : {}),
      ...(profile && profile.owner ? { owner: profile.owner } : {}),
      ...(promotion ? { promotion: promotion } : {}),
      workspace: null,
      gateway: "unknown",
      cards: { total: 0, done: 0 },
    };
  }
  var manifest = snapshot.manifest;
  var manifestEntry = manifest.coordinator.id === id ? manifest.coordinator : manifestSpecialist(manifest, id);
  // Host and template members keep the model and workspace the host gave them.
  var hostOwned = !!(manifestEntry && manifestEntry.source !== undefined && manifestEntry.source !== "agent");
  var g = live && live.gateway && live.gateway.ok ? live.gateway.data[id] : null;
  var catalogAgent = null;
  var agents = catalogAgents || [];
  for (var k = 0; k < agents.length; k++) {
    if (agents[k].id === id) { catalogAgent = agents[k]; break; }
  }
  var name =
    (member.identity && member.identity.name) ||
    (g && g.identity && g.identity.name) ||
    (catalogAgent && catalogAgent.identityName) ||
    member.displayName ||
    "";
  name = name && name !== id ? name : humanizeId(id);
  var model = memberModel(member, live, catalogAgents) || "Unknown";
  var hostWorkspace = (g && g.workspace) || (catalogAgent && catalogAgent.workspace) || "";
  var workspace = hostOwned ? workspaceBasename(hostWorkspace) : id;
  var gateway = !live || !live.gateway || !live.gateway.ok ? "unknown" : g && g.known ? "ok" : "ko";
  var runtime = live && live.runs && live.runs.ok && live.runs.data && live.runs.data[id];
  var c = live && live.cards && live.cards.ok ? live.cards.data.byMember[id] : null;
  var counts = (c && c.counts) || {};
  var total = 0;
  for (var ck in counts) total += counts[ck];
  var lineParts = [];
  if (member.role) lineParts.push(member.role);
  if (member.domain) lineParts.push(member.domain);
  return {
    id: id,
    name: name,
    voice: snapshot.voices && snapshot.voices.ok ? snapshot.voices.members[id] : null,
    voiceAvailable: !!(snapshot.voices && snapshot.voices.ok),
    face: faceMarkup(member),
    loadout: member.loadout || null,
    kind: member.tier === "coordinator" ? "coordinator" : "specialist",
    role: member.role || "",
    domain: member.domain || "",
    source: member.source || (manifestEntry && manifestEntry.source) || "agent",
    skills: member.skills || [],
    persona: member.persona || "",
    installed: hostOwned || member.provisioned === true || member.workspaceState === "present",
    line1: lineParts.join(" · "),
    model: model,
    workspace: workspace,
    gateway: gateway,
    ...(runtime ? { runtime: runtime } : {}),
    ...(comparison ? { readiness: comparison.state } : {}),
    cards: { total: total, done: counts.done || 0 },
  };
}

