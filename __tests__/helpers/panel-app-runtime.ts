// Pieces of the panel's tab script evaluated on their own, and the fixtures the tab tests hand them.
import { PANEL_APP_SOURCE } from "../../src/control-ui/panel/panel-app.js";
import { extractFunction, extractVarDecl, makeFn } from "./runtime-source.js";
import type { DoctorFindingLike, WorkflowFixture, WorkflowStepFixture } from "./workflow-runtime.js";

// Scan skills (/add=scan): the checklist, "Add checked"'s confirm step and the "Ask <coordinator>"
// proposal review. None posts the manifest route on its own; only a Confirm or Approve click does.
export type ScanCandidate = {
  name: string;
  description?: string;
  emoji?: string;
  shape: "agent" | "tool" | "unsure";
  signals: string[];
  proposedEphemeral: { id: string; purpose: string; skills: string[] };
};

export type ScanEphemeral = { id: string; purpose: string; skills?: string[]; model?: string; thinking?: string };

export type ScanRow = { name: string; plain: ScanEphemeral; proposed: ScanEphemeral | null };

export type ScanDiscarded = { entry: ScanEphemeral; reason: string };

export type ScanHelpers = {
  scanSkillGroups: (candidates: ScanCandidate[]) => { agent: ScanCandidate[]; excluded: ScanCandidate[] };
  scanExcludedReason: (candidate: ScanCandidate) => string;
  buildScanEphemerals: (candidates: ScanCandidate[], checked: Record<string, boolean>) => ScanEphemeral[];
  pairScanProposal: (candidates: ScanCandidate[], proposal: ScanEphemeral[]) => { rows: ScanRow[]; discarded: ScanDiscarded[] };
  renderScanSkills: () => string;
  beginScanConfirm: () => void;
  cancelScanConfirm: () => void;
  discardScanProposal: () => void;
  postScanEphemerals: (ephemerals: ScanEphemeral[]) => Promise<boolean>;
  confirmScanAdd: () => Promise<void>;
  runScanAsk: () => Promise<void>;
  approveScanProposal: () => Promise<void>;
  scanLead: () => string;
  rememberScanModel: (el: { getAttribute: (name: string) => string; value: string }) => void;
  leadScanSource: (lead: string, discover: unknown[] | null, unscanned: { memberId: string; reason: string }[]) => { ok: boolean; data?: unknown[]; reason?: string } | null;
};

/** Evaluates the scan-skills code exactly as it appears in PANEL_APP_SOURCE, with
 * `post`/`render`/`poll`/`go` injected as free variables. postScanEphemerals/confirmScanAdd/
 * runScanAsk/approveScanProposal are async, so the `async` keyword extractFunction strips is put back. */
export function loadScanHelpers(
  snapshot: Record<string, unknown>,
  state: Record<string, unknown>,
  post: (...args: unknown[]) => unknown,
  render: () => void,
  poll: () => void,
  go: (hash: string) => void,
): ScanHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "esc") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "errorsMarkup") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "scanDraft") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "scanSource") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "scanLead") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "leadScanSource") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "scanCandidates") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "scanSkillGroups") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "scanExcludedReason") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "scanEvidenceMarkup") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "scanCandidateRowMarkup") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "scanExcludedRowMarkup") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "buildScanEphemerals") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "optionsMarkup") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "modelChoiceRows") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "scanModelSelectMarkup") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "applyScanModels") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "rememberScanModel") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "scanEphemeralPreviewMarkup") + "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "SCAN_PROPOSAL_SAFE_FIELDS") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "safeScanProposalEphemeral") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "pairScanProposal") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "coordinatorSessionKey") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "sessionKeyLine") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderScanChecklist") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderScanConfirm") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "coordinatorSessionKey") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "sessionKeyLine") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderScanProposal") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderScanSkills") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "beginScanConfirm") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "cancelScanConfirm") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "discardScanProposal") + "\n" +
    "async " + extractFunction(PANEL_APP_SOURCE, "postScanEphemerals") + "\n" +
    "async " + extractFunction(PANEL_APP_SOURCE, "confirmScanAdd") + "\n" +
    "async " + extractFunction(PANEL_APP_SOURCE, "runScanAsk") + "\n" +
    "async " + extractFunction(PANEL_APP_SOURCE, "approveScanProposal") + "\n" +
    "return { scanSkillGroups: scanSkillGroups, scanExcludedReason: scanExcludedReason, " +
    "buildScanEphemerals: buildScanEphemerals, pairScanProposal: pairScanProposal, " +
    "renderScanSkills: renderScanSkills, beginScanConfirm: beginScanConfirm, " +
    "cancelScanConfirm: cancelScanConfirm, discardScanProposal: discardScanProposal, " +
    "postScanEphemerals: postScanEphemerals, confirmScanAdd: confirmScanAdd, " +
    "runScanAsk: runScanAsk, approveScanProposal: approveScanProposal, scanLead: scanLead, leadScanSource: leadScanSource, " +
    "rememberScanModel: rememberScanModel };";
  const factory = makeFn("SNAPSHOT", "state", "post", "render", "poll", "go", body) as (
    snap: unknown,
    st: unknown,
    p: unknown,
    r: unknown,
    pl: unknown,
    g: unknown,
  ) => ScanHelpers;
  return factory(snapshot, state, post, render, poll, go);
}

export function workflowStep(id: string, title: string, runner: string, extra: Partial<WorkflowStepFixture> = {}): WorkflowStepFixture {
  return { id, title, runner, ...extra };
}

export function workflowFixture(overrides: Partial<WorkflowFixture> = {}): WorkflowFixture {
  return {
    id: "dev-team",
    goal: "Ship the billing feature",
    steps: [workflowStep("plan", "Plan the schema", "atlas"), workflowStep("build", "Build the API", "vale", { needs: ["plan"] })],
    ...overrides,
  };
}

export function workflowSnapshot(workflows?: WorkflowFixture[], doctor: DoctorFindingLike[] = []): Record<string, unknown> {
  return {
    nonce: "n1",
    doctor,
    manifest: {
      id: "squad-x",
      coordinator: { id: "atlas" },
      specialists: [{ id: "vale" }],
      ephemerals: [{ id: "rue" }],
      ...(workflows !== undefined ? { workflows } : {}),
    },
    members: [{ id: "atlas" }, { id: "vale" }],
    ephemerals: [{ id: "rue" }],
  };
}

export function baseWorkflowState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    view: "#fight",
    errors: null,
    workflowAskBusy: false,
    workflowProposal: null,
    workflowSaveBusy: false,
    workflowStart: null,
    ...overrides,
  };
}

/** Pulls the module-level `var VIEWS = [...]` declaration line out of the runtime source, so the
 * parseHash loader below stays in lockstep with the real array instead of a hand-copied one. */
export function extractViewsDecl(source: string): string {
  const marker = "var VIEWS = ";
  const start = source.indexOf(marker);
  if (start === -1) throw new Error("VIEWS declaration not found in runtime source");
  const end = source.indexOf(";", start);
  return source.slice(start, end + 1);
}

export type HashState = { view: string; node: string | null; add: string | null; move: string | null };

export type ParseHashHelpers = { parseHash: () => void; getState: () => HashState };

/** Evaluates `parseHash` (and the `isStrandedSquad`/`landingView` helpers it calls)
 * exactly as they appear in PANEL_APP_SOURCE, with its own `state`/`VIEWS` scaffolding and an
 * injected `location` (there is no DOM `location` global in this environment) closed over the
 * caller's `SNAPSHOT`. `live` seeds `state.live` — null (the default) matches a fresh page load
 * before the first poll() resolves. */
export function loadParseHash(snapshot: Record<string, unknown>, hash: string, live: unknown = null): ParseHashHelpers {
  const body =
    extractViewsDecl(PANEL_APP_SOURCE) +
    '\nvar state = { view: "#fight", node: null, add: null, move: null, live: LIVE };\n' +
    extractFunction(PANEL_APP_SOURCE, "isStrandedSquad") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "landingView") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "parseHash") +
    "\nreturn { parseHash: parseHash, getState: function () { return state; } };";
  const factory = makeFn("SNAPSHOT", "location", "LIVE", body) as (s: unknown, l: unknown, live: unknown) => ParseHashHelpers;
  return factory(snapshot, { hash: hash }, live);
}

export type FakeInputLike = { dataset: { f?: string }; type?: string; checked?: boolean; value: string };

/** A fake `document` supporting both readForm()'s `getElementById("drawer").querySelectorAll(...)`
 * path and workflowGoalValue()'s direct `querySelector('#drawer [data-f="goal"]')` — everything
 * both the proposal editor's form fields and the goal textarea ever touch. */
export function fakeWorkflowDrawerDocument(opts: { goal?: string; project?: string; fieldInputs?: FakeInputLike[] } = {}): unknown {
  const drawer = {
    querySelectorAll(selector: string): FakeInputLike[] {
      if (selector === "[data-f]") return opts.fieldInputs ?? [];
      return [];
    },
  };
  return {
    getElementById: (id: string) => (id === "drawer" ? drawer : null),
    querySelector: (selector: string) => {
      if (selector === '#drawer [data-f="goal"]' && opts.goal !== undefined) return { value: opts.goal };
      if (selector === '#drawer [data-f="wfProject"]' && opts.project !== undefined) return { value: opts.project };
      return null;
    },
  };
}

export type StripItem = { key: string; label: string; attr: "goto" | "move"; target: string };

export type ActionBodyResult = { action: string; args: Record<string, unknown> } | null;

export type MoveHelpers = {
  stripFor: (snapshot: unknown, live: { cards?: { ok: boolean } } | null) => StripItem[];
  actionBody: (move: string, form: { id?: string; fields: Record<string, unknown> } | null) => ActionBodyResult;
};

/** Evaluates `stripFor` and `actionBody` exactly as they appear in PANEL_APP_SOURCE — both are
 * self-contained (no closure over SNAPSHOT/state), so each is extracted and run standalone. */
export function loadMoveHelpers(): MoveHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "stripFor") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "actionBody") +
    "\nreturn { stripFor: stripFor, actionBody: actionBody };";
  return makeFn(body)() as MoveHelpers;
}

export type FakeElement = { value: string; textContent: string; matches: (selector: string) => boolean };

export type TeamCheckModel = { errors: DoctorFindingLike[]; warns: DoctorFindingLike[] };

export type TeamCheckHelpers = {
  renderTeamCheck: () => string;
  teamCheckModel: (findings: DoctorFindingLike[] | undefined) => TeamCheckModel;
  syncFindings: (findings: DoctorFindingLike[] | undefined, code: string) => DoctorFindingLike[];
};

/** Evaluates `esc`, `teamCheckModel`, `syncFindings`, `renderSyncBlock`, and `renderTeamCheck`
 * exactly as they appear in PANEL_APP_SOURCE, closed over the caller's `SNAPSHOT` (the strip reads
 * `SNAPSHOT.doctor`) and a fresh `state` (renderSyncBlock reads state.reconcileBusy/reconcileResult;
 * both default false/null unless the caller's `state` overrides them). */
export function loadTeamCheckHelpers(snapshot: Record<string, unknown>, state: Record<string, unknown> = {}): TeamCheckHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "esc") +
    "\nvar state = { reconcileBusy: false, reconcileResult: null };\nObject.assign(state, STATE);\n" +
    extractFunction(PANEL_APP_SOURCE, "teamCheckModel") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "syncFindings") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderSyncBlock") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "capitalize") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "openshellFindingParts") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "teamCheckLine") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderTeamCheck") +
    "\nreturn { renderTeamCheck: renderTeamCheck, teamCheckModel: teamCheckModel, syncFindings: syncFindings };";
  const factory = makeFn("SNAPSHOT", "STATE", body) as (
    s: Record<string, unknown>,
    st: Record<string, unknown>,
  ) => TeamCheckHelpers;
  return factory(snapshot, state);
}

export type FieldMarkupHelpers = {
  fieldMarkup: (key: string, value: string, form: { kind: string; id: string; fields: Record<string, string> }) => string;
};

/** Evaluates `esc`, `splitList`, `CUSTOM_SENTINEL`, `CHOICES`, `FIELD_LABELS`, `fieldFindings`,
 * `choiceMarkup`, and `fieldMarkup` exactly as they appear in PANEL_APP_SOURCE, closed over a fresh
 * `state` (catalog seeded from the caller) and the caller's `SNAPSHOT` (fieldFindings reads
 * SNAPSHOT.doctor/manifest). The "skin" key's branch also
 * needs SKIN_CUSTOMIZE_SENTINEL/SKIN_TOKEN_KEYS/SKIN_SHAPE_FIELDS/SKIN_SHAPE_DEFAULTS/kebab/
 * capitalize/normalizeColorInputHex/skinDraftCollision/skinEditorMarkup in scope. */
export function loadFieldMarkupHelpers(snapshot: Record<string, unknown>, catalog: unknown = null): FieldMarkupHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "esc") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "splitList") +
    "\nvar state = { catalog: CATALOG, stock: CATALOG && CATALOG.stockTemplates };\n" +
    extractFunction(PANEL_APP_SOURCE, "catalogStock") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "TEMPLATE_ROLE_REFS") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "CUSTOM_SENTINEL") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "SKIN_CUSTOMIZE_SENTINEL") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "SKIN_TOKEN_KEYS") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "SKIN_SHAPE_FIELDS") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "SKIN_SHAPE_DEFAULTS") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "CHOICES") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "FIELD_LABELS") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "kebab") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "capitalize") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "normalizeColorInputHex") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "skinDraftCollision") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "skinEditorMarkup") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "fieldFindings") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "optionsMarkup") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "modelChoiceRows") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "choiceMarkup") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "catalogSandboxBackend") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "runsInShowsDocker") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "runsInFieldMarkup") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "fieldMarkup") +
    "\nreturn { fieldMarkup: fieldMarkup };";
  const factory = makeFn("SNAPSHOT", "CATALOG", body) as (s: unknown, c: unknown) => FieldMarkupHelpers;
  return factory(snapshot, catalog);
}

export function scanSnapshot(coordinatorId = "orion-lead", ephemerals: Record<string, unknown>[] = []) {
  return { nonce: "n1", manifest: { id: "squad-x", coordinator: { id: coordinatorId }, specialists: [], ephemerals: ephemerals } };
}

export function scanCandidateFixture(overrides: Partial<ScanCandidate> = {}): ScanCandidate {
  return {
    name: "chain-auditor",
    description: "Blockchain specialist",
    emoji: "🔗",
    shape: "agent",
    signals: ["frontmatter declares a persona voice"],
    proposedEphemeral: { id: "chain-auditor", purpose: "Blockchain specialist", skills: ["chain-auditor"] },
    ...overrides,
  };
}

export function baseScanState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    view: "#fight",
    catalog: { scanWorkspaceSkills: { ok: true, data: [] } },
    scan: null,
    scanAskBusy: false,
    scanAskResult: null,
    scanAddBusy: false,
    errors: null,
    ...overrides,
  };
}

/** A fully-specified resolved skin (every skinSchema key set, none of skins.ts's own optional-ness
 * left to chance) — formForSquad must copy every one of these into the editor's fields verbatim. */
export function fullResolvedSkin() {
  return {
    id: "modern",
    label: "Modern",
    tokens: {
      bg: "#0f1115", bg2: "#171a21", ink: "#e6e8ee", dim: "#8b93a7", gold: "#f5c242", hot: "#ff5c8a",
      cyan: "#4cc9f0", lime: "#7bd88f", red: "#ff6b6b", orange: "#ffa94d", shadow: "#000000",
      tile: "#1b1f29", tile2: "#242a37",
    },
    font: "system-ui, sans-serif",
    flags: { pixelate: false, scanlines: true },
    shape: {
      radius: "md", borderWidth: "hairline", density: "cozy", caseStyle: "sentence",
      shadowStyle: "soft", motion: "none", tileStyle: "card",
    },
  };
}

/** A complete flat field set — skinName, every skinColor-/skinShape-/skinFlag-prefixed key, and
 * skinFont — the shape skinDraftFromFields/resolveSkinSave read straight off form.fields, with sane
 * defaults an override map can tweak, so a test never has to hand-list all 22 keys to change one. */
export function fullSkinFields(overrides: Record<string, string> = {}): Record<string, string> {
  const skin = fullResolvedSkin();
  const fields: Record<string, string> = {
    skin: "__customize__",
    skinName: skin.label,
    skinFont: skin.font,
    skinFlagPixelate: skin.flags.pixelate ? "1" : "",
    skinFlagScanlines: skin.flags.scanlines ? "1" : "",
  };
  for (const [token, hex] of Object.entries(skin.tokens)) {
    fields["skinColor" + token.charAt(0).toUpperCase() + token.slice(1)] = hex;
  }
  for (const [key, value] of Object.entries(skin.shape)) {
    fields["skinShape" + key.charAt(0).toUpperCase() + key.slice(1)] = value;
  }
  return { ...fields, ...overrides };
}
