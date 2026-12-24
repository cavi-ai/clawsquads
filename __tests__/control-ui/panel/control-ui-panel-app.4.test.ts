import { describe, expect, it } from "vitest";

import { fitRow as tsFitRow, maxRowChars as tsMaxRowChars } from "../../../src/control-ui/graph/graph-layout.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { extractFunction, extractVarDecl, makeFn } from "../../helpers/runtime-source.js";
import { loadMoveHelpers, type FakeElement, loadFieldMarkupHelpers } from "../../helpers/panel-app-runtime.js";

type AvatarSizeHelpers = { avatarSizeWarning: (length: number) => string; AVATAR_MAX_CHARS: number };

/** Evaluates `AVATAR_MAX_CHARS` and `avatarSizeWarning` exactly as they appear in PANEL_APP_SOURCE —
 * both are self-contained (no closure over SNAPSHOT/state). */
function loadAvatarSizeHelpers(): AvatarSizeHelpers {
  const body =
    extractVarDecl(PANEL_APP_SOURCE, "AVATAR_MAX_CHARS") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "avatarSizeWarning") +
    "\nreturn { avatarSizeWarning: avatarSizeWarning, AVATAR_MAX_CHARS: AVATAR_MAX_CHARS };";
  return makeFn(body)() as AvatarSizeHelpers;
}

type FakeFileInput = { files: { content: string }[] | null; value: string };
type AvatarFileChangeHelpers = {
  handleAvatarFileChange: (fileInput: FakeFileInput, avatarInput: FakeElement | null, warnEl: (FakeElement & { hidden: boolean }) | null) => void;
};

/** Evaluates `AVATAR_MAX_CHARS`, `avatarSizeWarning`, and `handleAvatarFileChange` exactly as they
 * appear in PANEL_APP_SOURCE, with an injected `FileReader` (there is no real one in this Node test
 * environment) so a test drives the file-picker's size guard without a fake DOM beyond the three
 * plain objects handleAvatarFileChange itself takes as arguments. */
function loadAvatarFileChangeHelpers(FileReaderImpl: unknown): AvatarFileChangeHelpers {
  const body =
    extractVarDecl(PANEL_APP_SOURCE, "AVATAR_MAX_CHARS") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "avatarSizeWarning") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "handleAvatarFileChange") +
    "\nreturn { handleAvatarFileChange: handleAvatarFileChange };";
  const factory = makeFn("FileReader", body) as (fr: unknown) => AvatarFileChangeHelpers;
  return factory(FileReaderImpl);
}

/** A synchronous stand-in for the browser's FileReader: readAsDataURL fires onload immediately with
 * whatever string the fake "file" carries as its result, no async round trip needed. */
class FakeFileReader {
  result: string | null = null;
  onload: (() => void) | null = null;
  readAsDataURL(file: { content: string }) {
    this.result = file.content;
    if (this.onload) this.onload();
  }
}

type CatalogAgentsState = { agents?: { ok: boolean; reason?: string; data?: { id: string; inSquad?: string }[] } } | null;
type WhoHelpers = { addWhoMarkup: (catalogState: CatalogAgentsState) => string };

/** Evaluates `esc` and `addWhoMarkup` exactly as they appear in PANEL_APP_SOURCE — the Who step is
 * pure (only reads the catalogState it is given), so it extracts and runs standalone. */
function loadWhoHelpers(): WhoHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "esc") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "hasUsableHostAgent") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "templateTile") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "addWhoMarkup") +
    "\nreturn { addWhoMarkup: addWhoMarkup };";
  return makeFn(body)() as WhoHelpers;
}

type AddNewHelpers = { addNewMarkup: () => string };

/** Evaluates `addNewMarkup` exactly as it appears in PANEL_APP_SOURCE — D8's escape hatch from the
 * Existing-agent form (/add=new): the old Who step's New fighter / Specialist tiles, minus the
 * Existing-agent tile. Pure (no arguments, no closure), so it extracts and runs standalone. */
function loadAddNewHelpers(): AddNewHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "templateTile") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "addNewMarkup") + "\nreturn { addNewMarkup: addNewMarkup };";
  return makeFn(body)() as AddNewHelpers;
}

type ChoiceHelpers = { choiceMarkup: (key: string, value: string, list: { value: string; label: string }[], ok: boolean, reason: string) => string };

/** Evaluates `esc` and `choiceMarkup` exactly as they appear in PANEL_APP_SOURCE — the CHOICES
 * control is pure (list/ok/reason are already resolved by the caller), so it extracts standalone.
 * CUSTOM_SENTINEL is pulled in as a var declaration for the same reason ID_PATTERN is above. */
function loadChoiceHelpers(): ChoiceHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "esc") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "CUSTOM_SENTINEL") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "optionsMarkup") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "choiceMarkup") +
    "\nreturn { choiceMarkup: choiceMarkup };";
  return makeFn(body)() as ChoiceHelpers;
}

describe("addWhoMarkup", () => {
  it("offers the three Who tiles, enabling Existing agent when the catalog has a squad-eligible agent", () => {
    const { addWhoMarkup } = loadWhoHelpers();
    const html = addWhoMarkup({ agents: { ok: true, data: [{ id: "scout-2" }] } });
    expect(html).toContain("Add to the squad");
    expect(html).toContain('data-goto="/add=host"');
    expect(html).toContain('data-goto="/add=shape:specialist"');
    expect(html).toContain('data-goto="/add=shape:ephemeral"');
    expect(html).not.toContain('class="tile" disabled data-goto="/add=host"');
  });

  it("disables Existing agent, with the reason, while the catalog is still loading", () => {
    const { addWhoMarkup } = loadWhoHelpers();
    const html = addWhoMarkup(null);
    expect(html).toContain('class="tile" disabled data-goto="/add=host"');
    expect(html).toContain("loading the gateway&#39;s agents…");
  });

  it("disables Existing agent when every host agent is already in a squad", () => {
    const { addWhoMarkup } = loadWhoHelpers();
    const html = addWhoMarkup({ agents: { ok: true, data: [{ id: "atlas", inSquad: "squad-alpha" }] } });
    expect(html).toContain('class="tile" disabled data-goto="/add=host"');
    expect(html).toContain("every agent this gateway runs is already in a squad");
  });

  it("disables Existing agent, with the reason, when the agents source failed", () => {
    const { addWhoMarkup } = loadWhoHelpers();
    const html = addWhoMarkup({ agents: { ok: false, reason: "no gateway" } });
    expect(html).toContain('class="tile" disabled data-goto="/add=host"');
    expect(html).toContain("no gateway");
  });

  it("carries a REFRESH control", () => {
    const { addWhoMarkup } = loadWhoHelpers();
    expect(addWhoMarkup(null)).toContain("data-refresh-catalog");
  });
});

describe("addNewMarkup (D8's /add=new escape hatch)", () => {
  it("offers New fighter and Specialist, but no Existing agent tile", () => {
    const { addNewMarkup } = loadAddNewHelpers();
    const html = addNewMarkup();
    expect(html).toContain('data-goto="/add=shape:specialist"');
    expect(html).toContain('data-goto="/add=shape:ephemeral"');
    expect(html).not.toContain('data-goto="/add=host"');
  });
});

// The Scan workspace skills tile (/add=scan) sits alongside New fighter / Specialist on both ADD
// wizard grids — addWhoMarkup (no usable host agent) and addNewMarkup (the Existing-agent form's
// "Advanced: create a new agent instead" escape hatch) — so it is reachable from the ADD strip
// whichever grid is showing, without touching D8's own host-agent routing.
describe("addWhoMarkup / addNewMarkup — Scan workspace skills tile", () => {
  it("addWhoMarkup offers a Scan workspace skills tile alongside New fighter / Specialist", () => {
    const { addWhoMarkup } = loadWhoHelpers();
    const html = addWhoMarkup({ agents: { ok: true, data: [{ id: "scout-2" }] } });
    expect(html).toContain('data-goto="/add=scan"');
    expect(html).toContain("Scan workspace skills");
  });

  it("addNewMarkup offers it too", () => {
    const { addNewMarkup } = loadAddNewHelpers();
    expect(addNewMarkup()).toContain('data-goto="/add=scan"');
  });
});

describe("choiceMarkup", () => {
  it("lists Inherit first for model, then the given list, then Custom…", () => {
    const { choiceMarkup } = loadChoiceHelpers();
    const html = choiceMarkup("model", "", [{ value: "opus", label: "Opus · default" }], true, "");
    expect(html).toContain('<option value="" selected>Inherit</option>');
    expect(html).toContain('<option value="opus">Opus · default</option>');
    expect(html).toContain("Custom…");
    expect(html).toContain('data-f-custom="model" value="" hidden');
  });

  it("uses None (not Inherit) as the empty option for role/domain", () => {
    const { choiceMarkup } = loadChoiceHelpers();
    expect(choiceMarkup("role", "", [], true, "")).toContain(">None</option>");
  });

  it("preselects Custom… and unhides the custom input when the value is not in the list", () => {
    const { choiceMarkup } = loadChoiceHelpers();
    const html = choiceMarkup("model", "sonnet-shadow", [{ value: "opus", label: "Opus" }], true, "");
    expect(html).toMatch(/<option value="__custom__" selected>Custom…<\/option>/);
    expect(html).toContain('data-f-custom="model" value="sonnet-shadow">');
    expect(html).not.toContain('data-f-custom="model" value="sonnet-shadow" hidden');
  });

  it("puts rows flagged other into one Other models optgroup after the main rows", () => {
    const { choiceMarkup } = loadChoiceHelpers();
    const html = choiceMarkup(
      "model",
      "z-other",
      [
        { value: "a-main", label: "A main" },
        { value: "z-other", label: "Z other", other: true },
      ],
      true,
      "",
    );
    expect(html).toContain('<option value="a-main">A main</option><optgroup label="Other models"><option value="z-other" selected>Z other</option></optgroup>');
    expect(html.indexOf("A main")).toBeLessThan(html.indexOf("Other models"));
    expect(html).toContain('data-f-custom="model" value="" hidden');
  });

  it("keeps a model picker a select, with the reason under it, when the model source is not ok", () => {
    const { choiceMarkup } = loadChoiceHelpers();
    const html = choiceMarkup("model", "", [], false, "loading the gateway's catalog…");
    expect(html).toContain('<select data-f="model">');
    expect(html).toContain(">Inherit</option>");
    expect(html).toContain("Custom…");
    expect(html).toContain("loading the gateway&#39;s catalog…");
    expect(html).not.toMatch(/<input data-f="model"/);
  });

  it("falls back to a plain input plus the reason when the source is not ok", () => {
    const { choiceMarkup } = loadChoiceHelpers();
    const html = choiceMarkup("domain", "delivery", [], false, "no gateway");
    expect(html).toBe('<input data-f="domain" value="delivery"><p class="dim">no gateway</p>');
  });
});

describe("fieldMarkup: model picker for an ephemeral", () => {
  const models = [
    { key: "p/best", name: "Best", available: true, local: false, configured: true, isDefault: true },
    { key: "p/conf", name: "Conf", available: false, local: false, configured: true, isDefault: false },
    { key: "p/rest", name: "Rest", available: false, local: false, configured: false, isDefault: false },
  ];

  it("marks the default and disables unavailable models even when configured", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers({ manifest: { ephemerals: [] } }, { models: { ok: true, data: models } });
    const html = fieldMarkup("model", "", { kind: "ephemeral", id: "e1", fields: {} });
    expect(html).toContain('<select data-f="model">');
    expect(html).toContain('<option value="p/best">Best (default)</option>');
    expect(html).toContain('<optgroup label="Other models"><option value="p/conf" disabled>Conf · unavailable</option>');
    expect(html).toContain('<option value="p/rest" disabled>Rest · unavailable</option>');
    expect(html).not.toMatch(/<input data-f="model"/);
  });

  it("is still a select while the catalog has not loaded", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers({ manifest: { ephemerals: [] } }, null);
    const html = fieldMarkup("model", "", { kind: "ephemeral", id: "e1", fields: {} });
    expect(html).toContain('<select data-f="model">');
    expect(html).toContain("loading the gateway");
  });
});

describe("fieldMarkup", () => {
  it("suggests stock templates from the live catalog alongside host roles", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers(
      { manifest: { coordinator: { id: "atlas" }, specialists: [{ id: "sage" }] } },
      { stockTemplates: [{ ref: "stock:librarian" }, { ref: "stock:builder" }] },
    );
    const html = fieldMarkup("template", "stock:librarian", { kind: "member", id: "sage", fields: {} });
    expect(html).toContain('<option value="stock:librarian">');
    expect(html).toContain('<option value="stock:builder">');
    expect(html).toContain('<option value="role:researcher">');
  });
  it("renders runTimeoutSeconds as a number input with a 0 minimum and no invented default", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers({ manifest: { ephemerals: [] } });
    const html = fieldMarkup("runTimeoutSeconds", "", { kind: "ephemeral", id: "e1", fields: {} });
    expect(html).toContain('<input type="number" min="0" step="1" data-f="runTimeoutSeconds" value="">');
  });

  it("carries an existing runTimeoutSeconds value through", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers({ manifest: { ephemerals: [] } });
    const html = fieldMarkup("runTimeoutSeconds", "30", { kind: "ephemeral", id: "e1", fields: {} });
    expect(html).toContain('value="30"');
  });

  it("keeps the avatar text box and adds a file picker plus a hidden size-warning line", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers({});
    const html = fieldMarkup("avatar", "data:image/png;base64,abc", { kind: "identity", id: "atlas", fields: {} });
    expect(html).toContain('<input data-f="avatar" value="data:image/png;base64,abc">');
    expect(html).toContain('<input type="file" accept="image/*" data-avatar-file="1">');
    expect(html).toContain('<p class="dim" data-avatar-warn="1" hidden></p>');
  });

  it("sandboxImage offers the host's default image plus Custom…, seeded from the catalog's sandbox source", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers({}, { sandbox: { ok: true, data: { image: "ghcr.io/openclaw/sandbox:latest" }, ms: 4 } });
    const html = fieldMarkup("sandboxImage", "ghcr.io/openclaw/sandbox:latest", { kind: "squad", id: "squad", fields: {} });
    expect(html).toContain('<option value="ghcr.io/openclaw/sandbox:latest" selected>ghcr.io/openclaw/sandbox:latest (host default)</option>');
    expect(html).toContain("Custom…");
  });

  it("sandboxNetwork falls back to a plain input plus the reason when the catalog's sandbox source failed", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers({}, { sandbox: { ok: false, reason: "gateway unreachable", ms: 4 } });
    const html = fieldMarkup("sandboxNetwork", "custom-net", { kind: "squad", id: "squad", fields: {} });
    expect(html).toContain('<input data-f="sandboxNetwork" value="custom-net">');
    expect(html).toContain("gateway unreachable");
  });

  it("toolsAllow explains what it means and shows the parsed value back as chips", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers({ manifest: { ephemerals: [] } });
    const html = fieldMarkup("toolsAllow", "Bash, Read", { kind: "ephemeral", id: "e1", fields: {} });
    expect(html).toContain("may use; empty allows every tool");
    expect(html).toContain('<span class="tag">Bash</span>');
    expect(html).toContain('<span class="tag">Read</span>');
  });

  it("toolsDeny shows no chips row when nothing is set", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers({ manifest: { ephemerals: [] } });
    const html = fieldMarkup("toolsDeny", "", { kind: "ephemeral", id: "e1", fields: {} });
    expect(html).toContain("may never use; empty blocks none");
    expect(html).not.toContain('class="tag"');
  });

  it("labels the skills escape hatch as not in this agent's catalog", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers({ manifest: { ephemerals: [] } }, { skills: { ok: true, data: { list: [{ name: "bash-mastery" }] } } });
    const html = fieldMarkup("skills", "bash-mastery, custom-skill", { kind: "ephemeral", id: "e1", fields: {} });
    expect(html).toContain("Other — not in this agent&#39;s catalog (comma-separated)");
    expect(html).toContain('data-f="skillsOther" value="custom-skill"');
  });
});

describe("avatarSizeWarning", () => {
  it("returns an empty string for a data URI within the manifest's avatar limit", () => {
    const { avatarSizeWarning } = loadAvatarSizeHelpers();
    expect(avatarSizeWarning(1000)).toBe("");
  });

  it("names the limit when the data URI is over it", () => {
    const { avatarSizeWarning, AVATAR_MAX_CHARS } = loadAvatarSizeHelpers();
    const msg = avatarSizeWarning(AVATAR_MAX_CHARS + 1);
    expect(msg).toContain(String(AVATAR_MAX_CHARS));
    expect(msg.length).toBeGreaterThan(0);
  });
});

describe("handleAvatarFileChange", () => {
  it("fills the avatar input with the read data URI when it fits the limit", () => {
    const { handleAvatarFileChange } = loadAvatarFileChangeHelpers(FakeFileReader);
    const fileInput: FakeFileInput = { files: [{ content: "data:image/png;base64,AAA" }], value: "x" };
    const avatarInput: FakeElement = { value: "", textContent: "", matches: () => false };
    const warnEl: FakeElement & { hidden: boolean } = { value: "", textContent: "", hidden: false, matches: () => false };

    handleAvatarFileChange(fileInput, avatarInput, warnEl);

    expect(avatarInput.value).toBe("data:image/png;base64,AAA");
    expect(warnEl.hidden).toBe(true);
    expect(warnEl.textContent).toBe("");
  });

  it("refuses and reports instead of filling the avatar input when the file is over the limit", () => {
    const { handleAvatarFileChange } = loadAvatarFileChangeHelpers(FakeFileReader);
    const big = "data:image/png;base64," + "A".repeat(2_800_010);
    const fileInput: FakeFileInput = { files: [{ content: big }], value: "should-be-cleared" };
    const avatarInput: FakeElement = { value: "", textContent: "", matches: () => false };
    const warnEl: FakeElement & { hidden: boolean } = { value: "", textContent: "", hidden: true, matches: () => false };

    handleAvatarFileChange(fileInput, avatarInput, warnEl);

    expect(avatarInput.value).toBe("");
    expect(warnEl.hidden).toBe(false);
    expect(warnEl.textContent).toContain("2800000");
    expect(fileInput.value).toBe("");
  });

  it("does nothing when no file was picked", () => {
    const { handleAvatarFileChange } = loadAvatarFileChangeHelpers(FakeFileReader);
    const fileInput: FakeFileInput = { files: [], value: "" };
    const avatarInput: FakeElement = { value: "keep-me", textContent: "", matches: () => false };
    const warnEl: FakeElement & { hidden: boolean } = { value: "", textContent: "", hidden: true, matches: () => false };

    handleAvatarFileChange(fileInput, avatarInput, warnEl);

    expect(avatarInput.value).toBe("keep-me");
  });
});

describe("actionBody", () => {
  it("builds the assign POST body from the drawer's fields", () => {
    const { actionBody } = loadMoveHelpers();
    const body = actionBody("assign", { fields: { assignMember: "atlas", task: "ship it", priority: "high", notes: "careful" } });
    expect(body).toEqual({ action: "assign", args: { member: "atlas", task: "ship it", priority: "high", notes: "careful" } });
  });

  it("drops a blank notes field from the assign body instead of sending an empty string", () => {
    const { actionBody } = loadMoveHelpers();
    const body = actionBody("assign", { fields: { assignMember: "atlas", task: "ship it", priority: "normal", notes: "" } });
    expect(body?.args).toEqual({ member: "atlas", task: "ship it", priority: "normal" });
    // JSON.stringify (what post() actually sends) drops an undefined-valued key entirely, which is
    // what keeps a blank notes field from tripping the server's "ephemeral accepts only emoji"-style
    // undefined-vs-empty-string checks.
    expect(JSON.parse(JSON.stringify(body))).toEqual({ action: "assign", args: { member: "atlas", task: "ship it", priority: "normal" } });
  });

  it("builds a confirm:true dispatch body regardless of form", () => {
    const { actionBody } = loadMoveHelpers();
    expect(actionBody("dispatch", null)).toEqual({ action: "dispatch", args: { confirm: true } });
  });

  it("builds the set-identity POST body, dropping blank name/emoji/avatar fields", () => {
    const { actionBody } = loadMoveHelpers();
    const full = actionBody("identity", { fields: { identityMember: "atlas", name: "Atlas", emoji: "🧭", avatar: "https://x/y.png" } });
    expect(full).toEqual({ action: "set-identity", args: { member: "atlas", name: "Atlas", emoji: "🧭", avatar: "https://x/y.png" } });

    const emojiOnly = actionBody("identity", { fields: { identityMember: "scout-1", name: "", emoji: "🦉", avatar: "" } });
    expect(emojiOnly).toEqual({ action: "set-identity", args: { member: "scout-1", emoji: "🦉" } });
  });

  it("prefers form.id over fields.identityMember — CHANGE FACE's form carries the target as id, not a picked field", () => {
    const { actionBody } = loadMoveHelpers();
    const body = actionBody("identity", { id: "vale", fields: { name: "Vale", emoji: "", avatar: "" } });
    expect(body).toEqual({ action: "set-identity", args: { member: "vale", name: "Vale" } });
  });
});

type StampRow = { at: number; runs: number; successRate: number; tokensPerRun: number; costPerRun: number | null; medianDurationMs: number };
type ResultsHelpers = { renderStampCompare: (stamps: StampRow[]) => string };

/** Evaluates `esc`, `fmtTokens`, `compareStamps` and `renderStampCompare` exactly as they appear
 * in PANEL_APP_SOURCE — the RESULTS view's before/after panel is self-contained (no closure over
 * SNAPSHOT/state), so it extracts and runs standalone like the other pure helpers above. */
function loadResultsHelpers(): ResultsHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "esc") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "fmtTokens") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "compareStamps") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "durationWords") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderStampCompare") +
    "\nreturn { renderStampCompare: renderStampCompare };";
  return makeFn(body)() as ResultsHelpers;
}

describe("RESULTS view", () => {
  it("uses the documented #results hash route", () => {
    expect(PANEL_APP_SOURCE).toContain('"#results"');
  });

  it("renders the BETTER verdict when tokens/run fell and success rate did not drop", () => {
    const { renderStampCompare } = loadResultsHelpers();
    const stamps: StampRow[] = [
      { at: 1, runs: 5, successRate: 80, tokensPerRun: 1000, costPerRun: 0.5, medianDurationMs: 4000 },
      { at: 2, runs: 5, successRate: 80, tokensPerRun: 800, costPerRun: 0.4, medianDurationMs: 3500 },
    ];
    const html = renderStampCompare(stamps);
    expect(html).toContain("BETTER");
    expect(html).toContain("verdict-better");
    expect(html).toContain("-200"); // tokens/run fell 1000 -> 800: the delta must carry its sign
  });

  it("renders the INSUFFICIENT verdict below the 3-run floor, and nothing below 2 stamps", () => {
    const { renderStampCompare } = loadResultsHelpers();
    const stamps: StampRow[] = [
      { at: 1, runs: 1, successRate: 100, tokensPerRun: 500, costPerRun: null, medianDurationMs: 1000 },
      { at: 2, runs: 1, successRate: 0, tokensPerRun: 900, costPerRun: null, medianDurationMs: 1200 },
    ];
    expect(renderStampCompare(stamps)).toContain("INSUFFICIENT");
    expect(renderStampCompare([stamps[0]!])).toBe("");
    expect(renderStampCompare([])).toBe("");
  });

  it("leaves the cost row out when either side has no cost, and words the time plainly", () => {
    const { renderStampCompare } = loadResultsHelpers();
    const stamps: StampRow[] = [
      { at: 1, runs: 3, successRate: 90, tokensPerRun: 1000, costPerRun: null, medianDurationMs: 2000 },
      { at: 2, runs: 3, successRate: 90, tokensPerRun: 1000, costPerRun: null, medianDurationMs: 2000 },
    ];
    const html = renderStampCompare(stamps);
    expect(html).not.toContain("no price");
    expect(html).not.toContain("Cost a card");
    expect(html).toContain("no change");
    const slower = renderStampCompare([{ ...stamps[0]!, costPerRun: 0.5 }, { ...stamps[1]!, costPerRun: 0.75, medianDurationMs: 62000 }]);
    expect(slower).toContain("Cost a card");
    expect(slower).toContain("+1 min");
    expect(slower).not.toContain("ms<");
  });
});

// Focus preservation across a same-drawer re-render (a poll tick, the catalog landing): the two
// pure helpers render() uses to name the focused control and find it again afterwards.
type FocusHelpers = {
  drawerFocusKey: (el: { getAttribute: (name: string) => string | null; type?: string; value?: string } | null) => string | null;
  drawerFocusSelector: (key: string | null) => string | null;
};
function loadFocusHelpers(): FocusHelpers {
  const body =
    "var DRAWER_FOCUS_ATTRS = " + (PANEL_APP_SOURCE.match(/var DRAWER_FOCUS_ATTRS = (\[[^\]]*\]);/)?.[1] ?? "[]") + ";\n" +
    extractFunction(PANEL_APP_SOURCE, "drawerFocusKey") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "drawerFocusSelector") +
    "\nreturn { drawerFocusKey: drawerFocusKey, drawerFocusSelector: drawerFocusSelector };";
  return makeFn(body)() as FocusHelpers;
}
const fakeEl = (attrs: Record<string, string>, extra: { type?: string; value?: string } = {}) => ({
  getAttribute: (name: string) => (name in attrs ? attrs[name]! : null),
  ...extra,
});

describe("drawer focus preservation", () => {
  it("names a field, a tile, and a checkbox by the attribute that identifies it", () => {
    const { drawerFocusKey } = loadFocusHelpers();
    expect(drawerFocusKey(fakeEl({ "data-f": "role" }))).toBe("data-f=role");
    expect(drawerFocusKey(fakeEl({ "data-goto": "/add=host" }))).toBe("data-goto=/add=host");
    expect(drawerFocusKey(fakeEl({ "data-f": "skills" }, { type: "checkbox", value: "1password" }))).toBe("data-f=skills&value=1password");
    expect(drawerFocusKey(fakeEl({ "data-victory-test": "1" }))).toBe("data-victory-test=1");
    expect(drawerFocusKey(fakeEl({ class: "tile" }))).toBeNull();
    expect(drawerFocusKey(null)).toBeNull();
  });

  it("disambiguates a radio group's shared data-f by its own value, same as a checkbox group — the skin customize editor's shape rows share one data-f across several radios", () => {
    const { drawerFocusKey } = loadFocusHelpers();
    expect(drawerFocusKey(fakeEl({ "data-f": "skinShapeRadius" }, { type: "radio", value: "md" }))).toBe("data-f=skinShapeRadius&value=md");
    expect(drawerFocusKey(fakeEl({ "data-f": "skinShapeRadius" }, { type: "radio", value: "lg" }))).toBe("data-f=skinShapeRadius&value=lg");
  });

  it("turns the key back into a drawer-scoped selector, values quoted, checkbox value included", () => {
    const { drawerFocusSelector } = loadFocusHelpers();
    expect(drawerFocusSelector("data-f=role")).toBe('#drawer [data-f="role"]');
    expect(drawerFocusSelector("data-goto=/add=host")).toBe('#drawer [data-goto="/add=host"]');
    expect(drawerFocusSelector("data-f=skills&value=1password")).toBe('#drawer [data-f="skills"][value="1password"]');
    expect(drawerFocusSelector('data-copy=say "hi"')).toBe('#drawer [data-copy="say \\"hi\\""]');
    expect(drawerFocusSelector(null)).toBeNull();
  });
});

type FitRowHelpers = { fitRow: (text: string, maxChars: number) => string; maxRowChars: (boxWidthPx: number, fontSizePx: number) => number };

/** Evaluates `fitRow` and `maxRowChars` exactly as they appear in PANEL_APP_SOURCE (D7, hand-ported
 * from graph-layout.ts) — both are pure functions with no closure over SNAPSHOT/state. */
function loadFitRowHelpers(): FitRowHelpers {
  const body =
    extractVarDecl(PANEL_APP_SOURCE, "CHAR_WIDTH_EM") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "ROW_INSET_PX") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "maxRowChars") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "fitRow") +
    "\nreturn { fitRow: fitRow, maxRowChars: maxRowChars };";
  return makeFn(body)() as FitRowHelpers;
}

describe("fitRow/maxRowChars — runtime hand-port matches the TS original (D7)", () => {
  it("maxRowChars agrees across a table of box widths and font sizes", () => {
    const { maxRowChars } = loadFitRowHelpers();
    for (const [boxWidthPx, fontSizePx] of [[180, 11], [160, 11], [180, 15], [10, 11], [0, 11], [400, 11]] as const) {
      expect(maxRowChars(boxWidthPx, fontSizePx)).toBe(tsMaxRowChars(boxWidthPx, fontSizePx));
    }
  });

  it("fitRow agrees across a table of texts and caps", () => {
    const { fitRow } = loadFitRowHelpers();
    const cases: Array<[string, number]> = [
      ["", 5],
      ["GATEWAY OK", 20],
      ["MEM DELIVERY/VALE · 0 · GATEWAY KO", 20],
      ["LEADER · PLANNER · HOST · GATEWAY OK", 0],
      ["LEADER · PLANNER · HOST · GATEWAY OK", 1],
      ["LEADER · PLANNER · HOST · GATEWAY OK", 7],
    ];
    for (const [text, maxChars] of cases) {
      expect(fitRow(text, maxChars)).toBe(tsFitRow(text, maxChars));
    }
  });
});
