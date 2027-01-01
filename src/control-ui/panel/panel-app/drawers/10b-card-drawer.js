import { capitalize } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, esc, faceMarkup, squadQuery, state } from "../core/01-squad-query.js";
import { bindRefusedText, bindSettingName, cardBeat, guardSectionMarkup, readinessOf } from "../forms/02b-preserved-work-task.js";
import { displayNameOf, liveCardById } from "../core/03-card-actions.js";
import { findMember } from "../squad/04b-empty-catalog.js";
import { approvalTime, needsGate, workflowApprovalButton, workflowStartEntry } from "../workflows/07c-workflow-width-for-chars.js";
import { errorsMarkup } from "../forms/09-field-markup.js";
import { kanbanLabel } from "../forms/09b-restyle-card-markup.js";
import { KANBAN_DOTS, agoSaid, cardDrawerButtons, cardEventWords, cardReturnMarkup, cardStory, renderTeachForm, teachProjectFor } from "../results/10a-render-roi-strip.js";
import { progressMarkup } from "../core/11-read-form.js";
import { render } from "./12-first-drawer-control.js";
import { renderInlineMarkdown, renderMarkdown } from "../../../library/library-app/markdown.js";
/** A card's status in the board's own words, with its colour. */
function cardStatusPill(c) {
  var tone = c.awaitingApproval ? "gold" : KANBAN_DOTS[c.status] || "dim";
  return '<span class="cpill ' + tone + '"><i></i>' + esc(c.awaitingApproval ? "Waiting for approval" : kanbanLabel(c.status)) + "</span>";
}
/** The facts beside the status: a priority other than normal, and the try count past the first. */
function cardFactsMarkup(c) {
  var out = "";
  if (c.priority && c.priority !== "normal") out += '<span class="cchip">' + esc(capitalize(String(c.priority))) + " priority</span>";
  if (c.attempts > 1) out += '<span class="cchip">Try ' + esc(String(c.attempts)) + "</span>";
  return out;
}
/** Who has the card, with the one sentence on where it stands. */
function cardOwnerMarkup(c, story) {
  var owner = c.agentId ? findMember(c.agentId) || { id: c.agentId } : null;
  return (
    '<div class="cowner"><span class="cface">' + (owner ? faceMarkup(owner) : "") + "</span>" +
    '<span class="cwho"><b>' + esc(c.agentId ? displayNameOf(c.agentId) : "Unassigned") + "</b>" +
    (story ? '<span class="cstory">' + esc(story) + "</span>" : "") + "</span></div>"
  );
}
/** File paths as chips. */
function cardFilesMarkup(list) {
  var out = "";
  for (var i = 0; i < list.length; i++) out += '<code class="cfile">' + esc(list[i]) + "</code>";
  return out;
}
function formatInlineBriefText(raw) {
  return renderInlineMarkdown(raw, decorateBriefTokens);
}
function decorateBriefTokens(escaped, hold) {
  var tokenRe = /(https?:\/\/[^\s<>"')\]}]+)|(eph:[A-Za-z0-9_.*-]+)|(agent:[A-Za-z0-9._-]+:[A-Za-z0-9._:-]+)|(\/(?:[A-Za-z0-9._-]+\/){2,}[A-Za-z0-9._-]+\/?)|((?:\.[A-Za-z0-9._-]+|[A-Za-z0-9_-]+)(?:\/[A-Za-z0-9._-]+)+\/?)|\b([A-Za-z0-9._-]+\.(?:md|json|jsonl|ts|tsx|js|mjs|cjs|yaml|yml|toml|png|jpe?g|webp|svg|mp4|wav|mp3|sqlite|sh))\b|\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b/g;
  return escaped.replace(/ -&gt; /g, " → ").replace(tokenRe, function (match, bareUrl, ephRef, agentRef, absPath, relPath, fileName, _tool, offset, source) {
    if (bareUrl) {
      var cleanUrl = bareUrl.replace(/[*.,;:!?]+$/, "");
      return hold(cleanUrl) + bareUrl.slice(cleanUrl.length);
    }
    var trimmed = match.replace(/\.+$/, "");
    var trail = match.slice(trimmed.length);
    if (ephRef) {
      if (trimmed.endsWith("*")) {
        var opening = /(?:^|[^*])(\*\*?)(?:[^*\s][^*]*)?$/.exec(source.slice(0, offset));
        if (opening && trimmed.endsWith(opening[1])) {
          trail = opening[1] + trail;
          trimmed = trimmed.slice(0, -opening[1].length);
        }
      }
      return hold('<span class="cchip eph">' + trimmed + "</span>") + trail;
    }
    if (agentRef) return hold('<code class="cagent">' + trimmed + "</code>") + trail;
    if (absPath) {
      var segs = trimmed.split("/").filter(Boolean);
      if (segs.length > 3) return hold('<code class="cpath" title="' + trimmed + '">…/' + segs.slice(-2).join("/") + "</code>") + trail;
    }
    if (absPath || relPath || fileName) return hold('<code class="cpath">' + trimmed + "</code>") + trail;
    return hold("<code>" + trimmed + "</code>") + trail;
  });
}
/** Turn camelCase or snake_case JSON keys into readable labels. */
function humanizeBriefKey(key) {
  var words = String(key || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1).toLowerCase() : "Field";
}
/** Render a parsed JSON value as scannable prose, chips, lists, or key-value rows. */
function renderJsonBriefValue(value) {
  if (value === null || value === undefined) return '<span class="dim">None</span>';
  if (typeof value === "boolean") return esc(value ? "Yes" : "No");
  if (typeof value === "number") return esc(String(value));
  if (typeof value === "string") return formatInlineBriefText(value);
  if (Array.isArray(value)) {
    if (!value.length) return '<span class="dim">None</span>';
    var allPrimitive = value.every(function (v) { return v === null || typeof v !== "object"; });
    if (allPrimitive && value.every(function (v) { return String(v).length <= 48; }) && value.length <= 12) {
      return value.map(function (v) { return '<span class="cchip">' + esc(String(v)) + "</span>"; }).join(" ");
    }
    return '<ul class="cbrief-list">' + value.map(function (v) { return "<li>" + renderJsonBriefValue(v) + "</li>"; }).join("") + "</ul>";
  }
  return renderJsonBriefObject(value);
}
function renderJsonBriefObject(obj) {
  var entries = Object.keys(obj);
  if (!entries.length) return '<span class="dim">Empty</span>';
  var rows = entries.map(function (key) {
    return "<div><dt>" + esc(humanizeBriefKey(key)) + "</dt><dd>" + renderJsonBriefValue(obj[key]) + "</dd></div>";
  });
  return '<dl class="cbrief-kv">' + rows.join("") + "</dl>";
}
/** Parse JSON object/array briefs (or pre-parsed JSON values) into structured markup; return "" when invalid. */
function renderJsonBrief(textOrParsed) {
  var parsed = textOrParsed;
  if (typeof textOrParsed === "string") {
    var trimmed = textOrParsed.trim();
    if (!((trimmed.charAt(0) === "{" && trimmed.charAt(trimmed.length - 1) === "}") ||
          (trimmed.charAt(0) === "[" && trimmed.charAt(trimmed.length - 1) === "]"))) return "";
    try { parsed = JSON.parse(trimmed); } catch (_e) { return ""; }
  }
  if (!parsed || typeof parsed !== "object") return "";
  var bodyHtml;
  if (Array.isArray(parsed)) {
    if (!parsed.length) bodyHtml = '<p class="cbrief-lead"><span class="dim">Empty list</span></p>';
    else if (parsed.length > 4) {
      bodyHtml = renderJsonBriefValue(parsed.slice(0, 3)) +
        '<details class="cbrief-more"><summary>Show ' + (parsed.length - 3) + ' more</summary><div class="cbrief-more-body">' + renderJsonBriefValue(parsed.slice(3)) + "</div></details>";
    } else bodyHtml = renderJsonBriefValue(parsed);
  } else {
    var keys = Object.keys(parsed);
    if (keys.length <= 4) bodyHtml = renderJsonBriefObject(parsed);
    else {
      var head = {};
      var tail = {};
      for (var i = 0; i < keys.length; i++) {
        if (i < 3) head[keys[i]] = parsed[keys[i]];
        else tail[keys[i]] = parsed[keys[i]];
      }
      bodyHtml = renderJsonBriefObject(head) +
        '<details class="cbrief-more"><summary>Show full brief (' + (keys.length - 3) + ' more fields)</summary><div class="cbrief-more-body">' + renderJsonBriefObject(tail) + "</div></details>";
    }
  }
  var pretty = JSON.stringify(parsed, null, 2);
  var rawDetails = '<details class="cbrief-raw"><summary>Raw JSON</summary>' +
    '<div class="cbrief-raw-acts"><button type="button" class="btn ghost sm" data-copy="' + esc(pretty) + '">Copy JSON</button></div>' +
    '<pre class="lib-code"><code>' + esc(pretty) + "</code></pre></details>";
  return '<div class="cbrief-json"><div class="cbrief-dl">' + bodyHtml + "</div>" + rawDetails + "</div>";
}
/** Split long prose values into bullet items on sentence boundaries, expanding single-sentence semicolon lists. */
function renderBriefFieldValue(value) {
  var clean = value.trim();
  if (!clean) return "";
  var sentences = clean.split(/(?<=\.)\s+(?=[A-Z0-9])/);
  if (sentences.length === 1) {
    var semi = clean.split(/;\s+/);
    if (semi.length >= 3) {
      return '<ul class="cbrief-list">' + semi.map(function (item) { return "<li>" + formatInlineBriefText(item) + "</li>"; }).join("") + "</ul>";
    }
    return formatInlineBriefText(clean);
  }
  if (clean.length > 240) {
    var lead = sentences[0];
    var items = [];
    for (var i = 1; i < sentences.length; i++) {
      var parts = sentences[i].split(/;\s+/);
      if (parts.length >= 3) {
        for (var j = 0; j < parts.length; j++) items.push("<li>" + formatInlineBriefText(parts[j]) + "</li>");
      } else {
        items.push("<li>" + formatInlineBriefText(sentences[i]) + "</li>");
      }
    }
    return "<p>" + formatInlineBriefText(lead) + '</p><ul class="cbrief-list">' + items.join("") + "</ul>";
  }
  return formatInlineBriefText(clean);
}
/** Format dense plain-text briefs with inline `Label: value` fields into scannable rows. */
function renderLabeledBrief(text) {
  var labelRe = /(?:^|(?<=[.;])\s+|\n)([A-Z][A-Za-z0-9-]*(?:\s+[a-z0-9-]+){0,2}):\s+/g;
  var matches = [];
  var m;
  while ((m = labelRe.exec(text)) !== null) {
    matches.push({ start: m.index, valueStart: m.index + m[0].length, label: m[1] });
  }
  if (matches.length >= 2) {
    var lead = text.slice(0, matches[0].start).trim();
    var rows = [];
    for (var i = 0; i < matches.length; i++) {
      var end = i + 1 < matches.length ? matches[i + 1].start : text.length;
      var value = text.slice(matches[i].valueStart, end).trim();
      if (value) rows.push("<div><dt>" + esc(matches[i].label) + "</dt><dd>" + renderBriefFieldValue(value) + "</dd></div>");
    }
    if (rows.length >= 2) {
      var leadHtml = lead ? '<p class="cbrief-lead">' + formatInlineBriefText(lead) + "</p>" : "";
      if (rows.length > 4 || text.length > 360) {
        var visible = Math.min(3, rows.length);
        var rest = rows.slice(visible);
        return leadHtml + '<dl class="cbrief-kv">' + rows.slice(0, visible).join("") + "</dl>" +
          (rest.length ? '<details class="cbrief-more"><summary>Show full brief</summary><div class="cbrief-more-body"><dl class="cbrief-kv">' + rest.join("") + "</dl></div></details>" : "");
      }
      return leadHtml + '<dl class="cbrief-kv">' + rows.join("") + "</dl>";
    }
  }
  var sentences = text.split(/(?<=\.)\s+(?=[A-Z0-9])/);
  if (text.length > 240 && sentences.length >= 3) {
    var paras = [];
    for (var j = 0; j < sentences.length; j += 2) {
      paras.push("<p>" + formatInlineBriefText(sentences.slice(j, j + 2).join(" ")) + "</p>");
    }
    if (text.length > 360 && paras.length > 2) {
      return paras.slice(0, 2).join("") + '<details class="cbrief-more"><summary>Show full brief</summary><div class="cbrief-more-body">' + paras.slice(2).join("") + "</div></details>";
    }
    return paras.join("");
  }
  return "";
}
function briefFenceOpen(line) {
  var m = /^(`{3,}|~{3,})(.*)$/.exec(line);
  return m ? { ch: m[1][0], len: m[1].length, lang: m[2].trim().toLowerCase() } : null;
}
function briefFenceClose(line, fence) {
  if (!fence || line.length < fence.len) return false;
  var n = 0;
  while (n < line.length && line[n] === fence.ch) n++;
  return n >= fence.len && !line.slice(n).trim();
}
/** Split a markdown brief into logical blocks without ever slicing inside fenced code blocks. */
function splitBriefBlocks(text) {
  var lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  var blocks = [];
  var para = [];
  function flushPara() {
    if (para.length) {
      blocks.push({ type: "para", rawText: para.join("\n") });
      para = [];
    }
  }
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var open = briefFenceOpen(line);
    if (open) {
      flushPara();
      var rawLines = [line];
      var codeLines = [];
      for (i = i + 1; i < lines.length && !briefFenceClose(lines[i], open); i++) {
        rawLines.push(lines[i]);
        codeLines.push(lines[i]);
      }
      if (i < lines.length) rawLines.push(lines[i]);
      if (open.lang === "json") {
        var parsed = null;
        try { parsed = JSON.parse(codeLines.join("\n").trim()); } catch (_e) { parsed = null; }
        if (parsed && typeof parsed === "object") {
          blocks.push({ type: "json", parsed: parsed, rawText: rawLines.join("\n") });
          continue;
        }
      }
      blocks.push({ type: "fence", rawText: rawLines.join("\n") });
      continue;
    }
    if (!line.trim()) { flushPara(); continue; }
    if (/^(#{1,6})\s+(.*)$/.test(line)) {
      flushPara();
      blocks.push({ type: "heading", rawText: line });
      continue;
    }
    if (/^>\s?/.test(line)) {
      flushPara();
      var qLines = [line];
      while (i + 1 < lines.length && /^>\s?/.test(lines[i + 1])) qLines.push(lines[++i]);
      blocks.push({ type: "quote", rawText: qLines.join("\n") });
      continue;
    }
    var ulMatch = /^\s*[-*+]\s+/.test(line);
    var olMatch = /^\s*(\d+)[.)]\s+/.exec(line);
    if (ulMatch || olMatch) {
      flushPara();
      var itemLines = [line];
      while (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1]) && !/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i + 1]) && !briefFenceOpen(lines[i + 1])) {
        itemLines.push(lines[++i]);
      }
      blocks.push({ type: olMatch ? "ol" : "ul", num: olMatch ? Number(olMatch[1]) : null, rawText: itemLines.join("\n") });
      continue;
    }
    para.push(line);
  }
  flushPara();
  return blocks;
}
/** Render a slice of brief blocks, turning valid JSON blocks into structured cards and joining adjacent markdown. */
function renderBriefBlocks(blocks) {
  var html = "";
  var mdBlocks = [];
  function flushMd() {
    if (!mdBlocks.length) return "";
    var joined = "";
    for (var i = 0; i < mdBlocks.length; i++) {
      if (i > 0) {
        var prev = mdBlocks[i - 1];
        var curr = mdBlocks[i];
        var sameList = (prev.type === "ol" || prev.type === "ul") && prev.type === curr.type;
        joined += (sameList ? "\n" : "\n\n") + curr.rawText;
      } else joined += mdBlocks[i].rawText;
    }
    var rendered = renderMarkdown(joined, decorateBriefTokens, { frontmatter: false });
    if (mdBlocks[0].type === "ol" && mdBlocks[0].num > 1) {
      rendered = rendered.replace(/^<ol>/, '<ol start="' + mdBlocks[0].num + '">');
    }
    mdBlocks = [];
    return rendered;
  }
  for (var j = 0; j < blocks.length; j++) {
    if (blocks[j].type === "json") html += flushMd() + renderJsonBrief(blocks[j].parsed);
    else mdBlocks.push(blocks[j]);
  }
  return html + flushMd();
}
/** Choose JSON, structured Markdown with progressive disclosure, or labeled plain-text rendering for a card brief. */
function renderBriefBody(text) {
  var raw = String(text || "");
  var jsonHtml = renderJsonBrief(raw);
  if (jsonHtml) return jsonHtml;
  var hasMarkdown = /(?:^|\n)(?:#{1,6}\s|\s*(?:[-*+]|\d+[.)])\s|>|```|~~~)|\n\n/.test(raw);
  if (!hasMarkdown) {
    if (raw.length > 160) {
      var labeled = renderLabeledBrief(raw);
      if (labeled) return labeled;
    }
    return renderMarkdown(raw, decorateBriefTokens, { frontmatter: false });
  }
  var blocks = splitBriefBlocks(raw);
  if (blocks.length <= 1) {
    if (blocks.length === 1 && blocks[0].type === "json") return renderJsonBrief(blocks[0].parsed);
    if (blocks[0]?.type === "para" && raw.length > 360) {
      var singleLabeled = renderLabeledBrief(raw);
      if (singleLabeled) return singleLabeled;
    }
    return renderBriefBlocks(blocks);
  }
  if (raw.length <= 360 && blocks.length <= 3) return renderBriefBlocks(blocks);
  var previewCount = 1;
  if (blocks.length > 2 && blocks[1].type !== "fence" && blocks[1].type !== "json") {
    if (blocks[0].rawText.length + 2 + blocks[1].rawText.length <= 320) previewCount = 2;
  }
  var previewHtml = renderBriefBlocks(blocks.slice(0, previewCount));
  var restBlocks = blocks.slice(previewCount);
  var restHtml = renderBriefBlocks(restBlocks);
  var restStepCount = 0;
  for (var i = 0; i < restBlocks.length; i++) {
    if (restBlocks[i].type === "ol" || restBlocks[i].type === "ul") restStepCount++;
  }
  var summaryLabel = restStepCount > 0 && (restBlocks[0].type === "ol" || restBlocks[0].type === "ul")
    ? "Show remaining " + restStepCount + (restStepCount === 1 ? " step" : " steps")
    : "Show full brief";
  return previewHtml + '<details class="cbrief-more"><summary>' + esc(summaryLabel) + '</summary><div class="cbrief-more-body">' + restHtml + "</div></details>";
}
/** The card's brief: its formatted words, then what the step spawns, reads, writes and checks, one row each. "" for a card with no notes. */
function cardBriefMarkup(c) {
  var b = c.brief;
  if (!b) return "";
  var rows = "";
  if (b.profile) {
    var ephs = SNAPSHOT.ephemerals || [];
    var purpose = "";
    for (var i = 0; i < ephs.length; i++) if (ephs[i].id === b.profile && ephs[i].purpose) purpose = ephs[i].purpose;
    rows += '<div><dt>' + (b.ephemeralMode === "context" ? "Private notes" : "Profile") + '</dt><dd><span class="cchip eph">' + esc(b.profile) + "</span><small>" + esc(purpose || "Spawned for this card") + "</small></dd></div>";
  }
  if (b.inputs && b.inputs.length) rows += "<div><dt>Reads</dt><dd>" + cardFilesMarkup(b.inputs) + "</dd></div>";
  if (b.outputs && b.outputs.length) rows += "<div><dt>Writes</dt><dd>" + cardFilesMarkup(b.outputs) + "</dd></div>";
  if (b.check) rows += '<div><dt>Check</dt><dd class="ccheck">' + esc(b.check) + "</dd></div>";
  if (!b.text && !rows) return "";
  return (
    '<section class="csec"><div class="lbl">Brief</div>' +
    (b.text ? '<div class="cbrief cprose">' + renderBriefBody(b.text) + "</div>" : "") +
    (rows ? '<dl class="cspec">' + rows + "</dl>" : "") + "</section>"
  );
}
/** The drawer's History: the plain-word events as a timeline, newest first. "" when the card has none. */
function cardHistoryMarkup(c) {
  var items = "";
  var now = Date.now();
  for (var i = 0; i < (c.events || []).length; i++) {
    var words = cardEventWords(c.events[i]);
    if (words) items += "<li><i></i><span>" + esc(words) + "</span><time>" + esc(agoSaid(c.events[i].at, now)) + "</time></li>";
  }
  if (!items) return "";
  return '<details class="chist"' + (state.cardHistoryOpen ? " open" : "") + '><summary data-card-history="1">History</summary><ol class="cevents">' + items + "</ol></details>";
}
function cardApprovalMarkup(c, now) {
  if (!c.awaitingApproval) return "";
  var gate = needsGate(state.live, c.id, c.updatedAt);
  var created = c.createdAt ? '<div class="dim">Task created <time datetime="' + esc(new Date(c.createdAt).toISOString()) +
    '" title="' + esc(new Date(c.createdAt).toLocaleString()) + '">' + esc(agoSaid(c.createdAt, now)) + "</time></div>" : "";
  if (!gate) {
    var current = state.live?.cards;
    var message = !current?.ok || current.staleSince ? "Waiting for the board to reconnect." :
      "Check the workflow for unfinished prerequisites or a changed step.";
    return created + '<p class="dim">' + message + "</p>";
  }
  var entry = workflowStartEntry(gate.workflowId);
  var revisionChanged = !gate.runId && SNAPSHOT.workflowRevisions?.[gate.workflowId] !== gate.revision;
  return '<section class="wf-gate-card"><p class="wf-gate-prompt">' + esc(gate.prompt) + "</p>" +
    approvalTime(gate) + created + '<div class="wf-gate-actions">' +
    (revisionChanged ? '<span class="warn">The workflow changed. Reload to review it.</span>' :
      workflowApprovalButton(gate, entry.busy, false)) +
    '</div>' + errorsMarkup("work") + "</section>";
}
/** The card drawer: status and facts, the title, who has it and where it stands, what the member
 * answered, the brief, the buttons for its status and the History. It opens from the board's own row
 * while the detail loads. */
export function renderCardDrawer() {
  var d = state.cardDetail;
  var head = '<button type="button" class="x" data-close="1" aria-label="Close">✕</button>';
  var loaded = d && d.card ? d.card : null;
  var c = loaded || (d ? liveCardById(d.id) : null);
  var failed = d && d.error ? '<p class="warn">Could not load the card: ' + esc(d.error) + "</p>" : "";
  if (!c) return head + "<h2>Card</h2>" + (failed || progressMarkup("card", "Loading the card", true));
  var now = Date.now();
  var name = c.agentId ? displayNameOf(c.agentId) : "Nobody";
  var teachHtml = "";
  if (loaded && c.status === "done" && c.agentId) {
    var teachProject = teachProjectFor(c);
    var memberLabel = displayNameOf(c.agentId);
    var teachBtnLabel = teachProject ? "Save as project skill" : "Save as skill for " + memberLabel;
    var teachHelper = teachProject
      ? "Writes a reusable SKILL.md into " + (teachProject.name || teachProject.id) + "/.agents/skills/ from this run."
      : "Turns what worked on this card into a reusable Skill Workshop skill for " + memberLabel + ".";
    teachHtml =
      state.teachFor === c.id
        ? '<section class="csec cskill"><div class="teach">' + renderTeachForm(c) + "</div></section>"
        : '<section class="csec cskill"><div class="cact"><button type="button" class="btn ghost sm" data-teach-open="1">' + esc(teachBtnLabel) + '</button></div><p class="dim cskill-note">' + esc(teachHelper) + "</p></section>";
  }
  var buttons = cardDrawerButtons(c);
  var story = cardStory(c, now);
  var beat = cardBeat(c, now);
  var refused = c.status === "blocked" && c.agentId ? bindRefusedText(readinessOf(state.live, c.agentId)) : "";
  var guard = guardSectionMarkup(c);
  var answerTone = c.status === "blocked" ? " hot" : c.status === "done" ? " lime" : c.status === "running" ? " cyan" : "";
  return (
    head +
    '<div class="cdraw"><div class="ctop">' + cardStatusPill(c) + cardFactsMarkup(c) + "</div>" +
    "<h2>" + esc(c.title || c.id) + "</h2>" +
    cardOwnerMarkup(c, story) +
    cardApprovalMarkup(c, now) +
    (beat ? '<p class="cbeat"><i></i>' + esc(beat) + "</p>" : "") +
    (refused ? '<p class="warn">' + esc(refused) + '</p><div class="row"><button type="button" class="btn ghost sm" data-copy="' + esc(bindSettingName(c.agentId)) + '">Copy setting name</button></div>' : "") +
    (c.answer ? '<section class="csec"><div class="lbl">What ' + esc(name) + ' said</div><div class="canswer' + answerTone + ' cprose">' + renderMarkdown(c.answer, undefined, { frontmatter: false }) + "</div></section>" : "") +
    (c.summary && c.summary !== c.answer ? '<section class="csec"><div class="lbl">Workboard result</div><div class="canswer' + answerTone + ' cprose">' + renderMarkdown(c.summary, undefined, { frontmatter: false }) + "</div></section>" : "") +
    (guard ? '<section class="csec">' + guard + "</section>" : "") +
    (loaded ? cardBriefMarkup(c) : failed || progressMarkup("card", "Loading the rest", true)) +
    (buttons ? '<div class="cact">' + buttons + "</div>" : "") +
    (c.status === "review" && state.returnFor === c.id ? cardReturnMarkup(c, name) : "") +
    (state.teachFor === c.id ? "" : errorsMarkup("drawer")) +
    teachHtml +
    (loaded ? cardHistoryMarkup(c) : "") +
    "</div>"
  );
}
/** Card details already read, scoped to the squad and card. */
var CARD_DETAILS = new Map();
var CARD_DETAIL_LOADING = new Set();
/** What marks a card as changed: its status and its last update. */
function cardDetailKey(card) {
  return card ? String(card.status || "") + "|" + String(card.updatedAt || 0) + "|" + !!card.awaitingApproval : "";
}
/** Reads one card's detail and keeps it. The drawer takes it when that card is still open. */
function loadCardDetail(id) {
  var squad = squadQuery();
  var snapshot = state.live?.at;
  var key = JSON.stringify([squad, id]);
  if (CARD_DETAIL_LOADING.has(key)) return;
  CARD_DETAIL_LOADING.add(key);
  void fetch(location.pathname + "?card=" + encodeURIComponent(id) + squad + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" })
    .then(function (r) { return r.json().catch(function () { return { ok: false, errors: ["HTTP " + r.status] }; }); })
    .catch(function (e) { return { ok: false, errors: [String((e && e.message) || e)] }; })
    .then(function (body) {
      CARD_DETAIL_LOADING.delete(key);
      var card = body?.ok && body.card?.id === id ? body.card : null;
      if (card && !card.answerUnavailable) {
        CARD_DETAILS.delete(key);
        CARD_DETAILS.set(key, card);
        if (CARD_DETAILS.size > 200) CARD_DETAILS.delete(CARD_DETAILS.keys().next().value);
      }
      if (state.cardView !== id || squad !== squadQuery()) return;
      if (card) state.cardDetail = { id: id, card: card, ...(card.answerUnavailable && snapshot ? { retryAt: snapshot } : {}) };
      else if (!state.cardDetail || !state.cardDetail.card) state.cardDetail = { id: id, error: (body && body.errors && body.errors[0]) || "no answer" };
      render();
    });
}
/** Takes a /node=<id> segment out of the hash so the next poll's parseHash() does not reopen that node's drawer over
 * the card (and drop its focus and scroll); &wf= and &job= stay. A host that refuses replaceState gets the card in the
 * hash instead, so the hashchange that follows reopens this card rather than the node. */
function dropNodeFromHash(id) {
  var hash = location.hash || "";
  var nodeSeg = /\/node=[^&\/]*/;
  if (!nodeSeg.test(hash)) return;
  try {
    history.replaceState(null, "", hash.replace(nodeSeg, ""));
  } catch (e) {
    location.hash = hash.replace(nodeSeg, "/card=" + encodeURIComponent(id));
  }
}
/** Opens a card's drawer: at once from the detail already read when the board shows the card
 * unchanged, else from the board's own row while the detail loads. */
export function openCard(id) {
  dropNodeFromHash(id);
  state.node = null;
  state.cardView = id;
  if (state.returnFor !== id) { state.returnFor = ""; state.returnNote = ""; }
  state.cardHistoryOpen = true;
  state.teachFor = null;
  state.teachResult = null;
  state.teachGoal = null;
  state.teachEvidence = null;
  var kept = CARD_DETAILS.get(JSON.stringify([squadQuery(), id]));
  var known = liveCardById(id);
  var current = !!(kept && known && cardDetailKey(kept) === cardDetailKey(known));
  state.cardDetail = current ? { id: id, card: kept } : { id: id, loading: true };
  render();
  if (!current) loadCardDetail(id);
}
/** After a board read: reloads the open card when the board shows it changed since its detail was read. */
export function refreshOpenCard() {
  var d = state.cardDetail;
  if (!state.cardView || !d || !d.card) return;
  var known = liveCardById(state.cardView);
  if (!known || state.live?.cards?.staleSince) return;
  var changed = cardDetailKey(known) !== cardDetailKey(d.card);
  if (!changed && !d.card.answerUnavailable) return;
  var snapshot = state.live?.at;
  if (!changed && snapshot && d.retryAt === snapshot) return;
  d.retryAt = snapshot;
  loadCardDetail(state.cardView);
}
