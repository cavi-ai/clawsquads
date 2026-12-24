import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

export async function runPhase9Checks({ frame, page, opts, p9, squadId, squadSwitcher, coordinatorId, specialists, check, harness, setConfigWriteUntil, getFirstLiveMs }) {
  const { shot, tabTo, uxChecks, browsePick, openDrawerAdvanced, observeJob, openView, closeDrawer, activate, waitDrawerSettled } = harness;
  // ---- library, squads folder, Browse in the drawers, host identities, squad home, jobs ----
  if (opts.write) for (const d of ["squads", "library", "shared-pick", "private-pick", "root-a", "root-b"]) mkdirSync(path.join(p9, d), { recursive: true });
  const infer = (scope, root) => frame.evaluate(([sc, rt]) => document.querySelector(`${rt} [data-infer="${sc}"]`)?.innerText || "", [scope, root]);
  const inferReady = (root, scope) =>
    frame.waitForFunction(([rt, sc]) => { const el = document.querySelector(`${rt} [data-infer="${sc}"]`); return !!el && !/Reading the host's settings|Could not read/.test(el.innerText); }, [root, scope], { timeout: 60000 }).then(() => true, () => false);

  // LIBRARY: the detected vault and where it came from; Create library (host wiki init) with progress;
  // Link existing library… through Browse and a confirm that names the config key.
  await openView(frame, "#library", "view-library", "p9:library");
  if (await frame.locator("#view-library details.libdetails:not([open])").count()) {
    await activate(frame, "#view-library .libdetails > summary", "p9:library", "Where the squad's memory lives");
  }
  const libReady = await inferReady("#view-library", "library");
  const libText = await infer("library", "#view-library");
  check("p9:library", "LIBRARY shows the detected library folder with its source", libReady && /Library\s+\/\S+\s+\((default location|memory-wiki config)/.test(libText.replace(/\s+/g, " ")), libText.replace(/\s+/g, " ").slice(0, 200));
  await shot("p9-library-detected");
  if (opts.write) {
    const hasCreate = await frame.evaluate(() => !!document.querySelector('#view-library [data-infer-ask="init"]'));
    check("p9:library:create", "LIBRARY offers Create library (the rig has no library yet)", hasCreate, libText.replace(/\s+/g, " ").slice(0, 200));
    if (hasCreate && (await activate(frame, '#view-library [data-infer-ask="init"]', "p9:library:create", "Create library"))) {
      const confirmText = await frame.waitForSelector("#view-library .infer-confirm", { timeout: 10000 }).then(() => frame.evaluate(() => document.querySelector("#view-library .infer-confirm").innerText), () => "");
      check("p9:library:create", "the confirm names the host command and the folder", /Run openclaw wiki init to create the library at \//.test(confirmText), confirmText.replace(/\s+/g, " ").slice(0, 240));
      await shot("p9-library-create-confirm");
      setConfigWriteUntil(Date.now() + 20000);
      await activate(frame, "#view-library [data-infer-confirm]", "p9:library:create", "Confirm");
      const busy = await frame.evaluate(() => { const l = document.querySelector("#view-library .infer-load"); return { bar: !!l && !l.hasAttribute("hidden"), working: /working…/i.test(document.querySelector("#view-library .infer-confirm")?.innerText || "") }; });
      check("p9:library:create", "Create shows the progress bar and Working… while the host command runs", busy.bar && busy.working, JSON.stringify(busy));
      await shot("p9-library-create-progress");
      const created = await frame.waitForFunction(() => /Library created\./.test(document.querySelector("#view-library .infer")?.innerText || "") || !!document.querySelector('#view-library .infer [role="alert"]'), null, { timeout: 180000 }).then(() => true, () => false);
      const after = await infer("library", "#view-library");
      check("p9:library:create", "Create library finishes and the library reads found", created && /Library created\./.test(after) && /found/.test(after) && !/memory-wiki is off/.test(after), after.replace(/\s+/g, " ").slice(0, 240));
      await shot("p9-library-created");
    }
    if (await activate(frame, '#view-library [data-infer-ask-edit="libraryPath"]', "p9:library:link", "Link existing library…")) {
      await frame.waitForSelector('#view-library [data-f="libraryPath"]', { timeout: 10000 });
      await frame.fill('#view-library [data-f="libraryPath"]', p9);
      const closed = await browsePick(frame, "p9:library:link", "libraryPath", path.join(p9, "library"));
      const picked = await frame.inputValue('#view-library [data-f="libraryPath"]');
      check("p9:library:link", "Browse fills the library folder input", closed && picked === path.join(p9, "library"), picked);
      if (await activate(frame, '#view-library [data-infer-ask="libraryPath"]', "p9:library:link", "Link")) {
        const confirmText = await frame.waitForSelector("#view-library .infer-confirm", { timeout: 10000 }).then(() => frame.evaluate(() => document.querySelector("#view-library .infer-confirm").innerText), () => "");
        check("p9:library:link", "the confirm names the config key and the folder", confirmText.includes("plugins.entries.memory-wiki.config.vault.path") && confirmText.includes(path.join(p9, "library")), confirmText.replace(/\s+/g, " ").slice(0, 240));
        await shot("p9-library-link-confirm");
        setConfigWriteUntil(Date.now() + 20000);
        await activate(frame, "#view-library [data-infer-confirm]", "p9:library:link", "Confirm");
        const linked = await frame.waitForFunction(() => /Library linked\./.test(document.querySelector("#view-library .infer")?.innerText || "") || !!document.querySelector('#view-library .infer [role="alert"]'), null, { timeout: 60000 }).then(() => true, () => false);
        const after = (await infer("library", "#view-library")).replace(/\s+/g, " ");
        check("p9:library:link", "Link finishes and the library now reads from memory-wiki config", linked && /Library linked\./.test(after) && after.includes(path.join(p9, "library")) && /memory-wiki config/.test(after), after.slice(0, 240));
        await shot("p9-library-linked");
      }
    }
  }

  // Squad drawer, Advanced: squads folder (effective value, source, Browse, confirm), the Browse buttons
  // on the squad's own folders.
  await openView(frame, "#fight", "view-fight", "p9:drawer");
  if (await activate(frame, '[data-goto="/node=squad"]', "p9:drawer", "SETTINGS")) {
    await frame.waitForSelector("#drawer h2", { timeout: 10000 });
    await openDrawerAdvanced(frame);
    const ready = await inferReady("#drawer", "all");
    const text = (await infer("all", "#drawer")).replace(/\s+/g, " ");
    const runningDir = await frame.evaluate(() => window.SNAPSHOT.squadsDir);
    check("p9:squads-folder", "the drawer shows the squads folder in effect and its source", ready && text.includes(`Squads folder ${runningDir} (`) && /\((plugin config|default location)\)/.test(text), `${runningDir} | ${text.slice(0, 260)}`);
    // Change folder…: the confirm names the config key and says the folder is created; Cancel leaves it.
    if (await activate(frame, '#drawer [data-infer-ask-edit="squadsDirPath"]', "p9:squads-folder", "Change folder…")) {
      await frame.waitForSelector('#drawer [data-f="squadsDirPath"]', { timeout: 10000 });
      check("p9:browse", "the squads folder editor has a Browse button", await frame.evaluate(() => !!document.querySelector('#drawer [data-browse="squadsDirPath"]')));
      const target = path.join(p9, "squads");
      if (opts.write) {
        await frame.fill('#drawer [data-f="squadsDirPath"]', p9);
        await browsePick(frame, "p9:squads-folder", "squadsDirPath", target);
      } else {
        await frame.fill('#drawer [data-f="squadsDirPath"]', target);
      }
      if (await activate(frame, '#drawer [data-infer-ask="squadsDirPath"]', "p9:squads-folder", "Use")) {
        const confirmText = (await frame.waitForSelector("#drawer .infer-confirm", { timeout: 10000 }).then(() => frame.evaluate(() => document.querySelector("#drawer .infer-confirm").innerText), () => "")).replace(/\s+/g, " ");
        check("p9:squads-folder", "the confirm names the config key, the folder and that it is created", confirmText.includes(`Set plugins.entries.clawsquads.config.squadsDir to ${target}`) && /created if it is missing/.test(confirmText), confirmText.slice(0, 260));
        await shot("p9-squads-folder-confirm");
        await activate(frame, "#drawer [data-infer-cancel]", "p9:squads-folder", "Cancel");
        check("p9:squads-folder", "Cancel closes the confirm and saves nothing", !(await frame.evaluate(() => !!document.querySelector("#drawer .infer-confirm"))));
      }
    }
    await closeDrawer(frame, "p9:drawer");
  }

  // Both CREATE paths use separate shared and private directories under the squad's own home.
  if (await frame.evaluate(() => !!document.querySelector('#squad-switch option[value="__new__"]'))) {
    await frame.locator(squadSwitcher).first().selectOption("__new__");
    await frame.waitForSelector("#view-create:not([hidden])", { timeout: 10000 });
    await frame.waitForFunction(() => !/[Ll]oading the gateway|Loading agents/.test(document.getElementById("view-create")?.innerText || "Loading agents"), null, { timeout: 90000 }).catch(() => {});
    await frame.evaluate(() => document.querySelectorAll("#view-create details").forEach((d) => { d.open = true; }));
    await frame.fill('#view-create [data-f="name"]', "P9 office probe");
    const created = await frame.evaluate(() => ({
      id: document.querySelector('#view-create [data-f="id"]')?.value,
      root: document.querySelector('#view-create [data-f="privateRoot"]')?.value,
      shared: document.querySelector('#view-create [data-f="sharedDir"]')?.value,
      preview: document.querySelector("#view-create [data-create-files]")?.textContent,
      squadsDir: window.SNAPSHOT.squadsDir,
      browse: ["sharedDir", "privateRoot"].every((k) => !!document.querySelector(`#view-create [data-browse="${k}"]`)),
    }));
    const home = `${created.squadsDir}/p9-office-probe`;
    check("p9:office", "CREATE previews separate shared and private directories in the new squad's home",
      created.squadsDir && created.id === "p9-office-probe" && created.shared === home + "/shared" &&
      created.root === home + "/private" && created.preview?.includes(home + "/{squad.json, shared, private}"), JSON.stringify(created));
    check("p9:browse", "CREATE's Advanced has Browse for the shared dir and private root", created.browse);
    await shot("p9-create-office");
    if (opts.write) {
      for (const [key, dir] of [["sharedDir", "shared-pick"], ["privateRoot", "private-pick"]]) {
        await frame.fill(`#view-create [data-f="${key}"]`, p9);
        const closed = await browsePick(frame, "p9:browse", key, path.join(p9, dir));
        const val = await frame.inputValue(`#view-create [data-f="${key}"]`);
        check("p9:browse", `Browse fills CREATE's ${key}`, closed && val === path.join(p9, dir), val);
        const hint = await frame.waitForFunction((k) => /^exists$/.test(document.querySelector(`#view-create [data-dir-hint="${k}"]`)?.textContent || ""), key, { timeout: 30000 }).then(() => true, () => false);
        check("p9:browse", `the picked ${key} is marked exists`, hint);
      }
      await shot("p9-create-browse");
    }
    await frame.fill('#view-create [data-f="name"]', "");
    // "New squad" navigates to Create, leaving the active squad intact.
    check("p9:office", "the draft leaves the current squad selected", await frame.evaluate((id) => window.SNAPSHOT.squad.id === id, squadId));
  }

  // MEMBERS: host names and avatars on a standing member and on an ephemeral sharing a host agent id.
  await openView(frame, "#select", "view-select", "p9:identity");
  if (opts.write) {
    const tiles = await frame.evaluate(() => [...document.querySelectorAll("#view-select .tile")].map((t) => ({ text: t.innerText.replace(/\s+/g, " ").trim(), face: (t.querySelector(".face")?.textContent || "").trim(), img: t.querySelector(".face img")?.getAttribute("data-avatar") || "" })));
    const newTile = tiles.find((t) => /ds new host/i.test(t.text));
    check("p9:identity", "a standing host member shows the host's name and emoji", !!newTile && newTile.face === "🦊", JSON.stringify(newTile ?? tiles.map((t) => t.text)));
    const twinTile = tiles.find((t) => /ds-twin/i.test(t.text));
    check("p9:identity", "an ephemeral sharing a host agent id shows the host's avatar", !!twinTile && twinTile.img === "ds-twin", JSON.stringify(twinTile ?? tiles.map((t) => t.text)));
    await shot("p9-members-identity");
  }

  // Ephemeral drawer, Advanced: Browse on shared roots appends each pick to the list.
  const sharedRootsEphemeral = await frame.evaluate(() => (window.SNAPSHOT.manifest.ephemerals[0] || {}).id || null);
  if (sharedRootsEphemeral) {
    await frame.evaluate((id) => { location.hash = "#select/node=" + encodeURIComponent(id); }, sharedRootsEphemeral);
    await frame.waitForSelector('#drawer [data-f="sharedRoots"]', { state: "attached", timeout: 15000 }).catch(() => {});
    await openDrawerAdvanced(frame);
    check("p9:browse", "the ephemeral drawer has a Browse button for shared roots", await frame.evaluate(() => !!document.querySelector('#drawer [data-browse="sharedRoots"]')));
    if (opts.write) {
      await frame.fill('#drawer [data-f="sharedRoots"]', p9);
      await browsePick(frame, "p9:browse:roots", "sharedRoots", path.join(p9, "root-a"));
      await browsePick(frame, "p9:browse:roots", "sharedRoots", path.join(p9, "root-b"));
      const roots = (await frame.inputValue('#drawer [data-f="sharedRoots"]')).split(",").map((x) => x.trim()).filter(Boolean);
      check("p9:browse:roots", "Browse on shared roots appends each pick (existing entries kept)", JSON.stringify(roots) === JSON.stringify([p9, path.join(p9, "root-a"), path.join(p9, "root-b")]), JSON.stringify(roots));
      await shot("p9-ephemeral-shared-roots");
    }
    await closeDrawer(frame, "p9:browse:roots");
  }

  // Coordinator job (scan): a lead whose workspace offers a skill; ask the coordinator to set it up.
  if (opts.write) {
    let askedLead = null;
    for (const candidateLead of specialists) {
      await frame.evaluate((id) => { location.hash = "#fight/add=scan:" + encodeURIComponent(id); }, candidateLead);
      await frame.waitForSelector("#drawer h2", { timeout: 10000 }).catch(() => {});
      await waitDrawerSettled(frame, "looking through|Scanning", 120000).catch(() => {});
      const first = await frame.evaluate(() => document.querySelector("#drawer [data-scan-check]")?.getAttribute("data-scan-check") || null);
      if (first) { askedLead = candidateLead; await frame.focus(`#drawer [data-scan-check="${first}"]`); await page.keyboard.press("Space"); break; }
    }
    if (askedLead && (await activate(frame, "#drawer [data-scan-ask]:not([disabled])", "job:scan", "Ask the coordinator"))) {
      frame = await observeJob(frame, "job:scan", { slot: "scan-ask", action: "scan-propose", sessionKey: `agent:${askedLead}:clawsquads:${squadId}:scan`, name: "scan", toast: /Skill proposal|The proposal finished/ });
    } else if (!askedLead) {
      check("job:scan", "a lead whose workspace offers a skill exists to ask the coordinator about", false, specialists.join(","));
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }

  // Coordinator job: the progress component, session key line and job id while it runs; a reload resumes it.
  if (opts.write && (await activate(frame, '[data-goto="/add=workflow"]', "job:workflow", "DESIGN WORKFLOW"))) {
    await frame.waitForSelector('#drawer [data-f="goal"]', { timeout: 10000 });
    await frame.fill('#drawer [data-f="goal"]', "tour job proof: plan, build, review");
    if (await activate(frame, "#drawer [data-workflow-ask]", "job:workflow", "Ask the coordinator")) {
      frame = await observeJob(frame, "job:workflow", { slot: "workflow-ask", action: "workflow-propose", sessionKey: `agent:${coordinatorId}:clawsquads:${squadId}:design`, name: "workflow", toast: /Workflow proposal/ });
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }

  await openView(frame, "#fight", "view-fight", "strip");
  const strip = await frame.evaluate(() => [...document.querySelectorAll("#view-fight .quiet-row > button")].map((b) => b.innerText.trim()));
  check("strip", "squad actions have labels", strip.length > 0 && strip.every((t) => t.length > 0), strip.join(" | "));

  // Live data (gateway presence, cards, usage) feeds every card's tags; without it they all read
  // "gateway unknown".
  const liveOk = await frame
    .waitForFunction(() => /^Updated \d/.test(document.getElementById("upd")?.textContent || ""), null, { timeout: 180000 })
    .then(() => true, () => false);
  const upd = await frame.evaluate(() => document.getElementById("upd")?.textContent || "");
  const firstLiveMs = getFirstLiveMs();
  check("live", "live data arrives", liveOk, `${upd}; first live answer ${firstLiveMs === null ? "never" : Math.round(firstLiveMs / 1000) + "s"} after the frame rendered`);
  if (liveOk) {
    await shot("squad-live");
    await openView(frame, "#select", "view-select", "live");
    const states = await frame.evaluate(() => [...document.querySelectorAll("#view-select .tile[data-id]:not(.eph)")].map(el => ({
      label: el.querySelector(".pill").innerText.trim(),
      state: window.state.live.matrix.readiness.rows.find(row => row.id === el.dataset.id)?.state,
    })));
    check("live", "every standing member shows registration and setup status", states.length === specialists.length + 1 &&
      states.every(({ label, state }) => /^(Missing|Not started)$/.test(label) ||
        label === ({ Matches: "Ready", Review: "Check setup", Pending: "Setup pending", Unknown: "Registered" })[state]), JSON.stringify(states));
  }

  // Squads folder WRITE (last: a saved squadsDir applies on the gateway's next plugin reload, so nothing
  // after this should depend on it): Change folder… -> Browse -> Use -> Confirm saves it and says when it applies.
  if (opts.write) {
    await openView(frame, "#fight", "view-fight", "p9:squads-write");
    if (await activate(frame, '[data-goto="/node=squad"]', "p9:squads-write", "SETTINGS")) {
      await frame.waitForSelector("#drawer h2", { timeout: 10000 });
      await openDrawerAdvanced(frame);
      await inferReady("#drawer", "all");
      const target = path.join(p9, "squads");
      if (await activate(frame, '#drawer [data-infer-ask-edit="squadsDirPath"]', "p9:squads-write", "Change folder…")) {
        await frame.waitForSelector('#drawer [data-f="squadsDirPath"]', { timeout: 10000 });
        await frame.fill('#drawer [data-f="squadsDirPath"]', p9);
        await browsePick(frame, "p9:squads-write", "squadsDirPath", target);
        if (await activate(frame, '#drawer [data-infer-ask="squadsDirPath"]', "p9:squads-write", "Use")) {
          await frame.waitForSelector("#drawer .infer-confirm", { timeout: 10000 }).catch(() => {});
          setConfigWriteUntil(Date.now() + 20000);
          await activate(frame, "#drawer [data-infer-confirm]", "p9:squads-write", "Confirm");
          const saved = await frame.waitForFunction(() => /Squads folder saved\./.test(document.querySelector("#drawer .infer")?.innerText || "") || !!document.querySelector('#drawer .infer [role="alert"]'), null, { timeout: 60000 }).then(() => true, () => false);
          const after = (await infer("all", "#drawer")).replace(/\s+/g, " ");
          check("p9:squads-write", "Confirm saves the squads folder and says it applies when the gateway reloads", saved && /Squads folder saved\./.test(after) && after.includes(`Saved as ${target}`) && /applies when the gateway reloads/.test(after), after.slice(0, 300));
          check("p9:squads-write", "the folder was created on disk", existsSync(target), target);
          await shot("p9-squads-folder-saved");
        }
      }
      await closeDrawer(frame, "p9:squads-write");
    }
  }

  return frame;
}
