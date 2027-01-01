import { appendEphemerals, buildProposedManifest, resolveSkinShape } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, squadQuery, state } from "./01-squad-query.js";
import { SKIN_CUSTOMIZE_SENTINEL, quantizePixels } from "./01b-creature-face.js";
import { actionBody } from "../forms/02-form-for-host-agent.js";
import { displayNameOf } from "./03-card-actions.js";
import { kebab } from "../drawers/04-create-draft.js";
import { hostScanProposals, scanCandidates } from "../squad/06-render-ephemeral-facts.js";
import { applyProposedWorkflowDraft, resetWorkflowDraft } from "../workflows/07b-render-workflow-proposal-review.js";
import { workflowStartEntry, workflowStartResult } from "../workflows/07c-workflow-width-for-chars.js";
import { beginWorkflowGradeJob, finishWorkflowGradeJob } from "../workflows/08-render-workflow-card.js";
import { skinDraftFromFields } from "../squad/08b-team-check-model.js";
import { clearErrors, setErrors } from "../forms/09-field-markup.js";
import { JOB_LABELS, PROG, currentForm, finishJobRef, jobNotice, jobOutcome, post, toast, waitJob } from "./11-read-form.js";
import { confirmDanger } from "./11c-danger-confirm.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
import { go } from "./13b-on-browse-click.js";
import { ensureWorkshop } from "../views/16-workshop.js";
function openResumedWorkflowProposal(outcome, repairPaths) {
  applyProposedWorkflowDraft(outcome.proposal, { sourceRevision: outcome.sourceRevision, repairPaths: repairPaths });
  state.workflowSessionKey = outcome.sessionKey || "";
  clearErrors();
  go("#workflows/add=workflow");
}
/** After a frame reload the hash still names the running job: re-attach, wait, and land its result
 * where the synchronous reply would have. */
export async function resumeJob() {
  var ref = state.jobRef || "";
  var dot = ref.indexOf(".");
  if (dot < 1 || SNAPSHOT.configured === false) return;
  var id = ref.slice(0, dot);
  var action = ref.slice(dot + 1);
  var workshop = action === "workshop-item-apply" || action === "workshop-item-discard" || action === "workshop-item-draft";
  var squad = SNAPSHOT.squad?.id;
  var scanGenerationKey = action === "scan-propose" ? "scanAskGen" : action === "scan-ephemerals" ? "discoverGen" : "";
  var scanGeneration = state[scanGenerationKey];
  var design = action === "workflow-propose" || action === "workflow-refine" || action === "workflow-repair-paths";
  var running = action === "workflow-start" || action === "workflow-approve";
  var grading = action === "workflow-grade" || action === "grade-suggestion";
  var reviewing = action === "review-run";
  var reviewBusy = reviewing ? state.reviewBusy : null;
  var reviewCardId = "";
  var gradeRecovery = { id: "", entry: /** @type {ReturnType<typeof beginWorkflowGradeJob>} */ (undefined), decision: "" };
  var starts = running ? (state.workflowStart || (state.workflowStart = Object.create(null))) : null;
  var recovery = { entry: /** @type {ReturnType<typeof workflowStartEntry> | null} */ (null), id: "", replaced: false };
  var slot = workshop ? "workshop:resume" : design ? "workflow-ask" : action === "scan-propose" ? "scan-ask" : action === "scan-ephemerals" ? "discover" : action === "workshop-teach" ? "teach" : grading ? "wfgrade:resume" : reviewing ? "review:resume" : "wfstart:resume";
  if (workshop) state.workshopRecovery = { slot: slot, action: action, squad: squad };
  if (action === "workshop-teach") state.teachBusy = true;
  else if (design) {
    state.workflowAskRequest = ref;
    state.workflowAskBusy = true;
  }
  else if (action === "scan-propose") state.scanAskBusy = true;
  else if (action === "scan-ephemerals") state.discoverBusy = true;
  var progress = { startedAt: Date.now(), step: 0, of: 0, label: JOB_LABELS[action] || action };
  PROG[slot] = progress;
  render();
  function stale() {
    return squad !== SNAPSHOT.squad?.id || (design && state.workflowAskRequest !== ref) ||
      (reviewing && (state.reviewBusy !== reviewBusy || state.jobRef !== ref)) ||
      (scanGenerationKey && (state.stale || scanGeneration !== state[scanGenerationKey])) ||
      (running && (starts !== state.workflowStart || recovery.replaced || (recovery.entry && starts[recovery.id] !== recovery.entry))) ||
      (gradeRecovery.id && (!gradeRecovery.entry || state.workflowGradeUi?.[gradeRecovery.id] !== gradeRecovery.entry));
  }
  // The hash names the job, but only the job's arguments identify its workflow.
  var job = await waitJob(id, slot, function (current) {
    if (reviewing && current.args?.cardId && !reviewCardId) {
      reviewCardId = current.args.cardId;
      if (!reviewBusy[reviewCardId]) reviewBusy[reviewCardId] = progress;
      if (current.state === "running") render();
      return;
    }
    var workflowId = current.args?.workflowId;
    if (grading && !gradeRecovery.id && workflowId) {
      var suggestionId = action === "grade-suggestion" ? current.args.suggestionId : "";
      gradeRecovery.id = workflowId;
      gradeRecovery.entry = beginWorkflowGradeJob(workflowId, suggestionId);
      gradeRecovery.decision = current.args.decision;
      if (gradeRecovery.entry && current.state === "running") render();
    }
    if (!running || !workflowId || recovery.entry) return;
    var entry = workflowStartEntry(workflowId);
    if (entry.busy || entry.result) { recovery.replaced = true; return; }
    recovery.entry = entry;
    recovery.id = workflowId;
    entry.jobRef = ref;
    entry.busy = true;
    if (current.state === "running") render();
  }, squad, action, stale);
  if (recovery.entry) recovery.entry.busy = false;
  if (running && starts === state.workflowStart) delete PROG[slot];
  if (grading) delete PROG[slot];
  if (reviewing) {
    if (PROG[slot] === progress) delete PROG[slot];
    if (reviewCardId && reviewBusy[reviewCardId] === progress) delete reviewBusy[reviewCardId];
  }
  if (workshop) {
    delete PROG[slot];
    state.workshopRecovery = null;
  }
  if (!job || stale()) return;
  finishJobRef(ref, job);
  if (design) {
    state.workflowAskRequest = null;
    state.workflowAskBusy = false;
    if (state.workflowProposal) { render(); return; }
  }
  var args = job.args && typeof job.args === "object" ? job.args : {};
  if (action === "scan-propose") state.scanAskBusy = false;
  if (action === "scan-ephemerals") state.discoverBusy = false;
  if (action === "workshop-teach") state.teachBusy = false;
  if (action === "scan-ephemerals") {
    var found = job.state === "done" && job.result ? job.result : null;
    if (found && found.candidates) {
      state.discover = found.candidates;
      state.discoverUnscanned = found.unscanned || [];
    }
    jobNotice(action, { ok: !!found, errors: job.errors || [] });
    render();
    return;
  }
  // A failed design job still carries the operator's edits. Reopen them before
  // jobOutcome displays the error, since navigating clears the previous errors.
  if (action === "workflow-propose" && job.state === "failed" && typeof args.goal === "string") {
    resetWorkflowDraft();
    state.workflowAskDraft = args;
    go(state.view + "/add=workflow");
  } else if (action === "workflow-refine" && job.state === "failed" && Array.isArray(args.workflow?.steps)) {
    resetWorkflowDraft();
    state.workflowProposal = args.workflow;
    state.workflowEditing = args.editing === true;
    state.workflowSourceRevision = args.sourceRevision || null;
    state.workflowPendingId = args.pendingId || null;
    state.workflowPendingRevision = args.proposalId || null;
    state.workflowPathRepairSource = args.pathRepairSource || null;
    state.workflowFocusStep = args.stepId || "";
    state.workflowRefineDrafts = Object.create(null);
    state.workflowRefineDrafts[args.stepId || "__all__"] = args.instruction || "";
    go(state.view + "/add=workflow");
  }
  // A completed workflow job can predate the page load. Keep the fresh snapshot
  // and nonce while recovering the draft, run or approval checkpoint.
  if (design && job.state === "failed") state.workflowSessionKey = job.result?.sessionKey || "";
  var outcome = jobOutcome(job, workshop ? "workshop" : running || grading ? "work" : "drawer", design || running);
  jobNotice(action, outcome);
  if (workshop) {
    if (action === "workshop-item-draft" && outcome.ok && outcome.proposal) {
      openResumedWorkflowProposal(outcome);
      return;
    }
    if (outcome.ok) ensureWorkshop(false, true);
    render();
    return;
  }
  if (reviewing) {
    render();
    void poll();
    return;
  }
  if (gradeRecovery.entry) {
    finishWorkflowGradeJob(gradeRecovery.id, gradeRecovery.entry, outcome, gradeRecovery.decision);
    return;
  }
  if (!outcome.ok) return;
  if (action === "workflow-propose" && outcome.proposal) {
    delete outcome.proposal.project;
    if (args.project) outcome.proposal.project = args.project;
    applyProposedWorkflowDraft(outcome.proposal, {
      project: args.project,
      targetWorkflowId: args.targetWorkflowId,
      sourceRevision: outcome.sourceRevision,
    });
    state.workflowSessionKey = outcome.sessionKey || "";
    toast("Workflow proposal is ready to review.", "ok", { label: "Review", run: function () { go(state.view + "/add=workflow"); } });
  } else if (action === "workflow-repair-paths" && outcome.proposal) {
    if (outcome.remainingWorkflowIds && outcome.remainingWorkflowIds.length) {
      toast("Prepared path repair for " + (outcome.proposal.name || outcome.proposal.id) + ". " + outcome.remainingWorkflowIds.length + " more workflow(s) still need repair.", "ok");
    }
    openResumedWorkflowProposal(outcome, true);
    return;
  } else if (action === "workflow-refine" && outcome.proposal) {
    state.workflowEditing = args.editing === true;
    state.workflowSourceRevision = args.sourceRevision || null;
    state.workflowPendingId = args.pendingId || null;
    state.workflowPendingRevision = args.proposalId || null;
    state.workflowPathRepairSource = args.pathRepairSource || (args.repairPaths ? args.workflow : null);
    state.workflowProposal = outcome.proposal;
    state.workflowSessionKey = outcome.sessionKey || "";
    state.workflowFocusStep = outcome.stepId || "";
    go(state.view + "/add=workflow");
  } else if (action === "scan-propose" && outcome.proposal) {
    var names = args.skills || [];
    var asked = [];
    var all = scanCandidates();
    for (var i = 0; i < all.length; i++) if (names.indexOf(all[i].name) !== -1) asked.push(all[i]);
    if (asked.length) {
      state.scanAskResult = { candidates: asked, proposal: outcome.proposal, sessionKey: outcome.sessionKey || "" };
      toast("Skill proposal is ready to review.", "ok", { label: "Review", run: function () { go(state.view + "/add=scan"); } });
    } else {
      toast("The proposal finished but its skill list is not loaded; open SCAN SKILLS and ask again.", "err");
    }
  } else if (action === "workshop-teach") {
    if (args.cardId && state.cardView === args.cardId && !state.teachFor) state.teachFor = args.cardId;
    state.teachResult = outcome.projectSkill
      ? "Project skill written to " + outcome.projectSkill.path + " (Workshop not used)"
      : "Skill " + outcome.skill + " updated: " + ((outcome.changes && outcome.changes[0] && outcome.changes[0].summary) || "see Skill changes");
    void poll();
  } else if (running && recovery.entry) {
    recovery.entry.result = workflowStartResult(recovery.id, outcome);
    void poll();
  }
  render();
}

/** What save() writes for the squad form's skin field: unchanged (fields.skin, null skinDraft) for a named-skin pick; for SKIN_CUSTOMIZE_SENTINEL,
 * the draft's kebab id (capped at 32 chars by skins.ts) plus the full Skin object as the POST's skinDraft, so the server writes the skin file
 * and selects it in one request (register.ts). Pure. */
function resolveSkinSave(fields) {
  if (fields.skin !== SKIN_CUSTOMIZE_SENTINEL) return { skin: fields.skin, skinDraft: null };
  var draft = skinDraftFromFields(fields);
  var id = kebab(draft.label).slice(0, 32) || "custom";
  var skinDraft = { id: id, label: draft.label || "Custom", tokens: draft.tokens, flags: draft.flags, shape: draft.shape };
  if (draft.font) skinDraft.font = draft.font;
  return { skin: id, skinDraft: skinDraft };
}

/** Save, busy-guarded: the button disables and the progress slot shows until the write answers. */
export async function save(action) {
  if (state.saveBusy) return;
  state.saveBusy = true;
  render();
  try {
    await saveNow(action);
  } finally {
    state.saveBusy = false;
  }
  render();
}
async function saveNow(action) {
  if (state.move === "assign" || state.move === "identity") {
    var moveForm = currentForm();
    if (!moveForm) return;
    var moveBuilt = actionBody(state.move, moveForm);
    var moveBody = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: moveBuilt.action, args: moveBuilt.args }, "drawer");
    if (!moveBody || !moveBody.ok) return;
    if (state.move === "identity") state.avatarRev = (state.avatarRev || 0) + 1;
    if (moveBody.warnings && moveBody.warnings.length) toast(moveBody.warnings.join(" "), "err");
    go(state.view);
    void poll();
    return;
  }
  var form = currentForm();
  if (!form) return;
  var postBody = { nonce: SNAPSHOT.nonce };
  if (form.kind === "squad") {
    var skinSave = resolveSkinSave(form.fields);
    /** @type {Record<string, string>} */
    var squadFields = {};
    for (var fk in form.fields) squadFields[fk] = form.fields[fk];
    squadFields.skin = skinSave.skin;
    form = { kind: form.kind, id: form.id, isNew: form.isNew, fields: squadFields };
    if (skinSave.skinDraft) postBody.skinDraft = skinSave.skinDraft;
  }
  /** @type {{ manifest?: any, errors?: string[] }} */
  var built = buildProposedManifest(SNAPSHOT, form, action);
  if (!built.errors && form.kind === "member" && form.isNew && form.fields.source === "host" && state.hostScan && state.hostScan.agent === form.id) {
    // The Existing-agent form's "Their ephemerals": the member and its checked ephemerals are one
    // manifest edit, one POST, one nonce.
    var proposals = hostScanProposals(state.hostScan);
    if (proposals.length) built = appendEphemerals(built.manifest, proposals);
  }
  if (built.errors) {
    setErrors(built.errors, "drawer");
    render();
    return;
  }
  postBody.manifest = built.manifest;
  if ((form.kind === "member" || form.kind === "ephemeral") && !form.isNew && action !== "remove") {
    postBody.editMember = form.id;
    if (form.kind === "member" && form.editModel !== undefined) postBody.editModel = form.editModel;
  }
  var body = await post("/plugins/clawsquads/panel/manifest", postBody, "drawer");
  if (!body || !body.ok) return;
  go(state.view);
  void poll();
}

/** What the danger dialog asks before a member or an on-call profile leaves the squad. */
function removeAsk(id) {
  var name = displayNameOf(id);
  return { title: "Remove " + name + " from the squad?", message: name + " leaves this squad. Agents on the gateway are not deleted.", confirmLabel: "Remove " + name };
}
/** Remove in a member's or an ephemeral's drawer asks in the danger dialog; only its red button sends the removal, and only while that drawer is still the open one. */
export function removeClick(target) {
  if (!target.closest("[data-remove]")) return false;
  var node = state.node || "";
  if (!node) return true;
  void confirmDanger(removeAsk(node)).then(function (ok) {
    if (ok && state.node === node) void save("remove");
  });
  return true;
}

/** Posts the confirmed dispatch — the only MOVES action with its own button instead of the shared
 * Save flow, since a dispatch confirmation must never fire from Enter or a generic [data-save]. */
export async function runDispatchAction() {
  var built = actionBody("dispatch", null);
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: built.action, args: built.args }, "drawer");
  if (!body || !body.ok) return;
  state.moveResult = "started " + (body.started || 0) + (body.failures ? " · " + body.failures + " failed" : "");
  if (body.diagnostic) state.moveResult += " · " + body.diagnostic;
  render();
  void poll();
}

/** Posts the NEXT STEPS "Sync the board" action: upsert-board re-upserts the board's name (no confirm needed, unlike dispatch).
 * Same busy/result shape as runDispatchAction/giveWork so a click cannot double-fire. */
export async function runSyncBoardAction() {
  if (state.syncBoardBusy) return;
  state.syncBoardBusy = true;
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "upsert-board", args: {} }, "work");
  state.syncBoardBusy = false;
  if (!body || !body.ok) { render(); return; }
  state.syncBoardResult = "board synced";
  render();
  void poll();
}
/** Posts TEAM CHECK SYNC's "Reconcile" action: re-upserts the board and creates a memory folder for every current member; never removes an orphan
 * card or memory scope (those stay doctor findings). Same busy/result shape as runSyncBoardAction; the result names what the action's reply says it did. */
export async function runReconcileAction() {
  if (state.reconcileBusy) return;
  state.reconcileBusy = true;
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "reconcile", args: {} }, "work");
  state.reconcileBusy = false;
  if (!body || !body.ok) {
    render();
    return;
  }
  var boardName = body.board && typeof body.board.name === "string" ? body.board.name : SNAPSHOT.manifest.id;
  var dirCount = (body.memoryDirsEnsured || []).length;
  state.reconcileResult =
    "board " + boardName + " synced · " +
    (dirCount ? dirCount + " memory " + (dirCount === 1 ? "folder" : "folders") + " created" : "memory already provisioned");
  render();
  void poll();
}

/** Opens the drawer panel for one strip or CHANGE FACE move: a "/move=<key>" navigation. */
export function runMove(move) {
  go(state.view + "/move=" + move);
}

// Per-member-id avatar cache: null while a fetch is in flight (so a re-render never refetches),
// else the data: or blob: URL currently applied to that id's <img data-avatar>. render() replaces
// the DOM on every call, so a freshly rendered placeholder always needs its src re-applied from
// here even once the id is resolved.
export var avatarLoaded = new Map();
var avatarScope;

function revokeAvatar(src) {
  if (src && src.indexOf("blob:") === 0) {
    try {
      URL.revokeObjectURL(src);
    } catch (e) {
      // best effort only
    }
  }
}

function avatarCache() {
  var scope = squadQuery() + ":" + (SNAPSHOT.manifestDigest || "") + ":" + (state.avatarRev || 0) + (document.documentElement.classList.contains("pixelate") ? ":pixelated" : ":raw");
  if (scope !== avatarScope) {
    avatarLoaded.forEach(revokeAvatar);
    avatarLoaded = new Map();
    avatarScope = scope;
  }
  return avatarLoaded;
}

/** Applies one resolved avatar to every current slot for that member. */
function setAvatarSrc(cache, id, src) {
  if (cache !== avatarCache()) {
    revokeAvatar(src);
    return;
  }
  cache.set(id, src);
  var peers = document.querySelectorAll("[data-avatar]");
  for (var p = 0; p < peers.length; p++) {
    if (peers[p].dataset && peers[p].dataset.avatar === id) peers[p].src = src;
  }
}

/** The 16-bit filter: quantize onto a 24x24 canvas, or fall back to the raw blob (SVG, a tainted
 * canvas, any other throw) with CSS image-rendering doing the pixelation instead. */
function pixelateBlob(blob, cache, id) {
  if (!document.documentElement.classList.contains("pixelate") || typeof createImageBitmap !== "function") {
    setAvatarSrc(cache, id, URL.createObjectURL(blob));
    return;
  }
  return createImageBitmap(blob)
    .then(function (bitmap) {
      var canvas = document.createElement("canvas");
      canvas.width = 24;
      canvas.height = 24;
      var ctx = canvas.getContext("2d");
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(bitmap, 0, 0, 24, 24);
      var imageData = quantizePixels(ctx.getImageData(0, 0, 24, 24));
      ctx.putImageData(imageData, 0, 0);
      setAvatarSrc(cache, id, canvas.toDataURL());
    })
    .catch(function () {
      setAvatarSrc(cache, id, URL.createObjectURL(blob));
    });
}

/** Fills every [data-avatar] placeholder currently in the DOM, skipping ids already resolved or
 * still in flight. Called after every render(), since render() rebuilds the DOM from scratch. */
export function loadAvatars(root) {
  var cache = avatarCache();
  var imgs = (root || document).querySelectorAll("[data-avatar]");
  for (var i = 0; i < imgs.length; i++) {
    (function (img) {
      var id = img.dataset.avatar;
      if (cache.has(id)) {
        var cached = cache.get(id);
        if (cached) img.src = cached;
        return;
      }
      cache.set(id, null);
      fetch(location.pathname + "?avatar=" + encodeURIComponent(id) + squadQuery() + "&v=" + encodeURIComponent(String(state.avatarRev || 0)) + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), {
        credentials: "include",
      })
        .then(/** @returns {any} */ function (r) {
          if (!r.ok) return null;
          var contentType = r.headers.get("content-type") || "";
          if (contentType.indexOf("application/json") === 0) {
            return r.json().then(function (body) {
              return { kind: "url", url: body.url };
            });
          }
          return r.blob().then(function (blob) {
            return { kind: "blob", blob: blob };
          });
        })
        .then(function (result) {
          if (cache !== avatarCache()) return;
          if (!result) {
            cache.delete(id);
            return;
          }
          if (result.kind === "url") {
            setAvatarSrc(cache, id, result.url);
            return;
          }
          return pixelateBlob(result.blob, cache, id);
        })
        .catch(function () {
          cache.delete(id);
        });
    })(imgs[i]);
  }
}

// applySkin's shape-key -> CSS-value tables.
export var RADIUS_PX = { "0": "0px", sm: "4px", md: "8px", lg: "16px" };
export var BORDER_SCALE = { hairline: "0.5", standard: "1", heavy: "1.75" };
export var DENSITY_SCALE = { compact: "1", cozy: "1.4" };
export var CASE_TRANSFORM = { upper: "uppercase", sentence: "none" };
export var CASE_TRACKING_SCALE = { upper: "1", sentence: "0" };
export var SHADOW_HARD_SCALE = { hard: "1", soft: "0", none: "0" };
// The second layer of every converted box-shadow in panel-style.ts: "none" is only legal as a
// whole box-shadow value, never as one item in its comma list, so the inactive form is an
// invisible real shadow (0 offset, 0 blur, transparent) instead.
export var SHADOW_SOFT = { hard: "0 0 0 transparent", soft: "0 6px 18px rgba(0,0,0,.35)", none: "0 0 0 transparent" };
export var TILE_BEVEL = { cabinet: "inset -6px -6px 0 rgba(0,0,0,0.25)", card: "none" };
export var MOTION_ON = { arcade: true, none: false };

/** Applies a resolved skin to the document: a CSS custom property per token, the skin's font on the display tier only (--font-display; content stays system sans),
 * the pixelate/scanlines root classes panel-style.ts gates its avatar filter and CRT overlay on, and one custom property per geometry decision
 * (radius, border weight, density, display case/tracking, shadow form, tile bevel, whether blink/pulse keyframes run).
 * Called on boot and after every snapshot update, so a skin switch applies without a reload. */
export function applySkin(skin) {
  if (!skin) return;
  var root = document.documentElement;
  var tokens = skin.tokens || {};
  for (var name in tokens) {
    root.style.setProperty("--" + name, tokens[name]);
  }
  if (skin.font) root.style.setProperty("--font-display", skin.font);
  else root.style.removeProperty("--font-display");
  var flags = skin.flags || {};
  root.classList.toggle("pixelate", !!flags.pixelate);
  root.classList.toggle("scanlines", !!flags.scanlines);

  // v2 geometry: every shape token resolved by resolveSkinShape (src/tab-rules/skin-shape.ts), so a
  // skin with no shape block gets the cabinet look arcade.json and crt.json render with.
  // The .soft root class marks the hairline, soft-shadow skins panel-style.ts's surface block targets.
  var shape = resolveSkinShape(skin);

  root.style.setProperty("--radius", RADIUS_PX[shape.radius]);
  root.style.setProperty("--border-scale", BORDER_SCALE[shape.borderWidth]);
  root.style.setProperty("--density-scale", DENSITY_SCALE[shape.density]);
  root.style.setProperty("--case-transform", CASE_TRANSFORM[shape.caseStyle]);
  root.style.setProperty("--case-tracking-scale", CASE_TRACKING_SCALE[shape.caseStyle]);
  root.style.setProperty("--shadow-hard-scale", SHADOW_HARD_SCALE[shape.shadowStyle]);
  root.style.setProperty("--shadow-soft", SHADOW_SOFT[shape.shadowStyle]);
  root.style.setProperty("--tile-bevel", TILE_BEVEL[shape.tileStyle]);
  root.classList.toggle("soft", shape.shadowStyle === "soft" && shape.borderWidth === "hairline");
  var motionOn = MOTION_ON[shape.motion];
  root.style.setProperty("--anim-blink", motionOn ? "blink" : "none");
  root.style.setProperty("--anim-pulse", motionOn ? "pulse" : "none");
  root.style.setProperty("--anim-bob", motionOn ? "avatar-bob" : "none");
  root.style.removeProperty("--font-content");
  root.style.removeProperty("--font-mono");
  root.style.removeProperty("--on-accent");
  root.style.removeProperty("--accent");
  root.style.removeProperty("--accent-fill");
  root.style.removeProperty("--metric-good");
  root.style.removeProperty("--metric-warn");
  root.style.removeProperty("--metric-bad");
  root.style.removeProperty("--metric-neutral");
  root.style.removeProperty("--link");
  root.style.removeProperty("--border-subtle");
  root.style.removeProperty("--border-strong");
  root.style.removeProperty("--ink-body");
  var isOpenClawNative = skin.id === "openclaw";
  var isHostLight = isOpenClawNative && typeof state !== "undefined" && !!(state && state.hostTheme && state.hostTheme.mode === "light");
  root.classList.toggle("openclaw-native", isOpenClawNative);
  root.classList.toggle("host-light", isHostLight);
  if (isOpenClawNative) {
    if (skin.font) root.style.setProperty("--font-content", skin.font);
    var ht = (typeof state !== "undefined" && state && state.hostTheme && state.hostTheme.tokens) ? state.hostTheme.tokens : null;
    if (ht) {
      if (ht.elevated || ht.card) root.style.setProperty("--tile2", ht.elevated || ht.card);
      var map = {
        surface: "--bg",
        card: "--bg2",
        elevated: "--tile",
        border: "--border-subtle",
        "border-strong": "--border-strong",
        text: "--ink-body",
        "text-strong": "--ink",
        radius: "--radius",
        muted: "--dim",
        accent: "--gold",
        ok: "--lime",
        warn: "--orange",
        danger: "--red",
        info: "--cyan",
        "accent-fill": "--accent-fill",
        "accent-fg": "--on-accent",
        "font-body": "--font-content",
        "font-mono": "--font-mono",
      };
      for (var hk in map) {
        if (ht[hk]) root.style.setProperty(map[hk], ht[hk]);
      }
      if (!ht["text-strong"] && ht.text) root.style.setProperty("--ink", ht.text);
      // Primary brand/CTA accent decoupled from semantic metric tokens.
      if (ht.accent) {
        root.style.setProperty("--accent", ht.accent);
        // The host sends no hover accent; --hot follows its accent the way OpenClaw's own hover does.
        root.style.setProperty("--hot", "color-mix(in srgb, " + ht.accent + " 85%, " + (isHostLight ? "black" : "white") + ")");
      }
    }
    // Readable semantic metric and disclosure link tokens in both dark and light OpenClaw Native themes.
    root.style.setProperty("--metric-good", isHostLight ? (ht && ht.ok ? "color-mix(in srgb, " + ht.ok + " 70%, black)" : "#15803d") : ((ht && ht.ok) || "#22c55e"));
    root.style.setProperty("--metric-warn", isHostLight ? (ht && ht.warn ? "color-mix(in srgb, " + ht.warn + " 72%, black)" : "#b45309") : ((ht && ht.warn) || "#f59e0b"));
    root.style.setProperty("--metric-bad", isHostLight ? (ht && ht.danger ? "color-mix(in srgb, " + ht.danger + " 76%, black)" : "#b91c1c") : ((ht && ht.danger) || "#f87171"));
    root.style.setProperty("--metric-neutral", "var(--ink)");
    root.style.setProperty("--link", isHostLight ? "color-mix(in srgb, var(--ink) 86%, #0f766e)" : "color-mix(in srgb, var(--ink) 82%, var(--cyan))");
  }
}

// The drawer attributes that identify one focusable control across a re-render (render() rebuilds the innerHTML and destroys the focused element).
// First match wins; a checkbox or radio group shares one data-f, so its value is part of the key.
export var DRAWER_FOCUS_ATTRS = ["data-return-note", "data-teach", "data-openshell-write", "data-openshell-lint", "data-openshell-apply", "data-openshell-preset", "data-openshell-save-presets", "data-guard-allow", "data-guard-revoke", "data-history-load", "data-history-diff", "data-history-undo", "data-history-restore", "data-history-bump", "data-voice-field", "data-voice-clear", "data-voice-save", "data-native-preview", "data-native-apply", "data-native-restore", "data-wf-refine-input", "data-wf-refine-step", "data-wf-refine-all", "data-wf-phase-select", "data-wf-toggle-all", "data-wf-step-add", "data-wf-step-move", "data-wf-step-remove", "data-workflow-ask", "data-workflow-approve", "data-wfpending-reject", "data-workflow-discard", "data-wf-blank", "data-f", "data-f-custom", "data-goto", "data-move", "data-face", "data-copy", "data-close", "data-save", "data-remove", "data-f-eph-model", "data-refresh-catalog", "data-dispatch", "data-tok-input", "data-tok-remove", "data-tok-add", "data-loadout-fill", "data-stock-pick"];
