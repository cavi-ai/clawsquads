export async function runCreationChecks({ frame, page, snap, squadSwitcher, check, harness }) {
  const { activate, shot, uxChecks } = harness;
  // CREATE, through the squad switcher's New squad entry (navigation only; nothing is created).
  if (await frame.evaluate(() => !!document.querySelector('#squad-switch option[value="__new__"]'))) {
    await frame.locator(squadSwitcher).first().selectOption("__new__");
    await frame.waitForSelector("#view-create:not([hidden])", { timeout: 10000 });
    const createLoaded = await frame.waitForFunction(() => !/[Ll]oading the gateway|Loading agents/.test(document.getElementById("view-create")?.innerText || "Loading agents"), null, { timeout: 90000 }).then(() => true, () => false);
    check("view:create", "the member list loads", createLoaded);
    await shot("create-1280");
    await uxChecks(frame, "view:create@1280", "view-create");
    await page.setViewportSize({ width: 800, height: 900 });
    await page.waitForTimeout(300);
    await shot("create-800");
    await uxChecks(frame, "view:create@800", "view-create");
    await page.setViewportSize({ width: 1280, height: 900 });
    const preset = frame.locator('#view-create [data-f="preset"]');
    const routing = frame.locator('#view-create [data-f="modelRouting"]');
    const starter = snap.presets?.[0]?.name;
    check("view:create", "New squad offers presets and keeps current model routing by default",
      starter && await preset.count() === 1 && await routing.count() === 1 && await routing.inputValue() === "current");
    if (starter && await preset.count() && await routing.count()) {
      await preset.selectOption(starter);
      const backend = frame.locator('#view-create [data-f="backend"]');
      check("view:create", "a new preset squad defaults to OpenShell", await backend.count() === 1 && await backend.inputValue() === "openshell");
      await routing.focus();
      await routing.selectOption("local-only");
      check("view:create", "routing retains keyboard focus after the form refresh", await routing.evaluate(el => el === document.activeElement));
      const local = await frame.evaluate(() => {
        const view = document.getElementById("view-create");
        const available = window.state.catalog?.models?.data?.filter((model) => model.local && model.available).map((model) => model.key) || [];
        const choices = [...view.querySelectorAll('[data-f="localModel"] option')].map((option) => option.value).filter(Boolean);
        return available.length ? choices.length === available.length && choices.every((key) => available.includes(key))
          : !choices.length && view.innerText.includes("No verified local model") && view.innerText.includes("llama.cpp");
      });
      check("view:create", "Local only offers verified models or llama.cpp setup", await routing.inputValue() === "local-only" && local);
      await activate(frame, "#view-create details:has([data-gguf-search]) > summary", "view:create", "Find a GGUF model");
      check("view:create", "Hugging Face search waits for an explicit request",
        await frame.locator("#view-create [data-gguf-search]").isVisible() && !await frame.evaluate(() => !!window.state.ggufDiscovery));
      await shot("create-local-only");
      await routing.selectOption("current");
      check("view:create", "switching back removes local model choices and lookup",
        await routing.inputValue() === "current" && !await frame.locator('#view-create [data-f="localModel"], #view-create [data-gguf-search], #view-create [data-models-recheck]').count());
      if (snap.presets.some(p => p.name === "media-studio")) {
        await preset.selectOption("media-studio");
        await activate(frame, "#view-create .role-models > summary", "view:create", "Models by role");
        const role = id => frame.locator('#view-create [data-role-model="' + id + '"]');
        const keys = await role("audio").locator('option:not([value=""])').evaluateAll(els => els.map(el => el.value));
        if (keys.length > 1) {
          await role("audio").selectOption(keys[0]);
          await role("video").selectOption(keys[1]);
          check("view:create", "audio and video retain separate models across redraws",
            await role("audio").inputValue() === keys[0] && await role("video").inputValue() === keys[1] &&
            await role("mixer").inputValue() === "");
        }
        await role("mixer").scrollIntoViewIfNeeded();
        await shot("role-models");
        await page.setViewportSize({ width: 800, height: 900 });
        await role("video").scrollIntoViewIfNeeded();
        check("view:create", "role selectors align without clipping the form at tablet width",
          await frame.locator("#view-create [data-role-model]").evaluateAll(els => {
            const bounds = els.map(el => el.getBoundingClientRect());
            return bounds.length === 7 && bounds.every(b => b.width > 0 && b.left === bounds[0].left &&
              b.right === bounds[0].right && b.right <= document.documentElement.clientWidth);
          }));
        await shot("role-models-800");
        await uxChecks(frame, "view:roles@800", "view-create");
        await page.setViewportSize({ width: 1280, height: 900 });
      }
      await preset.selectOption("");
    }
  } else {
    check("view:create", "the squad switcher offers New squad", false);
  }
}
