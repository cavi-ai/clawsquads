import { describe, expect, it } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { parseSquadManifest } from "../../../src/manifest/squad-manifest.js";
import { setupModelIssue, withSetupRouting } from "../../../src/squad/routing/model-routing.js";
import { instantiatePreset, loadPreset } from "../../../src/templates/presets.js";
import { extractFunction, makeFn } from "../../helpers/runtime-source.js";
import { loadMoveHelpers, type FakeElement, loadTeamCheckHelpers } from "../../helpers/panel-app-runtime.js";
import type { DoctorFindingLike } from "../../helpers/workflow-runtime.js";

type PureHelpers = {
  faceMarkup: (entity: { identity?: { emoji?: string }; hasAvatar?: boolean; id?: string; displayName?: string }) => string;
  creatureFace: (id: string) => string;
  humanizeId: (id: string) => string;
  quantizeChannel: (value: number) => number;
};

/** Evaluates `esc`, `faceMarkup`, `humanizeId`, and `quantizeChannel` exactly as they appear in PANEL_APP_SOURCE. */
function loadPureHelpers(): PureHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "esc") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "faceMarkup") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "humanizeId") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "quantizeChannel") +
    "\nreturn { faceMarkup: faceMarkup, creatureFace: creatureFace, humanizeId: humanizeId, quantizeChannel: quantizeChannel };";
  return makeFn(body)() as PureHelpers;
}

type CreateMemberHelpers = {
  toggleMember: (draft: Record<string, unknown>, id: string, checked: boolean) => Record<string, unknown>;
  setCoordinator: (draft: Record<string, unknown>, id: string) => Record<string, unknown>;
  memberRows: (
    catalog: { agents: { ok: boolean; data?: { id: string; name: string; identityEmoji?: string; model?: string; workspace?: string; inSquad?: string }[]; reason?: string } },
    draft: { members?: string[]; coordinator?: string },
  ) => { id: string; label: string; meta: string; disabled: boolean; reason: string; missingWorkspace: boolean; checked: boolean; coordinator: boolean }[];
  createArgs: (
    draft: { id?: string; name?: string; preset?: string; members?: string[]; coordinator?: string; sharedDir?: string; privateRoot?: string;
      modelRouting?: string; localModel?: string; roleModels?: Record<string, string> },
  ) => Record<string, unknown>;
  workspaceBasename: (workspace?: string) => string;
};

/** Evaluates `workspaceBasename`, `toggleMember`, `setCoordinator`, `memberRows`, and `createArgs`
 * exactly as they appear in PANEL_APP_SOURCE — all five are self-contained pure functions (no
 * closure over SNAPSHOT/state), so each runs standalone against a plain draft/catalog object. */
function loadCreateMemberHelpers(): CreateMemberHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "workspaceBasename") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "toggleMember") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "setCoordinator") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "memberRows") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "createArgs") +
    "\nreturn { toggleMember: toggleMember, setCoordinator: setCoordinator, memberRows: memberRows, createArgs: createArgs, workspaceBasename: workspaceBasename };";
  return makeFn(body)() as CreateMemberHelpers;
}

/** Pulls the `document.addEventListener("input", function (ev) { ... })` statement out of the
 * runtime source by brace-counting from the listener function's first `{`, and rewraps it as a
 * standalone named function so a test can invoke it directly against a fake `ev.target`. */
function extractInputListener(source: string): string {
  const marker = 'document.addEventListener("input", function (ev) {';
  const start = source.indexOf(marker);
  if (start === -1) throw new Error("input listener not found in runtime source");
  const braceStart = start + marker.length - 1;
  let depth = 0;
  for (let i = braceStart; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return "function inputListener(ev) {" + source.slice(braceStart + 1, i) + "}";
    }
  }
  throw new Error("unterminated input listener in runtime source");
}

type CreateDraftLike = { name: string; id: string; idEdited: boolean; sharedDir?: string; sharedDirEdited?: boolean; privateRoot?: string; privateRootEdited?: boolean };
type InputListenerHelpers = {
  inputListener: (ev: { target: FakeElement }) => void;
  getDraft: () => CreateDraftLike;
  idInput: FakeElement;
  filesPreview: FakeElement;
  sharedDirInput: FakeElement;
  privateRootInput: FakeElement;
  getElementByIdCalls: string[];
};

/** Evaluates `kebab`, `squadHome`, `deriveCreateDirs`, `createDraft`, `refreshCreateDerived`, and
 * the CREATE view's `input` listener exactly as they appear in PANEL_APP_SOURCE, closed over a
 * fresh `state`/`SNAPSHOT` and a minimal fake `document` that only serves the four selectors the
 * listener queries. `render`/`renderCreate` are deliberately left undefined — if the listener
 * regressed to calling `render()` on a name keystroke (the original bug: it replaces
 * `#view-create`'s innerHTML and detaches the input mid-keystroke), invoking it would throw a
 * ReferenceError instead of silently passing. `document.getElementById` is a spy that records every
 * call, so a test can assert `#view-create`'s node was never looked up to have its innerHTML
 * replaced. */
function loadInputListener(snapshot: Record<string, unknown>): InputListenerHelpers {
  const idInput: FakeElement = { value: "", textContent: "", matches: () => false };
  const filesPreview: FakeElement = { value: "", textContent: "", matches: () => false };
  const sharedDirInput: FakeElement = { value: "", textContent: "", matches: () => false };
  const privateRootInput: FakeElement = { value: "", textContent: "", matches: () => false };
  const getElementByIdCalls: string[] = [];
  const fakeDocument = {
    querySelector(selector: string) {
      if (selector === '#view-create [data-f="id"]') return idInput;
      if (selector === "#view-create [data-create-files]") return filesPreview;
      if (selector === '#view-create [data-f="sharedDir"]') return sharedDirInput;
      if (selector === '#view-create [data-f="privateRoot"]') return privateRootInput;
      return null;
    },
    getElementById(id: string) {
      getElementByIdCalls.push(id);
      return null;
    },
  };
  const body =
    extractFunction(PANEL_APP_SOURCE, "kebab") +
    "\nvar state = {};\n" +
    extractFunction(PANEL_APP_SOURCE, "createDraft") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "squadHome") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "deriveCreateDirs") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "refreshCreateDerived") +
    "\n" +
    extractInputListener(PANEL_APP_SOURCE) +
    "\nreturn { inputListener: inputListener, getDraft: createDraft };";
  const factory = makeFn("SNAPSHOT", "document", body) as (
    s: unknown,
    d: unknown,
  ) => { inputListener: (ev: { target: FakeElement }) => void; getDraft: () => CreateDraftLike };
  const helpers = factory(snapshot, fakeDocument);
  return { ...helpers, idInput, filesPreview, sharedDirInput, privateRootInput, getElementByIdCalls };
}

type FieldFindingsHelpers = { fieldFindings: (kind: string, id: string, key: string) => DoctorFindingLike[] };

/** Evaluates `fieldFindings` exactly as it appears in PANEL_APP_SOURCE, closed over the caller's
 * `SNAPSHOT` (it reads `SNAPSHOT.doctor` and `SNAPSHOT.manifest`). */
function loadFieldFindingsHelpers(snapshot: Record<string, unknown>): FieldFindingsHelpers {
  const body = extractFunction(PANEL_APP_SOURCE, "fieldFindings") + "\nreturn { fieldFindings: fieldFindings };";
  const factory = makeFn("SNAPSHOT", body) as (s: Record<string, unknown>) => FieldFindingsHelpers;
  return factory(snapshot);
}

describe("toggleMember (D3)", () => {
  it("checking an agent with no members yet adds it and makes it coordinator", () => {
    const { toggleMember } = loadCreateMemberHelpers();
    const draft = toggleMember({ members: [], coordinator: "" }, "atlas", true);
    expect(draft.members).toEqual(["atlas"]);
    expect(draft.coordinator).toBe("atlas");
  });

  it("checking a second agent leaves the existing coordinator alone", () => {
    const { toggleMember } = loadCreateMemberHelpers();
    const draft = toggleMember({ members: ["atlas"], coordinator: "atlas" }, "vale", true);
    expect(draft.members).toEqual(["atlas", "vale"]);
    expect(draft.coordinator).toBe("atlas");
  });

  it("unchecking the coordinator promotes the first remaining member", () => {
    const { toggleMember } = loadCreateMemberHelpers();
    const draft = toggleMember({ members: ["atlas", "vale"], coordinator: "atlas" }, "atlas", false);
    expect(draft.members).toEqual(["vale"]);
    expect(draft.coordinator).toBe("vale");
  });

  it("unchecking the only member clears the coordinator", () => {
    const { toggleMember } = loadCreateMemberHelpers();
    const draft = toggleMember({ members: ["atlas"], coordinator: "atlas" }, "atlas", false);
    expect(draft.members).toEqual([]);
    expect(draft.coordinator).toBe("");
  });

  it("unchecking a non-coordinator member leaves the coordinator untouched", () => {
    const { toggleMember } = loadCreateMemberHelpers();
    const draft = toggleMember({ members: ["atlas", "vale"], coordinator: "atlas" }, "vale", false);
    expect(draft.members).toEqual(["atlas"]);
    expect(draft.coordinator).toBe("atlas");
  });

  it("does not mutate the input draft (returns a new object)", () => {
    const { toggleMember } = loadCreateMemberHelpers();
    const original = { members: [] as string[], coordinator: "", name: "Alpha" };
    const next = toggleMember(original, "atlas", true);
    expect(original.members).toEqual([]);
    expect(next).not.toBe(original);
    expect(next.name).toBe("Alpha");
  });
});

describe("setCoordinator (D3)", () => {
  it("sets the coordinator among existing members without changing membership", () => {
    const { setCoordinator } = loadCreateMemberHelpers();
    const draft = setCoordinator({ members: ["atlas", "vale"], coordinator: "atlas" }, "vale");
    expect(draft.members).toEqual(["atlas", "vale"]);
    expect(draft.coordinator).toBe("vale");
  });

  it("adds the id to members when it was not already checked", () => {
    const { setCoordinator } = loadCreateMemberHelpers();
    const draft = setCoordinator({ members: ["atlas"], coordinator: "atlas" }, "quill");
    expect(draft.members).toEqual(["atlas", "quill"]);
    expect(draft.coordinator).toBe("quill");
  });
});

describe("memberRows (D3)", () => {
  const catalogOk = {
    agents: {
      ok: true as const,
      data: [
        { id: "atlas", name: "Atlas", identityEmoji: "🦾", model: "opus", workspace: "/home/alex/workspace-marketing" },
        { id: "vale", name: "Vale", model: "sonnet", workspace: "/home/alex/support-desk", inSquad: "delivery-team" },
        { id: "quill", name: "quill" },
      ],
    },
  };

  it("returns one row per agent with label/meta/checked/coordinator from the draft", () => {
    const { memberRows } = loadCreateMemberHelpers();
    const rows = memberRows(catalogOk, { members: ["atlas"], coordinator: "atlas" });
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({
      id: "atlas",
      label: "🦾 Atlas",
      meta: "opus · workspace-marketing",
      disabled: false,
      reason: "",
      missingWorkspace: false,
      checked: true,
      coordinator: true,
    });
    expect(rows[2]).toMatchObject({ id: "quill", label: "quill", meta: "default model · no workspace", missingWorkspace: true, checked: false, coordinator: false });
  });

  it("disables an agent already inSquad and names the squad in reason", () => {
    const { memberRows } = loadCreateMemberHelpers();
    const rows = memberRows(catalogOk, { members: [], coordinator: "" });
    const vale = rows.find((r) => r.id === "vale")!;
    expect(vale.disabled).toBe(true);
    expect(vale.reason).toBe("in delivery-team");
  });

  it("returns no rows when the catalog's agent source is not ok", () => {
    const { memberRows } = loadCreateMemberHelpers();
    expect(memberRows({ agents: { ok: false, reason: "down" } }, { members: [], coordinator: "" })).toEqual([]);
  });
});

describe("createArgs (D3)", () => {
  it("keeps the preset lead when checking hosts and honors an explicit coordinator choice", () => {
    const { createArgs, toggleMember, setCoordinator } = loadCreateMemberHelpers();
    const draft = toggleMember({ id: "alpha", preset: "starter-squad", members: [], coordinator: "" }, "atlas", true);
    expect(createArgs(draft)).toMatchObject({ members: [{ id: "atlas", source: "host" }] });
    expect(createArgs(draft)).not.toHaveProperty("coordinator");
    expect(createArgs(setCoordinator(draft, "vale"))).toMatchObject({ coordinator: "vale", members: [{ id: "atlas", source: "host" }] });
  });

  it("builds the members path when no preset is picked", () => {
    const { createArgs } = loadCreateMemberHelpers();
    const args = createArgs({ id: "alpha", name: "Alpha Squad", members: ["atlas", "vale"], coordinator: "vale" });
    expect(args).toEqual({
      id: "alpha",
      name: "Alpha Squad",
      members: [
        { id: "atlas", coordinator: false },
        { id: "vale", coordinator: true },
      ],
    });
  });

  it("builds the hybrid preset path when a preset and host members are both picked", () => {
    const { createArgs } = loadCreateMemberHelpers();
    const args = createArgs({ id: "alpha", name: "Alpha Squad", preset: "guarded-crew", members: ["atlas"], sharedDir: "/x/shared", privateRoot: "/x/private" });
    expect(args).toEqual({
      preset: "guarded-crew",
      id: "alpha",
      name: "Alpha Squad",
      members: [{ id: "atlas", source: "host" }],
      sharedDir: "/x/shared",
      privateRoot: "/x/private",
    });
  });

  it("accepts complete local role selections without a group model and keeps server validation", async () => {
    const { createArgs } = loadCreateMemberHelpers();
    const preset = await loadPreset("starter-squad");
    const raw = instantiatePreset(preset, { squadId: "alpha", sharedDir: "/x/shared", privateRoot: "/x/private" });
    const roles = [preset.coordinator, ...preset.specialists ?? [], ...preset.ephemerals ?? []];
    const roleModels = Object.fromEntries(roles.map(({ id }) => [id, "local/" + id]));
    const catalog = Object.values(roleModels).map((key) => ({ key, available: true, local: true }));
    const validate = (args: Record<string, unknown>) => {
      const parsed = parseSquadManifest(withSetupRouting(raw, args.modelRouting, args.localModel, args));
      if (!parsed.ok) throw new Error(parsed.errors.join(", "));
      return setupModelIssue(parsed.manifest, args.localModel, catalog, args);
    };
    for (const modelRouting of ["local-only", "prefer-local"]) {
      const draft = { id: "alpha", preset: "starter-squad", modelRouting, localModel: "" };
      const complete = createArgs({ ...draft, roleModels });
      expect(complete).toMatchObject({ modelRouting, roleModels });
      expect(complete).not.toHaveProperty("localModel");
      expect(validate(complete)).toBeUndefined();
      const partial = { [preset.coordinator.id]: roleModels[preset.coordinator.id]! };
      expect(validate(createArgs({ ...draft, roleModels: partial }))).toContain("available local model");
      expect(createArgs({ ...draft, roleModels: {} })).toHaveProperty("errors");
    }
  });

  it("omits sharedDir/privateRoot from the preset path when unset", () => {
    const { createArgs } = loadCreateMemberHelpers();
    const args = createArgs({ id: "alpha", name: "Alpha Squad", preset: "guarded-crew" });
    expect(args).toEqual({ preset: "guarded-crew", id: "alpha", name: "Alpha Squad" });
  });

  it("refuses when neither a preset nor any member is chosen", () => {
    const { createArgs } = loadCreateMemberHelpers();
    const args = createArgs({ id: "alpha", name: "Alpha Squad", members: [] });
    expect(args).toEqual({ errors: ["pick at least one agent, or a preset under Start from"] });
  });

  it("refuses when id is empty, even with members chosen", () => {
    const { createArgs } = loadCreateMemberHelpers();
    const args = createArgs({ id: "", name: "Alpha Squad", members: ["atlas"], coordinator: "atlas" });
    expect(args).toEqual({ errors: ["id is required"] });
  });

  it("falls back to the first member as coordinator when none was explicitly set", () => {
    const { createArgs } = loadCreateMemberHelpers();
    const args = createArgs({ id: "alpha", name: "Alpha Squad", members: ["atlas", "vale"], coordinator: "" });
    expect(args).toEqual({
      id: "alpha",
      name: "Alpha Squad",
      members: [
        { id: "atlas", coordinator: true },
        { id: "vale", coordinator: false },
      ],
    });
  });

  it("forwards sharedDir/privateRoot on the members path too, when the operator set them", () => {
    const { createArgs } = loadCreateMemberHelpers();
    const args = createArgs({ id: "alpha", name: "Alpha Squad", members: ["atlas"], coordinator: "atlas", sharedDir: "/x/shared", privateRoot: "/x/private" });
    expect(args).toEqual({
      id: "alpha",
      name: "Alpha Squad",
      members: [{ id: "atlas", coordinator: true }],
      sharedDir: "/x/shared",
      privateRoot: "/x/private",
    });
  });

  it("omits sharedDir/privateRoot from the members path when unset", () => {
    const { createArgs } = loadCreateMemberHelpers();
    const args = createArgs({ id: "alpha", name: "Alpha Squad", members: ["atlas"], coordinator: "atlas" });
    expect(args).toEqual({ id: "alpha", name: "Alpha Squad", members: [{ id: "atlas", coordinator: true }] });
  });
});

describe("the CREATE name input listener", () => {
  it("updates the id preview in place and never looks up #view-create to replace it", () => {
    const { inputListener, getDraft, idInput, filesPreview, getElementByIdCalls } = loadInputListener({
      presets: [{ name: "guarded-crew", coordinator: { id: "planner" }, specialists: [], ephemerals: [] }],
      squadsDir: "/srv/squads",
    });
    const nameInput: FakeElement = { value: "Alpha Squad", textContent: "", matches: (s) => s === '#view-create [data-f="name"]' };

    expect(() => inputListener({ target: nameInput })).not.toThrow();

    expect(getDraft().name).toBe("Alpha Squad");
    expect(idInput.value).toBe("alpha-squad");
    expect(filesPreview.textContent).toBe("Files: /srv/squads/alpha-squad/{squad.json, shared, private}");
    expect(getElementByIdCalls).toEqual([]);
  });

  it("leaves the id preview alone once the operator has typed into the id field", () => {
    const { inputListener, getDraft, idInput } = loadInputListener({ presets: [], squadsDir: "/srv/squads" });
    getDraft().idEdited = true;
    getDraft().id = "custom-id";
    const nameInput: FakeElement = { value: "Anything", textContent: "", matches: (s) => s === '#view-create [data-f="name"]' };

    inputListener({ target: nameInput });

    expect(idInput.value).toBe("");
  });

  it("also refreshes Shared dir/Private root while typing the name, when neither has been edited", () => {
    const { inputListener, sharedDirInput, privateRootInput } = loadInputListener({ presets: [], squadsDir: "/srv/squads" });
    const nameInput: FakeElement = { value: "Alpha Squad", textContent: "", matches: (s) => s === '#view-create [data-f="name"]' };

    inputListener({ target: nameInput });

    expect(sharedDirInput.value).toBe("/srv/squads/alpha-squad/shared");
    expect(privateRootInput.value).toBe("/srv/squads/alpha-squad/private");
  });

  it("typing the id marks it edited, stores it, and re-derives Shared dir/Private root off the new id", () => {
    const { inputListener, getDraft, sharedDirInput, privateRootInput } = loadInputListener({ presets: [], squadsDir: "/srv/squads" });
    const idInputEl: FakeElement = { value: "custom-id", textContent: "", matches: (s) => s === '#view-create [data-f="id"]' };

    inputListener({ target: idInputEl });

    expect(getDraft().idEdited).toBe(true);
    expect(getDraft().id).toBe("custom-id");
    expect(sharedDirInput.value).toBe("/srv/squads/custom-id/shared");
    expect(privateRootInput.value).toBe("/srv/squads/custom-id/private");
  });

  it("typing into Shared dir marks it edited so later name keystrokes stop overwriting it", () => {
    const { inputListener, getDraft, sharedDirInput, idInput } = loadInputListener({ presets: [], squadsDir: "/srv/squads" });
    const sharedDirEl: FakeElement = { value: "/custom/shared", textContent: "", matches: (s) => s === '#view-create [data-f="sharedDir"]' };

    inputListener({ target: sharedDirEl });
    expect(getDraft().sharedDirEdited).toBe(true);

    const nameEl: FakeElement = { value: "Alpha", textContent: "", matches: (s) => s === '#view-create [data-f="name"]' };
    inputListener({ target: nameEl });

    expect(idInput.value).toBe("alpha"); // the id still re-derives — only sharedDir froze
    expect(sharedDirInput.value).toBe(""); // the test double's own value, untouched by the listener
  });

  it("typing into Private root marks it edited so later name keystrokes stop overwriting it", () => {
    const { inputListener, getDraft, privateRootInput } = loadInputListener({ presets: [], squadsDir: "/srv/squads" });
    const privateRootEl: FakeElement = { value: "/custom/private", textContent: "", matches: (s) => s === '#view-create [data-f="privateRoot"]' };

    inputListener({ target: privateRootEl });
    expect(getDraft().privateRootEdited).toBe(true);

    const nameEl: FakeElement = { value: "Alpha", textContent: "", matches: (s) => s === '#view-create [data-f="name"]' };
    inputListener({ target: nameEl });

    expect(privateRootInput.value).toBe("");
  });
});

describe("teamCheckModel", () => {
  it("splits findings into errors and warns by severity", () => {
    const { teamCheckModel } = loadTeamCheckHelpers({});
    const error: DoctorFindingLike = { code: "specialist-domain", severity: "error", path: "specialists.0.domain", message: "specialist has no domain" };
    const warn: DoctorFindingLike = { code: "sandbox-off", severity: "warn", path: "sandbox.enabled", message: "sandbox disabled" };
    expect(teamCheckModel([error, warn])).toEqual({ errors: [error], warns: [warn] });
  });

  it("returns empty arrays for no findings, undefined included", () => {
    const { teamCheckModel } = loadTeamCheckHelpers({});
    expect(teamCheckModel([])).toEqual({ errors: [], warns: [] });
    expect(teamCheckModel(undefined)).toEqual({ errors: [], warns: [] });
  });
});

describe("renderTeamCheck", () => {
  it("renders errors open (an .err line each) and collapses warnings into an <details> 'N notes' summary", () => {
    const { renderTeamCheck } = loadTeamCheckHelpers({
      doctor: [
        { code: "specialist-domain", severity: "error", path: "specialists.0.domain", message: "specialist has no domain" },
        { code: "sandbox-off", severity: "warn", path: "sandbox.enabled", message: "sandbox disabled" },
        { code: "identity-missing", severity: "warn", path: "coordinator.identity", message: "no face" },
      ],
    });
    const html = renderTeamCheck();
    expect(html).toContain('class="teamcheck"');
    expect((html.match(/class="err"/g) || []).length).toBe(1);
    expect((html.match(/class="warn"/g) || []).length).toBe(2);
    expect(html).toContain('<summary class="ko">Team check · 1 problem</summary>');
  });

  // Deliberate behaviour change (this task): TEAM CHECK used to render nothing at all once a squad
  // had no findings (D11's "no more 'method satisfied' banner"). SYNC (below) is a standing status —
  // board/memory state plus a Reconcile button — shown whether or not anything else is wrong, so the
  // strip itself now always renders once a squad is configured.
  it("renders no error/warn lines but still the SYNC block's calm defaults when there are no findings", () => {
    const { renderTeamCheck } = loadTeamCheckHelpers({ doctor: [] });
    const html = renderTeamCheck();
    expect(html).toContain('class="teamcheck"');
    expect(html).not.toContain('class="err"');
    expect(html).toContain('<details class="teamcheck" data-keep="teamcheck"><summary>Team check</summary>');
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(html).toContain("Board: in sync.");
    expect(html).toContain("Memory: nothing to sync yet.");
    expect(html).toContain("data-reconcile");
  });

  it("renders only the collapsed notes, no error lines, when every finding is a warning", () => {
    const { renderTeamCheck } = loadTeamCheckHelpers({
      doctor: [{ code: "sandbox-off", severity: "warn", path: "sandbox.enabled", message: "sandbox disabled" }],
    });
    const html = renderTeamCheck();
    expect(html).not.toContain('class="err"');
    expect(html).toContain("<summary>Team check · 1 note</summary>");
  });
});

describe("fieldFindings", () => {
  it("maps a member id to its specialists.<index> prefix and filters by field key", () => {
    const finding: DoctorFindingLike = { code: "specialist-domain", severity: "error", path: "specialists.0.domain", message: 'specialist "vale" has no domain' };
    const { fieldFindings } = loadFieldFindingsHelpers({
      doctor: [finding, { code: "identity-missing", severity: "warn", path: "specialists.1.identity", message: "no face" }],
      manifest: {
        coordinator: { id: "atlas" },
        specialists: [{ id: "vale" }, { id: "quill" }],
        ephemerals: [],
      },
    });
    expect(fieldFindings("member", "vale", "domain")).toEqual([finding]);
    expect(fieldFindings("member", "quill", "domain")).toEqual([]);
  });
});

describe("faceMarkup", () => {
  it("prefers an emoji, rendered as text, over an avatar or a generated face", () => {
    const { faceMarkup } = loadPureHelpers();
    expect(faceMarkup({ identity: { emoji: "🧭" }, hasAvatar: true, id: "atlas" })).toBe("🧭");
  });

  it("falls back to an avatar <img> placeholder when there is no emoji", () => {
    const { faceMarkup } = loadPureHelpers();
    expect(faceMarkup({ hasAvatar: true, id: "atlas" })).toBe('<img data-avatar="atlas" alt="">');
  });

  it("draws a generated creature, never a letter, when there is no emoji or avatar", () => {
    const { faceMarkup, creatureFace } = loadPureHelpers();
    const markup = faceMarkup({ id: "atlas" });
    expect(markup).toBe(creatureFace("atlas"));
    expect(markup).toContain("<svg");
    expect(markup).not.toBe("A");
    expect(faceMarkup({ displayName: "Atlas" })).toBe(creatureFace("Atlas"));
    expect(faceMarkup({})).toContain("<svg");
  });

  it("escapes an emoji-adjacent identity field", () => {
    const { faceMarkup } = loadPureHelpers();
    expect(faceMarkup({ identity: { emoji: "<b>" } })).toBe("&lt;b&gt;");
  });
});

describe("creatureFace", () => {
  const NAMES = ["atlas", "brick", "hawk", "scout", "method-man", "odb", "gza", "raekwon", "ghostface", "inspectah", "u-god", "rza", "masta-killa", "cappadonna", "vale", "rue", "juno", "quill", "nova", "pixel"];

  it("is deterministic and differs between ids", () => {
    const { creatureFace } = loadPureHelpers();
    expect(creatureFace("atlas")).toBe(creatureFace("atlas"));
    expect(creatureFace("atlas")).not.toBe(creatureFace("brick"));
  });

  it("draws a 7x7 crisp svg of at least 12 cells for every id, mirrored left to right, with two eyes in a second colour", () => {
    const { creatureFace } = loadPureHelpers();
    for (const name of NAMES) {
      const svg = creatureFace(name);
      expect(svg).toContain("<svg");
      expect(svg).toContain('viewBox="0 0 7 7"');
      expect(svg).toContain('shape-rendering="crispEdges"');
      const cells = [...svg.matchAll(/<rect x="(\d)" y="(\d)" width="1" height="1" fill="(#[0-9a-f]{6})"\/>/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]), fill: m[3] }));
      expect(cells.length).toBeGreaterThanOrEqual(12);
      for (const cell of cells) {
        expect(cell.y).toBeGreaterThanOrEqual(1);
        expect(cell.y).toBeLessThanOrEqual(5);
        expect(cells.some((other) => other.x === 6 - cell.x && other.y === cell.y)).toBe(true);
      }
      const eyeLeft = cells.find((cell) => cell.x === 2 && cell.y === 2)!;
      const eyeRight = cells.find((cell) => cell.x === 4 && cell.y === 2)!;
      expect(eyeLeft.fill).toBe(eyeRight.fill);
      const body = cells.find((cell) => cell.fill !== eyeLeft.fill);
      expect(body).toBeDefined();
    }
  });

  it("fills at least 12 cells even for an empty id", () => {
    const { creatureFace } = loadPureHelpers();
    expect([...creatureFace("").matchAll(/<rect /g)].length).toBeGreaterThanOrEqual(12);
  });
});

describe("humanizeId", () => {
  it("turns a kebab or snake id into capitalised words", () => {
    const { humanizeId } = loadPureHelpers();
    expect(humanizeId("frontend-lead")).toBe("Frontend Lead");
    expect(humanizeId("ops_runner")).toBe("Ops Runner");
    expect(humanizeId("atlas")).toBe("Atlas");
  });

  it("keeps known acronyms and vowel-less short tokens upper case", () => {
    const { humanizeId } = loadPureHelpers();
    expect(humanizeId("api-integration")).toBe("API Integration");
    expect(humanizeId("rpc-audit")).toBe("RPC Audit");
    expect(humanizeId("qa-ui-api")).toBe("QA UI API");
    expect(humanizeId("css-wizard")).toBe("CSS Wizard");
    expect(humanizeId("brick")).toBe("Brick");
  });
});

describe("quantizeChannel", () => {
  it("maps 255 into the top 16-step bucket", () => {
    const { quantizeChannel } = loadPureHelpers();
    expect(quantizeChannel(255)).toBe(240);
  });

  it("buckets every channel value deterministically, 16 values per step", () => {
    const { quantizeChannel } = loadPureHelpers();
    expect(quantizeChannel(0)).toBe(0);
    expect(quantizeChannel(15)).toBe(0);
    expect(quantizeChannel(16)).toBe(16);
    expect(quantizeChannel(128)).toBe(128);
    expect(quantizeChannel(200)).toBe(quantizeChannel(200));
  });
});

describe("stripFor", () => {
  it("lists ADD, SETTINGS, DESIGN WORKFLOW, and DISPATCH BOARD, in that order, when Workboard cards are live (D6: ASSIGN TASK left the strip — WORK replaced it; this task added DESIGN WORKFLOW, unconditional like ADD/SETTINGS since a populated squad — not only a coordinator-only one — is exactly who wants a workflow designed)", () => {
    const { stripFor } = loadMoveHelpers();
    const strip = stripFor({}, { cards: { ok: true } });
    expect(strip).toEqual([
      { key: "add", label: "ADD", attr: "goto", target: "/add=*" },
      { key: "squad", label: "SETTINGS", attr: "goto", target: "/node=squad" },
      { key: "workflow", label: "DESIGN WORKFLOW", attr: "goto", target: "/add=workflow" },
      { key: "dispatch", label: "DISPATCH BOARD", attr: "move", target: "dispatch" },
    ]);
  });

  it("hides DISPATCH BOARD, but keeps DESIGN WORKFLOW, when Workboard cards are not available in live data", () => {
    const { stripFor } = loadMoveHelpers();
    const withoutLive = stripFor({}, null);
    const withFailedRead = stripFor({}, { cards: { ok: false } });
    expect(withoutLive.map((s) => s.key)).toEqual(["add", "squad", "workflow"]);
    expect(withFailedRead.map((s) => s.key)).toEqual(["add", "squad", "workflow"]);
  });
});
