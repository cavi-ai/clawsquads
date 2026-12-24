// Injected after md-core.js. Its last expression is the page snapshot the popup receives.
(function () {
  "use strict";
  var md = globalThis.ClawClipMd;
  var base = document.baseURI || location.href;

  function textScore(el) {
    var total = (el.textContent || "").length;
    var links = 0;
    Array.prototype.forEach.call(el.querySelectorAll("a"), function (a) { links += (a.textContent || "").length; });
    return total - 2 * links;
  }

  function pickContainer() {
    var direct;
    ["article", "main", "[role=main]"].some(function (selector) {
      direct = Array.prototype.find.call(document.querySelectorAll(selector), function (el) {
        return !el.closest('[aria-hidden="true"]') && !hidden(el);
      });
      return !!direct;
    });
    if (direct && textScore(direct) > 200) return direct;
    var best = document.body;
    var bestScore = 0;
    Array.prototype.forEach.call(document.querySelectorAll("div, section"), function (el) {
      if (el.closest('[aria-hidden="true"]') || hidden(el)) return;
      var paragraphs = el.querySelectorAll("p").length;
      var score = textScore(el) * (paragraphs ? 1 : 0.3) / (1 + Math.log(1 + el.querySelectorAll("*").length));
      if (score > bestScore) { best = el; bestScore = score; }
    });
    return direct || best;
  }

  function hidden(el) {
    var style = getComputedStyle(el);
    return style.display === "none" || style.visibility !== "visible" || el.getAttribute("aria-hidden") === "true" ||
      (style.display !== "contents" && !el.checkVisibility({ opacityProperty: true }));
  }

  function unselectable(el) {
    return getComputedStyle(el).userSelect === "none" && !el.matches("img, video, audio") && !el.querySelector("img, video, audio");
  }

  // A page that marks most of its text unselectable keeps that text.
  function pageText(container) {
    var shown = md.htmlToMarkdown(container, base, hidden);
    var text = md.htmlToMarkdown(container, base, function (el) { return hidden(el) || unselectable(el); });
    return text.length * 2 < shown.length ? shown : text;
  }

  function nameOf(url) {
    try {
      var last = new URL(url).pathname.split("/").filter(Boolean).pop() || "";
      return decodeURIComponent(last).slice(0, 100);
    } catch (e) { return ""; }
  }

  function bytesFor(url) {
    var entries = performance.getEntriesByName(url);
    var e = entries.length ? entries[entries.length - 1] : null;
    return e && (e.encodedBodySize || e.decodedBodySize) ? (e.encodedBodySize || e.decodedBodySize) : undefined;
  }

  function collectMedia(scope) {
    var seen = {};
    var found = [];
    function add(url, kind, extra) {
      if (!/^https?:/i.test(url) || seen[url]) return;
      seen[url] = true;
      var item = { url: url, kind: kind, name: nameOf(url) };
      var size = bytesFor(url);
      if (size) item.bytes = size;
      found.push(Object.assign(item, extra || {}));
    }
    Array.prototype.forEach.call(scope.querySelectorAll("img"), function (img) {
      var w = img.naturalWidth || img.width || 0;
      var h = img.naturalHeight || img.height || 0;
      if (w > 200 || h > 200) add(md.resolveUrl(img.currentSrc || img.src, base), "image", { width: w, height: h });
    });
    Array.prototype.forEach.call(scope.querySelectorAll("audio, video"), function (el) {
      var kind = el.tagName.toLowerCase();
      add(md.resolveUrl(el.currentSrc || el.src, base), kind);
      Array.prototype.forEach.call(el.querySelectorAll("source"), function (s) { add(md.resolveUrl(s.src, base), kind); });
    });
    return found;
  }

  var container = pickContainer();
  var selection = "";
  var selected = window.getSelection();
  if (selected && !selected.isCollapsed && selected.rangeCount) {
    selection = md.htmlToMarkdown(selected.getRangeAt(0).cloneContents(), base) || String(selected).trim();
  }
  var heading = document.querySelector("h1");
  return {
    title: (document.title || (heading && heading.textContent) || location.hostname).trim(),
    url: location.href,
    markdown: pageText(container),
    selection: selection,
    media: collectMedia(container === document.body ? document : container),
  };
})();
