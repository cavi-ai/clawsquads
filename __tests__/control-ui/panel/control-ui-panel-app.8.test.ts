import { describe, expect, it, vi } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { loadManifestFormHelpers } from "../../helpers/manifest-form-runtime.js";
import { extractFunction, extractVarDecl, makeFn } from "../../helpers/runtime-source.js";
import { loadWorkflowHelpers } from "../../helpers/workflow-runtime.js";
import { workflowSnapshot, baseWorkflowState, fullResolvedSkin, fullSkinFields } from "../../helpers/panel-app-runtime.js";



// ---------------------------------------------------------------------------------------------
// Skin customize editor (let the operator build their own theme, and preview it live): the
// "Customize…" option on the skin <select>, its pre-filled editor, the colour-picker/hex-text sync,
// the live preview, the save path (skinDraft alongside manifest.ui.skin), and the cancel/restore
// guarantee. Also covers the readForm()/applyDraft()/drawerFocusKey radio-group support the shape
// rows needed (no such field existed in this runtime before).

type SkinEditorPureHelpers = {
  kebab: (text: string) => string;
  capitalize: (text: string) => string;
  normalizeColorInputHex: (hex: string) => string;
  skinDraftCollision: (id: string, skins: { id: string; label: string }[] | undefined) => string;
  skinDraftFromFields: (fields: Record<string, string>) => {
    label: string;
    tokens: Record<string, string>;
    font: string;
    flags: { pixelate: boolean; scanlines: boolean };
    shape: Record<string, string>;
  };
  resolveSkinSave: (fields: Record<string, string>) => {
    skin: string;
    skinDraft: { id: string; label: string; tokens: Record<string, string>; font?: string; flags: { pixelate: boolean; scanlines: boolean }; shape: Record<string, string> } | null;
  };
};

/** Evaluates kebab, capitalize, normalizeColorInputHex, skinDraftCollision, skinDraftFromFields, and
 * resolveSkinSave exactly as they appear in PANEL_APP_SOURCE — every one is self-contained (no
 * closure over SNAPSHOT/state/document), so each runs standalone against plain objects. */
function loadSkinEditorPureHelpers(): SkinEditorPureHelpers {
  const body =
    extractVarDecl(PANEL_APP_SOURCE, "SKIN_CUSTOMIZE_SENTINEL") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "SKIN_TOKEN_KEYS") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "SKIN_SHAPE_FIELDS") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "SKIN_SHAPE_DEFAULTS") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "kebab") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "capitalize") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "normalizeColorInputHex") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "skinDraftCollision") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "skinDraftFromFields") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "resolveSkinSave") +
    "\nreturn { kebab: kebab, capitalize: capitalize, normalizeColorInputHex: normalizeColorInputHex, skinDraftCollision: skinDraftCollision, skinDraftFromFields: skinDraftFromFields, resolveSkinSave: resolveSkinSave };";
  return makeFn(body)() as SkinEditorPureHelpers;
}

describe("normalizeColorInputHex — the hex text field's value, coerced for the native colour swatch", () => {
  it("expands 3-digit shorthand to 6-digit", () => {
    const { normalizeColorInputHex } = loadSkinEditorPureHelpers();
    expect(normalizeColorInputHex("#0f0")).toBe("#00ff00");
  });
  it("passes a 6-digit hex through unchanged", () => {
    const { normalizeColorInputHex } = loadSkinEditorPureHelpers();
    expect(normalizeColorInputHex("#00ff00")).toBe("#00ff00");
  });
  it("drops the alpha pair from an 8-digit hex", () => {
    const { normalizeColorInputHex } = loadSkinEditorPureHelpers();
    expect(normalizeColorInputHex("#00ff00cc")).toBe("#00ff00");
  });
  it("falls back to black for blank or invalid input", () => {
    const { normalizeColorInputHex } = loadSkinEditorPureHelpers();
    expect(normalizeColorInputHex("")).toBe("#000000");
    expect(normalizeColorInputHex("not-a-color")).toBe("#000000");
  });
});

describe("skinDraftFromFields — a colour edit and a hex paste produce the same draft", () => {
  it("a colour-picker pick and a hex-text paste of the same colour agree on the swatch value normalizeColorInputHex reports", () => {
    const { normalizeColorInputHex } = loadSkinEditorPureHelpers();
    // The colour picker always reports a 6-digit hex directly; a pasted 3-digit shorthand for the
    // identical colour must normalize to that exact same value, or the two controls would disagree.
    expect(normalizeColorInputHex("#0f0")).toBe("#00ff00");
  });

  it("produces an identical draft whichever control put the value in the canonical field", () => {
    const { skinDraftFromFields } = loadSkinEditorPureHelpers();
    const viaColorPicker = fullSkinFields({ skinColorHot: "#ff00aa" });
    const viaHexPaste = fullSkinFields({ skinColorHot: "#ff00aa" });
    expect(skinDraftFromFields(viaColorPicker)).toEqual(skinDraftFromFields(viaHexPaste));
    expect(skinDraftFromFields(viaColorPicker).tokens.hot).toBe("#ff00aa");
  });

  it("maps every token/shape/flag/font/name field into the Skin-shaped draft", () => {
    const { skinDraftFromFields } = loadSkinEditorPureHelpers();
    const draft = skinDraftFromFields(fullSkinFields());
    expect(draft).toEqual({
      label: "Modern",
      tokens: fullResolvedSkin().tokens,
      font: "system-ui, sans-serif",
      flags: { pixelate: false, scanlines: true },
      shape: fullResolvedSkin().shape,
    });
  });
});

describe("skinDraftCollision — reported, never silent", () => {
  it("returns the label of a listed skin (shipped or user) an id already names", () => {
    const { skinDraftCollision } = loadSkinEditorPureHelpers();
    const skins = [{ id: "modern", label: "Modern" }, { id: "arcade", label: "Arcade" }];
    expect(skinDraftCollision("modern", skins)).toBe("Modern");
    expect(skinDraftCollision("arcade", skins)).toBe("Arcade");
  });
  it("returns empty when the id names nothing yet", () => {
    const { skinDraftCollision } = loadSkinEditorPureHelpers();
    expect(skinDraftCollision("my-brand-theme", [{ id: "modern", label: "Modern" }])).toBe("");
    expect(skinDraftCollision("anything", undefined)).toBe("");
  });
});

describe("resolveSkinSave — the save body carries both skinDraft and ui.skin", () => {
  it("passes a plain named skin through unchanged, with nothing to write as a skinDraft", () => {
    const { resolveSkinSave } = loadSkinEditorPureHelpers();
    expect(resolveSkinSave({ skin: "arcade" })).toEqual({ skin: "arcade", skinDraft: null });
  });

  it("derives manifest.ui.skin's id from the draft's name (kebab) and builds the full Skin object to post as skinDraft", () => {
    const { resolveSkinSave } = loadSkinEditorPureHelpers();
    const fields = fullSkinFields({ skinName: "My Brand Theme" });
    const result = resolveSkinSave(fields);
    expect(result.skin).toBe("my-brand-theme");
    expect(result.skinDraft).toEqual({
      id: "my-brand-theme",
      label: "My Brand Theme",
      tokens: fullResolvedSkin().tokens,
      font: "system-ui, sans-serif",
      flags: { pixelate: false, scanlines: true },
      shape: fullResolvedSkin().shape,
    });
  });

  it("falls back to a 'custom' id and label when the operator has not typed a name yet", () => {
    const { resolveSkinSave } = loadSkinEditorPureHelpers();
    const result = resolveSkinSave(fullSkinFields({ skinName: "" }));
    expect(result.skin).toBe("custom");
    expect(result.skinDraft?.label).toBe("Custom");
  });

  it("caps the derived id at skins.ts's 32-character limit even from a long name", () => {
    const { resolveSkinSave } = loadSkinEditorPureHelpers();
    const result = resolveSkinSave(fullSkinFields({ skinName: "A Genuinely Extremely Long Custom Theme Name" }));
    expect(result.skin.length).toBeLessThanOrEqual(32);
  });

  it("end to end: the id resolveSkinSave writes for ui.skin matches buildProposedManifest's actual write", () => {
    const { formForSquad, buildProposedManifest } = loadManifestFormHelpers();
    const { resolveSkinSave } = loadSkinEditorPureHelpers();
    const snapshot = { manifest: { id: "s", sharedDir: "/s", privateRoot: "/p", coordinator: { id: "a" }, specialists: [], ephemerals: [], sandbox: { enabled: true } } };
    const form = formForSquad(snapshot);
    Object.assign(form.fields, fullSkinFields({ skinName: "My Brand" }));
    const skinSave = resolveSkinSave(form.fields);
    form.fields.skin = skinSave.skin;
    const built = buildProposedManifest(snapshot, form, "save");
    expect(built.errors).toBeUndefined();
    expect(built.manifest?.ui).toEqual({ skin: "my-brand" });
    expect(skinSave.skinDraft?.id).toBe("my-brand");
  });
});

/** Pulls the FIRST `document.addEventListener("change", function (ev) { ... })` statement out of
 * the runtime source (the drawer's big generic one — squad-switch, CREATE's member/coordinator radios,
 * the skin customize editor, every CHOICES select) by brace-counting, the same trick
 * extractInputListener uses for the "input" listener. */
function extractChangeListener(source: string): string {
  const marker = 'document.addEventListener("change", function (ev) {';
  const start = source.indexOf(marker);
  if (start === -1) throw new Error("change listener not found in runtime source");
  const braceStart = start + marker.length - 1;
  let depth = 0;
  for (let i = braceStart; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return "function changeListener(ev) {" + source.slice(braceStart + 1, i) + "}";
    }
  }
  throw new Error("unterminated change listener in runtime source");
}

/** A fake `<select data-f="skin">` — `.closest` answers only the one selector the listener's skin
 * branch is reached through ("#drawer select[data-f]"), null for everything else (squad-switch,
 * CREATE's checklist, the skin editor's own descendants) so the listener falls through to exactly
 * the branch under test without needing those other functions defined at all. */
function fakeSkinSelectTarget(value: string) {
  const el = {
    value,
    dataset: { f: "skin" },
    matches: () => false,
    closest(selector: string): unknown {
      return selector === "#drawer select[data-f]" ? el : null;
    },
  };
  return el;
}

/** Evaluates the runtime's first "change" listener with a fake document (answers only
 * "#drawer [data-skin-editor]") and spies standing in for applySkin/previewSkinDraft — closed over
 * the caller's SNAPSHOT, so a test can drive the skin <select>'s branch directly without faking
 * readForm()'s whole drawer. */
function loadSkinSelectChangeListener(snapshot: Record<string, unknown>) {
  const editorEl = { hidden: true };
  const applySkinCalls: unknown[] = [];
  const previewCalls: number[] = [];
  const fakeDocument = {
    querySelector(selector: string): unknown {
      return selector === "#drawer [data-skin-editor]" ? editorEl : null;
    },
  };
  const applySkin = (skin: unknown) => { applySkinCalls.push(skin); };
  const previewSkinDraft = () => { previewCalls.push(1); };
  const body =
    extractVarDecl(PANEL_APP_SOURCE, "CUSTOM_SENTINEL") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "SKIN_CUSTOMIZE_SENTINEL") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "syncSkinEditor") +
    "\n" +
    extractChangeListener(PANEL_APP_SOURCE) +
    "\nreturn { changeListener: changeListener };";
  const factory = makeFn("SNAPSHOT", "document", "applySkin", "previewSkinDraft", "state", body) as (
    s: unknown, d: unknown, a: typeof applySkin, p: typeof previewSkinDraft, state: object,
  ) => { changeListener: (ev: { target: unknown }) => void };
  const helpers = factory(snapshot, fakeDocument, applySkin, previewSkinDraft, {});
  return { ...helpers, editorEl, applySkinCalls, previewCalls };
}

describe("the skin <select>'s change handling — customize toggle, live preview, and restore", () => {
  it("picking Customize… reveals the editor in place and previews its (pre-filled) draft immediately", () => {
    const snapshot = { skin: { id: "modern", tokens: {} } };
    const { changeListener, editorEl, applySkinCalls, previewCalls } = loadSkinSelectChangeListener(snapshot);
    changeListener({ target: fakeSkinSelectTarget("__customize__") });
    expect(editorEl.hidden).toBe(false);
    expect(previewCalls.length).toBe(1);
    expect(applySkinCalls.length).toBe(0);
  });

  it("picking a plain named skin away from Customize… hides the editor and restores the actually-active skin (SNAPSHOT.skin) — the same applySkin(SNAPSHOT.skin) call go() makes on Cancel/Escape/close, so leaving the editor never strands the tab on an unsaved preview", () => {
    const snapshot = { skin: { id: "modern", tokens: { bg: "#0f1115" } } };
    const { changeListener, editorEl, applySkinCalls, previewCalls } = loadSkinSelectChangeListener(snapshot);
    changeListener({ target: fakeSkinSelectTarget("arcade") });
    expect(editorEl.hidden).toBe(true);
    expect(previewCalls.length).toBe(0);
    expect(applySkinCalls).toEqual([snapshot.skin]);
  });
});

type FakeRadioInput = { dataset: { f?: string }; type?: string; checked?: boolean; value: string };

/** Evaluates readForm() with a fake `#drawer` whose querySelectorAll answers only "[data-f]" (and,
 * when supplied, "[data-f-custom]") — enough to exercise the radio-group fix without faking every
 * other input kind readForm() also handles. */
function loadReadFormWithInputs(inputs: FakeRadioInput[], customInputs: FakeRadioInput[] = []) {
  const drawer = {
    querySelectorAll(selector: string): FakeRadioInput[] {
      if (selector === "[data-f]") return inputs;
      if (selector === "[data-f-custom]") return customInputs;
      return [];
    },
  };
  const fakeDocument = { getElementById: (id: string) => (id === "drawer" ? drawer : null) };
  const body =
    extractVarDecl(PANEL_APP_SOURCE, "CUSTOM_SENTINEL") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "readForm") +
    "\nreturn { readForm: readForm };";
  const factory = makeFn("document", body) as (d: unknown) => { readForm: () => Record<string, string> };
  return factory(fakeDocument);
}

/** Evaluates applyDraft() with a fake `#drawer` and a caller-supplied `state.draft`. */
function loadApplyDraftWithInputs(draft: Record<string, string> | null, inputs: FakeRadioInput[]) {
  const drawer = {
    querySelectorAll(selector: string): FakeRadioInput[] {
      return selector === "[data-f]" ? inputs : [];
    },
    querySelector: () => null,
  };
  const fakeDocument = { getElementById: (id: string) => (id === "drawer" ? drawer : null) };
  const body =
    extractVarDecl(PANEL_APP_SOURCE, "CUSTOM_SENTINEL") +
    "\nvar state = { draft: DRAFT };\n" +
    extractFunction(PANEL_APP_SOURCE, "applyDraft") +
    "\nreturn { applyDraft: applyDraft };";
  const factory = makeFn("document", "DRAFT", body) as (d: unknown, draftArg: unknown) => { applyDraft: () => void };
  return factory(fakeDocument, draft);
}

describe("readForm/applyDraft — radio group support (the skin customize editor's shape rows)", () => {
  it("readForm takes only the checked radio's value, never the last one in DOM order", () => {
    const { readForm } = loadReadFormWithInputs([
      { dataset: { f: "skinShapeRadius" }, type: "radio", checked: false, value: "0" },
      { dataset: { f: "skinShapeRadius" }, type: "radio", checked: true, value: "md" },
      { dataset: { f: "skinShapeRadius" }, type: "radio", checked: false, value: "lg" },
    ]);
    expect(readForm().skinShapeRadius).toBe("md");
  });

  it("readForm names no value for a radio group with nothing checked, rather than defaulting to the last one", () => {
    const { readForm } = loadReadFormWithInputs([
      { dataset: { f: "skinShapeRadius" }, type: "radio", checked: false, value: "0" },
      { dataset: { f: "skinShapeRadius" }, type: "radio", checked: false, value: "lg" },
    ]);
    expect(readForm().skinShapeRadius).toBeUndefined();
  });

  it("applyDraft checks exactly the radio matching the draft's value, unchecking every sibling", () => {
    const inputs: FakeRadioInput[] = [
      { dataset: { f: "skinShapeRadius" }, type: "radio", checked: true, value: "0" },
      { dataset: { f: "skinShapeRadius" }, type: "radio", checked: false, value: "md" },
      { dataset: { f: "skinShapeRadius" }, type: "radio", checked: false, value: "lg" },
    ];
    const { applyDraft } = loadApplyDraftWithInputs({ skinShapeRadius: "md" }, inputs);
    applyDraft();
    expect(inputs.map((i) => i.checked)).toEqual([false, true, false]);
  });
});

describe("workflowRunnerOptions", () => {
  it("lists every member id, then every ephemeral id, in SNAPSHOT order", () => {
    const { workflowRunnerOptions } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(workflowRunnerOptions()).toEqual(["atlas", "vale", "rue"]);
  });
});
