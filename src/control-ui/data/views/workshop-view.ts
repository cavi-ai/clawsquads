// The Workshop view of one squad: workflow suggestions and pending workflow proposals in one list, each with
// its reason and a diff against the live workflow. The page fetches it when the view opens.
import type { WorkshopMode } from "../../../config.js";
import { manifestReadDigest } from "../../../manifest/squad-manifest-file-sync.js";
import type { SquadManifest } from "../../../manifest/squad-manifest.js";
import type { SquadSuggestion } from "../../../workshop/squad-suggest.js";
import type { WorkshopList } from "../../../workshop/workshop.js";
import type { WorkshopItem, WorkshopProposalItem } from "../../../workshop/workshop-items.js";
import { esc } from "../../panel/panel-html.js";
import { createSwrCache } from "../stores/swr-cache.js";

export const WORKSHOP_TTL_MS = 30_000;

export type WorkshopView = { ok: true; html: string; items: number; notes: string[] };

const KIND_LABELS: Record<WorkshopItem["kind"], string> = {
  proposal: "Proposal",
  "sent-back-step": "Sent back",
  "repeated-sequence": "Repeated work",
  "project-check": "Project check",
  "workflow-tmp-path": "Temporary paths",
};

const SQUAD_KIND_LABELS: Record<SquadSuggestion["kind"], string> = {
  "idle-member": "Idle member",
  "model-assignment": "Model fit",
  "audit-model-change": "Model swap",
  "audit-skill-patch": "Skill patch",
};

const MODE_LINES: Record<WorkshopMode, string> = {
  propose: "Mode: propose. Coordinator workflows save automatically. Other submissions and approval removals wait here.",
  auto: "Mode: auto. Workflows save automatically. Approval removals and suggestions wait here.",
};

const EMPTY =
  '<p class="dim ws-empty">Nothing to review. A signal appears for temporary workflow paths, a project test command, ' +
  "repeated work or a step sent back twice; a member's workflow proposal shows here too.</p>";

const list = (lines: readonly string[], classes: string): string =>
  lines.length ? `<ul class="${classes}">${lines.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>` : "";

const stamp = (iso: string): string => `${iso.slice(0, 16).replace("T", " ")} UTC`;

const diffLineKind = (line: string, index: number): string =>
  index < 2 ? "file" : line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "same";

function diffStepCardsMarkup(item: WorkshopProposalItem): string {
  const steps = Array.isArray(item.workflow.steps) ? item.workflow.steps : [];
  if (!steps.length) return "";
  const addedIds = new Set<string>();
  const removedIds = new Set<string>();
  if (item.replaces) {
    for (const line of item.diff) {
      const m = /^([+-])\s*"id":\s*"([^"]+)"/.exec(line);
      if (!m) continue;
      if (m[1] === "+") addedIds.add(m[2]!);
      else removedIds.add(m[2]!);
    }
  }
  const cards = steps.map((step) => {
    const isAdded = !item.replaces || (addedIds.has(step.id) && !removedIds.has(step.id));
    const badge = isAdded ? "+ Add step" : "Step";
    const needs = step.needs?.length ? `<span class="ws-step-meta">needs: ${esc(step.needs.join(", "))}</span>` : "";
    const eph = step.ephemeral ? `<span class="ws-step-pill">${esc(step.ephemeral)}</span>` : "";
    const gate = step.approval?.prompt
      ? `<span class="ws-gate-pill">Approval gate</span>`
      : "";
    const note = step.notes ?? step.check ?? (step.approval?.prompt ? `Gate: ${step.approval.prompt}` : "");
    return (
      `<li class="ws-step-card${isAdded ? " is-add" : ""}">` +
      `<div class="ws-step-top">` +
      `<span class="ws-step-badge">${esc(badge)}</span>` +
      `<strong class="ws-step-title">${esc(step.title || step.id)}</strong>` +
      `<span class="ws-runner-pill">@${esc(step.runner)}</span>` +
      eph +
      gate +
      `</div>` +
      (needs ? `<div class="ws-step-sub">${needs}</div>` : "") +
      (note ? `<p class="ws-step-notes">${esc(note)}</p>` : "") +
      `</li>`
    );
  }).join("");
  return `<ol class="ws-steps" aria-label="Workflow steps">${cards}</ol>`;
}

function diffMarkup(item: WorkshopProposalItem): string {
  if (!item.diff.length) return '<p class="dim ws-same">The same as the workflow the squad has now.</p>';
  const label = item.replaces ? `Changes to workflow ${item.workflowId}` : `New workflow ${item.workflowId}`;
  const lines = item.diff.map((line, index) => `<span class="ws-l ws-${diffLineKind(line, index)}">${esc(line)}</span>`).join("");
  return (
    diffStepCardsMarkup(item) +
    `<details class="ws-raw-diff"><summary>Raw diff</summary>` +
    `<pre class="ws-diff" tabindex="0" aria-label="${esc(label)}">${lines}</pre>` +
    `</details>`
  );
}

function itemMarkup(item: WorkshopItem): string {
  if (item.source === "suggestion") {
    const meta = [
      item.targetWorkflowId ? `updates workflow ${item.targetWorkflowId}` : "new workflow brief",
      ...(item.project ? [`project ${item.project}`] : []),
    ];
    return (
      `<section class="panel ws-item" data-ws-item="${esc(item.id)}">` +
      `<header class="ws-head"><span class="ws-kind">${esc(KIND_LABELS[item.kind])}</span><h2>${esc(item.title)}</h2></header>` +
      `<p class="dim ws-meta">${esc(meta.join(" · "))}</p>` +
      list(item.why, "ws-why") +
      (item.evidence.length ? `<p class="dim ws-evidence">Rests on: ${esc(item.evidence.join(", "))}</p>` : "") +
      `<div class="ws-actions">` +
      `<button type="button" class="btn" data-ws-draft="${esc(item.id)}" data-ws-digest="${esc(item.digest)}">Ask coordinator to draft</button>` +
      `<button type="button" class="btn danger" data-ws-discard="${esc(item.id)}">Discard</button>` +
      `</div></section>`
    );
  }
  const steps = Array.isArray(item.workflow.steps) ? item.workflow.steps.length : 0;
  const meta = [
    `workflow ${item.workflowId}`,
    `${steps} ${steps === 1 ? "step" : "steps"}`,
    item.replaces ? "changes a workflow the squad has" : "new workflow",
    `proposed by ${item.submittedBy ?? "an agent"}${item.submittedAt ? ` on ${stamp(item.submittedAt)}` : ""}`,
  ];
  // A pending proposal can still need confirmation after the manifest write succeeded.
  const canApply = !item.errors.length;
  return (
    `<section class="panel ws-item" data-ws-item="${esc(item.id)}">` +
    `<header class="ws-head"><span class="ws-kind">${esc(KIND_LABELS[item.kind])}</span><h2>${esc(item.title)}</h2></header>` +
    `<p class="dim ws-meta">${esc(meta.join(" · "))}</p>` +
    list(item.why, "ws-why") +
    (item.evidence.length ? `<p class="dim ws-evidence">Rests on: ${esc(item.evidence.join(", "))}</p>` : "") +
    list(item.errors, "errs ws-errors") +
    diffMarkup(item) +
    '<div class="ws-actions">' +
    (canApply ? `<button type="button" class="btn" data-ws-apply="${esc(item.id)}" data-ws-digest="${esc(item.digest)}">Apply</button>` : "") +
    `<button type="button" class="btn danger" data-ws-discard="${esc(item.id)}" data-ws-digest="${esc(item.digest)}">Discard</button>` +
    "</div></section>"
  );
}

/** A squad audit suggestion: its reason, the button that opens the form to act on it, and Discard. */
function squadMarkup(suggestion: SquadSuggestion): string {
  const act = suggestion.agent
    ? `<button type="button" class="btn" data-goto="/add=host:${esc(encodeURIComponent(suggestion.agent.id))}?role=${esc(encodeURIComponent(suggestion.agent.slot))}">Add to the squad</button>`
    : suggestion.member
      ? `<button type="button" class="btn" data-goto="/node=${esc(encodeURIComponent(suggestion.member.id))}">Open ${esc(suggestion.member.id)}</button>`
      : "";
  const kindLabel = SQUAD_KIND_LABELS[suggestion.kind] ?? suggestion.kind;
  return (
    `<section class="panel ws-item" data-ws-item="${esc(suggestion.id)}">` +
    `<header class="ws-head"><span class="ws-kind">${esc(kindLabel)}</span><h2>${esc(suggestion.title)}</h2></header>` +
    list(suggestion.why, "ws-why") +
    (suggestion.evidence.length ? `<p class="dim ws-evidence">Rests on: ${esc(suggestion.evidence.join(", "))}</p>` : "") +
    `<div class="ws-actions">${act}<button type="button" class="btn danger" data-ws-discard="${esc(suggestion.id)}">Discard</button></div></section>`
  );
}

export function workshopMarkup(items: readonly WorkshopItem[], notes: readonly string[], mode: WorkshopMode, squad: readonly SquadSuggestion[] = []): string {
  const count = items.length + squad.length;
  return (
    `<p class="dim ws-mode">${esc(MODE_LINES[mode])}</p>` +
    notes.map((note) => `<p class="dim ws-note">${esc(note)}</p>`).join("") +
    (count ? `<p class="ws-count"><b>${count}</b> ${count === 1 ? "item" : "items"} to review</p>` + items.map(itemMarkup).join("") + squad.map(squadMarkup).join("") : EMPTY)
  );
}

export function renderWorkshopView(list: WorkshopList, mode: WorkshopMode): WorkshopView {
  return { ok: true, html: workshopMarkup(list.items, list.notes, mode, list.squad), items: list.items.length + list.squad.length, notes: list.notes };
}

/** Per-squad SWR/singleflight cache for `WorkshopList`, matching `createLiveDataCache`. */
export function createWorkshopCache(
  ttlMs: number,
  build: (manifest: SquadManifest) => Promise<WorkshopList>,
  now: () => number = Date.now,
) {
  const latest = new Map<string, SquadManifest>();
  const refreshing = new Map<string, Promise<WorkshopList>>();
  const cache = createSwrCache<WorkshopList>(ttlMs, (id) => build(latest.get(id)!), now, () => true, ttlMs * 4);
  const expire = (id: string): void => {
    refreshing.delete(id);
    cache.expire(id);
  };
  const get = (manifest: SquadManifest, refresh = false): Promise<WorkshopList> => {
    const { id } = manifest;
    const previous = latest.get(id);
    const digest = manifestReadDigest(manifest);
    if (previous && previous !== manifest && (!digest || manifestReadDigest(previous) !== digest)) expire(id);
    latest.set(id, manifest);
    if (!refresh) return cache.get(id);
    const pending = refreshing.get(id);
    if (pending) return pending;

    cache.expire(id);
    const build = cache.get(id).finally(() => {
      if (refreshing.get(id) === build) refreshing.delete(id);
    });
    refreshing.set(id, build);
    return build;
  };
  return { get, expire };
}
