// DOM to markdown over a duck-typed node tree (nodeType, tagName, childNodes, getAttribute, textContent).
// A classic script: it publishes ClawClipMd on the global object so extract.js and the tests share it.
(function (root) {
  "use strict";
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, SVG: 1, IFRAME: 1, NAV: 1, FOOTER: 1, ASIDE: 1, FORM: 1, BUTTON: 1, HEAD: 1, SELECT: 1, INPUT: 1 };
  var CONTAINER = { DIV: 1, SECTION: 1, ARTICLE: 1, MAIN: 1, FIGURE: 1, FIGCAPTION: 1, HEADER: 1, DETAILS: 1, SUMMARY: 1, BODY: 1, HTML: 1, DL: 1, DD: 1, DT: 1, ADDRESS: 1, CENTER: 1 };

  function kids(node) { return Array.prototype.slice.call(node.childNodes || []); }
  function tag(node) { return node.nodeType === 1 ? String(node.tagName || "").toUpperCase() : ""; }
  function attr(node, name) { return node.getAttribute ? node.getAttribute(name) : null; }
  function gone(node, ctx) { return !!SKIP[tag(node)] || (node.nodeType === 1 && !!ctx.skip && ctx.skip(node)); }

  function resolveUrl(href, base) {
    if (!href) return "";
    try { return new URL(href, base).href; } catch (e) { return ""; }
  }

  function wrapInline(mark, inner) {
    var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
    return m[2] ? m[1] + mark + m[2] + mark + m[3] : inner;
  }

  function literalText(node, ctx) {
    if (node.nodeType === 3) return String(node.textContent || "");
    return kids(node).filter(function (child) { return !gone(child, ctx); }).map(function (child) {
      return literalText(child, ctx);
    }).join("");
  }

  function inline(node, ctx) {
    if (node.nodeType === 3) return String(node.textContent || "").replace(/\s+/g, " ");
    if (node.nodeType !== 1 || gone(node, ctx)) return "";
    var t = tag(node);
    var inner = function () { return kids(node).map(function (k) { return inline(k, ctx); }).join(""); };
    switch (t) {
      case "EM": case "I": return wrapInline("*", inner());
      case "STRONG": case "B": return wrapInline("**", inner());
      case "DEL": case "S": case "STRIKE": return wrapInline("~~", inner());
      case "CODE": case "KBD": case "SAMP": {
        var code = literalText(node, ctx).replace(/\s+/g, " ").trim();
        if (!code) return "";
        var fence = code.indexOf("`") >= 0 ? "``" : "`";
        return fence + (code.charAt(0) === "`" || code.slice(-1) === "`" ? " " + code + " " : code) + fence;
      }
      case "A": {
        var href = attr(node, "href");
        var text = inner();
        var abs = href && !/^\s*(javascript:|#)/i.test(href) ? resolveUrl(href, ctx.base) : "";
        return abs && text.trim() ? "[" + text.trim() + "](" + abs + ")" : text;
      }
      case "IMG": {
        var src = resolveUrl(attr(node, "src") || attr(node, "data-src"), ctx.base);
        return src ? "![" + String(attr(node, "alt") || "").replace(/[\[\]\n]/g, " ").trim() + "](" + src + ")" : "";
      }
      case "BR": return "  \n";
      case "VIDEO": case "AUDIO": {
        var media = resolveUrl(attr(node, "src") || firstSource(node), ctx.base);
        return media ? "[" + t.toLowerCase() + "](" + media + ")" : "";
      }
      default: return inner();
    }
  }

  function firstSource(node) {
    var list = kids(node);
    for (var i = 0; i < list.length; i++) if (tag(list[i]) === "SOURCE" && attr(list[i], "src")) return attr(list[i], "src");
    return "";
  }

  function clean(text) { return text.replace(/[ \t]+\n/g, "\n").replace(/ {2,}(?!\n)/g, " ").trim(); }

  function blocks(nodes, ctx) {
    var out = [];
    var buf = "";
    function flush() { var p = clean(buf); if (p) out.push(p); buf = ""; }
    nodes.forEach(function (node) {
      if (node.nodeType === 3) { buf += inline(node, ctx); return; }
      if (node.nodeType !== 1 || gone(node, ctx)) return;
      var t = tag(node);
      var level = /^H([1-6])$/.exec(t);
      if (level) { flush(); var h = clean(kids(node).map(function (k) { return inline(k, ctx); }).join("")); if (h) out.push(new Array(+level[1] + 1).join("#") + " " + h); return; }
      switch (t) {
        case "P": flush(); buf = kids(node).map(function (k) { return inline(k, ctx); }).join(""); flush(); return;
        case "UL": case "OL": { flush(); var items = list(node, ctx, 0); if (items) out.push(items); return; }
        case "BLOCKQUOTE": {
          flush();
          var q = blocks(kids(node), ctx).join("\n\n");
          if (q) out.push(q.split("\n").map(function (l) { return l ? "> " + l : ">"; }).join("\n"));
          return;
        }
        case "PRE": { flush(); var code = fenced(node, ctx); if (code) out.push(code); return; }
        case "TABLE": { flush(); var tbl = table(node, ctx); if (tbl) out.push(tbl); return; }
        case "HR": flush(); out.push("---"); return;
        case "VIDEO": case "AUDIO": flush(); buf = inline(node, ctx); flush(); return;
        default:
          if (CONTAINER[t] || t === "LI" || t === "DIALOG") { flush(); out = out.concat(blocks(kids(node), ctx)); return; }
          buf += inline(node, ctx);
      }
    });
    flush();
    return out;
  }

  function list(node, ctx, depth) {
    var ordered = tag(node) === "OL";
    var n = 0;
    var lines = [];
    kids(node).forEach(function (item) {
      if (tag(item) !== "LI" || gone(item, ctx)) return;
      n += 1;
      var marker = ordered ? n + ". " : "- ";
      var pad = new Array(marker.length + 1).join(" ");
      var own = [];
      var nested = [];
      kids(item).forEach(function (k) {
        if (tag(k) !== "UL" && tag(k) !== "OL") own.push(k);
        else if (!gone(k, ctx)) nested.push(k);
      });
      var text = blocks(own, ctx).join(" ").replace(/\s*\n\s*/g, " ");
      lines.push(marker + text);
      nested.forEach(function (sub) {
        list(sub, ctx, depth + 1).split("\n").forEach(function (l) { lines.push(pad + l); });
      });
    });
    return lines.join("\n");
  }

  function fenced(node, ctx) {
    var codeEl = kids(node).find(function (k) { return tag(k) === "CODE" && !gone(k, ctx); });
    var lang = "";
    var cls = String((codeEl && attr(codeEl, "class")) || attr(node, "class") || "");
    var m = /(?:language|lang)-([\w+#-]+)/.exec(cls);
    if (m) lang = m[1];
    var body = literalText(codeEl || node, ctx).replace(/\n+$/, "");
    if (!body) return "";
    var fence = "```";
    while (body.indexOf(fence) >= 0) fence += "`";
    return fence + lang + "\n" + body + "\n" + fence;
  }

  function rows(node, ctx, out) {
    kids(node).forEach(function (k) {
      var t = tag(k);
      if (gone(k, ctx)) return;
      if (t === "TR") out.push(k);
      else if (t === "THEAD" || t === "TBODY" || t === "TFOOT") rows(k, ctx, out);
    });
    return out;
  }

  function table(node, ctx) {
    var trs = rows(node, ctx, []);
    if (!trs.length) return "";
    var grid = trs.map(function (tr) {
      return kids(tr).filter(function (c) { return (tag(c) === "TD" || tag(c) === "TH") && !gone(c, ctx); }).map(function (c) {
        return clean(kids(c).map(function (k) { return inline(k, ctx); }).join("")).replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|");
      });
    });
    var width = Math.max.apply(null, grid.map(function (r) { return r.length; }));
    if (!width) return "";
    var pad = function (r) { var c = r.slice(); while (c.length < width) c.push(""); return "| " + c.join(" | ") + " |"; };
    var sep = "|" + new Array(width + 1).join(" --- |");
    return [pad(grid[0]), sep].concat(grid.slice(1).map(pad)).join("\n");
  }

  /** Converts a node to markdown, leaving out each element accepted by the optional skip predicate. */
  function htmlToMarkdown(node, baseUrl, skip) {
    var ctx = { base: baseUrl, skip: skip };
    return blocks(tag(node) && !CONTAINER[tag(node)] && tag(node) !== "BODY" ? [node] : kids(node), ctx).join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  root.ClawClipMd = { htmlToMarkdown: htmlToMarkdown, resolveUrl: resolveUrl };
})(typeof globalThis !== "undefined" ? globalThis : self);
