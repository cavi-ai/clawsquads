// Real-browser tour of the ClawSquads tab: installed Chrome through playwright-core, keyboard only,
// DOM asserted inside the plugin frame. Exit status is the verdict; the report and one screenshot per
// view land in --out.
//
//   node tour/run.mjs --url '<Control UI plugin URL with #token=…>' [--squad <id>] [--write] [--out <dir>]
//   node tour/run.mjs --url '<browserUrl from openclaw dashboard --json --no-open>'   (#bootstrapToken=, read-only)
//
// Read-only unless --write. Abort mutations, including any unrecognized POST, and fail on attempts.
// --write (rig profiles only) additionally adds a lead with one of its
// ephemerals through the ADD wizard and asserts the saved manifest, clicks Start workflow in the
// Workflows tab (the rig seeds a manifest workflow first) to confirm the dependent card lands in
// the kanban's To do column, and Teaches from a done card (the rig seeds one): the member changes its
// skill through Workshop, and the Workshop view's read-only Skill changes strip shows the change. With --project-dir <existing dir> it
// also saves a project through the squad drawer's Projects editor, and Teaches from a done card of a
// project-scoped workflow (the rig seeds one) to confirm the skill lands in <project>/.agents/skills/.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { createTourHarness } from "./lib/harness.mjs";
import { runPhase9Checks } from "./lib/phase9.mjs";
import { runBoardChecks, runWorkshopChecks } from "./lib/board-checks.mjs";
import { runCreationChecks } from "./lib/creation-checks.mjs";
import { runStudioChecks } from "./lib/studio-checks.mjs";
import { PLUGIN_ROUTE, isPanelRead } from "./lib/requests.mjs";

const { values: opts } = parseArgs({
  options: {
    url: { type: "string" },
    squad: { type: "string" },
    write: { type: "boolean", default: false },
    out: { type: "string" },
    "project-dir": { type: "string" },
  },
});
if (!opts.url) {
  console.error("tour: --url is required (the Control UI plugin URL carrying #token=)");
  process.exit(2);
}
if (opts.write && opts.url.includes("#bootstrapToken=")) {
  console.error("tour: --write is for rig profiles only; a dashboard bootstrap URL is a real gateway, toured read-only");
  process.exit(2);
}
const out = opts.out ?? path.join(".tmp", "tour", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const results = [];
function check(step, name, ok, detail) {
  results.push({ step, name, ok: !!ok, ...(detail === undefined ? {} : { detail: String(detail).slice(0, 400) }) });
  if (!ok) console.error(`FAIL ${step} / ${name}${detail === undefined ? "" : ": " + String(detail).slice(0, 200)}`);
}

const blockedWrites = [];
const otherWrites = [];

const browser = await chromium.launch({ headless: true, channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.route("**/*", (route) => {
  const req = route.request();
  if (req.method() === "GET" || req.method() === "HEAD" || req.method() === "OPTIONS") return route.continue();
  if (req.url().includes(PLUGIN_ROUTE)) {
    if (!opts.write) {
      if (isPanelRead(req)) return route.continue();
      blockedWrites.push(`${req.method()} ${req.url()}`);
      return route.abort();
    }
  } else {
    otherWrites.push(`${req.method()} ${req.url()}`);
  }
  return route.continue();
});
const page = await context.newPage();
const consoleErrors = [];
// A config write (library link/create, squads folder) makes the host swap the plugin generation; the
// panel's own requests in that window fail with no CORS headers. Those are reported, not failed.
const reloadWindowErrors = [];
let configWriteUntil = 0;
page.on("console", (m) => {
  if (m.type() === "error") {
    if (Date.now() < configWriteUntil) { reloadWindowErrors.push(m.text().slice(0, 160)); return; }
    // "Failed to load resource" carries no URL in its text; the message location does.
    const at = m.location()?.url;
    consoleErrors.push(at ? `${m.text()} @ ${at.split(/[?#]/)[0]}` : m.text());
  }
});
// A failed plugin-route POST (4xx/5xx) is otherwise only visible as a bare "Failed to load
// resource" console line; keep the response body too so a check's detail can say why.
const failedActionResponses = [];
page.on("response", async (res) => {
  if (res.status() < 400 || !res.url().includes(PLUGIN_ROUTE)) return;
  const body = await res.text().catch(() => "<unreadable>");
  failedActionResponses.push(`${res.status()} ${res.url()}: ${body.slice(0, 300)}`);
});


const harness = createTourHarness({ page, out, check });
const { pluginFrame, shot, tabTo, uxChecks, toastSeen, openView, drawerText, closeDrawer, activate, waitDrawerSettled } = harness;
const squadSwitcher = 'select:is(.hh-switch, #squad-switch):visible';

try {
  await page.goto(opts.url, { waitUntil: "load" });
  if (opts.url.includes("#bootstrapToken=")) {
    // `openclaw dashboard --json --no-open` hands out a one-shot bootstrap URL: let the Control UI
    // trade it for a session, then open the plugin's page on the same origin.
    await page.waitForTimeout(5000);
    await page.goto(new URL("/plugin?plugin=clawsquads&id=clawsquads", opts.url).toString(), { waitUntil: "load" });
  }
  await page.waitForSelector("iframe", { timeout: 30000 });
  let frame = await pluginFrame();

  if (opts.squad) {
    const current = await frame.evaluate(() => window.SNAPSHOT && window.SNAPSHOT.squad && window.SNAPSHOT.squad.id);
    if (current !== opts.squad) {
      await frame.locator(squadSwitcher).first().selectOption(opts.squad);
      await page.waitForTimeout(1500);
      frame = await pluginFrame();
    }
  }
  // SWITCHER: the pick survives a reload of the whole host page. The host loads the frame from the
  // descriptor path alone (no ?squad=, no hash) in an opaque-origin sandbox, so the plugin keeps the
  // pick itself. Rig only (--write): the pick is a plugin state file, and a read-only tour of a real
  // host leaves nothing behind.
  if (opts.write) {
    const startId = await frame.evaluate(() => window.SNAPSHOT.squad.id);
    const others = await frame.evaluate((cur) => [...document.querySelectorAll("#squad-switch option")].filter((o) => o.value !== "__new__" && !o.disabled && o.value !== cur).map((o) => o.value), startId);
    check("switcher", "a second squad exists to switch to (the rig seeds one)", others.length > 0, others.join(","));
    if (others.length > 0) {
      await frame.locator(squadSwitcher).first().selectOption(others[0]);
      await frame.waitForFunction((id) => window.SNAPSHOT.squad.id === id, others[0], { timeout: 15000 }).catch(() => {});
      await page.reload({ waitUntil: "load" });
      await page.waitForSelector("iframe", { timeout: 30000 });
      frame = await pluginFrame();
      const after = await frame.evaluate(() => window.SNAPSHOT.squad.id);
      check("switcher", "the picked squad is still shown after reloading the host page", after === others[0], `picked ${others[0]}, shown ${after}`);
      await frame.locator(squadSwitcher).first().selectOption(startId);
      await frame.waitForFunction((id) => window.SNAPSHOT.squad.id === id, startId, { timeout: 15000 }).catch(() => {});
      await page.reload({ waitUntil: "load" });
      await page.waitForSelector("iframe", { timeout: 30000 });
      frame = await pluginFrame();
      const back = await frame.evaluate(() => window.SNAPSHOT.squad.id);
      check("switcher", "switching back is remembered too", back === startId, `picked ${startId}, shown ${back}`);
    }
  }
  const loadedAt = Date.now();
  let firstLiveMs = null;
  frame
    .waitForFunction(() => /^Updated \d/.test(document.getElementById("upd")?.textContent || ""), null, { timeout: 300000, polling: 250 })
    .then(() => { firstLiveMs = Date.now() - loadedAt; }, () => {});
  const snap = await frame.evaluate(() => JSON.parse(JSON.stringify(window.SNAPSHOT)));
  check("load", "squad is configured", snap.configured !== false, snap.squad && snap.squad.id);
  const coordinatorId = snap.manifest.coordinator.id;
  const squadId = snap.squad.id;
  const p9 = path.resolve(out, "p9");

  // NAV: the build stamp reads v<version> (<commit>) of the dist the gateway is serving.
  {
    const build = JSON.parse(readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "..", "dist", "build-info.json"), "utf8"));
    const ver = await frame.evaluate(() => document.querySelector("nav.views .ver")?.textContent || "");
    check("version", "the nav shows the build stamp v<version> (<commit>)", ver.startsWith(`v${build.version} (${build.commit}`), `${ver} vs dist ${build.version} ${build.commit}`);
  }
  const specialists = snap.manifest.specialists.map((s) => s.id);

  // Views, each at two widths.
  const views = [
    ["#fight", "view-fight", "squad"],
    ["#journey", "view-journey", "journey"],
    ["#select", "view-select", "members"],
    ["#workflows", "view-workflows", "workflows"],
    ["#workshop", "view-workshop", "workshop"],
    ["#cabinet", "view-cabinet", "board"],
    ["#results", "view-results", "results"],
    ["#library", "view-library", "library"],
  ];
  for (const [hash, id, name] of views) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openView(frame, hash, id, `view:${name}`);
    if (name === "workshop") {
      await frame.waitForSelector("#view-workshop .ws-list:not([aria-busy])", { timeout: 30000 });
      await runWorkshopChecks(frame, check);
      if (snap.workflowProposals?.some(p => !p.errors.length)) {
        const proposal = frame.locator('#view-workshop [data-ws-item^="proposal:"]:has(.ws-diff):has([data-ws-apply])').first();
        check("view:workshop", "a proposed revision shows the diff, Apply and Discard together",
          await proposal.isVisible() && await proposal.locator("[data-ws-apply][data-ws-digest]").isVisible() &&
          await proposal.locator("[data-ws-discard]").isVisible());
      }
    }
    await shot(`${name}-1280`);
    await uxChecks(frame, `view:${name}@1280`, id);
    await page.setViewportSize({ width: 800, height: 900 });
    await page.waitForTimeout(300);
    await shot(`${name}-800`);
    const overflow = await frame.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`view:${name}@800`, "no horizontal overflow", overflow <= 1, `${overflow}px`);
    if (name === "workflows") await runStudioChecks({ snap, frame, page, check, shot, activate });
    if (name === "members") {
      await page.setViewportSize({ width: 1280, height: 900 });
      const matrix = "#view-select .member-matrix";
      const roster = [coordinatorId, ...specialists];
      const ready = await frame.waitForSelector(matrix + " tbody tr", { timeout: 30000 }).then(() => true, () => false);
      const evidence = await frame.evaluate((ids) => {
        const rows = [...document.querySelectorAll("#view-select .member-matrix tbody tr")];
        const cards = window.state.live?.cards?.data?.list || [];
        const button = document.querySelector("#view-select .member-matrix [data-card]");
        const card = cards.find((item) => item.id === button?.dataset.card);
        const member = button?.closest("tr")?.querySelector('th[scope="row"] button')?.dataset.goto;
        return {
          labelsFit: rows.every(row => [...row.querySelectorAll("th > *")].every(el =>
            el.scrollHeight <= el.clientHeight + 1 && el.getBoundingClientRect().bottom <= row.getBoundingClientRect().bottom + 1)),
          members: rows.map((row) => row.querySelector("th button")?.dataset.goto),
          assigned: cards.some((item) => ids.includes(item.agentId)),
          card: card && { id: card.id, title: card.title || card.id, owner: member === "/node=" + encodeURIComponent(card.agentId) },
        };
      }, roster);
      const allRoles = roster.concat(snap.manifest.ephemerals.map(e => e.id));
      const readiness = "#view-select .readiness";
      if (await activate(frame, readiness + " > summary", "readiness", "readiness matrix")) {
        const comparison = frame.locator(readiness + " table");
        check("readiness", "every role has five planned settings", await comparison.evaluate((table, ids) =>
          ids.every(id => [...table.tBodies[0].rows].some(row => row.cells[0].firstChild.textContent === id &&
            row.cells.length === 6 && [...row.cells].every(cell => cell.innerText.trim()))), allRoles));
        await comparison.evaluate(el => el.scrollIntoView({ block: "center" }));
        await shot("readiness");
        await page.setViewportSize({ width: 800, height: 900 });
        await comparison.evaluate(el => el.closest(".panel").scrollIntoView({ block: "start" }));
        await shot("readiness-800");
        check("readiness", "policy comparisons fit on tablet", await comparison.evaluate(el =>
          el.scrollWidth <= el.clientWidth + 1 && [...el.querySelectorAll("td")].every(td => td.scrollWidth <= td.clientWidth + 1)));
        await page.setViewportSize({ width: 1280, height: 900 });
        if (await activate(frame, readiness + " td summary", "readiness", "planned tool grants")) {
          check("readiness", "tool list expands", await frame.locator(readiness + " td details[open]").first().isVisible());
        }
        await activate(frame, readiness + " > summary", "readiness", "close readiness");
      }
      check("matrix", "member names and delegation details fit their rows", ready && evidence.labelsFit);
      check("matrix", "the matrix links every standing member and profile", ready && evidence.members.length === allRoles.length &&
        allRoles.every((id) => evidence.members.includes("/node=" + encodeURIComponent(id))), evidence.members.join(", "));
      if (snap.manifest.specialists.some(s => s.delegates?.length)) {
        const matrix = frame.locator("#view-select .member-matrix");
        await matrix.evaluate(el => el.scrollIntoView({ block: "center" }));
        await shot("member-matrix");
        const wiring = frame.locator("#view-select .wire:visible").first();
        await wiring.scrollIntoViewIfNeeded();
        await shot("member-delegation");
        await page.setViewportSize({ width: 800, height: 900 });
        await wiring.scrollIntoViewIfNeeded();
        check("view:members", "tablet diagram uses available width and keeps director names visible",
          await wiring.evaluate((el, ids) => el.clientWidth > el.parentElement.clientWidth * 0.8 &&
            ids.every(id => [...el.querySelectorAll(".wnode")].some(node => node.dataset.id === id &&
              !node.querySelector(".wire-name").textContent.endsWith("…"))),
            snap.manifest.specialists.filter(s => s.delegates?.length).map(s => s.id)));
        await shot("member-delegation-800");
        await page.setViewportSize({ width: 1280, height: 900 });
      }
      if (evidence.assigned) {
        check("matrix", "the card appears on its assignee's row", evidence.card?.owner, evidence.card?.id);
        if (evidence.card && await activate(frame, matrix + " details:has([data-card]) > summary", "matrix", "latest card details") &&
          await activate(frame, matrix + " details[open] [data-card]", "matrix", "a member's card")) {
          const opened = await frame.waitForFunction(({ id, title }) =>
            window.state.cardDetail?.card?.id === id && document.querySelector("#drawer h2")?.textContent === title,
          evidence.card, { timeout: 30000 }).then(() => true, () => false);
          check("matrix", "the selected Workboard card opens in the drawer", opened, evidence.card.id);
          await shot("matrix-card");
          await closeDrawer(frame, "matrix");
        }
      }
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  if (!opts.write) {
    await openView(frame, "#fight", "view-fight", "command");
    const task = frame.locator('#view-fight [data-work="task"]');
    await task.fill("@missing-review-member review this change");
    const writesBefore = blockedWrites.length;
    await task.press("Enter");
    const refusal = frame.locator("#view-fight").getByText("Choose a member for this task.", { exact: true });
    const refused = await refusal.waitFor({ timeout: 5000 }).then(() => true, () => false);
    check("command", "an unresolved mention stays in the command bar without posting a task", refused && (await task.inputValue()).startsWith("@missing-review-member ") && blockedWrites.length === writesBefore);
    await task.fill("");
  }

  frame = await runBoardChecks({ frame, page, opts, out, check, harness, failedActionResponses });

  await runCreationChecks({ frame, page, snap, squadSwitcher, check, harness });

  // LIBRARY: the list matches the type counts, and a page, a fact, and a file each open in the reader.
  await openView(frame, "#library", "view-library", "library");
  const libLoaded = await frame
    .waitForFunction(() => !!document.querySelector("#view-library .lib-list") && !/Loading the library/.test(document.querySelector("#view-library .lib-list").innerText), null, { timeout: 60000 })
    .then(() => true, () => false);
  check("library", "the library list loads", libLoaded);
  if (libLoaded) {
    const counts = await frame.evaluate(() => {
      const n = (t) => Number((document.querySelector('#view-library [data-lib-type="' + t + '"] b') || {}).textContent || 0);
      return { page: n("page"), fact: n("fact"), file: n("file"), rows: document.querySelectorAll("#view-library [data-lib-item]").length };
    });
    check("library", "every page, fact, and file is a row", counts.rows === counts.page + counts.fact + counts.file, JSON.stringify(counts));
    for (const kind of ["page", "fact", "file"]) {
      const key = await frame.evaluate((k) => document.querySelector('#view-library [data-lib-item^="' + k + ':"]')?.getAttribute("data-lib-item") || null, kind);
      if (!key) continue;
      if (await activate(frame, `#view-library [data-lib-item="${key.replace(/"/g, '\\"')}"]`, "library", `a ${kind} row`)) {
        const opened = await frame
          .waitForFunction(() => { const t = document.getElementById("lib-rail")?.innerText || ""; return t.length > 0 && !/Opening…|Pick a page/.test(t); }, null, { timeout: 30000 })
          .then(() => true, () => false);
        const text = await frame.evaluate(() => (document.getElementById("lib-rail")?.innerText || "").slice(0, 160));
        check("library", `a ${kind} opens in the reader`, opened && !/Could not open/.test(text), text);
        await shot(`library-${kind}`);
      }
    }
    await frame.fill("[data-lib-search]", "zzzz-no-such-thing");
    await page.waitForTimeout(300);
    const none = await frame.evaluate(() => document.querySelectorAll("#view-library [data-lib-item]").length);
    check("library", "search narrows the list", none === 0, `${none} rows for a nonsense query`);
    await frame.fill("[data-lib-search]", "");
  }

  // SQUAD: member cards and Discover.
  await openView(frame, "#fight", "view-fight", "squad");
  const cardIds = await frame.evaluate(() => [...document.querySelectorAll("#view-fight button.campmate")].map((b) => decodeURIComponent(b.dataset.goto.replace("/node=", ""))));
  for (const id of [coordinatorId, ...specialists]) check("squad", `member card for ${id}`, cardIds.includes(id));
  const settings = await activate(frame, '[data-goto="/node=squad"]', "discover", "SETTINGS");
  if (settings) await activate(frame, "#drawer details:has([data-discover-scan]) > summary", "discover", "Advanced");
  const progress = frame.waitForFunction(() => document.querySelector('[data-prog="discover"] .prog-label')?.innerText, null, { timeout: 15000 })
    .then((label) => label.jsonValue(), () => "");
  if (settings && await activate(frame, "#drawer [data-discover-scan]", "discover", "Discover ephemerals")) {
    // The scan runs as a server job: the shared progress component shows while it does, and the page
    // stays usable (the nav is still enabled) until the result lands.
    const progressLabel = await progress;
    if (await frame.locator('[data-prog="discover"]').isVisible()) await shot("c-progress");
    check("discover", "the scan shows the progress component with elapsed seconds while it runs", /\d+s/.test(progressLabel), progressLabel);
    // The scan costs one host CLI process per member (seconds each, no speedup from running them side by
    // side), so its time grows with the squad: wait for the job's terminal state, not a fixed span.
    const scanStarted = Date.now();
    const scanDone = await frame
      .waitForFunction(() => !/Scanning…/.test(document.querySelector(".discover")?.innerText || "Scanning…"), null, { timeout: 900000, polling: 500 })
      .then(() => true, () => false);
    const scanMembers = await frame.evaluate(() => 1 + ((window.SNAPSHOT.manifest || {}).specialists || []).length);
    const scanLabel = await frame.evaluate(() => document.querySelector('[data-prog="discover"] .prog-label')?.textContent || "");
    check("discover", "the scan job reaches a terminal state", scanDone, `${Math.round((Date.now() - scanStarted) / 1000)}s for ${scanMembers} members${scanDone ? "" : "; still running: " + scanLabel}`);
    const discover = await frame.evaluate(() => document.querySelector(".discover").innerText);
    const hasCards = await frame.evaluate(() => document.querySelectorAll(".discover [data-discover-add]").length);
    check("discover", "Discover answers with candidates or says none were found", hasCards > 0 || /No new ephemeral candidates found/.test(discover), discover.slice(0, 200));
    const unscanned = await frame.evaluate(() => [...document.querySelectorAll(".discover [data-unscanned]")].map((p) => p.innerText));
    check("discover", "every unscanned member carries a reason", unscanned.every((t) => /Could not scan \S+: \S/.test(t)), unscanned.join(" | "));
    const discoverToast = await toastSeen(frame, /Discover scan (finished|failed)/, 10000);
    check("discover", "the finished scan raises a toast", discoverToast.hit && /finished/.test(discoverToast.text), discoverToast.text);
    await shot("discover");
    await page.keyboard.press("Escape");
  }

  // ADD: the Existing-agent form and its "Their ephemerals" checklist.
  let addedLead = null;
  if (await activate(frame, '[data-goto="/add=*"]', "add", "ADD")) {
    await frame.waitForSelector("#drawer h2", { timeout: 20000 });
    const hostForm = await frame.evaluate(() => !!document.querySelector('#drawer select[data-f="hostAgent"]'));
    if (hostForm) {
      await waitDrawerSettled(frame, "Looking through", 120000);
      const box = await frame.evaluate(() => document.querySelector("#drawer [data-hostscan-box]")?.innerText || "");
      const listed = await frame.evaluate(() => document.querySelectorAll("#drawer [data-hostscan-check]").length);
      check("add", "Their ephemerals lists candidates, says none were found, or gives the host's reason", /Their ephemerals/.test(box) && (listed > 0 || /No ephemerals found in|Could not scan/.test(box)), box.slice(0, 200));
      const pickedAgent = await frame.evaluate(() => document.querySelector('#drawer select[data-f="hostAgent"]').value);
      const boxes = await frame.evaluate(() => [...document.querySelectorAll("#drawer [data-hostscan-check]")].map((c) => ({ name: c.getAttribute("data-hostscan-check"), checked: c.checked })));
      check("add", "nothing is pre-checked", boxes.every((b) => !b.checked), JSON.stringify(boxes));
      await shot("add-existing-agent");
      const optionCount = await frame.evaluate(() => document.querySelectorAll('#drawer select[data-f="hostAgent"] option').length);
      if (optionCount > 1) {
        // A closed <select> on macOS Chrome opens its menu on ArrowDown instead of stepping the value,
        // so the re-pick goes through selectOption, which fires the same change event.
        const nextValue = await frame.evaluate(() => {
          const sel = document.querySelector('#drawer select[data-f="hostAgent"]');
          return [...sel.options].map((o) => o.value).find((v) => v !== sel.value);
        });
        await frame.selectOption('#drawer select[data-f="hostAgent"]', nextValue);
        await page.waitForTimeout(300);
        const next = await frame.evaluate(() => document.querySelector('#drawer select[data-f="hostAgent"]').value);
        await waitDrawerSettled(frame, "Looking through", 120000);
        const nextBox = await frame.evaluate(() => document.querySelector("#drawer [data-hostscan-box]")?.innerText || "");
        check("add", "the checklist follows a different pick", next !== pickedAgent && /Their ephemerals/.test(nextBox) && !nextBox.includes(pickedAgent + "'s workspace"), `${pickedAgent} -> ${next}: ${nextBox.slice(0, 120)}`);
        await shot("add-existing-agent-repick");
      }
      if (opts.write) {
        // Pick the first free agent whose workspace offers a candidate.
        const agentsToTry = await frame.evaluate(() => [...document.querySelectorAll('#drawer select[data-f="hostAgent"] option')].map((o) => o.value));
        let withCandidates = null;
        for (const candidateAgent of agentsToTry) {
          await frame.selectOption('#drawer select[data-f="hostAgent"]', candidateAgent);
          await page.waitForTimeout(300);
          await waitDrawerSettled(frame, "Looking through", 120000);
          if (await frame.evaluate(() => document.querySelectorAll("#drawer [data-hostscan-check]").length)) {
            withCandidates = candidateAgent;
            break;
          }
        }
        check("add:write", "a free host agent offers at least one ephemeral", withCandidates !== null, agentsToTry.join(","));
      }
      if (opts.write && (await frame.evaluate(() => document.querySelectorAll("#drawer [data-hostscan-check]").length))) {
        const agent = await frame.evaluate(() => document.querySelector('#drawer select[data-f="hostAgent"]').value);
        const first = await frame.evaluate(() => document.querySelector("#drawer [data-hostscan-check]")?.getAttribute("data-hostscan-check"));
        await frame.focus(`#drawer [data-hostscan-check="${first}"]`);
        await page.keyboard.press("Space");
        await frame.focus("#drawer [data-save]");
        await page.keyboard.press("Enter");
        await frame.waitForFunction(() => (document.getElementById("drawer")?.innerText || "").trim() === "", null, { timeout: 30000 });
        const saved = await frame.evaluate(() => JSON.parse(JSON.stringify(window.SNAPSHOT.manifest)));
        const proposal = saved.ephemerals.find((e) => (e.skills || []).includes(first));
        check("add:write", "one save added the lead and its checked ephemeral", saved.specialists.some((s) => s.id === agent && s.source === "host") && !!proposal, `${agent} + ${first}`);
        addedLead = agent;
      } else {
        await closeDrawer(frame, "add");
      }
    } else {
      check("add", "ADD opens (Who step when no host agent is free)", (await drawerText(frame)).length > 0);
      await shot("add-who");
      await closeDrawer(frame, "add");
    }
  }

  // SCAN SKILLS for a non-coordinator lead, from that member's settings.
  const lead = addedLead ?? specialists[0];
  if (lead) {
    if (await activate(frame, `button.campmate[data-goto="/node=${encodeURIComponent(lead)}"]`, "scan-skills", `${lead}'s card`)) {
      await frame.waitForSelector("#drawer h2", { timeout: 10000 });
      await activate(frame, "#drawer .medit > summary", "scan-skills", "Edit member");
      if (await activate(frame, `#drawer [data-goto="/add=scan:${lead}"]`, "scan-skills", "Scan skills")) {
        await waitDrawerSettled(frame, "looking through|Scanning", 120000);
        const t = await drawerText(frame);
        check("scan-skills", "the scan names the lead, not the coordinator", t.includes(`Scan ${lead}'s workspace skills`), t.slice(0, 120));
        check("scan-skills", "the scan shows candidates, says none were found, or gives the host's reason", /Add checked|No named subagents found|Could not scan/.test(t), t.slice(0, 200));
        await shot("scan-skills-lead");
        await closeDrawer(frame, "scan-skills");
      }
    }
  } else {
    check("scan-skills", "a non-coordinator lead exists to scan", false, "squad has no specialists");
  }

  // DESIGN WORKFLOW opens its form; the ask is never sent in a read-only tour.
  if (await activate(frame, '[data-goto="/add=workflow"]', "workflow", "DESIGN WORKFLOW")) {
    await frame.waitForSelector("#drawer h2", { timeout: 10000 });
    const t = await drawerText(frame);
    check("workflow", "the workflow form names who designs it", t.includes(coordinatorId), t.slice(0, 120));
    const wfProjectOptions = await frame.evaluate(() => [...document.querySelectorAll('#drawer select[data-f="wfProject"] option')].map((o) => o.value));
    check("workflow", "the workflow form has a Project select that starts on Squad-wide", wfProjectOptions[0] === "", JSON.stringify(wfProjectOptions));
    await shot("workflow-design");
    await closeDrawer(frame, "workflow");
  }

  // SETTINGS: skins listed, and the active skin's tokens are what the page is painted with.
  if (await activate(frame, '[data-goto="/node=squad"]', "skins", "SETTINGS")) {
    // The skin picker sits in the collapsed Advanced block; attached is enough to read its options.
    await frame.waitForSelector('#drawer select[data-f="skin"]', { state: "attached", timeout: 10000 });
    const skinIds = await frame.evaluate(() => [...document.querySelectorAll('#drawer select[data-f="skin"] option')].map((o) => o.value));
    check("skins", "at least three skins to pick from", skinIds.filter((v) => v && v !== "__customize__").length >= 3, skinIds.join(","));
    const painted = await frame.evaluate(() => {
      const skin = window.SNAPSHOT.skin;
      const cs = getComputedStyle(document.documentElement);
      return Object.entries(skin.tokens).every(([k, v]) => cs.getPropertyValue("--" + k).trim().toLowerCase() === String(v).toLowerCase());
    });
    check("skins", "the page is painted with the active skin's tokens", painted);
    await shot("settings");
    await closeDrawer(frame, "skins");
  }

  // WELCOME: what an empty gateway shows, rendered from this page's own runtime (nothing is created).
  {
    await frame.evaluate(() => {
      window.__tourSnapshot = JSON.stringify(SNAPSHOT);
      SNAPSHOT.configured = false;
      state.welcomeMode = "";
      state.view = "#create";
      render();
      document.getElementById("view-create").hidden = false;
    });
    const welcomeText = await frame.evaluate(() => document.getElementById("view-create")?.innerText || "");
    check("welcome", "Build your squad with three choices", await frame.locator("#view-create .w-choice").count() === 3 && /Build your squad/.test(welcomeText) && /Starter squad/.test(welcomeText) && /Give your agent a squad/.test(welcomeText) && /Custom/.test(welcomeText), welcomeText.slice(0, 160));
    const created = await frame.evaluate(() => !!document.querySelector("[data-w-create]"));
    check("welcome", "Create starter squad is a button", created);
    await shot("welcome-1280");
    await uxChecks(frame, "welcome@1280", "view-create");
    await page.setViewportSize({ width: 800, height: 900 });
    await page.waitForTimeout(300);
    await shot("welcome-800");
    await uxChecks(frame, "welcome@800", "view-create");
    await page.setViewportSize({ width: 1280, height: 900 });
    await frame.evaluate(() => {
      replaceSnapshot(JSON.parse(window.__tourSnapshot));
      state.view = "#fight";
      go("#fight");
    });
    await frame.waitForSelector("#view-fight:not([hidden])", { timeout: 10000 });
  }

  // START STEP: the plan read behind START SQUAD (confirm false, nothing is created).
  if (await activate(frame, '[data-goto="/node=squad"]', "start", "SETTINGS")) {
    await frame.evaluate(() => document.querySelectorAll("#drawer details").forEach((d) => { d.open = true; }));
    const hasStart = await frame.evaluate(() => !!document.querySelector("#drawer [data-up-open]"));
    check("start", "SQUAD SETTINGS offers START SQUAD", hasStart);
    if (hasStart) {
      await frame.evaluate(() => document.querySelector("#drawer [data-up-open]").click());
      const planned = await frame.waitForSelector("#view-fight .start .srow, #view-fight .start .err", { timeout: 60000 }).then(() => true, () => false);
      check("start", "the start step lists every member", planned);
      const rows = await frame.evaluate(() => document.querySelectorAll("#view-fight .start .srow").length);
      const error = await frame.locator("#view-fight .start .err").allTextContents();
      check("start", "one row per member", rows === snap.manifest.specialists.length + 1, error.join(" ") || String(rows));
      const start = frame.locator("#view-fight .start");
      const defaults = await frame.evaluate(() => window.state.up?.plan?.creationImage);
      if (defaults) check("start", "shows the Gateway image change", (await start.innerText()).includes("pinned NVIDIA OpenClaw image"));
      await start.evaluate((node) => node.scrollIntoView({ block: "center" }));
      await shot("start-1280");
      await uxChecks(frame, "start@1280", "view-fight");
      await page.setViewportSize({ width: 800, height: 900 });
      await page.waitForTimeout(300);
      await start.evaluate((node) => node.scrollIntoView({ block: "center" }));
      await shot("start-800");
      await uxChecks(frame, "start@800", "view-fight");
      await page.setViewportSize({ width: 1280, height: 900 });
      await frame.evaluate(() => document.querySelector("#view-fight [data-up-close]")?.click());
    } else {
      await closeDrawer(frame, "start");
    }
  }

  // EPHEMERAL drawer: the model is always a <select data-f="model"> (Inherit, the host's models,
  // Custom…), the host's default model is labelled "(default)", and a pick saved here round-trips.
  const ephemeralId = await frame.evaluate(() => (window.SNAPSHOT.manifest.ephemerals[0] || {}).id || null);
  const shape = await frame.evaluate(() => window.SNAPSHOT.archetypes.find((a) => a.tier === "ephemeral")?.key);
  if (!ephemeralId && (opts.write || !shape)) {
    check("ephemeral", "the squad has an ephemeral or a shape to inspect", false);
  } else {
    const openEphemeral = async () => {
      // Discovery suggests candidates. A read-only tour can inspect an unsaved form without adding one.
      await frame.evaluate((route) => { location.hash = "#select/" + route; }, ephemeralId ? "node=" + encodeURIComponent(ephemeralId) : "add=" + encodeURIComponent(shape));
      await frame.waitForSelector('#drawer select[data-f="model"]', { timeout: 15000 }).catch(() => {});
      await frame.waitForFunction(() => !!(window.state && window.state.catalog && window.state.catalog.models), null, { timeout: 60000 }).catch(() => {});
      await page.waitForTimeout(500);
    };
    const modelOptions = () =>
      frame.evaluate(() => {
        const sel = document.querySelector('#drawer select[data-f="model"]');
        return sel ? { value: sel.value, options: [...sel.querySelectorAll("option")].map((o) => ({ value: o.value, text: o.textContent.trim(), other: o.parentElement.tagName === "OPTGROUP" })) } : null;
      });
    await openEphemeral();
    const before = await modelOptions();
    check("ephemeral", "the ephemeral drawer's model is a <select data-f=model>", !!before, ephemeralId);
    if (before) {
      const real = before.options.filter((o) => o.value !== "" && o.text !== "Custom…");
      const route = await frame.evaluate(id => window.state.live?.matrix?.routes?.[id], ephemeralId);
      check("ephemeral", "the model select labels automatic routing and offers catalog and custom choices",
        real.length >= 1 && before.options[0].value === "" &&
        (route?.model && !before.value ? before.options[0].text.includes(route.model) : !!before.options[0].text) &&
        before.options.at(-1).text === "Custom…", before.options.map((o) => o.text).join(" | "));
      const hostDefault = await frame.evaluate(() => { const m = window.state.catalog && window.state.catalog.models; return !!(m && m.ok && m.data.some((x) => x.isDefault)); });
      const labelled = before.options.some((o) => / \(default\)$/.test(o.text));
      check("ephemeral", hostDefault ? "the host's default model option ends in (default)" : "no host default model, so no option is labelled (default)", hostDefault === labelled, `hostDefault=${hostDefault} ${before.options.map((o) => o.text).join(" | ")}`);
      await shot("ephemeral-model");
      if (opts.write) {
        const pick = real.find((o) => o.value !== before.value && !/ \(default\)$/.test(o.text)) ?? real.find((o) => o.value !== before.value);
        if (!pick) {
          check("ephemeral:write", "a model other than the current one exists to pick", false, JSON.stringify(real));
        } else {
          await frame.selectOption('#drawer select[data-f="model"]', pick.value);
          await frame.focus("#drawer [data-save]");
          await page.keyboard.press("Enter");
          const closed = await frame.waitForFunction(() => (document.getElementById("drawer")?.innerText || "").trim() === "", null, { timeout: 30000 }).then(() => true, () => false);
          const saved = await frame.evaluate((id) => (window.SNAPSHOT.manifest.ephemerals.find((e) => e.id === id) || {}).model ?? null, ephemeralId);
          check("ephemeral:write", "saving a picked model stores it on the ephemeral in the manifest", closed && saved === pick.value, `picked ${pick.value}, manifest ${saved}; ${failedActionResponses.slice(-1).join("")}`);
          await openEphemeral();
          const after = await modelOptions();
          check("ephemeral:write", "re-opening the ephemeral shows the saved model selected", !!after && after.value === pick.value, after ? after.value : "no select");
          await shot("ephemeral-model-saved");
        }
      }
    }
    await closeDrawer(frame, "ephemeral");
  }
  await openView(frame, "#fight", "view-fight", "projects");

  // PROJECTS editor (squad drawer, Advanced): add a row, save, re-open shows it; then the Design
  // workflow form offers it in its Project select.
  if (opts.write && opts["project-dir"]) {
    const projectId = `tour-${Date.now().toString(36)}`;
    const openAdvanced = async () => {
      await frame.waitForSelector("#drawer [data-project-add]", { state: "attached", timeout: 10000 });
      const closedSummary = await frame.evaluate(() => !!document.querySelector("#drawer details:not([open]) > summary"));
      if (closedSummary) await activate(frame, "#drawer details:not([open]) > summary", "projects", "Advanced");
      await frame.evaluate(() => document.querySelectorAll("#drawer details").forEach((d) => { d.open = true; }));
    };
    if (await activate(frame, '[data-goto="/node=squad"]', "projects", "SETTINGS")) {
      await openAdvanced();
      const rowsBefore = await frame.evaluate(() => document.querySelectorAll("#drawer [data-project-row]").length);
      await activate(frame, "#drawer [data-project-add]", "projects", "Add project");
      await frame.evaluate(() => document.querySelectorAll("#drawer details").forEach((d) => { d.open = true; }));
      const rowsAfter = await frame.evaluate(() => document.querySelectorAll("#drawer [data-project-row]").length);
      check("projects", "Add project appends one row", rowsAfter === rowsBefore + 1, `${rowsBefore} -> ${rowsAfter}`);
      const lastRow = "#drawer [data-project-row]:last-of-type";
      await frame.fill(`${lastRow} input[aria-label="Project id"]`, projectId);
      await frame.fill(`${lastRow} input[aria-label="Project name"]`, "Tour project");
      // BROWSE on the new row's path: a typed missing folder is flagged on blur, then the in-panel
      // folder browser opens on the parent, enters the project folder and "Use this folder" fills the input.
      const pathInput = `${lastRow} input[aria-label="Project path"]`;
      const browseKey = await frame.evaluate((sel) => document.querySelector(sel)?.getAttribute("data-browse") || "", `${lastRow} [data-browse]`);
      check("projects:browse", "the new project row has a Browse button", browseKey.startsWith("projPath_"), browseKey);
      const browseButton = `[data-browse="${browseKey}"]`;
      const hintText = () => frame.evaluate((k) => document.querySelector(`#drawer [data-dir-hint="${k}"]`)?.textContent || "", browseKey);
      await frame.fill(pathInput, path.join(opts["project-dir"], "no-such-dir-xyz"));
      await frame.focus(pathInput);
      await page.keyboard.press("Tab");
      const flagged = await frame.waitForFunction((k) => /folder not found/.test(document.querySelector(`#drawer [data-dir-hint="${k}"]`)?.textContent || ""), browseKey, { timeout: 30000 }).then(() => true, () => false);
      check("projects:browse", "a typed folder that does not exist is flagged \"folder not found\" on blur", flagged, await hintText());
      await frame.fill(pathInput, path.dirname(opts["project-dir"]));
      const dialogReady = () => frame.waitForFunction(() => !!document.querySelector('#browse [data-bf="path"]')?.value && document.querySelector("#browse .browse-load")?.hasAttribute("hidden"), null, { timeout: 30000 }).then(() => true, () => false);
      if (await tabTo(frame, "return el.matches && el.matches(arg);", browseButton, 80)) {
        await page.keyboard.press("Enter");
        check("projects:browse", "Browse opens the folder browser listing the folders", await dialogReady());
        const focusIn = await frame.evaluate(() => !!document.activeElement?.closest("#browse"));
        check("projects:browse", "opening Browse puts keyboard focus inside the browser", focusIn);
        const startedAt = await frame.evaluate(() => document.querySelector('#browse [data-bf="path"]')?.value || "");
        check("projects:browse", "the browser starts at the input's folder", startedAt === path.dirname(opts["project-dir"]), startedAt);
        if (await tabTo(frame, "return el.getAttribute && el.getAttribute('data-browse-enter') === arg;", opts["project-dir"], 80)) {
          await page.keyboard.press("Enter");
          const entered = await frame.waitForFunction((want) => document.querySelector('#browse [data-bf="path"]')?.value === want && document.querySelector("#browse .browse-load")?.hasAttribute("hidden"), opts["project-dir"], { timeout: 30000 }).then(() => true, () => false);
          check("projects:browse", "Enter on a folder row enters that folder", entered);
        } else {
          check("projects:browse", "the project folder is listed in its parent", false, "no row for the project folder");
        }
        await shot("browse");
        if (await tabTo(frame, "return el.matches && el.matches(arg);", "[data-browse-use]", 80)) {
          await page.keyboard.press("Enter");
          const filled = await frame.waitForFunction(([sel, want]) => !document.getElementById("browse")?.innerHTML && document.querySelector(sel)?.value === want, [pathInput, opts["project-dir"]], { timeout: 30000 }).then(() => true, () => false);
          check("projects:browse", "Use this folder fills the path input and closes the browser", filled, await frame.evaluate((sel) => document.querySelector(sel)?.value, pathInput));
          const exists = await frame.waitForFunction((k) => /^exists$/.test(document.querySelector(`#drawer [data-dir-hint="${k}"]`)?.textContent || ""), browseKey, { timeout: 30000 }).then(() => true, () => false);
          check("projects:browse", "the filled folder is marked \"exists\"", exists, await hintText());
        }
        const refocused = await frame.evaluate((sel) => document.activeElement?.matches?.(sel) || false, browseButton);
        check("projects:browse", "closing Browse returns focus to its button", refocused);
        await page.keyboard.press("Enter");
        const reopened = await dialogReady();
        await page.keyboard.press("Escape");
        const escaped = await frame.waitForFunction(() => !document.getElementById("browse")?.innerHTML, null, { timeout: 10000 }).then(() => true, () => false);
        check("projects:browse", "Escape closes the browser", reopened && escaped);
      } else {
        check("projects:browse", "Browse reachable by Tab", false);
      }
      if ((await frame.inputValue(pathInput)) !== opts["project-dir"]) await frame.fill(pathInput, opts["project-dir"]);
      await shot("projects-editor-filled");
      await frame.focus("#drawer [data-save]");
      await page.keyboard.press("Enter");
      const closed = await frame.waitForFunction(() => (document.getElementById("drawer")?.innerText || "").trim() === "", null, { timeout: 30000 }).then(() => true, () => false);
      const saved = await frame.evaluate((id) => (window.SNAPSHOT.manifest.projects || []).find((p) => p.id === id) || null, projectId);
      check("projects", "saving the squad drawer stores the project in the manifest", closed && !!saved && saved.path === opts["project-dir"], `${JSON.stringify(saved)}; ${failedActionResponses.slice(-1).join("")}`);
      if (await activate(frame, '[data-goto="/node=squad"]', "projects", "SETTINGS (re-open)")) {
        await openAdvanced();
        const rows = await frame.evaluate(() => [...document.querySelectorAll("#drawer [data-project-row]")].map((r) => [...r.querySelectorAll("input")].map((i) => i.value)));
        check("projects", "re-opening SETTINGS shows the saved project row", rows.some((r) => r[0] === projectId && r[2] === opts["project-dir"]), JSON.stringify(rows));
        await shot("projects-editor");
        await closeDrawer(frame, "projects");
      }
      if (await activate(frame, '[data-goto="/add=workflow"]', "workflow:project", "DESIGN WORKFLOW")) {
        await frame.waitForSelector("#drawer h2", { timeout: 10000 });
        const options = await frame.evaluate(() => [...document.querySelectorAll('#drawer select[data-f="wfProject"] option')].map((o) => o.value));
        check("workflow:project", "the Design workflow Project select lists the saved project", options.includes(projectId), JSON.stringify(options));
        await shot("workflow-design-project");
        await closeDrawer(frame, "workflow:project");
      }
    }
  }


  frame = await runPhase9Checks({
    frame,
    page,
    opts,
    p9,
    squadId,
    squadSwitcher,
    coordinatorId,
    specialists,
    check,
    harness,
    setConfigWriteUntil: (ts) => { configWriteUntil = ts; },
    getFirstLiveMs: () => firstLiveMs,
  });

  check("console", "no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 5).join(" | "));
  if (reloadWindowErrors.length) console.log(`tour: ${reloadWindowErrors.length} console error(s) inside the 20s plugin-reload window after a config write: ${reloadWindowErrors[0]}`);
} catch (error) {
  check("run", "tour completed", false, error && error.stack ? error.stack : error);
  await shot("crash").catch(() => {});
} finally {
  check("guard", opts.write ? "writes allowed (--write)" : "no write reached the plugin's routes", opts.write || blockedWrites.length === 0, blockedWrites.join(" | "));
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
writeFileSync(
  path.join(out, "report.json"),
  JSON.stringify({ at: new Date().toISOString(), url: opts.url.replace(/#(token|bootstrapToken)=.*/, "#$1=<redacted>"), write: opts.write, blockedWrites, otherWrites, passed: results.length - failed.length, failed: failed.length, results }, null, 2),
);
console.log(`tour: ${results.length - failed.length}/${results.length} checks passed, report ${path.join(out, "report.json")}`);
process.exit(failed.length ? 1 : 0);
