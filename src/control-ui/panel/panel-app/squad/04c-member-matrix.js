import { SNAPSHOT, esc, state } from "../core/01-squad-query.js";
import { modelSuggestFor, readinessMarkup, renderModelSuggestPanel } from "./04b-empty-catalog.js";
function mmIsEmpty(value) {
  var s = String(value == null ? "" : value).trim();
  return !s || s === "—" || s === "-" || s === "None";
}
function mmToneClass(value, kind) {
  var v = String(value || "").toLowerCase();
  if (kind === "iso") {
    var tokens = v.split(" · ");
    var isolation = tokens[0];
    var probe = tokens[tokens.length - 1];
    if (isolation === "openshell" && probe === "gateway ready") return "teal";
    if (isolation === "caller sandbox") return "cyan";
    if (isolation === "dedicated agent") return "violet";
    if (probe === "outdated") return "warn";
    if (["disabled", "unreachable", "not-installed", "bind refused", "image missing", "missing agent", "off"].includes(probe)) return "ko";
    return "dim";
  }
  if (kind === "handoff") {
    if (v.indexOf("internal") >= 0 || v.indexOf("workboard") >= 0) return "cyan";
    if (v.indexOf("parent session") >= 0) return "violet";
    if (v.indexOf("host") >= 0) return "warn";
    return "dim";
  }
  if (kind === "card") {
    if (v === "approval") return "warn";
    if (v === "done" || v === "review" || v.indexOf("review for ") === 0) return "ok";
    if (v === "blocked" || v === "failed") return "ko";
    if (v === "running" || v === "in-progress" || v === "in_progress" || v === "in progress") return "cyan";
    return "dim";
  }
  return "dim";
}
function mmPillListMarkup(value) {
  if (mmIsEmpty(value)) return '<span class="mm-empty">—</span>';
  var parts = String(value).split(",").map(function (p) { return p.trim(); }).filter(Boolean);
  if (!parts.length) return '<span class="mm-empty">—</span>';
  var html = parts.map(function (p) { return '<span class="mm-chip">' + esc(p) + "</span>"; }).join("");
  return '<div class="mm-pills">' + html + "</div>";
}
function mmModelCellMarkup(value) {
  if (mmIsEmpty(value)) return '<span class="mm-empty">—</span>';
  var raw = String(value).trim();
  var parts = raw.split(" · ");
  var primary = parts[0] || raw;
  var source = parts.slice(1).join(" · ");
  var planned = "";
  if (primary.indexOf(" (planned)") >= 0) {
    primary = primary.replace(" (planned)", "");
    planned = "planned";
  }
  var slash = primary.indexOf("/");
  var provider = slash > 0 ? primary.slice(0, slash) : "";
  var slug = slash > 0 ? primary.slice(slash + 1) : primary;
  var sub = [provider, source, planned].filter(Boolean).join(" · ");
  return '<div class="mm-model"><code class="mm-model-chip" title="' + esc(raw) + '">' + esc(slug) + '</code>' + (sub ? '<span class="mm-sub">' + esc(sub) + "</span>" : "") + "</div>";
}
function mmMemberTier(id) {
  var members = (SNAPSHOT && SNAPSHOT.members) || [];
  for (var i = 0; i < members.length; i++) {
    if (members[i].id === id) return members[i].tier === "coordinator" ? "coordinator" : "specialist";
  }
  return "ephemeral";
}
export function renderMemberMatrix() {
  var matrix = state.live && state.live.matrix;
  if (!matrix || !matrix.rows.length) return "";
  var ms = modelSuggestFor();
  var loading = !!(ms && ms.loading);
  var busy = !!(ms && (ms.loading || ms.busy));
  var standingCount = ((SNAPSHOT && SNAPSHOT.members) || []).length;
  var ephCount = Math.max(0, matrix.rows.length - standingCount);
  var sub = standingCount + " standing" + (ephCount ? " · " + ephCount + " on-demand" : "");
  return '<section class="panel mm-panel"><div class="mm-head"><div class="mm-head-title"><h2 id="member-matrix-title">Member matrix</h2><span class="mm-head-sub">' + esc(sub) + '</span></div>' +
    '<button type="button" class="btn ghost sm" data-model-suggest="1"' + (busy ? " disabled" : "") + ">" +
    (loading ? "Checking models…" : "Ask for model suggestions") + "</button></div>" +
    renderModelSuggestPanel() +
    (matrix.readiness ? readinessMarkup(matrix.readiness) : "") +
    '<div class="member-matrix" tabindex="0" role="region" aria-labelledby="member-matrix-title">' +
    '<table aria-label="Member matrix"><thead><tr>' + matrix.columns.map(function (label) {
      return '<th scope="col">' + esc(label) + '</th>';
    }).join("") + '</tr></thead><tbody>' + matrix.rows.map(function (row, i) {
      var evidence = matrix.evidence[i];
      var tier = mmMemberTier(evidence.member);
      var details = evidence.changes.map(function (change) {
        return '<a href="#workflows&wf=' + esc(encodeURIComponent(change.workflow)) + '">' + esc(change.text) + '</a>';
      }).concat(evidence.cards.map(function (card) {
        return '<button type="button" class="btn sm ghost" data-card="' + esc(card.id) + '">' + esc(card.title || card.id) + '</button>';
      })).join("<br>");
      var latestRaw = row[row.length - 1];
      var latestParts = String(latestRaw).split(" · ");
      var latestStatus = latestParts[0];
      var latestTitle = latestParts.slice(1).join(" · ");
      var latestCell = mmIsEmpty(latestRaw)
        ? '<span class="mm-empty">—</span>'
        : '<span class="mm-pill ' + mmToneClass(latestStatus, "card") + '"><i></i>' + esc(latestStatus) + '</span>' +
          (latestTitle ? '<span class="mm-sub">' + esc(latestTitle) + "</span>" : "");
      var memberParts = evidence.memberLabel || [evidence.member];
      var memberName = memberParts[0];
      var memberDetails = memberParts.slice(1);
      var midCols = row.slice(1, -1).map(function (value, ci) {
        var colIndex = ci + 1;
        if (colIndex === 1) {
          if (mmIsEmpty(value)) return '<td><span class="mm-empty">—</span></td>';
          var isoParts = String(value).split(" · ");
          var isoHead = isoParts[0] || value;
          var isoSub = isoParts.slice(1).join(" · ");
          return '<td><div class="mm-card-cell"><span class="mm-pill ' + mmToneClass(value, "iso") + '"><i></i>' + esc(isoHead) + "</span>" + (isoSub ? '<span class="mm-sub">' + esc(isoSub) + "</span>" : "") + "</div></td>";
        }
        if (colIndex === 2) {
          return "<td>" + mmPillListMarkup(value) + "</td>";
        }
        if (colIndex === 3) {
          return mmIsEmpty(value) ? '<td><span class="mm-empty">—</span></td>' : '<td><span class="mm-pill ' + mmToneClass(value, "handoff") + '">' + esc(value) + "</span></td>";
        }
        if (colIndex === 4 || colIndex === 5) {
          return "<td>" + mmModelCellMarkup(value) + "</td>";
        }
        if (colIndex === 6 || colIndex === 7) {
          return "<td>" + mmPillListMarkup(value) + "</td>";
        }
        return "<td>" + (mmIsEmpty(value) ? '<span class="mm-empty">—</span>' : esc(value)) + "</td>";
      }).join("");
      return '<tr class="mm-row-' + tier + '"><th scope="row">' +
        '<div class="mm-member-head">' +
          '<i class="mm-tier-dot ' + tier + '" aria-hidden="true"></i>' +
          '<button class="btn link mm-member-name" type="button" data-goto="/node=' + esc(encodeURIComponent(evidence.member)) + '">' + esc(memberName) + '</button>' +
          '<button class="mm-card-btn" type="button" data-id="' + esc(evidence.member) + '" data-agent-card="1" title="Open collector card" aria-label="Open trading card for ' + esc(memberName) + '">Card</button>' +
        '</div>' +
        (memberDetails.length ? '<div class="mm-member-meta">' + memberDetails.map(function (part) { return '<span>' + esc(part) + '</span>'; }).join("") + '</div>' : '') +
        '</th>' + midCols +
        '<td>' + (details ? '<details class="mm-evidence" data-keep="evidence-' + esc(evidence.member) + '"><summary>' + latestCell +
        (evidence.changes.length ? ' <span class="mm-review-tag">Review</span>' : '') + '</summary><div class="mm-evidence-body">' + details + '</div></details>' : '<div class="mm-card-cell">' + latestCell + '</div>') + '</td></tr>';
    }).join("") + '</tbody></table></div></section>';
}
