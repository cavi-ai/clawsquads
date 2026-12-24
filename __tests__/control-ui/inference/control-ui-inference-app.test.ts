import { describe, expect, it } from "vitest";

import { INFERENCE_APP_SOURCE } from "../../../src/control-ui/inference/inference-app.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { renderPanelHtml } from "../../../src/control-ui/panel/panel-html.js";
import { extractFunction } from "../../helpers/runtime-source.js";

const fn = (name: string) => extractFunction(INFERENCE_APP_SOURCE, name);

type Status = {
  library: { enabled: boolean; vaultPath: string; source: string; scope: string; exists: boolean };
  squadsDir: { path: string; source: string; exists: boolean; savedPath?: string };
  office: { hostWorkspace?: string; source?: string };
};
type Ui = { values: Record<string, string>; editing: Record<string, boolean>; confirm: unknown; busy: boolean; error: string | null; note: string | null; failed?: boolean };

function load() {
  const body =
    "var state = { inference: null };\nvar DIR_HINTS = {};\n" +
    [extractFunction(PANEL_APP_SOURCE, "esc"), extractFunction(PANEL_APP_SOURCE, "dirFieldSpec"), extractFunction(PANEL_APP_SOURCE, "dirBarMarkup")].join("\n") +
    "\nvar INFER_VAULT_KEY = " + JSON.stringify("plugins.entries.memory-wiki.config.vault.path") +
    ";\nvar INFER_SQUADS_KEY = " + JSON.stringify("plugins.entries.clawsquads.config.squadsDir") + ";\n" +
    [fn("inferConfirmFor"), fn("inferConfirmMarkup"), fn("inferEditorMarkup"), fn("inferenceBlockMarkup")].join("\n") +
    "\nreturn { state, inferConfirmFor, inferenceBlockMarkup };";
  return new Function(body)() as {
    state: { inference: Status | null };
    inferConfirmFor: (kind: string, status: Status, value: string) => { lines: string[]; action: string; args: Record<string, unknown>; progress?: boolean };
    inferenceBlockMarkup: (status: Status | null, ui: Ui, scope: string, hints: Record<string, never>) => string;
  };
}
const app = load();

const status = (over: Partial<Status["library"]> = {}, squads: Partial<Status["squadsDir"]> = {}): Status => ({
  library: { enabled: true, vaultPath: "/state/wiki/main", source: "default location", scope: "global", exists: true, ...over },
  squadsDir: { path: "/state/squads", source: "default location", exists: true, ...squads },
  office: {},
});
const ui = (over: Partial<Ui> = {}): Ui => ({ values: {}, editing: {}, confirm: null, busy: false, error: null, note: null, ...over });

describe("inference confirm", () => {
  it("names the exact config key and value for a link, and offers to enable memory-wiki when it is off", () => {
    const on = app.inferConfirmFor("link", status(), "/lib/mine");
    expect(on.lines).toEqual(["Set plugins.entries.memory-wiki.config.vault.path to /lib/mine"]);
    expect(on.action).toBe("library-link");
    expect(on.args).toEqual({ path: "/lib/mine", enable: false, confirm: true });
    const off = app.inferConfirmFor("link", status({ enabled: false }), "/lib/mine");
    expect(off.lines).toContain("Also enable memory-wiki (openclaw plugins enable memory-wiki).");
    expect(off.args).toEqual({ path: "/lib/mine", enable: true, confirm: true });
  });

  it("names wiki init and the resolved vault for Create library, with a progress bar", () => {
    const c = app.inferConfirmFor("init", status({ exists: false, vaultPath: "/state/wiki/main" }), "");
    expect(c.lines[0]).toBe("Run openclaw wiki init to create the library at /state/wiki/main");
    expect(c.action).toBe("library-init");
    expect(c.progress).toBe(true);
  });

  it("names the squads key, the mkdir and that existing squads stay", () => {
    const c = app.inferConfirmFor("squads", status(), "/new/squads");
    expect(c.lines[0]).toBe("Set plugins.entries.clawsquads.config.squadsDir to /new/squads");
    expect(c.lines.join(" ")).toMatch(/created if it is missing/);
    expect(c.lines.join(" ")).toMatch(/stay where they are/);
    expect(c.action).toBe("squads-dir-set");
  });
});

describe("inferenceBlockMarkup", () => {
  it("shows the detected vault with its source and Link; offers Create library only when missing or off", () => {
    const found = app.inferenceBlockMarkup(status({ source: "memory-wiki config" }), ui(), "library", {});
    expect(found).toContain("memory-wiki config");
    expect(found).toContain("/state/wiki/main");
    expect(found).toContain("Link existing library…");
    expect(found).not.toContain("Create library");
    const missing = app.inferenceBlockMarkup(status({ exists: false }), ui(), "library", {});
    expect(missing).toContain("Create library");
    expect(missing).toContain("not created yet");
    const off = app.inferenceBlockMarkup(status({ enabled: false }), ui(), "library", {});
    expect(off).toContain("memory-wiki is off");
    expect(off).toContain("Create library");
  });

  it("shows the squads folder and its source, a saved path pending reload, and a Browse input only while editing", () => {
    const html = app.inferenceBlockMarkup(status({}, { source: "plugin config", savedPath: "/saved" }), ui(), "squads", {});
    expect(html).toContain("plugin config");
    expect(html).toContain("Saved as /saved");
    expect(html).not.toContain('data-f="squadsDirPath"');
    const editing = app.inferenceBlockMarkup(status(), ui({ editing: { squadsDirPath: true } }), "squads", {});
    expect(editing).toContain('data-f="squadsDirPath"');
    expect(editing).toContain('data-browse="squadsDirPath"');
  });

  it("scope library omits the squads folder and scope squads omits the library", () => {
    expect(app.inferenceBlockMarkup(status(), ui(), "library", {})).not.toContain("Squads folder");
    expect(app.inferenceBlockMarkup(status(), ui(), "squads", {})).not.toContain("Library");
  });

  it("renders the confirm strip with a working progress bar and escapes the path", () => {
    const confirm = app.inferConfirmFor("link", status(), '/lib/<b>"x"');
    const html = app.inferenceBlockMarkup(status(), ui({ confirm, busy: true, editing: { libraryPath: true } }), "library", {});
    expect(html).toContain("&lt;b&gt;");
    expect(html).not.toContain("<b>\"x\"");
    expect(html).toMatch(/role="progressbar" aria-label="Working">/);
    expect(html).toContain("Working…");
  });

  it("says it is loading, or could not read, when there is no status", () => {
    expect(app.inferenceBlockMarkup(null, ui(), "all", {})).toContain("Reading the host");
    expect(app.inferenceBlockMarkup(null, ui({ failed: true }), "all", {})).toContain("Could not read");
  });
});

describe("panel html", () => {
  it("ships the inference runtime and the browse keys for its two inputs", () => {
    expect(PANEL_APP_SOURCE).toContain('key === "libraryPath"');
    expect(PANEL_APP_SOURCE).toContain('key === "squadsDirPath"');
    expect(renderPanelHtml({ configured: false, reason: "x", squads: [] } as never)).toContain("function inferenceAfterRender");
  });
});
