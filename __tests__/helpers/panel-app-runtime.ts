// The panel's tab script as tests drive it, and the fixtures the tab tests hand it.
import { loadTab } from "./tab-script.js";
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

/** The scan-skills feature of the tab script, with `post`/`render`/`poll`/`go` replaced. */
export function loadScanHelpers(
  snapshot: Record<string, unknown>,
  state: Record<string, unknown>,
  post: (...args: unknown[]) => unknown,
  render: () => void,
  poll: () => void,
  go: (hash: string) => void,
): ScanHelpers {
  return loadTab({ SNAPSHOT: snapshot, state, post, render, poll, go }, { plainJobs: true }) as unknown as ScanHelpers;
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
    squad: { id: "squad-x", sharedDir: "/srv/squad-x/shared", workflowsDir: "/srv/squad-x/shared/workflows" },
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

export type HashState = { view: string; node: string | null; add: string | null; move: string | null };

export type ParseHashHelpers = { parseHash: () => void; getState: () => HashState };

/** The tab script's `parseHash` on a page at `hash`, closed over the caller's `SNAPSHOT`. `live` seeds
 * `state.live`: null (the default) matches a fresh page load before the first poll() resolves. */
export function loadParseHash(snapshot: Record<string, unknown>, hash: string, live: unknown = null): ParseHashHelpers {
  const tab = loadTab({
    SNAPSHOT: snapshot,
    location: { hash, pathname: "/plugins/clawsquads/panel", search: "" },
    state: { view: "#fight", node: null, add: null, move: null, live },
  });
  return { parseHash: tab.parseHash, getState: () => tab.state };
}

export type FakeInputLike = { dataset: { f?: string }; type?: string; checked?: boolean; value: string };

/** A fake `document` supporting both readForm()'s `getElementById("drawer").querySelectorAll(...)`
 * path and workflowGoalValue()'s direct `querySelector('#drawer [data-f="goal"]')` — everything
 * both the proposal editor's form fields and the goal textarea ever touch. */
export function fakeWorkflowDrawerDocument(opts: { goal?: string; project?: string; wfTarget?: string; fieldInputs?: FakeInputLike[] } = {}): unknown {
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
      if (selector === '#drawer [data-f="wfTarget"]' && opts.wfTarget !== undefined) return { value: opts.wfTarget };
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

/** The tab script's `stripFor` and `actionBody`. */
export function loadMoveHelpers(): MoveHelpers {
  return loadTab() as unknown as MoveHelpers;
}

export type FakeElement = { value: string; textContent: string; matches: (selector: string) => boolean };

export type TeamCheckModel = { errors: DoctorFindingLike[]; warns: DoctorFindingLike[] };

export type TeamCheckHelpers = {
  renderTeamCheck: () => string;
  teamCheckModel: (findings: DoctorFindingLike[] | undefined) => TeamCheckModel;
  syncFindings: (findings: DoctorFindingLike[] | undefined, code: string) => DoctorFindingLike[];
};

/** The tab script's Team check strip, closed over the caller's `SNAPSHOT` (the strip reads
 * `SNAPSHOT.doctor`) and a fresh `state` (renderSyncBlock reads state.reconcileBusy/reconcileResult;
 * both default false/null unless the caller's `state` overrides them). */
export function loadTeamCheckHelpers(snapshot: Record<string, unknown>, state: Record<string, unknown> = {}): TeamCheckHelpers {
  return loadTab({ SNAPSHOT: snapshot, state: { reconcileBusy: false, reconcileResult: null, ...state } }) as unknown as TeamCheckHelpers;
}

export type FieldMarkupHelpers = {
  fieldMarkup: (key: string, value: string, form: { kind: string; id: string; fields: Record<string, string> }) => string;
};

/** The tab script's `fieldMarkup`, closed over the caller's `SNAPSHOT` and a fresh `state` whose
 * catalog is `catalog`. */
export function loadFieldMarkupHelpers(snapshot: Record<string, unknown>, catalog: unknown = null): FieldMarkupHelpers {
  const stock = catalog && (catalog as { stockTemplates?: unknown }).stockTemplates;
  return loadTab({ SNAPSHOT: snapshot, state: { catalog, stock } }) as unknown as FieldMarkupHelpers;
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
