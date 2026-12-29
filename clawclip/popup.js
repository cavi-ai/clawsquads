"use strict";
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var state = { gateway: "", token: "", page: null };
  var squadPrefix = "squad:";

  function say(text, bad) {
    var el = $("result");
    el.textContent = text;
    el.className = bad ? "bad" : "";
    if (text) el.scrollIntoView({ block: "nearest" });
  }

  function endpoint(query) { return state.gateway + "/plugins/clawsquads/clip" + (query || ""); }
  function auth() { return { authorization: "Bearer " + state.token }; }

  function size(bytes) {
    if (!bytes) return "";
    return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(bytes / 1024)) + " KB";
  }

  function show(which) {
    $("setup").hidden = which !== "setup";
    $("clip").hidden = which !== "clip";
  }

  async function loadSquads() {
    var res = await fetch(endpoint("?squads=1"), { headers: auth() });
    if (!res.ok) throw new Error("Gateway answered " + res.status + " for the squad list.");
    var squads = await res.json();
    if (!Array.isArray(squads) || !squads.length) throw new Error("No squads configured on this gateway yet.");
    var select = $("squad");
    select.textContent = "";
    var autoOpt = document.createElement("option");
    autoOpt.value = "auto";
    autoOpt.textContent = "Auto-route";
    select.appendChild(autoOpt);
    squads.forEach(function (s) {
      var opt = document.createElement("option");
      opt.value = squadPrefix + s.id;
      opt.textContent = s.name || s.id;
      select.appendChild(opt);
    });
    var last = (await chrome.storage.local.get("squad")).squad;
    if (last && squads.some(function (s) { return s.id === last; })) select.value = squadPrefix + last;
  }

  async function readPage() {
    var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    var tab = tabs[0];
    if (!tab || !tab.id) throw new Error("No active tab.");
    var injected = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["md-core.js", "extract.js"] });
    var page = injected[injected.length - 1] && injected[injected.length - 1].result;
    if (!page) throw new Error("This page cannot be clipped.");
    return page;
  }

  function renderPage(page) {
    state.page = page;
    $("title").value = page.title;
    var only = $("selectionOnly");
    only.disabled = !page.selection;
    only.checked = !!page.selection;
    var box = $("media");
    box.textContent = "";
    $("mediaBox").hidden = !page.media.length;
    page.media.forEach(function (m, i) {
      var label = document.createElement("label");
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.dataset.index = String(i);
      var text = document.createElement("span");
      text.textContent = m.kind + ": " + (m.name || m.url);
      var meta = document.createElement("span");
      meta.className = "size";
      meta.textContent = size(m.bytes);
      label.append(cb, text, meta);
      box.appendChild(label);
    });
  }

  async function start() {
    var saved = await chrome.storage.local.get(["gateway", "token", "ingest"]);
    if (typeof saved.ingest === "boolean") $("ingest").checked = saved.ingest;
    if (!saved.gateway || !saved.token) { show("setup"); $("gateway").focus(); return; }
    state.gateway = saved.gateway;
    state.token = saved.token;
    show("clip");
    $("go").disabled = true;
    say("Reading the page...");
    try {
      await loadSquads();
      renderPage(await readPage());
      $("go").disabled = false;
      say("");
      $("title").focus();
    } catch (error) {
      state.page = null;
      $("go").disabled = true;
      say(error.message, true);
    }
  }

  $("setup").addEventListener("submit", async function (event) {
    event.preventDefault();
    var url;
    try { url = new URL($("gateway").value.trim()); } catch (e) { say("Enter a full gateway URL.", true); return; }
    if (url.protocol !== "http:" && url.protocol !== "https:") { say("Gateway URL must use http or https.", true); return; }
    var token = $("token").value.trim();
    if (!token) { say("Enter a gateway token.", true); $("token").focus(); return; }
    var granted = await chrome.permissions.request({ origins: [url.origin + "/*"] });
    if (!granted) { say("Access to the gateway was not granted.", true); return; }
    await chrome.storage.local.set({ gateway: url.origin, token: token });
    await start();
  });

  $("reset").addEventListener("click", async function () {
    await chrome.storage.local.remove(["gateway", "token"]);
    say("");
    show("setup");
    $("gateway").value = state.gateway;
    $("gateway").focus();
  });

  $("clip").addEventListener("submit", async function (event) {
    event.preventDefault();
    var page = state.page;
    if (!page) { say("No page content available to clip.", true); return; }
    var title = $("title").value.trim();
    if (!title) { say("Enter a title for this clip.", true); $("title").focus(); return; }
    var go = $("go");
    go.disabled = true;
    say("Clipping...");
    try {
      var chosen = Array.prototype.filter.call($("media").querySelectorAll("input:checked"), Boolean).map(function (cb) { return page.media[Number(cb.dataset.index)]; });
      var selectionOnly = $("selectionOnly").checked && !$("selectionOnly").disabled;
      var choice = $("squad").value;
      var autoRoute = choice === "auto";
      var squad = autoRoute ? "auto" : choice.slice(squadPrefix.length);
      var attached = await ClawClipAttachments.attachFiles(chosen);
      var body = {
        squad: squad,
        autoRoute: autoRoute,
        url: page.url,
        title: title,
        markdown: selectionOnly ? "" : page.markdown,
        tags: $("tags").value.split(",").map(function (t) { return t.trim(); }).filter(Boolean),
        media: attached.media,
        files: attached.files,
        ingest: $("ingest").checked,
      };
      if (selectionOnly) body.selection = page.selection;
      var res = await fetch(endpoint(), { method: "POST", headers: Object.assign({ "content-type": "application/json" }, auth()), body: JSON.stringify(body) });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok || !data.ok) { say((data.errors && data.errors[0]) || "Gateway answered " + res.status + ".", true); return; }
      await chrome.storage.local.set({ squad: autoRoute ? "" : squad, ingest: body.ingest });
      var parts = [data.existing ? "Already clipped: " + data.relPath : "Saved " + data.relPath];
      if (data.card) parts.push("card " + data.card.id);
      else if (data.cardReason) parts.push("Ingest failed. Clip again to retry. " + data.cardReason);
      else if (!data.existing) parts.push("no card");
      say(parts.join(" - "), !!data.cardReason);
    } catch (error) {
      say(error.message, true);
    } finally {
      go.disabled = false;
    }
  });

  start();
})();
