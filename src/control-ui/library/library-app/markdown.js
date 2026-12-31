import { esc } from "../../panel/panel-app/core/01-squad-query.js";
function inlineEmphasis(text) {
  return text
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
}
export function renderInlineMarkdown(text, decorate) {
  var tick = String.fromCharCode(96);
  var out = esc(text).split(tick);
  for (var i = 0; i < out.length; i++) {
    if (i % 2 === 1 && i < out.length - 1) { out[i] = "<code>" + out[i] + "</code>"; continue; }
    if (i % 2 === 1) { out[i] = tick + out[i]; continue; }
    var mark = "@@CS_TOK_";
    while (out[i].indexOf(mark) !== -1) mark += "X";
    var tokens = [];
    var hold = function (html) {
      var id = tokens.length;
      tokens.push(html);
      return mark + id + "@@";
    };
    var s = out[i]
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, function (_m, target, label) {
        return hold('<button type="button" class="lib-link" data-lib-open-title="' + target + '">' + inlineEmphasis(label || target) + "</button>");
      })
      .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, function (_m, alt, src) {
        return hold(inlineEmphasis(alt || "Image") + ' <span class="dim">(' + src + ")</span>");
      })
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (_m, text, href) {
        return hold(inlineEmphasis(text) + ' <span class="dim">(' + href + ")</span>");
      });
    if (decorate) s = decorate(s, hold);
    out[i] = inlineEmphasis(s).replace(new RegExp(mark + "(\\d+)@@", "g"), function (_m, idx) { return tokens[Number(idx)]; });
  }
  return out.join("");
}
function fenceInfo(line) {
  var m = /^(`{3,}|~{3,})/.exec(line);
  return m ? { ch: m[1][0], len: m[1].length } : null;
}
function isClosingFence(line, fence) {
  if (!fence || line.length < fence.len) return false;
  var n = 0;
  while (n < line.length && line[n] === fence.ch) n++;
  return n >= fence.len && !line.slice(n).trim();
}
function stripHtmlCommentsOutsideCode(source) {
  var out = "";
  var pos = 0;
  var atLineStart = true;
  var openFence = null;
  var tick = String.fromCharCode(96);
  while (pos < source.length) {
    if (atLineStart) {
      var nl = source.indexOf("\n", pos);
      var end = nl === -1 ? source.length : nl;
      var line = source.slice(pos, end);
      var next = nl === -1 ? source.length : nl + 1;
      if (openFence) {
        out += source.slice(pos, next);
        if (isClosingFence(line, openFence)) openFence = null;
        pos = next;
        continue;
      }
      var opened = fenceInfo(line);
      if (opened) {
        openFence = opened;
        out += source.slice(pos, next);
        pos = next;
        continue;
      }
    }
    var ch = source[pos];
    if (ch === tick) {
      var tickEnd = pos;
      while (tickEnd < source.length && source[tickEnd] === tick) tickEnd++;
      var len = tickEnd - pos;
      var scan = tickEnd;
      var closeEnd = -1;
      while (scan < source.length) {
        if (source[scan] === "\n") {
          var nextLineEnd = source.indexOf("\n", scan + 1);
          var nextLine = source.slice(scan + 1, nextLineEnd === -1 ? source.length : nextLineEnd);
          if (!nextLine.trim() || fenceInfo(nextLine)) break;
        }
        if (source[scan] === tick) {
          var runEnd = scan;
          while (runEnd < source.length && source[runEnd] === tick) runEnd++;
          if (runEnd - scan === len) { closeEnd = runEnd; break; }
          scan = runEnd;
          continue;
        }
        scan++;
      }
      var emitTo = closeEnd === -1 ? tickEnd : closeEnd;
      out += source.slice(pos, emitTo);
      atLineStart = emitTo > pos && source[emitTo - 1] === "\n";
      pos = emitTo;
      continue;
    }
    if (ch === "<" && source.startsWith("<!--", pos)) {
      var close = source.indexOf("-->", pos + 4);
      if (close !== -1) { pos = close + 3; atLineStart = false; continue; }
      out += "<!--";
      pos += 4;
      atLineStart = false;
      continue;
    }
    out += ch;
    atLineStart = ch === "\n";
    pos++;
  }
  return out;
}
/** A page body rendered for reading: frontmatter dropped, fenced code kept verbatim, headings,
 * bullet and numbered lists, block quotes, paragraphs. An image shows as its text and address. Every character is escaped before any tag is added, so a
 * page can never inject markup. Pure. */
export function renderMarkdown(text, decorate, options) {
  var renderInline = function (s) { return renderInlineMarkdown(s, decorate); };
  var stripFrontmatter = !options || options.frontmatter !== false;
  // HTML comments are stripped only outside fenced code blocks and inline code spans.
  var lines = stripHtmlCommentsOutsideCode(String(text || "").replace(/\r\n/g, "\n")).split("\n");
  var i = 0;
  if (stripFrontmatter && lines[0] === "---") {
    for (var j = 1; j < lines.length; j++) {
      if (lines[j] !== "---") continue;
      var block = lines.slice(1, j);
      var hasKey = false;
      var isYaml = true;
      for (var k = 0; k < block.length; k++) {
        var entry = block[k];
        if (!entry.trim()) continue;
        if (/^[A-Za-z0-9_.-]+\s*:/.test(entry)) hasKey = true;
        else if (!/^\s+/.test(entry) && !/^-\s/.test(entry)) { isYaml = false; break; }
      }
      if (hasKey && isYaml) i = j + 1;
      break;
    }
  }
  var html = "";
  var para = [];
  var list = null;
  function flushPara() { if (para.length) { html += "<p>" + renderInline(para.join(" ")) + "</p>"; para = []; } }
  function flushList() { if (list) { html += "<" + list.tag + ">" + list.items.join("") + "</" + list.tag + ">"; list = null; } }
  for (; i < lines.length; i++) {
    var line = lines[i];
    var open = fenceInfo(line);
    if (open) {
      flushPara(); flushList();
      var code = [];
      for (i = i + 1; i < lines.length && !isClosingFence(lines[i], open); i++) code.push(lines[i]);
      html += '<pre class="lib-code">' + esc(code.join("\n")) + "</pre>";
      continue;
    }
    var bq = /^>\s?(.*)$/.exec(line);
    if (bq) {
      flushPara(); flushList();
      var quote = "";
      var qp = [];
      for (; i < lines.length && (bq = /^>\s?(.*)$/.exec(lines[i])); i++) {
        if (bq[1].trim()) { qp.push(bq[1].trim()); continue; }
        if (qp.length) { quote += "<p>" + renderInline(qp.join(" ")) + "</p>"; qp = []; }
      }
      if (qp.length) quote += "<p>" + renderInline(qp.join(" ")) + "</p>";
      html += "<blockquote>" + quote + "</blockquote>";
      i--;
      continue;
    }
    var h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { flushPara(); flushList(); var lvl = Math.min(6, h[1].length + 2); html += "<h" + lvl + ">" + renderInline(h[2]) + "</h" + lvl + ">"; continue; }
    var ul = /^\s*[-*+]\s+(.*)$/.exec(line);
    var ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      flushPara();
      var tag = ul ? "ul" : "ol";
      if (list && list.tag !== tag) flushList();
      if (!list) list = { tag: tag, items: [] };
      list.items.push("<li>" + renderInline((ul || ol)[1]) + "</li>");
      continue;
    }
    if (!line.trim()) { flushPara(); flushList(); continue; }
    flushList();
    para.push(line.trim());
  }
  flushPara(); flushList();
  return html;
}
/** The row the reader is showing, looked up again from the current snapshot (a poll can replace it). */
