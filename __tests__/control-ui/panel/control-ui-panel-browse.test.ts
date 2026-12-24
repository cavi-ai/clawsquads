import { describe, expect, it, vi } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { extractFunction, extractVarDecl } from "../../helpers/runtime-source.js";

const fn = (name: string) => extractFunction(PANEL_APP_SOURCE, name);
const asyncFn = (name: string) => `async ${extractFunction(PANEL_APP_SOURCE, name)}`;

type Entry = { name: string; path: string; hidden?: boolean };
type BrowseState = {
  key: string; mode: string; label: string; path: string; parent: string; home: string; entries: Entry[];
  showHidden: boolean; busy: boolean; error: string | null; seq: number; walkUp: boolean; failedPath: string; focusFirst: boolean;
};
type Spec = { mode: "single" | "list"; missing: "create" | "error"; label: string };
type Hint = { kind: string; text: string };

type Pure = {
  dirFieldSpec: (key: string) => Spec | null;
  isAbsolutePath: (p: string) => boolean;
  dirBarMarkup: (key: string, value: string, hints: Record<string, { value: string; kind: string; text: string }>) => string;
  dirHintFor: (spec: Spec, results: { path: string; status: string; error?: string }[]) => Hint | null;
  browseStartPath: (value: string, mode: string) => string;
  browseParentPath: (p: string) => string;
  browseApplyPick: (mode: string, current: string, picked: string) => string;
  browseNextFocus: (keys: string[], current: string, press: string) => string | null;
  browseMarkup: (b: BrowseState) => string;
};

function loadPure(): Pure {
  const body =
    [fn("esc"), fn("splitList"), fn("dirFieldSpec"), fn("isAbsolutePath"), fn("dirBarMarkup"), fn("dirHintFor"), fn("browseStartPath"), fn("browseParentPath"), fn("browseApplyPick"), fn("browseNextFocus"), fn("browseMarkup")].join("\n") +
    "\nreturn { dirFieldSpec, isAbsolutePath, dirBarMarkup, dirHintFor, browseStartPath, browseParentPath, browseApplyPick, browseNextFocus, browseMarkup };";
  return new Function(body)() as Pure;
}
const pure = loadPure();

function browseState(over: Partial<BrowseState> = {}): BrowseState {
  return {
    key: "projPath_r0", mode: "single", label: "project path", path: "/Users/alex/work", parent: "/Users/alex", home: "/Users/alex",
    entries: [
      { name: "app", path: "/Users/alex/work/app" },
      { name: ".cache", path: "/Users/alex/work/.cache", hidden: true },
    ],
    showHidden: false, busy: false, error: null, seq: 0, walkUp: false, failedPath: "", focusFirst: false,
    ...over,
  };
}

describe("dirFieldSpec", () => {
  it("names every directory input and nothing else", () => {
    expect(pure.dirFieldSpec("sharedDir")).toMatchObject({ mode: "single", missing: "create" });
    expect(pure.dirFieldSpec("privateRoot")).toMatchObject({ mode: "single", missing: "create" });
    expect(pure.dirFieldSpec("projPath_r0")).toMatchObject({ mode: "single", missing: "error" });
    expect(pure.dirFieldSpec("projPath_n12")).toMatchObject({ mode: "single", missing: "error" });
    expect(pure.dirFieldSpec("sharedRoots")).toMatchObject({ mode: "list", missing: "error" });
    expect(pure.dirFieldSpec("extraSharedRoots")).toMatchObject({ mode: "list", missing: "error" });
    for (const other of ["avatar", "projId_r0", "projName_r0", "name", "id", "role"]) expect(pure.dirFieldSpec(other)).toBeNull();
  });
});

describe("browse path helpers", () => {
  it("starts at the input's value, a list's last entry, else the host home", () => {
    expect(pure.browseStartPath("/a/b", "single")).toBe("/a/b");
    expect(pure.browseStartPath("  /a/b  ", "single")).toBe("/a/b");
    expect(pure.browseStartPath("/a, /b/c", "list")).toBe("/b/c");
    expect(pure.browseStartPath("", "single")).toBe("");
    expect(pure.browseStartPath("relative/dir", "single")).toBe("");
    expect(pure.browseStartPath("/a, relative", "list")).toBe("");
  });

  it("walks to the parent, / for a top-level folder and the host home at the root", () => {
    expect(pure.browseParentPath("/a/b/c")).toBe("/a/b");
    expect(pure.browseParentPath("/a/b/")).toBe("/a");
    expect(pure.browseParentPath("/a")).toBe("/");
    expect(pure.browseParentPath("/")).toBe("");
    expect(pure.browseParentPath("C:\\work\\app")).toBe("C:\\work");
    expect(pure.browseParentPath("C:\\work")).toBe("C:\\");
  });

  it("Use this folder replaces a single value and appends once to a comma list", () => {
    expect(pure.browseApplyPick("single", "/old", "/new")).toBe("/new");
    expect(pure.browseApplyPick("list", "", "/new")).toBe("/new");
    expect(pure.browseApplyPick("list", "/a, /b", "/new")).toBe("/a, /b, /new");
    expect(pure.browseApplyPick("list", "/a, /b", "/a")).toBe("/a, /b");
  });
});

describe("browseMarkup", () => {
  it("is a modal dialog with the path, Up, the folders, Show hidden and Use this folder", () => {
    const html = pure.browseMarkup(browseState());
    expect(html).toContain('role="dialog" aria-modal="true"');
    expect(html).toContain('<input data-bf="path" value="/Users/alex/work"');
    expect(html).toContain('data-browse-up="1">Up</button>');
    expect(html).toContain('data-browse-enter="/Users/alex/work/app"');
    expect(html).toContain("Use this folder");
    expect(html).toContain("Show hidden (1)");
  });

  it("lists hidden folders only while Show hidden is on", () => {
    expect(pure.browseMarkup(browseState())).not.toContain(".cache");
    const shown = pure.browseMarkup(browseState({ showHidden: true }));
    expect(shown).toContain(".cache");
    expect(shown).toMatch(/data-browse-hidden="1" checked/);
  });

  it("shows the loading bar only while a listing is in flight and disables Use this folder then", () => {
    const busy = pure.browseMarkup(browseState({ busy: true }));
    expect(busy).toContain('role="progressbar" aria-label="Loading folders"><i>');
    expect(busy).toMatch(/data-browse-use="1" disabled/);
    const idle = pure.browseMarkup(browseState());
    expect(idle).toContain('aria-label="Loading folders" hidden>');
    expect(idle).not.toMatch(/data-browse-use="1" disabled/);
  });

  it("shows a failed listing inline, with Retry, and keeps the previous rows", () => {
    const html = pure.browseMarkup(browseState({ error: "listing timed out" }));
    expect(html).toContain('<div class="browse-err" role="alert">listing timed out');
    expect(html).toContain("data-browse-retry");
    expect(html).toContain("data-browse-enter");
  });

  it("disables Up at the root and says so when a folder has no subfolders", () => {
    expect(pure.browseMarkup(browseState({ parent: "" }))).toMatch(/data-browse-up="1" disabled/);
    expect(pure.browseMarkup(browseState({ entries: [] }))).toContain("No subfolders here.");
  });

  it("escapes every path and name", () => {
    const html = pure.browseMarkup(browseState({ path: '/x"><b>', entries: [{ name: "<u>", path: '/x"><u>' }] }));
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<u>");
    expect(html).toContain("&lt;u&gt;");
  });
});

describe("browseNextFocus (keyboard)", () => {
  const keys = ["up", "home", "path", "e:0", "e:2", "e:5", "hidden", "use", "cancel"];
  it("moves Down/Up through the folder rows and Up from the first row to the Up button", () => {
    expect(pure.browseNextFocus(keys, "e:0", "ArrowDown")).toBe("e:2");
    expect(pure.browseNextFocus(keys, "e:5", "ArrowDown")).toBe("e:5");
    expect(pure.browseNextFocus(keys, "e:2", "ArrowUp")).toBe("e:0");
    expect(pure.browseNextFocus(keys, "e:0", "ArrowUp")).toBe("up");
    expect(pure.browseNextFocus(keys, "e:2", "Home")).toBe("e:0");
    expect(pure.browseNextFocus(keys, "e:0", "End")).toBe("e:5");
  });

  it("leaves every other key and every other control alone", () => {
    expect(pure.browseNextFocus(keys, "path", "ArrowDown")).toBeNull();
    expect(pure.browseNextFocus(keys, "e:0", "a")).toBeNull();
    expect(pure.browseNextFocus([], "e:0", "ArrowDown")).toBeNull();
  });
});

describe("dir hints", () => {
  const create = pure.dirFieldSpec("sharedDir")!;
  const project = pure.dirFieldSpec("projPath_r0")!;
  const roots = pure.dirFieldSpec("sharedRoots")!;

  it("a missing sharedDir/privateRoot will be created, a missing project folder is an error", () => {
    expect(pure.dirHintFor(create, [{ path: "/a", status: "missing" }])).toEqual({ kind: "note", text: "will be created on save" });
    expect(pure.dirHintFor(project, [{ path: "/a", status: "missing" }])).toEqual({ kind: "error", text: "folder not found" });
  });

  it("an existing folder is ok; a list names the missing ones", () => {
    expect(pure.dirHintFor(project, [{ path: "/a", status: "exists" }])).toEqual({ kind: "ok", text: "exists" });
    expect(pure.dirHintFor(roots, [{ path: "/a", status: "exists" }, { path: "/b", status: "exists" }])).toEqual({ kind: "ok", text: "all 2 exist" });
    expect(pure.dirHintFor(roots, [{ path: "/a", status: "exists" }, { path: "/b", status: "missing" }])).toEqual({ kind: "error", text: "folder not found: /b" });
  });

  it("a relative path or a failed check warns instead of erroring, and nothing to check is no hint", () => {
    expect(pure.dirHintFor(project, [{ path: "rel", status: "relative" }])).toEqual({ kind: "warn", text: "not an absolute path: rel" });
    expect(pure.dirHintFor(project, [{ path: "/a", status: "error", error: "listing timed out" }])).toEqual({ kind: "warn", text: "could not check: listing timed out" });
    expect(pure.dirHintFor(project, [])).toBeNull();
  });

  it("the hint under an input renders only while the input still holds the value it was computed for", () => {
    const hints = { sharedDir: { value: "/a", kind: "ok", text: "exists" } };
    expect(pure.dirBarMarkup("sharedDir", "/a", hints)).toContain('<span class="dirhint ok" data-dir-hint="sharedDir"');
    expect(pure.dirBarMarkup("sharedDir", "/a", hints)).toContain(">exists</span>");
    expect(pure.dirBarMarkup("sharedDir", "/b", hints)).toContain('<span class="dirhint" data-dir-hint="sharedDir"');
    expect(pure.dirBarMarkup("sharedDir", "/b", hints)).not.toContain("exists");
  });

  it("every Browse button is a real button naming its field", () => {
    const html = pure.dirBarMarkup("projPath_r0", "", {});
    expect(html).toContain('<button type="button" class="btn ghost" data-browse="projPath_r0" aria-label="Browse for project path">Browse…</button>');
  });
});

describe("Browse buttons are on every directory input", () => {
  it("the Projects editor row, the CREATE form, and the member/ephemeral shared-roots fields carry one", () => {
    const body =
      [fn("esc"), extractVarDecl(PANEL_APP_SOURCE, "DIR_HINTS"), fn("splitList"), fn("dirFieldSpec"), fn("dirBarMarkup"), fn("projectRowsFromFields"), fn("projectsEditorMarkup"), fn("fieldMarkup")].join("\n") +
      "\nreturn { projectsEditorMarkup, fieldMarkup };";
    const stubs = 'var FIELD_LABELS = { sharedRoots: "Shared roots", extraSharedRoots: "Extra shared roots" }; var CHOICES = {}; function fieldFindings() { return []; }';
    const helpers = new Function(`${stubs}\n${body}`)() as {
      projectsEditorMarkup: (form: { fields: Record<string, string> }) => string;
      fieldMarkup: (key: string, value: string, form: { kind: string; id: string }) => string;
    };
    const projects = helpers.projectsEditorMarkup({ fields: { projId_r0: "web", projName_r0: "", projPath_r0: "/work/web", projId_n0: "", projName_n0: "", projPath_n0: "" } });
    expect(projects).toContain('data-browse="projPath_r0"');
    expect(projects).toContain('data-browse="projPath_n0"');
    const eph = helpers.fieldMarkup("sharedRoots", "/a, /b", { kind: "ephemeral", id: "scout" });
    expect(eph).toContain('<input data-f="sharedRoots" value="/a, /b">');
    expect(eph).toContain('data-browse="sharedRoots"');
    expect(helpers.fieldMarkup("extraSharedRoots", "", { kind: "member", id: "m" })).toContain('data-browse="extraSharedRoots"');
    expect(PANEL_APP_SOURCE).toContain('dirBarMarkup("sharedDir", derivedDirs.sharedDir, DIR_HINTS)');
    expect(PANEL_APP_SOURCE).toContain('dirBarMarkup("privateRoot", derivedDirs.privateRoot, DIR_HINTS)');
  });

  it("the stylesheet defines the browser, its loading bar and the hint colours", () => {
    for (const rule of ["#browse .browse-box", "#browse .browse-load", ".dirhint.error", "@keyframes browse-slide"]) expect(PANEL_STYLE).toContain(rule);
  });
});

// ---- the browser's behaviour, against a fake document and a fake gateway ----

type FakeEl = {
  id?: string; value?: string; innerHTML?: string; textContent?: string; className?: string; checked?: boolean;
  dataset?: Record<string, string>; focused?: boolean; events?: { type: string }[];
  getAttribute?: (n: string) => string | null; contains?: (n: unknown) => boolean; focus?: () => void;
  dispatchEvent?: (ev: { type: string }) => void; querySelector?: (s: string) => unknown; querySelectorAll?: (s: string) => unknown[];
  closest?: (s: string) => unknown; matches?: (s: string) => boolean; classList?: { contains: (c: string) => boolean };
};

type Rig = {
  host: FakeEl;
  inputs: Record<string, FakeEl>;
  hintEls: Record<string, FakeEl>;
  openers: Record<string, FakeEl>;
  calls: { path?: string; nonce?: string; action?: string }[];
  api: {
    browseOpen: (key: string) => void; browseClose: () => void; browseUse: () => void; browseLoad: (p: string) => Promise<void>;
    validateDirInput: (key: string, value: string) => Promise<void>; getBrowse: () => BrowseState | null; getHints: () => Record<string, { value: string; kind: string; text: string }>;
    onBrowseKeydown: (ev: unknown) => void; onBrowseClick: (ev: unknown) => void; onBrowseChange: (ev: unknown) => void; browseRender: () => void;
  };
};

type Reply = { ok: boolean; status?: number; json?: unknown; hang?: boolean; reject?: string };

function makeRig(listings: Record<string, Reply>, opts: { timeoutMs?: number } = {}): Rig {
  const host: FakeEl = { innerHTML: "", contains: () => false, querySelector: () => null, querySelectorAll: () => [] };
  const inputs: Record<string, FakeEl> = {};
  const hintEls: Record<string, FakeEl> = {};
  const openers: Record<string, FakeEl> = {};
  const calls: Rig["calls"] = [];
  const document = {
    activeElement: null,
    body: { appendChild: () => undefined },
    getElementById: (id: string) => (id === "browse" ? host : null),
    createElement: () => host,
    querySelector: (sel: string) => {
      const input = /^#(?:drawer|view-create) \[data-f="([^"]+)"\]$/.exec(sel);
      if (input) return sel.startsWith("#drawer") ? (inputs[input[1]!] ?? null) : null;
      const opener = /^\[data-browse="([^"]+)"\]$/.exec(sel);
      if (opener) return openers[opener[1]!] ?? null;
      const hint = /^\[data-dir-hint="([^"]+)"\]$/.exec(sel);
      if (hint) return hintEls[hint[1]!] ?? null;
      return null;
    },
    querySelectorAll: (sel: string) => {
      const hint = /^\[data-dir-hint="([^"]+)"\]$/.exec(sel);
      return hint && hintEls[hint[1]!] ? [hintEls[hint[1]!]] : [];
    },
  };
  const fetchFake = vi.fn(async (_url: string, init: { body: string; signal?: AbortSignal }) => {
    const sent = JSON.parse(init.body) as { nonce: string; action: string; args: { path?: string } };
    calls.push({ path: sent.args.path, nonce: sent.nonce, action: sent.action });
    const reply = listings[sent.args.path ?? ""] ?? { ok: false, status: 422, json: { ok: false, errors: ["ENOENT: no such file or directory"], missing: true } };
    if (reply.reject) throw new Error(reply.reject);
    if (reply.hang) {
      return new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    }
    return { status: reply.status ?? 200, json: async () => reply.json };
  });
  const decls = [extractVarDecl(PANEL_APP_SOURCE, "BROWSE_TIMEOUT_MS"), extractVarDecl(PANEL_APP_SOURCE, "DIR_HINT_MAX_ENTRIES"), extractVarDecl(PANEL_APP_SOURCE, "DIR_HINTS"), extractVarDecl(PANEL_APP_SOURCE, "DIR_HINT_SEQ"), extractVarDecl(PANEL_APP_SOURCE, "BROWSE")]
    .join("\n")
    .replace("20000", String(opts.timeoutMs ?? 20000));
  const fns = [
    fn("esc"), fn("splitList"), fn("dirFieldSpec"), fn("isAbsolutePath"), fn("dirBarMarkup"), fn("dirHintFor"), fn("browseStartPath"), fn("browseParentPath"),
    fn("browseApplyPick"), fn("browseNextFocus"), fn("browseMarkup"), fn("browseHost"), fn("browseInputFor"), asyncFn("browseCall"), fn("browseRender"), asyncFn("browseLoad"),
    fn("browseOpen"), fn("browseClose"), fn("browseUse"), fn("setDirHint"), asyncFn("validateDirInput"), fn("onBrowseClick"), fn("onBrowseChange"), fn("onBrowseKeydown"),
  ].join("\n");
  const body = `${decls}\n${fns}\nfunction getBrowse() { return BROWSE; }\nfunction getHints() { return DIR_HINTS; }\nreturn { browseOpen, browseClose, browseUse, browseLoad, validateDirInput, getBrowse, getHints, onBrowseKeydown, onBrowseClick, onBrowseChange, browseRender };`;
  const api = new Function("SNAPSHOT", "document", "fetch", "Event", body)({ nonce: "n".repeat(40) }, document, fetchFake, class { type: string; constructor(type: string) { this.type = type; } }) as Rig["api"];
  return { host, inputs, hintEls, openers, calls, api };
}

function inputEl(value: string): FakeEl {
  const el: FakeEl = { value, events: [], dispatchEvent: (ev) => el.events!.push(ev) };
  return el;
}
const list = (path: string, parent: string | undefined, names: string[]): Reply => ({
  ok: true,
  json: { ok: true, path, ...(parent ? { parent } : {}), home: "/Users/alex", entries: names.map((n) => ({ name: n, path: `${path === "/" ? "" : path}/${n}`, ...(n.startsWith(".") ? { hidden: true } : {}) })) },
});
const missing: Reply = { ok: false, status: 422, json: { ok: false, errors: ["ENOENT: no such file or directory, scandir"], missing: true } };

describe("the Browse dialog against a fake gateway", () => {
  it("opens on the input's folder, shows the loading bar while listing, then the folders", async () => {
    const rig = makeRig({ "/work/web": list("/work/web", "/work", ["src", "docs", ".git"]) });
    rig.inputs.projPath_r0 = inputEl("/work/web");
    rig.api.browseOpen("projPath_r0");
    expect(rig.host.innerHTML).toContain('role="progressbar" aria-label="Loading folders"><i>');
    await vi.waitFor(() => expect(rig.api.getBrowse()!.busy).toBe(false));
    expect(rig.calls).toEqual([{ path: "/work/web", nonce: "n".repeat(40), action: "browse-dir" }]);
    expect(rig.host.innerHTML).toContain('aria-label="Loading folders" hidden>');
    expect(rig.host.innerHTML).toContain('data-browse-enter="/work/web/src"');
    expect(rig.host.innerHTML).not.toContain(".git");
  });

  it("starts at the host home for an empty input and at the parent for a folder that does not exist", async () => {
    const home = makeRig({ "": list("/Users/alex", "/Users", ["work"]) });
    home.inputs.sharedDir = inputEl("");
    home.api.browseOpen("sharedDir");
    await vi.waitFor(() => expect(home.api.getBrowse()!.busy).toBe(false));
    expect(home.calls.map((c) => c.path)).toEqual([undefined]);
    expect(home.api.getBrowse()!.path).toBe("/Users/alex");

    const walk = makeRig({ "/srv/squads/new/shared": missing, "/srv/squads/new": missing, "/srv/squads": list("/srv/squads", "/srv", ["old"]) });
    walk.inputs.sharedDir = inputEl("/srv/squads/new/shared");
    walk.api.browseOpen("sharedDir");
    await vi.waitFor(() => expect(walk.api.getBrowse()!.busy).toBe(false));
    expect(walk.calls.map((c) => c.path)).toEqual(["/srv/squads/new/shared", "/srv/squads/new", "/srv/squads"]);
    expect(walk.api.getBrowse()!.path).toBe("/srv/squads");
  });

  it("entering a folder, Up and Home each list through the host", async () => {
    const rig = makeRig({
      "/work": list("/work", "/", ["web"]),
      "/work/web": list("/work/web", "/work", ["src"]),
      "/": list("/", undefined, ["work"]),
      "": list("/Users/alex", "/Users", []),
    });
    rig.inputs.projPath_r0 = inputEl("/work");
    rig.api.browseOpen("projPath_r0");
    await vi.waitFor(() => expect(rig.api.getBrowse()!.busy).toBe(false));
    const click = (attr: string, value = "") => rig.api.onBrowseClick({ target: { closest: (s: string) => (s === `[${attr}]` ? { getAttribute: () => value } : null) } });
    click("data-browse-enter", "/work/web");
    await vi.waitFor(() => expect(rig.api.getBrowse()!.path).toBe("/work/web"));
    click("data-browse-up");
    await vi.waitFor(() => expect(rig.api.getBrowse()!.path).toBe("/work"));
    click("data-browse-home");
    await vi.waitFor(() => expect(rig.api.getBrowse()!.path).toBe("/Users/alex"));
    expect(rig.calls.map((c) => c.path)).toEqual(["/work", "/work/web", "/work", undefined]);
  });

  it("a failed or slow listing shows the error inline, keeps the rows and never leaves the dialog busy", async () => {
    const rig = makeRig({ "/work": list("/work", "/", ["web"]), "/work/web": { ok: false, reject: "boom" } });
    rig.inputs.projPath_r0 = inputEl("/work");
    rig.api.browseOpen("projPath_r0");
    await vi.waitFor(() => expect(rig.api.getBrowse()!.busy).toBe(false));
    await rig.api.browseLoad("/work/web");
    const b = rig.api.getBrowse()!;
    expect(b.busy).toBe(false);
    expect(b.path).toBe("/work");
    expect(b.error).toBe("could not reach the gateway: boom");
    expect(rig.host.innerHTML).toContain("could not reach the gateway: boom");
    expect(rig.host.innerHTML).toContain('data-browse-enter="/work/web"');

    const slow = makeRig({ "/work": { ok: false, hang: true } }, { timeoutMs: 5 });
    slow.inputs.projPath_r0 = inputEl("/work");
    slow.api.browseOpen("projPath_r0");
    await vi.waitFor(() => expect(slow.api.getBrowse()!.busy).toBe(false));
    expect(slow.api.getBrowse()!.error).toBe("listing timed out");
    expect(slow.host.innerHTML).toContain("data-browse-retry");
  });

  it("an expired session is named, not shown as a bare failure", async () => {
    const rig = makeRig({ "/work": { ok: false, status: 401, json: { ok: false, code: "nonce", errors: ["session expired, reload the tab"] } } });
    rig.inputs.projPath_r0 = inputEl("/work");
    rig.api.browseOpen("projPath_r0");
    await vi.waitFor(() => expect(rig.api.getBrowse()!.busy).toBe(false));
    expect(rig.api.getBrowse()!.error).toBe("session expired, reload the tab");
  });

  it("Use this folder fills a single input, fires an input event, closes and refocuses Browse", async () => {
    const rig = makeRig({ "/work": list("/work", "/", ["web"]), "/work/web": list("/work/web", "/work", []) });
    rig.inputs.projPath_r0 = inputEl("/work");
    rig.hintEls.projPath_r0 = {};
    let focused = false;
    rig.openers.projPath_r0 = { focus: () => { focused = true; } };
    rig.api.browseOpen("projPath_r0");
    await vi.waitFor(() => expect(rig.api.getBrowse()!.busy).toBe(false));
    await rig.api.browseLoad("/work/web");
    rig.api.browseUse();
    expect(rig.inputs.projPath_r0!.value).toBe("/work/web");
    expect(rig.inputs.projPath_r0!.events).toEqual([{ type: "input" }]);
    expect(rig.api.getBrowse()).toBeNull();
    expect(rig.host.innerHTML).toBe("");
    expect(focused).toBe(true);
    await vi.waitFor(() => expect(rig.hintEls.projPath_r0!.textContent).toBe("exists"));
  });

  it("Use this folder appends to a comma list without duplicating", async () => {
    const rig = makeRig({ "/b": list("/b", "/", []) });
    rig.inputs.sharedRoots = inputEl("/a, /b");
    rig.hintEls.sharedRoots = {};
    rig.api.browseOpen("sharedRoots");
    await vi.waitFor(() => expect(rig.api.getBrowse()!.busy).toBe(false));
    rig.api.browseUse();
    expect(rig.inputs.sharedRoots!.value).toBe("/a, /b");
    const second = makeRig({ "/b": list("/b", "/", []) });
    second.inputs.sharedRoots = inputEl("/a");
    second.hintEls.sharedRoots = {};
    second.api.browseOpen("sharedRoots");
    await vi.waitFor(() => expect(second.api.getBrowse()!.busy).toBe(false));
    await second.api.browseLoad("/b");
    second.api.browseUse();
    expect(second.inputs.sharedRoots!.value).toBe("/a, /b");
  });

  it("Use this folder does nothing while a listing is in flight or the field left the screen", async () => {
    const rig = makeRig({ "/work": list("/work", "/", []) });
    rig.inputs.projPath_r0 = inputEl("/work");
    rig.api.browseOpen("projPath_r0");
    rig.api.browseUse();
    expect(rig.inputs.projPath_r0!.events).toEqual([]);
    await vi.waitFor(() => expect(rig.api.getBrowse()!.busy).toBe(false));
    delete rig.inputs.projPath_r0;
    rig.api.browseUse();
    expect(rig.api.getBrowse()!.error).toContain("no longer on screen");
  });

  it("Show hidden re-renders with the dotfolders", async () => {
    const rig = makeRig({ "/work": list("/work", "/", ["web", ".git"]) });
    rig.inputs.projPath_r0 = inputEl("/work");
    rig.api.browseOpen("projPath_r0");
    await vi.waitFor(() => expect(rig.api.getBrowse()!.busy).toBe(false));
    expect(rig.host.innerHTML).not.toContain(">.git<");
    rig.api.onBrowseChange({ target: { matches: (s: string) => s === "[data-browse-hidden]", checked: true } });
    expect(rig.host.innerHTML).toContain(".git");
  });
});

describe("the Browse dialog keyboard", () => {
  async function opened() {
    const rig = makeRig({ "/work": list("/work", "/", ["web", "docs"]), "/work/web": list("/work/web", "/work", []) });
    rig.inputs.projPath_r0 = inputEl("/work");
    let focused = false;
    rig.openers.projPath_r0 = { focus: () => { focused = true; } };
    rig.api.browseOpen("projPath_r0");
    await vi.waitFor(() => expect(rig.api.getBrowse()!.busy).toBe(false));
    return { rig, wasRefocused: () => focused };
  }
  const keyEvent = (key: string, target: unknown, extra: Record<string, unknown> = {}) => {
    const ev = { key, target, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...extra };
    return ev;
  };
  const inDialog = (extra: Record<string, unknown> = {}) => ({ closest: (s: string) => (s === "#browse" ? {} : null), matches: () => false, getAttribute: () => null, classList: { contains: () => false }, ...extra });

  it("Escape closes the browser and returns focus to the Browse button", async () => {
    const { rig, wasRefocused } = await opened();
    const ev = keyEvent("Escape", inDialog());
    rig.api.onBrowseKeydown(ev);
    expect(ev.preventDefault).toHaveBeenCalled();
    expect(ev.stopPropagation).toHaveBeenCalled();
    expect(rig.api.getBrowse()).toBeNull();
    expect(wasRefocused()).toBe(true);
  });

  it("ignores keys when the browser is closed or the key is outside it", async () => {
    const { rig } = await opened();
    const outside = keyEvent("Escape", { closest: () => null });
    rig.api.onBrowseKeydown(outside);
    expect(outside.preventDefault).not.toHaveBeenCalled();
    expect(rig.api.getBrowse()).not.toBeNull();
    rig.api.browseClose();
    const late = keyEvent("Escape", inDialog());
    rig.api.onBrowseKeydown(late);
    expect(late.preventDefault).not.toHaveBeenCalled();
  });

  it("Enter in the path field jumps to that folder; a relative path is refused inline", async () => {
    const { rig } = await opened();
    const pathInput = inDialog({ matches: (s: string) => s === '[data-bf="path"]', value: " /work/web " });
    rig.api.onBrowseKeydown(keyEvent("Enter", pathInput));
    await vi.waitFor(() => expect(rig.api.getBrowse()!.path).toBe("/work/web"));
    rig.api.onBrowseKeydown(keyEvent("Enter", inDialog({ matches: (s: string) => s === '[data-bf="path"]', value: "nope" })));
    expect(rig.api.getBrowse()!.error).toBe("enter an absolute path");
  });

  it("ArrowDown on a folder row focuses the next row", async () => {
    const { rig } = await opened();
    const focus = vi.fn();
    const nodes = ["up", "home", "path", "e:0", "e:1"].map((k) => ({ getAttribute: () => k }));
    rig.host.querySelectorAll = () => nodes;
    rig.host.querySelector = (s: string) => (s === '[data-bf="e:1"]' ? { focus } : null);
    const ev = keyEvent("ArrowDown", inDialog({ getAttribute: () => "e:0" }));
    rig.api.onBrowseKeydown(ev);
    expect(ev.preventDefault).toHaveBeenCalled();
    expect(focus).toHaveBeenCalled();
  });

  it("Tab wraps focus inside the dialog in both directions", async () => {
    const { rig } = await opened();
    const first = { focus: vi.fn() };
    const last = { focus: vi.fn() };
    rig.host.querySelectorAll = () => [first, last];
    const fwd = keyEvent("Tab", last, { shiftKey: false });
    Object.assign(last, inDialog());
    rig.api.onBrowseKeydown(fwd);
    expect(fwd.preventDefault).toHaveBeenCalled();
    expect(first.focus).toHaveBeenCalled();
    const back = keyEvent("Tab", first, { shiftKey: true });
    Object.assign(first, inDialog());
    rig.api.onBrowseKeydown(back);
    expect(back.preventDefault).toHaveBeenCalled();
    expect(last.focus).toHaveBeenCalled();
  });
});

describe("live validation on blur", () => {
  it("a missing sharedDir says it will be created, a missing project folder says not found, an existing one says exists", async () => {
    const rig = makeRig({ "/ok": list("/ok", "/", []) });
    rig.hintEls.sharedDir = {};
    rig.hintEls.projPath_r0 = {};
    rig.inputs.sharedDir = inputEl("/nope/shared");
    rig.inputs.projPath_r0 = inputEl("/nope/app");
    await rig.api.validateDirInput("sharedDir", "/nope/shared");
    expect(rig.hintEls.sharedDir).toMatchObject({ textContent: "will be created on save", className: "dirhint note" });
    await rig.api.validateDirInput("projPath_r0", "/nope/app");
    expect(rig.hintEls.projPath_r0).toMatchObject({ textContent: "folder not found", className: "dirhint error" });
    rig.inputs.projPath_r0.value = "/ok";
    await rig.api.validateDirInput("projPath_r0", "/ok");
    expect(rig.hintEls.projPath_r0).toMatchObject({ textContent: "exists", className: "dirhint ok" });
    expect(rig.api.getHints().projPath_r0).toEqual({ value: "/ok", kind: "ok", text: "exists" });
  });

  it("a relative path warns without calling the host, an empty value clears the hint, and a host failure only warns", async () => {
    const rig = makeRig({ "/boom": { ok: false, reject: "down" } });
    rig.hintEls.projPath_r0 = {};
    rig.inputs.projPath_r0 = inputEl("rel");
    await rig.api.validateDirInput("projPath_r0", "rel");
    expect(rig.hintEls.projPath_r0!.textContent).toBe("not an absolute path: rel");
    expect(rig.calls).toEqual([]);
    rig.inputs.projPath_r0.value = "";
    await rig.api.validateDirInput("projPath_r0", "");
    expect(rig.hintEls.projPath_r0).toMatchObject({ textContent: "", className: "dirhint" });
    expect(rig.api.getHints().projPath_r0).toBeUndefined();
    rig.inputs.projPath_r0.value = "/boom";
    await rig.api.validateDirInput("projPath_r0", "/boom");
    expect(rig.hintEls.projPath_r0).toMatchObject({ textContent: "could not check: could not reach the gateway: down", className: "dirhint warn" });
  });

  it("checks every entry of a comma list and names the missing one", async () => {
    const rig = makeRig({ "/a": list("/a", "/", []) });
    rig.hintEls.sharedRoots = {};
    rig.inputs.sharedRoots = inputEl("/a, /gone");
    await rig.api.validateDirInput("sharedRoots", "/a, /gone");
    expect(rig.hintEls.sharedRoots!.textContent).toBe("folder not found: /gone");
    expect(rig.calls.map((c) => c.path)).toEqual(["/a", "/gone"]);
  });

  it("drops a result for a value the operator has since changed", async () => {
    const rig = makeRig({ "/a": list("/a", "/", []) });
    rig.hintEls.projPath_r0 = {};
    rig.inputs.projPath_r0 = inputEl("/changed");
    await rig.api.validateDirInput("projPath_r0", "/a");
    expect(rig.api.getHints().projPath_r0).toBeUndefined();
  });

  it("the blur listener is wired on focusout for the directory inputs only", () => {
    expect(PANEL_APP_SOURCE).toContain('document.addEventListener("focusout", onDirFocusOut);');
    expect(PANEL_APP_SOURCE).toContain('document.addEventListener("keydown", onBrowseKeydown, true);');
    expect(PANEL_APP_SOURCE).toContain('document.addEventListener("click", onBrowseClick);');
  });
});
