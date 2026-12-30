import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export async function runWorkshopChecks(frame, check, step = "view:workshop") {
  const wsInfo = await frame.evaluate(() => {
    const strip = document.querySelector("#view-workshop .skill-changes");
    const badge = document.querySelector('#view-workshop [data-subtab="workflows:workshop"] .sub-count');
    return {
      hasStrip: !!strip,
      stripText: strip?.innerText || "",
      skillChanges: (window.SNAPSHOT.skillChanges || []).length,
      undoCount: strip?.querySelectorAll("[data-skill-undo]").length || 0,
      badgeText: badge ? badge.textContent.trim() : null,
      expectedCount: (() => {
        const ws = window.state.workshop;
        if (ws && ws.squad === window.SNAPSHOT.squad.id && !ws.error && (!ws.loading || ws.html)) {
          return (String(ws.html || "").match(/<section class="panel ws-item" data-ws-item="/g) || []).length;
        }
        return (window.SNAPSHOT.workflowProposals || []).length;
      })(),
    };
  });
  check(step, "Skill changes is shown when recorded and has no Undo button",
    wsInfo.hasStrip === (wsInfo.skillChanges > 0) && wsInfo.undoCount === 0,
    `recorded=${wsInfo.skillChanges} strip=${wsInfo.hasStrip} undoCount=${wsInfo.undoCount}`);
  const expectedBadge = wsInfo.expectedCount > 0 ? String(wsInfo.expectedCount) : null;
  check(step, "Workshop badge counts all actionable review items", wsInfo.badgeText === expectedBadge,
    `badge=${JSON.stringify(wsInfo.badgeText)} expected=${wsInfo.expectedCount}`);
  return wsInfo;
}

export async function runBoardChecks({ frame, page, opts, out, check, harness, failedActionResponses }) {
  const { pluginFrame, shot, toastSeen, openView, drawerText, closeDrawer, activate } = harness;
  // BOARD: the Workboard kanban renders, and a card opens its detail drawer.
  await openView(frame, "#cabinet", "view-cabinet", "board");
  const kanbanReady = await frame
    .waitForFunction(() => { const k = document.querySelector("#view-cabinet .kanban"); return !!k && !/Loading the board/.test(k.innerText); }, null, { timeout: 60000 })
    .then(() => true, () => false);
  check("board", "the Workboard panel renders", kanbanReady);
  if (kanbanReady) {
    const kinfo = await frame.evaluate(() => ({
      cards: document.querySelectorAll("#view-cabinet [data-card]").length,
      text: document.querySelector("#view-cabinet .kanban").innerText.slice(0, 160),
    }));
    check("board", "the kanban shows cards, or says the board is empty, or names the Workboard error", kinfo.cards > 0 || /No cards on this board yet|Workboard:/.test(kinfo.text), kinfo.text);
    await shot("board-kanban");
    if (opts.write) {
      // The rig put a card assigned to a ds-squad member on ANOTHER board: this board's query is per
      // board id, so it must not be listed here.
      const titles = await frame.evaluate(() => [...document.querySelectorAll("#view-cabinet .ktitle")].map((t) => t.textContent.trim()));
      const foreignInSnapshot = await frame.evaluate(() => JSON.stringify((window.state.live && window.state.live.cards && window.state.live.cards.data && window.state.live.cards.data.list) || []).includes("p9 foreign board card"));
      const seededFile = path.join(out, "foreign-card.json");
      check("board:cross-squad", "the rig seeded a card on another board assigned to a ds-squad member", existsSync(seededFile) && readFileSync(seededFile, "utf8").includes("p9-other-board"), seededFile);
      check("board:cross-squad", "a card on another board never shows on this squad's BOARD", !titles.includes("p9 foreign board card") && !foreignInSnapshot, `titles ${JSON.stringify(titles)}; in live list ${foreignInSnapshot}`);
    }
    if (kinfo.cards > 0) {
      const firstCard = await frame.evaluate(() => document.querySelector("#view-cabinet [data-card]").getAttribute("data-card"));
      if (await activate(frame, `#view-cabinet [data-card="${firstCard}"]`, "board", "a kanban card")) {
        const loaded = await frame
          .waitForFunction((id) => window.state.cardDetail?.card?.id === id && !!document.querySelector("#drawer [data-card-history]"), firstCard, { timeout: 30000 })
          .then(() => true, () => false);
        if (loaded) await activate(frame, "#drawer [data-card-history]", "board", "History");
        const t = await drawerText(frame);
        const matchesCard = await frame.evaluate(() => {
          const card = window.state.cardDetail?.card;
          const drawer = document.querySelector("#drawer .cdraw");
          return !!card && drawer?.querySelector("h2")?.textContent === (card.title || card.id)
            && drawer.querySelector(".cpill")?.textContent === (card.awaitingApproval ? "Waiting for approval" : window.kanbanLabel(card.status))
            && drawer.querySelector(".cwho b")?.textContent === (card.agentId ? window.displayNameOf(card.agentId) : "Unassigned");
        });
        check("board", "a card opens its detail", loaded && matchesCard, t.slice(0, 160));
        await shot("board-card");
        await closeDrawer(frame, "board");
      }
    }

    // The Workflows dropdown picks the workflow shown; picking another swaps the one
    // card (its Start button names the picked id) and writes &wf=<id> into the hash; a reload of the
    // frame on that hash shows the same pick. The first pick is restored afterwards so the write step
    // below starts the workflow it expects.
    await openView(frame, "#workflows", "view-workflows", "workflows");
    const workflowPick = "#view-workflows [data-workflow-pick]";
    const workflowStart = "#view-workflows [data-workflow-start]";
    const pickInfo = await frame.evaluate((selector) => {
      const sel = document.querySelector(selector);
      if (!sel) return null;
      const values = [...sel.querySelectorAll("option")].map((o) => o.value);
      return { count: values.length, current: sel.value, other: values.find((v) => v !== sel.value) ?? sel.value };
    }, workflowPick);
    if (pickInfo) {
      check("workflows", "the Workflows tab shows one workflow dropdown and exactly one workflow card", (await frame.locator(workflowStart).count()) === 1);
      await frame.selectOption(workflowPick, pickInfo.other);
      const swapped = await frame
        .waitForFunction(({ selector, id }) => document.querySelector(selector)?.getAttribute("data-workflow-start") === id, { selector: workflowStart, id: pickInfo.other }, { timeout: 15000 })
        .then(() => true, () => false);
      const hashHasPick = await frame.evaluate((id) => location.hash.includes("&wf=" + encodeURIComponent(id)), pickInfo.other);
      check("workflows", "picking a workflow from the dropdown shows that workflow's card and records it in the hash", swapped && hashHasPick, `picked ${pickInfo.other}`);
      await shot("workflow-pick");
      if (pickInfo.other !== pickInfo.current) {
        const hashBefore = await frame.evaluate(() => location.hash);
        // The squad switcher swaps the snapshot in place and leaves the frame URL alone, so a bare
        // reload would land on the default squad; pin ?squad= and keep the hash.
        await frame.evaluate(() => { const u = new URL(location.href); u.searchParams.set("squad", window.SNAPSHOT.squad.id); location.replace(u.toString()); });
        await page.waitForTimeout(1000);
        frame = await pluginFrame();
        await frame.waitForSelector(workflowPick, { timeout: 60000 });
        const reloaded = await frame.evaluate(({ pick, start }) => ({ value: document.querySelector(pick).value, start: document.querySelector(start)?.getAttribute("data-workflow-start") || null, hash: location.hash }), { pick: workflowPick, start: workflowStart });
        check("workflows", "reloading the frame on the hash keeps the same workflow picked", reloaded.value === pickInfo.other && reloaded.start === pickInfo.other, `${hashBefore} -> ${JSON.stringify(reloaded)}`);
        await shot("workflow-pick-reloaded");
      } else if (opts.write) {
        check("workflows", "the manifest has two workflows to pick between", false, `only ${pickInfo.count} option`);
      }
      await frame.selectOption(workflowPick, pickInfo.current);
    }

    // Workflow write step (rig target only): click Start workflow on the manifest's own workflow
    // (rig seeds one with a "Build it" step needing "plan") and confirm the dependent card lands
    // in the kanban's To do column.
    if (opts.write) {
      const startBtn = await frame.evaluate((selector) => document.querySelector(selector)?.getAttribute("data-workflow-start") || null, workflowStart);
      if (startBtn && (await activate(frame, `${workflowStart}[data-workflow-start="${startBtn}"]`, "workflows:write", "Start workflow"))) {
        const settled = await frame
          .waitForFunction((selector) => { const b = document.querySelector(selector); return !!b && b.textContent.trim() === "Start workflow"; }, workflowStart, { timeout: 30000 })
          .then(() => true, () => false);
        await frame.waitForFunction(() => /Created|Already on the board/.test(document.getElementById("view-workflows")?.innerText || ""), null, { timeout: 30000 }).catch(() => {});
        const resultText = await frame.evaluate(() => document.getElementById("view-workflows")?.innerText || "");
        check("workflows:write", "Start workflow reports a created or already-on-the-board step", settled && /Created|Already on the board/.test(resultText), resultText.slice(0, 300));
        await openView(frame, "#cabinet", "view-cabinet", "board:write");
        const buildInTodo = await frame
          .waitForFunction(() => {
            const cols = [...document.querySelectorAll("#view-cabinet .kcol")];
            const todo = cols.find((c) => /^todo\b/.test(c.querySelector(".kcolhead")?.textContent.trim() || ""));
            return !!todo && [...todo.querySelectorAll(".ktitle")].some((t) => t.textContent.trim() === "Build it");
          }, null, { timeout: 30000 })
          .then(() => true, () => false);
        check("board:write", "the dependent card (\"Build it\") lands in the kanban's To do column", buildInTodo);
        const startToast = await toastSeen(frame, /Workflow start (finished|failed)/, 15000);
        check("board:write", "Start workflow ends with a toast naming the job's outcome", startToast.hit && /finished/.test(startToast.text), startToast.text);
        await shot("board-workflow-start");
      } else {
        check("workflows:write", "a workflow with a Start workflow button exists to prove (rig seeds one)", false);
      }
    }

    // TEACH (rig target only): open a done card, Teach the member, and confirm the Workshop view's
    // read-only Skill changes strip shows the change without an Undo button.
    // The rig seeds a done card the same cheap assign+move-to-done way skill-hook's teach-proof card
    // does (rig 17eb4fc) before this tour even starts, so BOARD already shows one in its done column.
    if (opts.write) {
      await openView(frame, "#cabinet", "view-cabinet", "teach");
      const doneCardByTitle = (title) =>
        frame.evaluate((t) => {
          const cols = [...document.querySelectorAll("#view-cabinet .kcol")];
          const doneCol = cols.find((c) => /^done\b/.test(c.querySelector(".kcolhead")?.textContent.trim() || ""));
          const card = doneCol && [...doneCol.querySelectorAll("[data-card]")].find((el) => (el.querySelector(".ktitle")?.textContent || "").trim() === t);
          return card ? card.getAttribute("data-card") : null;
        }, title);
      const doneCardId = await doneCardByTitle("tour teach proof card");
      if (doneCardId && (await activate(frame, `#view-cabinet [data-card="${doneCardId}"]`, "teach", "a done kanban card"))) {
        const drawerLoaded = await frame
          .waitForFunction(() => { const t = document.getElementById("drawer")?.innerText || ""; return /Status/.test(t) || /Could not load the card/.test(t); }, null, { timeout: 30000 })
          .then(() => true, () => false);
        check("teach", "the done card opens its detail", drawerLoaded, (await drawerText(frame)).slice(0, 160));
        if (drawerLoaded && (await activate(frame, "[data-teach-open]", "teach", "Teach"))) {
          const formReady = await frame.waitForSelector("[data-teach-submit]", { timeout: 10000 }).then(() => true, () => false);
          check("teach", "the Teach form opens with a submit button", formReady);
          if (formReady) {
            await frame.fill('[data-teach="goal"]', "tour teach proof");
            await frame.fill('[data-teach="evidence"]', "tour proof: card done, filed by the browser tour");
            // The catalog's default-selected skill can be any gateway skill (e.g. "1password"),
            // not necessarily one Workshop generated and can update — always take the "New skill…"
            // option instead, which selectOption's change event un-hides the New-skill fields for
            // (panel-app.ts's own change handler).
            await frame.selectOption('[data-teach="skill"]', "__new__");
            await frame.fill('[data-teach="newSkillName"]', `tour-teach-skill-${Date.now()}`);
            await frame.fill('[data-teach="newSkillDescription"]', "Tour proof skill filed from a done card");
            await activate(frame, "[data-teach-submit]", "teach", "Teach");
            // The member runs a real agent turn and calls skill_workshop, so allow it minutes.
            const taught = await frame
              .waitForFunction(() => /Skill \S+ updated/.test(document.getElementById("drawer")?.innerText || ""), null, { timeout: 280000 })
              .then(() => true, () => false);
            const taughtText = await drawerText(frame);
            check(
              "teach",
              "submitting Teach ends in a Workshop skill change",
              taught,
              taught ? taughtText.slice(0, 160) : `${taughtText.slice(0, 160)} | ${failedActionResponses.slice(-1).join("")}`,
            );
            const skillName = taught ? (taughtText.match(/Skill (\S+) updated/) || [])[1] : null;
            await shot("teach-done");
            await closeDrawer(frame, "teach");
            if (skillName) {
              await openView(frame, "#workshop", "view-workshop", "teach");
              const shown = await frame
                .waitForFunction((name) =>
                  (window.SNAPSHOT.skillChanges || []).some((change) => change.skillName === name) &&
                  [...document.querySelectorAll("#view-workshop .skill-changes .sc-row .sc-skill")]
                    .some((label) => label.textContent.trim() === name), skillName, { timeout: 30000 })
                .then(() => true, () => false);
              const wsInfo = await runWorkshopChecks(frame, check, "teach");
              check("teach", "the Workshop Skill changes strip shows the taught skill", shown, `${skillName} | ${wsInfo.stripText.slice(0, 200)}`);
              check("teach", "the Workshop Skill changes strip points edits to OpenClaw Skill Workshop", /OpenClaw Skill Workshop/.test(wsInfo.stripText), wsInfo.stripText.slice(0, 200));
              await shot("teach-skill-changes-strip");
            } else {
              check("teach", "the SKILL CHANGES strip shows the change", false, "no skill name parsed from the Teach result");
            }
          }
        } else if (drawerLoaded) {
          check("teach", "the done card offers a Teach button", false, "no [data-teach-open] in the drawer");
        }
      } else {
        check("teach", "a done card exists to prove Teach from (rig seeds one)", false, "no done column card on BOARD");
      }

      // TEACH on a project card: the rig started a project-scoped workflow and moved its one card
      // ("Ship it") to done. Teach must write <project>/.agents/skills/<skill>/SKILL.md and say so.
      await openView(frame, "#cabinet", "view-cabinet", "teach:project");
      await frame.waitForFunction(() => { const k = document.querySelector("#view-cabinet .kanban"); return !!k && !/Loading the board/.test(k.innerText); }, null, { timeout: 60000 }).catch(() => {});
      const projectCardId = await doneCardByTitle("Ship it");
      if (projectCardId && (await activate(frame, `#view-cabinet [data-card="${projectCardId}"]`, "teach:project", "the project done card"))) {
        const projectLoaded = await frame.waitForFunction(() => { const t = document.getElementById("drawer")?.innerText || ""; return /Status/.test(t) || /Could not load the card/.test(t); }, null, { timeout: 30000 }).then(() => true, () => false);
        check("teach:project", "the project done card opens its detail", projectLoaded, (await drawerText(frame)).slice(0, 200));
        if (await activate(frame, "[data-teach-open]", "teach:project", "Teach")) {
          const skillName = `tour-project-skill-${Date.now()}`;
          await frame.waitForSelector("[data-teach-submit]", { timeout: 10000 });
          await frame.fill('[data-teach="goal"]', "tour project teach proof");
          await frame.fill('[data-teach="evidence"]', "tour proof: project card done");
          await frame.selectOption('[data-teach="skill"]', "__new__");
          await frame.fill('[data-teach="newSkillName"]', skillName);
          await frame.fill('[data-teach="newSkillDescription"]', "Tour proof project skill");
          await activate(frame, "[data-teach-submit]", "teach:project", "Teach");
          const wrote = await frame
            .waitForFunction(() => /Project skill written to \S+/.test(document.getElementById("drawer")?.innerText || "") || /already exists|must be lowercase|Could not|refus/i.test(document.getElementById("drawer")?.innerText || ""), null, { timeout: 30000 })
            .then(() => true, () => false);
          const text = await drawerText(frame);
          const skillPath = (text.match(/Project skill written to (\S+)/) || [])[1];
          check("teach:project", "Teach on a project card says it wrote the skill into the project", wrote && !!skillPath && /\(Workshop not used\)/.test(text), `${text.slice(0, 200)} | ${failedActionResponses.slice(-1).join("")}`);
          check("teach:project", "the SKILL.md exists under <project>/.agents/skills/<skill>/", !!skillPath && skillPath.endsWith(path.join(".agents", "skills", skillName, "SKILL.md")) && existsSync(skillPath), skillPath ?? "no path in the result");
          await shot("teach-project");
          await closeDrawer(frame, "teach:project");
        }
      } else {
        check("teach:project", "a done card of the project workflow exists to prove Teach from (rig seeds one)", false, "no done column card titled \"Ship it\"");
      }
    }
  }

  return frame;
}
