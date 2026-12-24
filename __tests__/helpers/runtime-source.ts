import { PANEL_APP_SOURCE } from "../../src/control-ui/panel/panel-app.js";
import { TAB_RULE_SETS, TAB_RULES_SOURCE } from "../../src/tab-rules/index.js";

/**
 * Pulls one top-level `function name(...) { ... }` declaration out of a runtime source string
 * (PANEL_APP_SOURCE or LIBRARY_APP_SOURCE) by brace-counting from its first `{`. The runtime
 * cannot be executed whole in a DOM-less test environment (its bootstrap reads
 * `document.getElementById("snapshot")` immediately), so the pure helpers under test are
 * extracted and evaluated standalone instead of running the whole script.
 */
// Runtime helpers a function calls at run time; extracting the caller brings these along so a
// standalone evaluation never hits a missing helper.
const RUNTIME_DEPENDENCIES: Record<string, string[]> = {
  displayNameOf: ["humanizeId"],
  applySkin: ["resolveSkinShape"],
  memberCard: ["humanizeId"],
  faceMarkup: ["creatureFace"],
  faceChip: ["creatureFace"],
  stockPickerMarkup: ["creatureFace"],
  creatureFace: ["creatureCells"],
  runsInChip: ["shieldGlyph"],
  renderWorkForm: ["guardLineMarkup", "workflowEngineOccupied"],
  guardLineMarkup: ["guardRecent", "guardCountWords", "shieldGlyph"],
  guardRecent: ["guardEvents"],
  guardCardEvents: ["guardEvents", "boardList"],
  guardCountFor: ["guardCardEvents", "boardList"],
  guardBadgeMarkup: ["guardCountFor", "guardCountWords", "shieldGlyph"],
  guardChipMarkup: ["guardEvents", "shieldGlyph"],
  guardSectionMarkup: ["guardCardEvents", "guardRowMarkup"],
  guardRowMarkup: ["guardSentence", "guardWhy", "guardProgram"],
  guardPoliciesMarkup: ["guardAllowedMarkup"],
  resultsHeroMarkup: ["guardEvents"],
  renderCardDrawer: ["guardSectionMarkup"],
  renderGuardDrawer: ["guardRecent", "guardRowMarkup", "guardReadinessSummary"],
  renderWorkflowApprovalGates: ["ago"],
  renderWorkflowCard: ["workflowEngineOccupied"],
  runWorkflowStart: ["workflowEngineOccupied"],
  workflowStartResult: ["workflowLobsterEntry", "workflowLangGraphEntry"],
  renderWorkflowStartResult: ["renderWorkflowLobsterResult", "renderWorkflowLangGraphResult", "workflowLobsterEntry", "workflowLangGraphEntry"],
  askWorkflowPropose: ["newWorkflowId"],
  resetWorkflowDraft: ["setJobRef"],
  deleteWorkflow: ["setJobRef"],
  finishWorkflowReview: ["resetWorkflowDraft"],
  parseHash: ["resetWorkflowDraft"],
  openWorkflowEditor: ["resetWorkflowDraft", "savedWorkflowRevision"],
  reviewPendingWorkflow: ["resetWorkflowDraft", "savedWorkflowRevision"],
  rejectPendingWorkflow: ["finishWorkflowReview"],
  discardWorkflowProposal: ["resetWorkflowDraft"],
  approveWorkflowProposal: ["newWorkflowId", "finishWorkflowReview", "savedWorkflowRevision", "setErrors"],
  enterSquad: ["resetWorkflowDraft"],
  syncWfHash: ["panelNavigationUrl"],
  go: ["panelNavigationUrl"],
  resumeJob: ["newWorkflowId", "finishJobRef", "resetWorkflowDraft"],
  postJob: ["finishJobRef"],
  fetchDiscoverEphemerals: ["finishJobRef"],
  buildManualWorkflowDraft: ["newWorkflowId"],
  ago: ["ageWords"],
  historyMarkup: ["nextVersions"],
  runHistoryUndo: ["runHistoryWrite"],
  runHistoryRestore: ["runHistoryWrite"],
  runHistoryBump: ["runHistoryWrite"],
  renderSkillChangesStrip: ["skillChangeGroups", "skillDetailMarkup", "skillActionWord", "skillAgo", "ownWord"],
  skillDetailMarkup: ["skillChangeMarkup", "skillSourceWords", "ownWord"],
  skillChangeMarkup: ["skillFeedWords", "skillActorWords", "skillUndoArchives", "skillDiffMarkup", "skillAgo", "ownWord"],
  loadSkillChanges: ["skillChangeUrl", "focusSkillControl"],
  openSkillChanges: ["loadSkillChanges", "focusSkillControl"],
  toggleSkillDiff: ["skillChangeUrl", "focusSkillControl"],
  restoreSkillBlock: ["focusSkillControl"],
  beginSkillUndo: ["focusSkillControl"],
  cancelSkillUndo: ["focusSkillControl"],
  confirmSkillUndo: ["skillUndoArchives", "loadSkillChanges"],
};

const TAB_RULE_NAMES = new Set(TAB_RULE_SETS.flatMap((set) => set.functions.map((fn) => fn.name)));

/** One function of `source` with the helpers it calls. A rule from src/tab-rules comes as the whole
 * rule source, since its constants and helpers travel with it. */
export function extractFunction(source: string, name: string, seen: Set<string> = new Set()): string {
  seen.add(name);
  if (TAB_RULE_NAMES.has(name) && source.includes(TAB_RULES_SOURCE)) return TAB_RULES_SOURCE;
  const own = extractOwnFunction(source, name);
  const extras = (RUNTIME_DEPENDENCIES[name] ?? [])
    .filter((dep) => !seen.has(dep) && source.includes(`function ${dep}(`))
    .map((dep) => extractFunction(source, dep, seen));
  return [own, ...extras].join("\n");
}

function extractOwnFunction(source: string, name: string): string {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`function not found in runtime source: ${name}`);
  const braceStart = source.indexOf("{", start);
  let depth = 0;
  for (let i = braceStart; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated function in runtime source: ${name}`);
}

/** Several functions of a runtime source string, one after another. */
export function extractFunctions(source: string, names: string[]): string {
  return names.map((name) => extractFunction(source, name)).join("\n");
}

/** A module-level `var NAME = ...;` declaration of a runtime source string, up to its first `;`. */
export function extractVarDecl(source: string, name: string): string {
  const marker = `var ${name} = `;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`var declaration not found in runtime source: ${name}`);
  const end = source.indexOf(";", start);
  if (end === -1) throw new Error(`unterminated var declaration in runtime source: ${name}`);
  return source.slice(start, end + 1);
}

/** The shared progress component's pieces, so every extracted renderer that shows a wait finds them. */
const PROGRESS_PRELUDE =
  "var PROG = {}; var PROG_TIMER = 0;\n" +
  // progressMarkup arms a 1 s interval that outlives the test and then throws (no `document` in node);
  // the extracted component needs no ticking.
  "var setInterval = function () { return 1; }; var clearInterval = function () {};\n" +
  // The panel's postJob polls a job; a renderer/handler under test sees the plain action POST it wraps.
  'function postJob(action, args) { return post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: action, args: args }); }\n' +
  ["progressText", "progressWidth", "progressMarkup", "tickProgress"].map((name) => extractFunction(PANEL_APP_SOURCE, name)).join("\n") +
  "\n";
/** new Function(...params, body) with the progress component in scope. */
export function makeFn(...args: string[]): Function {
  const body = args.pop() as string;
  return new Function(...args, PROGRESS_PRELUDE + body);
}
