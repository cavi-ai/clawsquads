import { SNAPSHOT, esc, squadQuery, state } from "../core/01-squad-query.js";
import { saveFile, toast } from "../core/11-read-form.js";
import { render } from "../drawers/12-first-drawer-control.js";
// ---------------------------------------------------------------------------------------------
// RECORDS: the squad's task records and their charts. The host renders the markup (records-data.ts); the page fetches
// it when the view opens, shows one record on request, and carries the charts' hover line.
export function recordsUrl(query) {
  return location.pathname + query + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || "");
}
/** The records state of the squad in view; null once another squad is picked. */
export function recordsFor() {
  return state.records && SNAPSHOT.configured !== false && state.records.squad === SNAPSHOT.squad.id ? state.records : null;
}
function recordsFetch(query, records, done) {
  fetch(recordsUrl(query), { credentials: "include" })
    .then(function (r) { return r.json(); })
    .then(function (body) {
      if (recordsFor() !== records) return;
      done(body && body.ok ? body : { error: body && body.code === "token" ? "Reload the tab to read the records." : (body && body.errors && body.errors[0]) || "The records could not be read." });
      render();
    })
    .catch(function (e) {
      if (recordsFor() !== records) return;
      done({ error: "The records could not be read: " + String((e && e.message) || e) });
      render();
    });
}
export function ensureRecords(force, revision) {
  if (SNAPSHOT.configured === false) return;
  var current = recordsFor();
  if (!force && current && (current.pending || revision === undefined || revision === current.revision)) return;
  var squad = SNAPSHOT.squad.id;
  var records = { squad: squad, revision: revision ?? current?.revision, pending: true, loading: force || !current?.html };
  if (!force && current?.html) records.html = current.html;
  state.records = records;
  recordsFetch("?records=1", records, function (body) {
    records.pending = false;
    records.loading = false;
    if (!body.error || !records.html) {
      records.html = body.html || "";
      records.error = body.error || "";
    }
  });
}
function openRecord(cardId) {
  var rec = recordsFor();
  if (!rec) return;
  var request = { id: cardId, loading: true };
  rec.one = request;
  render();
  recordsFetch("?record=" + encodeURIComponent(cardId), rec, function (body) {
    if (rec.one === request) rec.one = { id: cardId, html: body.html || "", error: body.error || "" };
  });
}
/** Saves one workflow run's report page as a file. */
function downloadRunReport(button) {
  if (button.disabled) return;
  button.disabled = true;
  var query = "?report=" + encodeURIComponent(button.getAttribute("data-run-report") || "") + "&run=" + encodeURIComponent(button.getAttribute("data-run") || "");
  fetch(recordsUrl(query), { credentials: "include" })
    .then(function (r) { return r.json(); })
    .then(function (body) {
      button.disabled = false;
      if (body && body.ok) saveFile(body.filename, body.content, "text/html");
      else toast("The run report was not made: " + (body && body.code === "token" ? "reload the tab and try again." : (body && body.errors && body.errors[0]) || "the gateway sent no page."), "err");
    })
    .catch(function (e) {
      button.disabled = false;
      toast("The run report was not made: " + String((e && e.message) || e), "err");
    });
}
function renderRecords() {
  var rec = recordsFor();
  if (!rec || rec.loading) return '<p class="dim">Reading the records…</p>';
  if (rec.one) {
    var back = '<div class="rec-top"><button type="button" class="quiet" data-records-back="1">← All records</button></div>';
    if (rec.one.loading) return back + '<p class="dim">Reading the record…</p>';
    return back + (rec.one.error ? '<p class="dim">' + esc(rec.one.error) + "</p>" : rec.one.html);
  }
  var top = '<div class="rec-top"><button type="button" class="quiet" data-records-refresh="1">Refresh</button></div>';
  return top + (rec.error ? '<p class="dim">' + esc(rec.error) + "</p>" : rec.html);
}
/** The view's markup; opening the view is what reads the records. */
export function recordsViewMarkup() {
  if (state.view === "#records") ensureRecords(false);
  return renderRecords();
}
/** Records view clicks: a run report, a record, back and refresh; any click drops the hover line. */
export function onRecordsClick(ev) {
  if (!ev.target || !ev.target.closest) return;
  vizTipHide();
  var report = ev.target.closest("[data-run-report]");
  if (report) {
    downloadRunReport(report);
    return;
  }
  var open = ev.target.closest("[data-record]");
  if (open) {
    openRecord(open.getAttribute("data-record"));
    return;
  }
  if (ev.target.closest("[data-records-back]")) {
    var rec = recordsFor();
    if (rec) rec.one = null;
    render();
    return;
  }
  if (ev.target.closest("[data-records-refresh]")) {
    ensureRecords(true);
    render();
  }
}
document.addEventListener("click", onRecordsClick);
/** Where the hover line sits for a pointer at x, y: beside the pointer, kept inside the window. */
function vizTipPlace(x, y, width, height, winWidth, winHeight) {
  var left = Math.min(Math.max(8, x + 12), Math.max(8, winWidth - width - 8));
  var top = y + 18 + height > winHeight ? Math.max(8, y - height - 10) : y + 18;
  return { left: left, top: top };
}
function vizTipHide() {
  var el = document.getElementById("viz-tip");
  if (el) el.hidden = true;
}
document.addEventListener("mousemove", function (ev) {
  var mark = ev.target && ev.target.closest ? ev.target.closest("[data-tip]") : null;
  if (!mark) {
    vizTipHide();
    return;
  }
  var el = document.getElementById("viz-tip");
  if (!el) {
    el = document.createElement("div");
    el.id = "viz-tip";
    el.setAttribute("role", "tooltip");
    document.body.appendChild(el);
  }
  el.textContent = mark.getAttribute("data-tip");
  el.hidden = false;
  var at = vizTipPlace(ev.clientX, ev.clientY, el.offsetWidth, el.offsetHeight, window.innerWidth, window.innerHeight);
  el.style.left = at.left + "px";
  el.style.top = at.top + "px";
});
document.addEventListener("scroll", vizTipHide, true);
