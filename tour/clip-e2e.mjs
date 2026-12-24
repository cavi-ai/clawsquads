// Drives the ClawClip popup in Chrome for Testing against a rig gateway, then the Library view. Exit status is the verdict.
//   pnpm exec node tour/clip-e2e.mjs --base <url> --token-file <file> --squad <id> --state <dir> --out <dir>
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { createTourHarness } from "./lib/harness.mjs";

const OPTIONS = ["base", "token-file", "squad", "state", "out"];
const { values: opt } = parseArgs({ options: Object.fromEntries(OPTIONS.map((name) => [name, { type: "string" }])) });
const missing = OPTIONS.filter((name) => !opt[name]);
if (missing.length) {
  console.error("clip-e2e: missing --" + missing.join(", --"));
  process.exit(2);
}
const stateDir = path.resolve(opt.state);
const gateway = new URL(opt.base);
if (gateway.protocol !== "http:" || gateway.hostname !== "127.0.0.1") {
  throw new Error("Use the HTTP loopback address of the isolated Gateway.");
}
opt.base = gateway.origin;
const TOKEN = fs.readFileSync(opt["token-file"], "utf8").trim();
const out = path.resolve(opt.out);
const work = path.dirname(out);
const source = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "clawclip");
const extension = path.join(work, "clawclip");
const squad = JSON.parse(fs.readFileSync(path.join(stateDir, "squads", opt.squad, "squad.json"), "utf8"));
const clipsDir = path.join(squad.sharedDir, "clips");
const relShared = path.relative(fs.realpathSync(stateDir), fs.realpathSync(squad.sharedDir));
if (!relShared || relShared === ".." || relShared.startsWith(".." + path.sep) || path.isAbsolute(relShared)) {
  throw new Error("The fixture squad's shared folder must be inside the isolated state directory.");
}
fs.mkdirSync(out, { recursive: true });

const articleServer = createServer((request, response) => {
  if (new URL(request.url, "http://127.0.0.1").pathname === "/picture.svg") {
    response.writeHead(200, { "Content-Type": "image/svg+xml", "Access-Control-Allow-Origin": "*" });
    response.end('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="#2b6777"/></svg>');
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(`<!doctype html><title>Field notes</title>
  <article hidden>This hidden template is longer than it needs to be, to keep it from accidentally winning the article selection just because of the length of its contents. It must remain excluded even when it precedes the real page content.</article>
  <main>
    <h1>Field notes</h1>
    <p id="quote">The recorder documents each observation carefully so later readers can compare the results with the original notes and identify what changed.</p>
    <p>The morning exercise recorded the temperature, the direction of the wind, and a rough sketch of the route. The participants filed their notes alongside the map for the next group.</p>
    <p hidden><a href="/hidden-menu">Hidden menu</a></p>
    <details><summary>More</summary><p><a href="/closed-details">Closed disclosure</a></p></details>
    <span style="user-select: none"><a href="/edit-link">Edit</a></span>
    <pre><code>first<span hidden>HIDDEN_BLOCK</span>
  second</code></pre>
    <p><code>inline<span aria-hidden="true">HIDDEN_INLINE</span></code></p>
    <img src="/picture.svg" alt="Field sketch">
  </main>`);
});
await new Promise((resolve, reject) => articleServer.once("error", reject).listen(0, "127.0.0.1", resolve));
const articleHost = "clip-fixture.test";
const ARTICLE = "http://" + articleHost + "/article";

const report = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const squash = (text) => text.replace(/\s+/g, " ").trim();
const plain = (md) => squash(md.replace(/!?\[((?:\\.|\[[^\]]*\]|[^\]])*)\]\((?:\([^()]*\)|[^()])*\)/g, "$1").replace(/[*\x60]/g, ""));
const withoutAddresses = (text) => squash(text.replace(/ \(https?:\/\/(?:\([^()\s]*\)|[^()\s])*\)/g, ""));
const need = (ok, detail) => { if (!ok) throw new Error(detail); };

async function check(id, name, body) {
  let entry;
  try { entry = { id, name, ok: true, detail: await body() }; }
  catch (error) { entry = { id, name, ok: false, detail: String(error.message).slice(0, 1500) }; }
  report.push(entry);
  fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log((entry.ok ? "PASS " : "FAIL ") + id + " " + name + ": " + entry.detail);
}

async function until(read, label, timeout = 30000) {
  const end = Date.now() + timeout;
  let last;
  for (;;) {
    try { last = await read(); if (last) return last; } catch (error) { last = error.message; }
    if (Date.now() > end) throw new Error("timed out waiting for " + label + " (last: " + last + ")");
    await sleep(150);
  }
}

function tree(dir, prefix = "") {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? tree(path.join(dir, entry.name), prefix + entry.name + "/") : [prefix + entry.name]).sort();
}
const saved = () => tree(clipsDir).filter((name) => name !== ".index.json");

function cards() {
  const run = spawnSync("openclaw", ["workboard", "list", "--board", opt.squad, "--json"], {
    encoding: "utf8",
    env: { ...process.env, OPENCLAW_STATE_DIR: stateDir, OPENCLAW_CONFIG_PATH: path.join(stateDir, "openclaw.json"), OPENCLAW_GATEWAY_TOKEN: TOKEN },
  });
  need(run.status === 0, "workboard list exited " + run.status);
  return JSON.parse(run.stdout.slice(run.stdout.indexOf("{"))).cards;
}

function note(file) {
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
  const field = (key) => {
    const line = head.split("\n").find((l) => l.startsWith(key + ":"));
    if (!line) return undefined;
    const value = line.slice(key.length + 1).trim();
    try { return JSON.parse(value); } catch { return value; }
  };
  return { field, body: body.replace(/^\n+/, "") };
}

const id = [...createHash("sha256").update(extension).digest("hex").slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
let context, bs, article, popup;

async function popupTarget() {
  const { targetInfos } = await bs.send("Target.getTargets", { filter: [{}] });
  return targetInfos.find((t) => t.type === "page" && t.url.startsWith("chrome-extension://" + id + "/popup.html"));
}

async function closePopup() {
  const target = await popupTarget();
  if (target) await bs.send("Target.closeTarget", { targetId: target.targetId });
  await until(async () => !(await popupTarget()), "the popup to close");
  popup = undefined;
}

async function openPopup() {
  await article.bringToFront();
  const { targetInfos } = await bs.send("Target.getTargets", { filter: [{ type: "tab" }] });
  const tab = targetInfos.find((t) => t.url === article.url());
  need(tab, "no tab target for " + article.url());
  await bs.send("Extensions.triggerAction", { id, targetId: tab.targetId });
  const target = await until(popupTarget, "the popup");
  const { sessionId } = await bs.send("Target.attachToTarget", { targetId: target.targetId, flatten: false });
  const pending = new Map();
  let seq = 0;
  bs.on("Target.receivedMessageFromTarget", (event) => {
    if (event.sessionId !== sessionId) return;
    const message = JSON.parse(event.message);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++seq;
    const timer = setTimeout(() => reject(new Error("no reply to " + method)), 15000);
    pending.set(n, (m) => { clearTimeout(timer); if (m.error) reject(new Error(method + ": " + m.error.message)); else resolve(m.result); });
    bs.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id: n, method, params }) }).catch(reject);
  });
  const run = async (fn, ...args) => {
    const r = await send("Runtime.evaluate", { expression: "(" + fn + ")(..." + JSON.stringify(args) + ")", awaitPromise: true, returnByValue: true });
    need(!r.exceptionDetails, r.exceptionDetails?.exception?.description ?? "popup script failed");
    return r.result.value;
  };
  const click = async (selector) => {
    const at = await run((s) => {
      const el = document.querySelector(s);
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, selector);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
  };
  const type = async (selector, text) => {
    await click(selector);
    need(await run((s) => document.activeElement === document.querySelector(s), selector), "the click did not focus " + selector);
    await run((s) => document.querySelector(s).select(), selector);
    await send("Input.insertText", { text });
    need((await run((s) => document.querySelector(s).value.length, selector)) === text.length, "typed text did not reach " + selector);
  };
  const state = () => run(() => {
    const q = (s) => document.getElementById(s);
    return {
      setup: !q("setup").hidden, clip: !q("clip").hidden, squads: [...q("squad").options].map((o) => o.value), squad: q("squad").value,
      title: q("title").value, only: { disabled: q("selectionOnly").disabled, checked: q("selectionOnly").checked }, ingest: q("ingest").checked,
      media: [...q("media").querySelectorAll("label span:not(.size)")].map((s) => s.textContent), result: q("result").textContent,
    };
  });
  const shot = async (name) => fs.writeFileSync(path.join(out, name + ".png"), Buffer.from((await send("Page.captureScreenshot")).data, "base64"));
  const statusInView = () => run(() => {
    const r = document.getElementById("result").getBoundingClientRect();
    return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight;
  });
  const settled = () => until(async () => { const s = await state(); return s.clip && s.title && s.result === "" && s; }, "the clip form with the page read");
  const status = (label) => until(async () => { const s = await state(); return s.result && !/^(Clipping|Reading the page)\.\.\.$/.test(s.result) && s.result; }, label, 60000);
  popup = { click, type, state, shot, settled, status, statusInView };
  await until(async () => { const s = await state(); return s.setup || s.clip; }, "a popup form");
  return popup;
}

async function connect(token) {
  await popup.type("#gateway", opt.base);
  await popup.type("#token", token);
  await popup.click("#setup button[type=submit]");
}

async function clipPicture() {
  const media = (await popup.state()).media;
  need(media.length > 0, "no media listed");
  await popup.click("#media input");
  await popup.type("#tags", "e2e, clip");
  await popup.click("#go");
  return { label: media[0], status: await popup.status("the clip status") };
}

async function article_(address) {
  if (await popupTarget()) await closePopup();
  await article.goto(address, { waitUntil: "load", timeout: 45000 });
}

const first = {};
const second = {};

try {
  await check("A", "Throwaway copy", async () => {
    fs.cpSync(source, extension, { recursive: true, force: true });
    const manifest = JSON.parse(fs.readFileSync(path.join(source, "manifest.json"), "utf8"));
    fs.writeFileSync(path.join(extension, "manifest.json"), JSON.stringify({ ...manifest, host_permissions: [opt.base + "/*"] }, null, 2) + "\n");
    const files = tree(source);
    need(same(files, tree(extension)), "file lists differ");
    const differ = files.filter((f) => !fs.readFileSync(path.join(source, f)).equals(fs.readFileSync(path.join(extension, f))));
    need(same(differ, ["manifest.json"]), "differing files: " + differ.join(", "));
    const { host_permissions, ...rest } = JSON.parse(fs.readFileSync(path.join(extension, "manifest.json"), "utf8"));
    need(same(rest, manifest), "manifests differ beyond host_permissions");
    return files.length + " files, only manifest.json differs, by host_permissions " + JSON.stringify(host_permissions);
  });

  context = await chromium.launchPersistentContext(path.join(work, "profile-" + Date.now()), {
    channel: "chromium", headless: true, viewport: { width: 1280, height: 900 },
    args: [
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
      "--enable-unsafe-extension-debugging",
      "--no-proxy-server",
      "--host-resolver-rules=MAP " + articleHost + " 127.0.0.1:" + articleServer.address().port,
    ],
  });
  bs = await context.browser().newBrowserCDPSession();
  article = context.pages()[0] ?? (await context.newPage());

  await check("B", "First run", async () => {
    await article_(ARTICLE);
    await openPopup();
    need((await popup.state()).setup, "the setup form is not shown");
    await popup.shot("popup-b-setup");
    await connect(TOKEN);
    const s = await popup.settled();
    await popup.shot("popup-b-clip-form");
    const title = await article.title();
    need(s.squads.includes(opt.squad), "squads: " + s.squads.join(", "));
    need(s.title === title, "title " + s.title + " is not " + title);
    need(s.only.disabled, "Selection only is enabled without a selection");
    return "squads " + s.squads.join(", ") + "; title " + s.title + "; Selection only disabled; real mouse and text input";
  });

  await check("C", "Wrong token", async () => {
    await popup.click("#reset");
    await until(async () => (await popup.state()).setup, "the setup form");
    await connect("wrong-token");
    const refused = await popup.status("the refusal");
    await popup.shot("popup-c-refused");
    await popup.click("#reset");
    await until(async () => (await popup.state()).setup, "the setup form");
    await connect(TOKEN);
    const s = await popup.settled();
    await popup.shot("popup-c-restored");
    need(refused === "Gateway answered 401 for the squad list.", "status: " + refused);
    need(s.clip && s.squads.includes(opt.squad), "the clip form did not come back");
    return refused + " Then the right token restored the clip form";
  });

  await check("D", "Clip with a picture", async () => {
    const title = await article.title();
    const { label, status } = await clipPicture();
    await popup.shot("popup-d-saved");
    const match = /^Saved (clips\/[^/]+\.md) - card (\S+)$/.exec(status);
    need(match, "status: " + status);
    need(await popup.statusInView(), "the popup cuts the status line off");
    Object.assign(first, { rel: match[1], path: path.join(squad.sharedDir, match[1]), card: match[2], title });
    need(path.dirname(fs.realpathSync(first.path)) === fs.realpathSync(clipsDir), "saved outside clips/: " + first.path);
    const { field, body } = note(first.path);
    first.clippedAt = field("clippedAt");
    const name = label.replace(/^image: /, "");
    const picture = await article.evaluate((n) => [...document.images].map((i) => i.currentSrc || i.src)
      .find((u) => { try { return decodeURIComponent(new URL(u).pathname.split("/").pop()).slice(0, 100) === n; } catch { return false; } }), name);
    need(field("url") === ARTICLE, "url: " + field("url"));
    need(field("title") === title, "title: " + field("title"));
    need(same(field("tags"), ["e2e", "clip"]), "tags: " + JSON.stringify(field("tags")));
    need(picture && same(field("media"), [picture]), "media: " + JSON.stringify(field("media")) + " expected " + picture);
    const files = field("mediaFiles");
    need(Array.isArray(files) && files.length === 1, "mediaFiles: " + JSON.stringify(files));
    const slug = path.basename(first.path, ".md");
    const file = path.basename(files[0]);
    need(files[0] === "media/" + slug + "/" + file, "mediaFiles path: " + files[0]);
    const bytes = fs.statSync(path.join(clipsDir, files[0])).size;
    need(bytes > 0, files[0] + " is empty");
    need(body.includes("![" + file + "](" + files[0] + ")"), "the body does not embed " + files[0]);
    const unseen = await article.evaluate(() => {
      const root = document.querySelector("main");
      const kept = (a) => {
        if (!a.checkVisibility({ visibilityProperty: true }) || a.closest('[aria-hidden="true"]')) return false;
        for (let el = a; el !== root; el = el.parentElement) if (getComputedStyle(el).userSelect === "none") return false;
        return true;
      };
      const links = [...root.querySelectorAll("a[href]")].filter((a) => /^https?:/.test(a.href));
      const shown = new Set(links.filter(kept).map((a) => a.href));
      return [...new Set(links.map((a) => a.href))].filter((href) => !shown.has(href));
    });
    need(unseen.length > 0, "the page has no hidden or unselectable link");
    const leaked = unseen.filter((href) => body.includes("](" + href + ")"));
    need(leaked.length === 0, leaked.length + " links the page hides or marks unselectable are in the note: " + leaked.slice(0, 3).join(", "));
    need(body.includes("first\n  second") && body.includes("`inline`"), "visible code was not saved");
    need(!/HIDDEN_(?:BLOCK|INLINE)/.test(body), "hidden code was saved");
    const mine = cards().filter((c) => c.title === "Ingest clip: " + title);
    need(mine.length === 1 && mine[0].agentId === squad.coordinator.id, "cards: " + JSON.stringify(mine.map((c) => [c.title, c.agentId])));
    return status + "; " + files[0] + " " + bytes + " bytes; one card for " + mine[0].agentId + "; " + unseen.length + " hidden or unselectable links left out";
  });

  const repeat = async (shotName) => {
    const before = { files: saved(), cards: cards().length };
    await openPopup();
    const s = await popup.state();
    need(s.clip && !s.setup, "the clip form did not show at once");
    await popup.settled();
    need((await popup.state()).squad === opt.squad, "selected squad: " + (await popup.state()).squad);
    const { status } = await clipPicture();
    await popup.shot(shotName);
    const after = { files: saved(), cards: cards().length };
    const added = after.files.filter((f) => !before.files.includes(f));
    need(status === "Already clipped: " + first.rel, "status: " + status + "; new files: " + JSON.stringify(added));
    need(same(before, after), "changed: " + JSON.stringify(added) + ", cards " + before.cards + " to " + after.cards);
    return status + "; " + after.files.length + " files and " + after.cards + " cards, unchanged";
  };

  await check("E", "Same clip again", async () => {
    need(first.path, "needs the clip from D");
    await closePopup();
    return repeat("popup-e-repeat");
  });

  await check("F", "Tracking link", async () => {
    need(first.path, "needs the clip from D");
    await article_(ARTICLE + "?utm_source=e2e");
    need(article.url() === ARTICLE + "?utm_source=e2e", "address: " + article.url());
    return repeat("popup-f-tracking");
  });

  await check("G", "Selection only", async () => {
    await article_(ARTICLE);
    const selected = squash(await article.evaluate(() => {
      const p = document.getElementById("quote");
      getSelection().selectAllChildren(p);
      return p.textContent;
    }));
    const before = cards().length;
    await openPopup();
    const s = await popup.settled();
    await popup.shot("popup-g-selection");
    need(!s.only.disabled && s.only.checked, "Selection only: " + JSON.stringify(s.only));
    need(s.ingest, "Create ingest card was not ticked at first");
    await popup.click("#ingest");
    need(!(await popup.state()).ingest, "Create ingest card stayed ticked");
    await popup.click("#go");
    const status = await popup.status("the clip status");
    await popup.shot("popup-g-saved");
    const match = /^Saved (clips\/[^/]+\.md) - no card$/.exec(status);
    need(match, "status: " + status);
    Object.assign(second, { path: path.join(squad.sharedDir, match[1]), title: s.title, selected });
    const quote = [];
    for (const line of note(second.path).body.split("\n")) { if (!line.startsWith(">")) break; quote.push(line.replace(/^> ?/, "")); }
    second.quote = plain(quote.join("\n"));
    need(second.quote === selected, "quote: " + second.quote.slice(0, 300) + " | selected: " + selected.slice(0, 300));
    const after = cards().length;
    need(after === before, "cards " + before + " to " + after);
    await closePopup();
    await openPopup();
    const reopened = await popup.settled();
    await popup.shot("popup-g-reopened");
    need(!reopened.ingest, "Create ingest card is ticked again after reopening");
    await closePopup();
    return status + "; quote of " + selected.length + " characters; " + after + " cards, unchanged; still unticked after reopening";
  });

  const clipper = { name: "reference-clipper.md" };
  fs.writeFileSync(path.join(clipsDir, clipper.name), '---\ntitle: "Reference page"\nsource: "https://example.test/reference"\n---\n\nAn example captured by another clipper.\n', { flag: "wx" });
  Object.assign(clipper, { title: note(path.join(clipsDir, clipper.name)).field("title"), source: note(path.join(clipsDir, clipper.name)).field("source") });

  const page = await context.newPage();
  const { pluginFrame, shot } = createTourHarness({ page, out });
  const row = (frame, name) => frame.locator('#view-library [data-lib-item="file:clips/' + name + '"]');
  const open = async (frame, name) => {
    await row(frame, name).click();
    await frame.waitForFunction((n) => document.querySelector("#lib-rail .lib-breadcrumb code")?.textContent === "clips/" + n && document.querySelector("#lib-rail .lib-doc"), name, { timeout: 20000 });
    return frame.evaluate(() => {
      const rail = document.getElementById("lib-rail");
      const bar = rail.querySelector(".lib-meta-bar");
      const doc = rail.querySelector(".lib-doc");
      return {
        above: !!bar && !!(bar.compareDocumentPosition(doc) & Node.DOCUMENT_POSITION_FOLLOWING), source: bar?.querySelector(".lib-source-url")?.textContent,
        chips: [...(bar?.querySelectorAll(".chip") ?? [])].map((c) => c.textContent), send: bar?.querySelector("[data-clip-send]")?.textContent,
        text: doc.innerText, quotes: [...doc.querySelectorAll("blockquote")].map((b) => b.textContent),
      };
    });
  };
  let frame;

  await check("H", "Library", async () => {
    await page.goto(opt.base + "/plugin?plugin=clawsquads&id=clawsquads#token=" + TOKEN);
    frame = await pluginFrame();
    await frame.locator('nav.views a[href="#library"]').first().click();
    const chip = frame.locator('#view-library [data-lib-type="clip"]');
    await chip.waitFor({ timeout: 30000 });
    await until(async () => (await chip.locator("b").textContent()) !== "0", "the Clips count");
    await chip.click();
    const count = await chip.locator("b").textContent();
    const rows = await frame.locator("#view-library [data-lib-item]").evaluateAll((els) => els.map((el) => [el.getAttribute("data-lib-item"), el.textContent]));
    await shot("library-h-clips");
    need(count === "3" && rows.length === 3, "Clips " + count + ", rows " + JSON.stringify(rows));
    const line = await frame.locator("#view-library .lib-status-bar .dim").textContent();
    need(line.includes(" · 3 clips · "), "count line: " + line);
    need(first.path && second.path, "needs the clips from D and G");
    for (const clip of [first, second]) {
      const text = rows.find(([key]) => key === "file:clips/" + path.basename(clip.path))?.[1];
      need(text?.includes(clip.title), "row of " + path.basename(clip.path) + ": " + text);
    }
    const d = await open(frame, path.basename(first.path));
    await shot("library-h-picture-clip");
    need(d.above && d.source === ARTICLE, "source: " + d.source);
    for (const chipText of ["Clipped " + first.clippedAt.slice(0, 10), "e2e", "clip"]) need(d.chips.includes(chipText), "chips: " + d.chips.join(", "));
    need(!/^---|^(clippedAt|hash|mediaFiles|sourceKind): /m.test(d.text), "front matter in the text: " + d.text.slice(0, 200));
    const g = await open(frame, path.basename(second.path));
    await shot("library-h-selection-clip");
    need(g.quotes.some((q) => withoutAddresses(q) === second.selected), "blockquotes: " + JSON.stringify(g.quotes).slice(0, 600));
    return line + "; " + d.source + "; " + d.chips.join(", ") + "; the selection is in a blockquote";
  });

  await check("I", "Web Clipper note", async () => {
    need(frame, "needs the Library from H");
    const text = await row(frame, clipper.name).textContent();
    need(text.includes(clipper.title), "row: " + text);
    const reader = await open(frame, clipper.name);
    await shot("library-i-before");
    need(/^Send to \S/.test(reader.send ?? ""), "button: " + reader.send);
    const before = { files: saved(), cards: cards() };
    const press = async (want) => {
      await frame.locator("#lib-rail [data-clip-send]").click();
      return until(async () => {
        const said = await frame.evaluate(() => document.querySelector("#lib-rail .lib-meta-bar [role=status], #lib-rail .lib-meta-bar [role=alert]")?.textContent ?? "");
        return said.startsWith(want) && said;
      }, want);
    };
    const saidFirst = await press("Saved as a squad clip");
    await shot("library-i-sent");
    const middle = { files: saved(), cards: cards() };
    const added = middle.files.filter((f) => !before.files.includes(f));
    need(added.length === 1 && added[0].endsWith(".md"), "new files: " + JSON.stringify(added));
    const written = note(path.join(clipsDir, added[0]));
    need(written.field("hash") && new URL(written.field("url")).href === new URL(clipper.source).href, "new note url: " + written.field("url"));
    const fresh = middle.cards.filter((c) => !before.cards.some((b) => b.id === c.id));
    need(fresh.length === 1 && fresh[0].title === "Ingest clip: " + clipper.title && fresh[0].agentId === squad.coordinator.id, "new cards: " + JSON.stringify(fresh.map((c) => [c.title, c.agentId])));
    const saidAgain = await press("Already a squad clip");
    await shot("library-i-again");
    need(same(saved(), middle.files), "a file was added by the second press");
    need(cards().length === middle.cards.length, "a card was added by the second press");
    return clipper.title + "; " + reader.send + "; " + saidFirst + "; " + added[0] + "; " + saidAgain;
  });
} finally {
  await context?.close();
  await new Promise((resolve) => articleServer.close(resolve));
}
process.exitCode = report.length === 9 && report.every((entry) => entry.ok) ? 0 : 1;
