import { describe, expect, it, vi } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { extractFunction } from "../../helpers/runtime-source.js";
import { varDecl } from "../../helpers/panel-function.js";

function renderSquadSettings(skin: string, draft?: Record<string, string>, skinImport?: { message: string; error: boolean }): string {
  const body =
    ["CUSTOM_SENTINEL", "SKIN_CUSTOMIZE_SENTINEL", "SKIN_TOKEN_KEYS", "SKIN_SHAPE_FIELDS", "SKIN_SHAPE_DEFAULTS", "CHOICES", "FIELD_LABELS", "RUNS_IN_HELP", "MEMORY_ADAPTER_OPTIONS", "MEMORY_ADAPTER_HELP", "HIDDEN_FIELDS", "DECLARED_NOT_ENFORCED"].map(varDecl).join("\n") +
    "\n" +
    ["esc", "splitList", "kebab", "capitalize", "normalizeColorInputHex", "skinDraftCollision", "skinEditorMarkup", "fieldFindings", "catalogSandboxBackend", "runsInShowsDocker", "runsInFieldMarkup", "optionsMarkup", "modelChoiceRows", "choiceMarkup", "fieldMarkup", "drawerSections", "renderFormFields"]
      .map((n) => extractFunction(PANEL_APP_SOURCE, n))
      .join("\n") +
    "\nfunction projectsEditorMarkup() { return ''; } function squadSettingsExtra() { return ''; } function stockPickerMarkup() { return ''; }\n" +
    "return renderFormFields;";
  const state = { catalog: null, draft, skinImport };
  const snapshot = { skins: [{ id: "modern", label: "Modern" }, { id: "arcade", label: "Arcade" }], manifest: { ephemerals: [] } };
  const render = new Function("state", "SNAPSHOT", "CATALOG", body)(state, snapshot, null) as (form: unknown) => string;
  return render({
    kind: "squad",
    id: "squad",
    isNew: false,
    fields: { name: "Dev", sandboxEnabled: "true", sandboxImage: "", sandboxNetwork: "", skin, dashboards: "", victory: "", skinName: "Arcade", skinFont: "" },
  });
}

describe("Look is a first setting", () => {
  it("sits outside Advanced, directly after Name, labelled Look", () => {
    const html = renderSquadSettings("modern");
    const advanced = html.indexOf("<details>");
    const select = html.indexOf('data-f="skin"');
    expect(select).toBeGreaterThan(-1);
    expect(select).toBeLessThan(advanced);
    expect(html).toContain("<label>Look<select data-f=\"skin\">");
    const afterName = html.slice(html.indexOf('data-f="name"'));
    expect(afterName.replace(/^[^]*?<\/label>/, "").startsWith("<label>Look")).toBe(true);
  });

  it("keeps the custom-look editor inside Advanced, hidden while a shipped look is selected", () => {
    const html = renderSquadSettings("modern");
    const advanced = html.indexOf("<details>");
    const editor = html.indexOf("data-skin-editor");
    expect(editor).toBeGreaterThan(advanced);
    expect(html).toMatch(/data-skin-editor="1" hidden/);
  });

  it("rebuilds an imported draft with its swatches, save name, and collision notice", () => {
    const html = renderSquadSettings("openclaw", { skin: "__customize__", skinName: "Modern", skinColorBg: "#123456" }, { message: "Loaded Modern.", error: false });
    expect(html).toContain('data-skin-editor="1">');
    expect(html).toContain('data-skin-id-preview>modern</span>');
    expect(html).toContain('This replaces the existing "Modern" skin.');
    expect(html).toContain('data-skin-colorpick="bg" value="#123456"');
    expect(html).toContain('aria-live="polite">Loaded Modern.</p>');
  });

  it("renders the editor shown when Customize… is the selected option", () => {
    expect(renderSquadSettings("__customize__")).not.toMatch(/data-skin-editor="1" hidden/);
  });

  it("choosing Customize… shows the editor and a shipped look hides it again", () => {
    const editor = { hidden: true, closest: () => details };
    const details = { open: false };
    const doc = { querySelector: () => editor };
    const body = extractFunction(PANEL_APP_SOURCE, "syncSkinEditor") + "\nreturn syncSkinEditor;";
    const previewSkinDraft = vi.fn();
    const applySkin = vi.fn();
    const sync = new Function("document", "previewSkinDraft", "applySkin", "SNAPSHOT", "state", body)(doc, previewSkinDraft, applySkin, { skin: { id: "modern" } }, {}) as (on: boolean) => void;
    sync(true);
    expect(editor.hidden).toBe(false);
    expect(details.open).toBe(true);
    expect(previewSkinDraft).toHaveBeenCalledTimes(1);
    sync(false);
    expect(editor.hidden).toBe(true);
    expect(applySkin).toHaveBeenCalledWith({ id: "modern" });
  });

  it("a hidden form field is not displayed (the drawer's flex rule no longer wins over the attribute)", () => {
    expect(PANEL_STYLE).toContain("#drawer .form .field[hidden] { display: none; }");
  });
});
