import path from "node:path";

export function createTourHarness({ page, out, check }) {
  let tabLeftFrame = "";

async function pluginFrame() {
  for (let i = 0; i < 80; i++) {
    const f = page.frames().find((fr) => fr.url().includes("/plugins/clawsquads/panel"));
    if (f) {
      try {
        await f.waitForSelector("nav.views", { timeout: 3000 });
        return f;
      } catch {}
    }
    await page.waitForTimeout(500);
  }
  throw new Error("the plugin frame never rendered nav.views");
}

async function shot(name) {
  await page.screenshot({ path: path.join(out, `${name}.png`) });
}

/** Tab from wherever focus is until `predicate` (run in the frame) holds for document.activeElement.
 * Stops as soon as Tab moves focus out of the plugin frame into the host page: walking the host's own
 * controls says nothing about the panel, and a host with many controls would exhaust `max` there. */
async function tabTo(frame, predicateSource, arg, max = 80) {
  tabLeftFrame = "";
  for (let i = 0; i < max; i++) {
    const hit = await frame.evaluate(
      ([src, a]) => {
        const el = document.activeElement;
        return !!el && new Function("el", "arg", src)(el, a);
      },
      [predicateSource, arg],
    );
    if (hit) return true;
    await page.keyboard.press("Tab");
    if (!(await frame.evaluate(() => document.hasFocus()))) {
      const host = await page.evaluate(() => {
        const el = document.activeElement;
        return el ? el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : "") : "none";
      });
      tabLeftFrame = `Tab left the plugin frame after ${i + 1} presses; focus is on the host's ${host}`;
      return false;
    }
  }
  return false;
}

/** Puts focus at the very start of the plugin frame's document, so the next Tab lands on the panel's
 * first stop. It focuses the element that hosts `frame` (not whichever iframe the host page lists
 * first), then a non-tabbable marker at the top of the frame body. blur() alone is not enough: the
 * browser keeps tabbing from where the blurred control sat, so after any interaction deep in a view the
 * next Tab would run out of the frame into the host page and only wrap back to the nav after crossing
 * every host control (more than the Tab budget on a host with many). */
async function focusFrameStart(frame) {
  const owner = await frame.frameElement();
  await owner.focus();
  await owner.dispose();
  await frame.evaluate(() => {
    let start = document.getElementById("tour-start");
    if (!start) {
      start = document.createElement("span");
      start.id = "tour-start";
      start.tabIndex = -1;
      document.body.prepend(start);
    }
    start.focus();
  });
}

/** The generic UX checks every view gets: visible text, no horizontal overflow at the current width,
 * every visible control reachable by Tab, and a visible focus indicator on each one reached. */
async function uxChecks(frame, step, viewId) {
  const text = await frame.evaluate((id) => (document.getElementById(id)?.innerText || "").trim().length, viewId);
  check(step, "view renders text, not blank", text > 0, `${text} chars`);
  const overflow = await frame.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  // A failure names the widest elements poking past the right edge, shallowest first, so the owner
  // of the width is in the report and not just the pixel count.
  const pokers = overflow <= 1 ? [] : await frame.evaluate(() => {
    const edge = document.documentElement.clientWidth;
    return [...document.querySelectorAll("body *")]
      .filter((el) => el.getBoundingClientRect().right > edge + 1 && el.getBoundingClientRect().width > 0)
      .slice(0, 8)
      .map((el) => `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : ""} w=${Math.round(el.getBoundingClientRect().width)} ${getComputedStyle(el.parentElement).display}`);
  });
  check(step, "no horizontal overflow", overflow <= 1, `${overflow}px${pokers.length ? " | " + pokers.join(" | ") : ""}`);
  // Text wider than its own box (a clipped grid cell, a label run into its neighbour) never moves
  // the page's scrollWidth, so the page-level check above cannot see it.
  const spills = await frame.evaluate((id) => {
    const view = document.getElementById(id);
    return [...view.querySelectorAll("label, span, button, a, h2, h3, p, td, th")]
      .filter((el) => {
        const cs = getComputedStyle(el);
        if (cs.display === "inline" || cs.overflowX !== "visible" || el.getBoundingClientRect().width === 0) return false;
        if (el.scrollWidth <= el.clientWidth + 1) return false;
        // Pseudo-element glows, emotes and map captions intentionally extend past their icons.
        // Check the actual text in its own box. Positioned captions are measured separately.
        const box = el.getBoundingClientRect();
        return [...el.childNodes].some((node) => {
          if (node.nodeType !== Node.TEXT_NODE || !node.textContent.trim()) return false;
          const range = document.createRange();
          range.selectNodeContents(node);
          return [...range.getClientRects()].some((r) => r.right > box.right + 1 || r.left < box.left - 1);
        });
      })
      .map((el) => `${el.tagName.toLowerCase()} "${(el.innerText || "").trim().replace(/\s+/g, " ").slice(0, 30)}" ${el.scrollWidth}>${el.clientWidth}`);
  }, viewId);
  check(step, "no text spills out of its box", spills.length === 0, spills.slice(0, 6).join(" | "));
  await keyboardChecks(frame, step, viewId, []);
}

async function keyboardChecks(frame, step, viewId, noFocusStyle, retry = true) {
  const controls = await frame.evaluate((id) => {
    const view = document.getElementById(id);
    const els = [...view.querySelectorAll("a[href], button, input, select, textarea, [tabindex]")].filter((el) => {
      if (el.disabled || el.getAttribute("tabindex") === "-1") return false;
      // Inside a collapsed <details> a control keeps a layout box but is not a Tab stop.
      const closed = el.closest("details:not([open])");
      if (closed && el.tagName !== "SUMMARY" && !el.closest("summary")) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none";
    });
    // A radio group is one Tab stop (arrow keys move inside it): every radio in a group shares the
    // group's id, so reaching any one of them counts for all.
    const groups = new Map();
    let n = 0;
    for (const el of els) {
      if (el.type === "radio" && el.name) {
        if (!groups.has(el.name)) groups.set(el.name, String(n++));
        el.setAttribute("data-tour-ctl", groups.get(el.name));
      } else {
        el.setAttribute("data-tour-ctl", String(n++));
      }
    }
    return n;
  }, viewId);
  const reached = new Set();
  await focusFrameStart(frame);
  for (let i = 0; i < controls * 2 + 20 && reached.size < controls; i++) {
    await page.keyboard.press("Tab");
    const info = await frame.evaluate((id) => {
      if (!document.getElementById(id)?.querySelector("[data-tour-ctl]")) return { remounted: true };
      const el = document.activeElement;
      if (!el || !el.hasAttribute("data-tour-ctl")) return null;
      const cs = getComputedStyle(el);
      const visible = (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow && cs.boxShadow !== "none");
      return { id: el.getAttribute("data-tour-ctl"), visible, label: (el.innerText || el.getAttribute("aria-label") || el.tagName).trim().slice(0, 40) };
    }, viewId);
    // A live poll replaces the entire view's innerHTML. Never merge visits across renders.
    // Require a complete traversal of the fresh set once, retaining any focus styling failures.
    if (info?.remounted) {
      if (retry) return keyboardChecks(frame, step, viewId, noFocusStyle, false);
      break;
    }
    if (info && !reached.has(info.id)) {
      reached.add(info.id);
      if (!info.visible) noFocusStyle.push(info.label);
    }
  }
  const missed = reached.size === controls ? [] : await frame.evaluate((got) => {
    const seen = new Set(got);
    return [...document.querySelectorAll("[data-tour-ctl]")]
      .filter((el) => !seen.has(el.getAttribute("data-tour-ctl")))
      .map((el) => { const r = el.getBoundingClientRect(); return `${el.tagName.toLowerCase()}${el.type ? "[" + el.type + "]" : ""}${el.getAttribute("data-f") ? "[data-f=" + el.getAttribute("data-f") + "]" : ""} "${(el.innerText || el.value || el.getAttribute("aria-label") || "").trim().slice(0, 24)}" @${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`; });
  }, [...reached]);
  check(step, "every visible control is reachable by Tab", reached.size === controls && (retry || controls > 0), `${reached.size}/${controls}${missed.length ? " missed: " + missed.slice(0, 6).join(" | ") : retry ? "" : " after remount"}`);
  check(step, "every focused control shows a focus indicator", noFocusStyle.length === 0, noFocusStyle.join(" | "));
  await frame.evaluate(() => document.querySelectorAll("[data-tour-ctl]").forEach((el) => el.removeAttribute("data-tour-ctl")));
}

/** True when a toast whose text matches `pattern` shows within `timeout` ms; its text is `.text`. */
async function toastSeen(frame, pattern, timeout = 20000) {
  const hit = await frame
    .waitForFunction((src) => [...document.querySelectorAll("#toasts .toast")].some((t) => new RegExp(src).test(t.innerText)), pattern.source, { timeout })
    .then(() => true, () => false);
  const text = await frame.evaluate(() => [...document.querySelectorAll("#toasts .toast")].map((t) => t.innerText.replace(/\s+/g, " ").trim()).join(" | "));
  return { hit, text };
}

/** Browse for one directory field by keyboard: Browse button -> (Up to the target's parent) -> Enter on
 * the target's row -> Use this folder. The input must already hold a folder the browser can start at
 * (the target's parent, or for a list field the previous pick). Returns whether the browser closed. */
async function browsePick(frame, step, key, targetDir) {
  const ready = () => frame.waitForFunction(() => !!document.querySelector('#browse [data-bf="path"]')?.value && document.querySelector("#browse .browse-load")?.hasAttribute("hidden"), null, { timeout: 30000 }).then(() => true, () => false);
  await focusFrameStart(frame);
  const reached = await tabTo(frame, "return el.matches && el.matches(arg);", `[data-browse="${key}"]`, 200);
  check(step, `Browse for ${key} reachable by Tab`, reached);
  if (!reached) return false;
  await page.keyboard.press("Enter");
  check(step, `Browse (${key}) opens the folder browser`, await ready());
  const parent = path.dirname(targetDir);
  for (let i = 0; i < 4 && (await frame.evaluate(() => document.querySelector('#browse [data-bf="path"]')?.value || "")) !== parent; i++) {
    if (!(await tabTo(frame, "return el.matches && el.matches(arg);", "[data-browse-up]", 80))) break;
    await page.keyboard.press("Enter");
    await ready();
  }
  if (!(await tabTo(frame, "return el.getAttribute && el.getAttribute('data-browse-enter') === arg;", targetDir, 80))) {
    check(step, `Browse (${key}) lists ${path.basename(targetDir)}`, false, await frame.evaluate(() => document.querySelector('#browse [data-bf="path"]')?.value || ""));
    await page.keyboard.press("Escape");
    return false;
  }
  await page.keyboard.press("Enter");
  const entered = await frame.waitForFunction((want) => document.querySelector('#browse [data-bf="path"]')?.value === want && document.querySelector("#browse .browse-load")?.hasAttribute("hidden"), targetDir, { timeout: 30000 }).then(() => true, () => false);
  check(step, `Browse (${key}) enters ${path.basename(targetDir)}`, entered);
  if (!(await tabTo(frame, "return el.matches && el.matches(arg);", "[data-browse-use]", 80))) return false;
  await page.keyboard.press("Enter");
  return frame.waitForFunction(() => !document.getElementById("browse")?.innerHTML, null, { timeout: 10000 }).then(() => true, () => false);
}

async function openDrawerAdvanced(frame) {
  await frame.evaluate(() => document.querySelectorAll("#drawer details").forEach((d) => { d.open = true; }));
  await page.waitForTimeout(200);
}

/** After an Ask click started a coordinator job (o: { slot, action, sessionKey, name, toast }): the shared
 * progress component with elapsed seconds, the coordinator session key line and the job id in the hash
 * while it runs; then a reload of the frame mid-job resumes it, ends with a toast naming the outcome and
 * clears the id from the hash. Returns the frame (a reload replaces it). */
async function observeJob(frame, step, o) {
  const progress = await frame.waitForSelector(`[data-prog="${o.slot}"]`, { timeout: 15000 }).then(() => true, () => false);
  const info = progress
    ? await frame.evaluate((slot) => ({ label: document.querySelector(`[data-prog="${slot}"] .prog-label`)?.textContent || "", key: document.querySelector("#drawer [data-session-key]")?.textContent || "", hash: location.hash }), o.slot)
    : null;
  check(step, "while the coordinator turn runs, the shared progress component shows with elapsed seconds", !!info && /\d+s/.test(info.label), info ? info.label : "the job ended before the progress component could be seen");
  check(step, "the coordinator session key line shows while the turn runs", !!info && info.key === o.sessionKey, info ? `${info.key} (want ${o.sessionKey})` : "no progress seen");
  check(step, "the job id rides the hash (&job=<id>.<action>)", !!info && new RegExp(`&job=[^&/]+\\.${o.action}`).test(info.hash), info ? info.hash : "no progress seen");
  if (progress) await shot(`job-${o.name}-progress`);
  await frame.evaluate(() => { const u = new URL(location.href); u.searchParams.set("squad", window.SNAPSHOT.squad.id); location.replace(u.toString()); });
  await page.waitForTimeout(1000);
  frame = await pluginFrame();
  const resumedProgress = await frame.waitForSelector(`[data-prog="${o.slot}"]`, { timeout: 8000 }).then(() => true, () => false);
  const outcome = await toastSeen(frame, o.toast, 240000);
  check(step, "after a frame reload the job resumes and ends with a toast naming the outcome", outcome.hit, `${resumedProgress ? "progress re-attached" : "job already finished at reload"}; ${outcome.text}`);
  const hashAfter = await frame.evaluate(() => location.hash);
  check(step, "the finished job's id is gone from the hash", !/&job=/.test(hashAfter), hashAfter);
  await shot(`job-${o.name}-done`);
  return frame;
}

async function openView(frame, hash, viewId, step) {
  await focusFrameStart(frame);
  const found = await tabTo(frame, "return el.getAttribute && el.getAttribute('href') === arg;", hash);
  check(step, `nav link ${hash} reachable by Tab`, found, found ? undefined : tabLeftFrame || "not reached within 80 Tab presses inside the frame");
  // Enter only on the nav link itself: when Tab did not reach it, focus can sit on a host control
  // outside the frame, so navigate by hash instead of activating whatever is focused.
  if (found) await page.keyboard.press("Enter");
  else await frame.evaluate((h) => { location.hash = h; }, hash);
  await frame.waitForSelector(`#${viewId}:not([hidden])`, { timeout: 10000 });
  await page.waitForTimeout(400);
}

async function drawerText(frame) {
  return frame.evaluate(() => (document.getElementById("drawer")?.innerText || "").trim());
}

async function closeDrawer(frame, step) {
  const focused = await frame.evaluate(() => {
    const el = document.activeElement;
    return el ? el.tagName + (el.closest && el.closest("#drawer") ? " in drawer" : " outside drawer") : "none";
  });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  check(step, "Escape closes the drawer", (await drawerText(frame)) === "", `focus was on ${focused}`);
}

/** Activates a control by keyboard: focuses it through Tab from the frame start, then Enter. */
async function activate(frame, selector, step, label) {
  await focusFrameStart(frame);
  const found = await tabTo(frame, "return el.matches && el.matches(arg);", selector, 200);
  check(step, `${label} reachable by Tab`, found, found ? undefined : tabLeftFrame || undefined);
  if (found) {
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
    const where = await frame.evaluate(() => {
      const el = document.activeElement;
      const open = (document.getElementById("drawer")?.innerText || "").trim() !== "";
      return { open, inDrawer: !!(el && el.closest && el.closest("#drawer")), tag: el ? el.tagName + (el.getAttribute("data-f") ? "[data-f=" + el.getAttribute("data-f") + "]" : "") : "none" };
    });
    if (where.open) check(step, `opening ${label} puts keyboard focus inside the drawer`, where.inDrawer, where.tag);
  }
  return found;
}

async function waitDrawerSettled(frame, busyPattern, timeout = 60000) {
  await frame.waitForFunction(
    (pat) => {
      const t = document.getElementById("drawer")?.innerText || "";
      return t.trim() !== "" && !new RegExp(pat).test(t);
    },
    busyPattern,
    { timeout },
  );
}

  return {
    pluginFrame,
    shot,
    tabTo,
    focusFrameStart,
    uxChecks,
    toastSeen,
    browsePick,
    openDrawerAdvanced,
    observeJob,
    openView,
    drawerText,
    closeDrawer,
    activate,
    waitDrawerSettled,
    getTabLeftFrame: () => tabLeftFrame,
  };
}
