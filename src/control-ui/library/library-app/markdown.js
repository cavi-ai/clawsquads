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
/** A page body rendered for reading: frontmatter dropped, fenced code kept verbatim, headings,
 * bullet and numbered lists, block quotes, paragraphs. An image shows as its text and address. Every character is escaped before any tag is added, so a
 * page can never inject markup. Pure. */
export function renderMarkdown(text, decorate, options) {
  var renderInline = function (s) { return renderInlineMarkdown(s, decorate); };
  var stripFrontmatter = !options || options.frontmatter !== false;
  var fence = String.fromCharCode(96, 96, 96);
  // HTML comments are stripped only outside fenced code blocks so code examples remain verbatim.
  var source = String(text || "").replace(/\r\n/g, "\n");
  var boundaries = new RegExp("^" + fence + "|<!--|-->", "gm");
  var inFence = false;
  var commentAt = -1;
  var from = 0;
  var cleaned = "";
  var boundary;
  while ((boundary = boundaries.exec(source))) {
    if (commentAt !== -1) {
      if (boundary[0] === "-->") {
        cleaned += source.slice(from, commentAt);
        from = boundaries.lastIndex;
        commentAt = -1;
      }
    } else if (boundary[0] === fence) {
      inFence = !inFence;
    } else if (!inFence && boundary[0] === "<!--") {
      commentAt = boundary.index;
    }
  }
  var lines = (cleaned + source.slice(from, commentAt === -1 ? source.length : commentAt)).split("\n");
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
    if (line.indexOf(fence) === 0) {
      flushPara(); flushList();
      var code = [];
      for (i = i + 1; i < lines.length && lines[i].indexOf(fence) !== 0; i++) code.push(lines[i]);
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
