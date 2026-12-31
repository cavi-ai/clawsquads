import type { ControlUiViewContext } from "openclaw/plugin-sdk/control-ui";

import type { SquadPayload, SquadListItem, ForSessionResponse, SquadStatusResponse, WorkflowStartResponse } from "./payloads.js";
import { acceptRequest, assignmentSession, createWorkFeedback, preserveWorkState, workSection } from "./session-work.js";
import { showWorkflowStart, el, errorText, applyThemeTokens, sandboxBadgeText } from "./dom.js";
import { mountDashboardDesigner } from "./dashboard-designer.js";
import { workflowsSection } from "./workflows-section.js";
import { observeNoticeTargets, takeNoticeTarget } from "./squad-navigation.js";

type WorkboardChange = { epoch: string; cardsRevision: number };

type SquadViewContext = ControlUiViewContext<{ agentId?: string; sessionKey?: string }>;

/** What a section of the panel reads from the mounted view. */
export type SquadPanelView = {
  /** The view context as it is now; the host replaces it on update. */
  readonly ctx: SquadViewContext;
  /** The number of the load in progress. */
  readonly runSeq: number;
  readonly activeSquadId: string | null;
  /** Whether a reply to load `seq` still applies. */
  isCurrent(seq: number): boolean;
  /** Reloads the panel, on `squadId` when given, keeping `status` on screen. */
  load(squadId?: string, status?: HTMLElement): Promise<void>;
};

function shortModel(model: string | null | undefined): string | null {
  const trimmed = model?.trim();
  if (!trimmed) return null;
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

/** The squad's title, sandbox badge and header buttons. */
function headerSection(view: SquadPanelView, squad: SquadPayload): HTMLElement {
  const header = el("header", "cs-native-header");
  const titleWrap = el("div", "cs-native-title-wrap");
  titleWrap.append(el("h2", "cs-native-title", squad.name), el("span", "cs-native-chip", sandboxBadgeText(squad.sandbox)));
  const actions = el("div", "cs-native-header-actions");
  const refreshBtn = el("button", "cs-native-btn cs-native-btn--sm", "Refresh");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", () => { void view.load(view.activeSquadId ?? undefined); });
  const openLink = el("a", "cs-native-btn cs-native-btn--sm", "Open full tab");
  openLink.href = squad.panelUrl; openLink.target = "_blank"; openLink.rel = "noopener";
  actions.append(refreshBtn, openLink);
  header.append(titleWrap, actions);
  return header;
}

function squadSwitcher(view: SquadPanelView, squad: SquadPayload, squads: SquadListItem[]) {
  const switchRow = el("div", "cs-native-row");
  const pick = el("div", "cs-native-squad-picker");
  const seq = view.runSeq;
  const picker = view.ctx.host.components.mountSelectPicker(pick, {
    accessibleLabel: "Switch squad",
    options: squads.map(item => ({ value: item.id, label: item.name })),
    value: squad.id,
    searchable: true,
    onSelect(id) {
      if (view.isCurrent(seq) && id !== squad.id) void view.load(id);
    },
  });
  switchRow.append(el("span", "cs-native-label", "Squad"), pick);
  return { element: switchRow, dispose: () => picker.dispose() };
}

function liveKpis(squad: SquadPayload): HTMLElement | undefined {
  if (!squad.live) return undefined;
  const kpis = el("div", "cs-native-kpis");
  const { cardsRunning: running, cardsQueued: queued, cardsReview, cardsBlocked, cardsDone, guardBlocked } = squad.live;
  const attention = cardsReview + cardsBlocked;
  const items: Array<{ label: string; value: string; modifier?: string }> = [
    { label: "Members", value: String(squad.members.length) },
    { label: "Running", value: String(running), ...(running > 0 ? { modifier: "cs-native-kpi--active" } : {}) },
    { label: "Queued", value: String(queued) },
    { label: "Done", value: String(cardsDone) },
  ];
  if (attention > 0) items.push({ label: "Attention", value: String(attention), modifier: "cs-native-kpi--warn" });
  if (squad.sandbox?.backend === "openshell" || guardBlocked > 0) {
    items.push({ label: "Guard", value: guardBlocked > 0 ? `${guardBlocked} blocked` : "OK", ...(guardBlocked > 0 ? { modifier: "cs-native-kpi--warn" } : {}) });
  }
  for (const item of items) {
    const kpi = el("div", item.modifier ? `cs-native-kpi ${item.modifier}` : "cs-native-kpi");
    kpi.append(el("strong", "cs-native-kpi__val", item.value), el("span", "cs-native-kpi__lbl", item.label));
    kpis.append(kpi);
  }
  return kpis;
}

/** The approval gates waiting on the operator, each with its Approve button. */
function approvalsSection(
  view: SquadPanelView,
  squad: SquadPayload,
  pendingApprovals: NonNullable<SquadPayload["pendingApprovals"]>,
  refresh: () => void,
  feedback: HTMLElement,
): HTMLElement {
  const apprCard = el("section", "cs-native-card cs-native-approvals");
  apprCard.append(el("h3", "cs-native-section-title", "Approvals"));
  const apprList = el("ul", "cs-native-list");
  const apprStatus = el("p", "cs-native-status");
  apprStatus.setAttribute("role", "status");
  apprStatus.setAttribute("aria-live", "polite");
  if (squad.approvalError) {
    apprStatus.classList.add("cs-native-status--error");
    apprStatus.textContent = squad.approvalError;
  }
  for (const gate of pendingApprovals) {
    const li = el("li", "cs-native-list-item");
    const meta = el("div", "cs-native-wf-info");
    meta.append(
      el("strong", "cs-native-member-name", gate.title),
      el("span", "cs-native-muted", gate.prompt ?? `${gate.workflowId} · ${gate.stepId}`),
    );
    const since = gate.requestedAt ?? gate.readyAt;
    if (since) meta.append(el("span", "cs-native-muted", (gate.requestedAt ? "Requested " : "Ready ") +
      new Date(since).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })));
    li.append(meta);
    apprList.append(li);
    const allowed = () => gate.approvalId ? view.ctx.host.connection.canGrant : view.ctx.host.connection.canWrite;
    if (!allowed()) continue;
    const approveBtn = el("button", "cs-native-btn cs-native-btn--sm cs-native-btn--primary", "Approve");
    approveBtn.type = "button";
    approveBtn.setAttribute("aria-label", `Approve ${gate.title}`);
    approveBtn.addEventListener("click", async () => {
      if (approveBtn.disabled || !allowed()) return;
      const seq = view.runSeq;
      approveBtn.disabled = true;
      apprStatus.classList.remove("cs-native-status--error");
      apprStatus.textContent = `Approving ${gate.title}…`;
      try {
        if (gate.approvalId) {
          await acceptRequest(view.ctx.host, gate.approvalId);
          apprStatus.textContent = "Decision sent";
          return;
        }
        const result = await view.ctx.host.request<WorkflowStartResponse>("clawsquads.workflow.approve", {
          squadId: squad.id, workflowId: gate.workflowId, stepId: gate.stepId,
          ...(gate.runId !== undefined ? { runId: gate.runId } : { cardId: gate.cardId, run: gate.run, revision: gate.revision, updatedAt: gate.updatedAt }),
        });
        if (!view.isCurrent(seq)) return;
        showWorkflowStart(feedback, result);
        const failed = Boolean(result.startFailures?.length);
        feedback.className = failed ? "cs-native-status cs-native-status--error" : "cs-native-status";
        feedback.setAttribute("role", failed ? "alert" : "status");
        feedback.textContent = `Approved ${gate.title}. ${feedback.textContent}`;
        feedback.hidden = false;
        refresh();
      } catch (error) {
        if (!view.isCurrent(seq)) return;
        apprStatus.classList.add("cs-native-status--error");
        apprStatus.textContent = errorText(error, "Could not approve step.");
        approveBtn.disabled = false;
      }
    });
    li.append(approveBtn);
  }
  if (pendingApprovals.length) apprCard.append(apprList);
  apprCard.append(apprStatus);
  return apprCard;
}

/** The roster, with model/lane chips and Chat and New for each member. */
function membersSection(view: SquadPanelView, squad: SquadPayload, membersCard = el("section", "cs-native-card")) {
  membersCard.replaceChildren(el("h3", "cs-native-section-title", "Members"));
  const membersList = el("ul", "cs-native-list");
  const chatStatus = el("p", "cs-native-status");
  chatStatus.setAttribute("role", "status");
  const memberUpdates = new Map<string, (member: SquadPayload["members"][number]) => void>();
  for (const member of squad.members) {
    const li = el("li", "cs-native-list-item");
    const info = el("div", "cs-native-member-meta");
    const top = el("div", "cs-native-member-info");
    const dot = el("span", `cs-native-dot${member.known ? " cs-native-dot--ok" : ""}`);
    const nameText = `${member.emoji ? `${member.emoji} ` : ""}${member.name}`;
    top.append(dot, el("strong", "cs-native-member-name", nameText), el("span", "cs-native-muted", member.role));
    const laneCount = member.laneCount ?? 0;
    let modelLabel: string | null | undefined;
    const updateMember = (next: SquadPayload["members"][number]) => {
      dot.className = `cs-native-dot${next.known ? " cs-native-dot--ok" : ""}`;
      const label = shortModel(next.model);
      if (label === modelLabel) return;
      modelLabel = label;
      if (!label && laneCount === 0) {
        info.replaceChildren(top);
        return;
      }
      const chips = el("div", "cs-native-pills");
      if (label) chips.append(el("span", "cs-native-chip", label));
      if (laneCount > 0) chips.append(el("span", "cs-native-chip", `${laneCount} lane${laneCount === 1 ? "" : "s"}`));
      info.replaceChildren(top, chips);
    };
    updateMember(member);
    memberUpdates.set(member.id, updateMember);
    if (member.homeSquad) {
      top.append(el("span", "cs-native-muted", member.homeSquad));
      li.append(info);
      membersList.append(li);
      continue;
    }
    const memberActions = el("div", "cs-native-member-actions");
    const chatBtn = el("button", "cs-native-btn cs-native-btn--sm", "Chat");
    chatBtn.type = "button";
    chatBtn.setAttribute("aria-label", `Chat with ${member.name}`);
    chatBtn.addEventListener("click", () => {
      chatStatus.textContent = "";
      view.ctx.host.sessions.open({ sessionKey: `agent:${member.id}:main`, agentId: member.id });
    });
    const newBtn = el("button", "cs-native-btn cs-native-btn--sm", "New");
    newBtn.type = "button";
    newBtn.setAttribute("aria-label", `Start new chat with ${member.name}`);
    newBtn.addEventListener("click", async () => {
      const seq = view.runSeq;
      newBtn.disabled = true;
      chatStatus.textContent = "";
      try {
        const sessionKey = await view.ctx.host.sessions.create({ agentId: member.id, label: member.name });
        if (!view.isCurrent(seq)) return;
        if (sessionKey) view.ctx.host.sessions.open({ sessionKey, agentId: member.id });
        else chatStatus.textContent = "Could not create a session.";
      } catch (error) {
        if (view.isCurrent(seq)) chatStatus.textContent = errorText(error, "Could not open chat.");
      } finally {
        newBtn.disabled = false;
      }
    });
    memberActions.append(chatBtn, newBtn);
    li.append(info, memberActions);
    membersList.append(li);
  }
  membersCard.append(membersList, chatStatus);
  return {
    element: membersCard,
    updateMembers(members: SquadPayload["members"]) {
      if (members.length !== squad.members.length || members.some((member, i) => {
        const prev = squad.members[i];
        return !prev || member.id !== prev.id || member.homeSquad !== prev.homeSquad || member.name !== prev.name ||
          member.role !== prev.role || member.emoji !== prev.emoji || member.laneCount !== prev.laneCount;
      })) return false;
      for (const member of members) memberUpdates.get(member.id)?.(member);
      return true;
    },
  };
}

/** Collapsible roster of on-demand ephemeral profiles. */
function ephemeralsSection(squad: SquadPayload) {
  const details = el("details", "cs-native-card cs-native-details");
  const summary = el("summary", "cs-native-details__summary");
  const count = el("span", "cs-native-chip");
  summary.append(el("span", "cs-native-section-title", "On-demand profiles"), count);
  const list = el("ul", "cs-native-list");
  function update(ephemerals: SquadPayload["ephemerals"]) {
    count.textContent = String(ephemerals.length);
    list.replaceChildren(...ephemerals.map((eph) => {
      const li = el("li", "cs-native-list-item");
      const info = el("div", "cs-native-member-meta");
      info.append(el("strong", "cs-native-member-name", `${eph.emoji ? `${eph.emoji} ` : ""}${eph.name || eph.id}`), el("span", "cs-native-muted", eph.role || eph.purpose));
      const modelLabel = shortModel(eph.model);
      const toolCount = eph.toolCount ?? 0;
      if (eph.owner || modelLabel || toolCount > 0) {
        const chips = el("div", "cs-native-pills");
        if (eph.owner) chips.append(el("span", "cs-native-chip", eph.owner));
        if (modelLabel) chips.append(el("span", "cs-native-chip", modelLabel));
        if (toolCount > 0) chips.append(el("span", "cs-native-chip", `${toolCount} tool${toolCount === 1 ? "" : "s"}`));
        info.append(chips);
      }
      li.append(info);
      return li;
    }));
  }
  details.append(summary, list);
  update(squad.ephemerals);
  return { element: details, update };
}

/** The quick-assign form: one task for one member. */
function assignSection(view: SquadPanelView, squad: SquadPayload, refresh: () => void) {
  const assignForm = el("form", "cs-native-card cs-native-assign");
  assignForm.append(el("h3", "cs-native-section-title", "Quick assign"));
  const assignInput = el("input", "cs-native-input");
  assignInput.type = "text";
  assignInput.placeholder = "Describe a task for the squad";
  assignInput.setAttribute("aria-label", "Task to assign");
  const assignRow = el("div", "cs-native-assign__row");
  const memberSelect = el("select", "cs-native-select");
  memberSelect.setAttribute("aria-label", "Assign to member");
  memberSelect.required = true;
  let lastChoiceCount = 0;
  const updateAccess = () => { assignForm.hidden = !lastChoiceCount || !view.ctx.host.connection.canWrite; };
  const updateMembers = (members: SquadPayload["members"], initial = false) => {
    const selected = memberSelect.value;
    const choices = members.filter(member => !member.homeSquad);
    lastChoiceCount = choices.length;
    memberSelect.replaceChildren(...choices.map(member => {
      const opt = el("option", undefined, member.name);
      opt.value = member.id;
      return opt;
    }));
    // A disappearing assignee must never redirect a draft to the first remaining member.
    if (!initial) {
      const retained = choices.some(member => member.id === selected);
      if (!retained) {
        const empty = el("option", undefined, "Choose a member");
        empty.value = "";
        empty.disabled = true;
        memberSelect.append(empty);
      }
      memberSelect.value = retained ? selected : "";
    }
    updateAccess();
  };
  updateMembers(squad.members, true);
  const assignBtn = el("button", "cs-native-btn cs-native-btn--sm", "Assign");
  assignBtn.type = "submit";
  const assignStatus = el("p", "cs-native-status");
  assignStatus.setAttribute("role", "status");
  assignRow.append(memberSelect, assignBtn);
  assignForm.append(assignInput, assignRow, assignStatus);
  assignForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (assignBtn.disabled || !memberSelect.value || !view.ctx.host.connection.canWrite) return;
    const seq = view.runSeq;
    const draft = assignInput.value;
    const task = draft.trim();
    if (!task) {
      assignInput.focus();
      return;
    }
    assignBtn.disabled = true;
    const member = memberSelect.value;
    assignStatus.classList.remove("cs-native-status--error");
    assignStatus.textContent = "Assigning…";
    try {
      const origin = await assignmentSession(view.ctx.host, view.ctx.props);
      if (!view.isCurrent(seq)) return;
      if (!view.ctx.host.connection.canWrite) throw new Error("You no longer have access to assign tasks.");
      if (member !== memberSelect.value) throw new Error("The recipient changed. Check the selected member and try again.");
      const result = await view.ctx.host.request<{ started?: boolean; startError?: string }>("clawsquads.card.assign", { squadId: squad.id, member, task, ...origin });
      if (!view.isCurrent(seq)) return;
      if (assignInput.value === draft) assignInput.value = "";
      assignStatus.textContent = result.started === false && result.startError ? `Assigned to ${member}. Could not start: ${result.startError}` : `Assigned to ${member}.`;
      refresh();
    } catch (error) {
      if (!view.isCurrent(seq)) return;
      assignStatus.classList.add("cs-native-status--error");
      assignStatus.textContent = errorText(error, "Could not assign task.");
    } finally { assignBtn.disabled = false; }
  });
  return { element: assignForm, updateMembers, updateAccess };
}

function subscribeToSquadChanges(view: SquadPanelView, displayedRequests: () => ReadonlySet<string>, onChange: () => void) {
  const { host } = view.ctx;
  const requested = host.onEvent("plugin.approval.requested", (p) => { if ((p as { request?: { pluginId?: string } })?.request?.pluginId === "clawsquads") onChange(); });
  const resolved = host.onEvent("plugin.approval.resolved", (p) => { if (displayedRequests().has((p as { id: string })?.id)) onChange(); });
  const changed = (p: unknown) => { if ((p as { squadId?: string } | null)?.squadId === view.activeSquadId) onChange(); };
  const settled = host.onEvent("plugin.clawsquads.approval-settled", changed);
  const board = host.onEvent("plugin.clawsquads.board-changed", changed);
  return () => { requested(); resolved(); settled(); board(); };
}

function replaceLiveRegion(region: HTMLElement, pieces: HTMLElement[], work: HTMLElement | undefined) {
  const previous = region.querySelector<HTMLElement>("[data-work-board]");
  const focus = previous && work && previous.dataset.workBoard === work.dataset.workBoard
    ? preserveWorkState(previous, work) : undefined;
  region.replaceChildren(...pieces);
  region.hidden = !pieces.length;
  focus?.focus({ preventScroll: true });
}

/** Keep drafts and their selected owners intact while the board refreshes. */
function squadForms(view: SquadPanelView, squad: SquadPayload, refresh: () => void) {
  let roster = membersSection(view, squad);
  let profiles = squad.ephemerals.length ? ephemeralsSection(squad) : undefined;
  const workflows = workflowsSection(view, squad, refresh);
  const assignment = assignSection(view, squad, refresh);
  const designer = mountDashboardDesigner(() => view.ctx.host, () => view.activeSquadId,
    () => view.ctx.props.sessionKey, () => view.ctx.props.agentId);
  const elements = [roster.element];
  if (profiles) elements.push(profiles.element);
  elements.push(workflows.element, assignment.element, designer);
  return {
    elements,
    update(next: SquadPayload) {
      if (!roster.updateMembers(next.members)) {
        roster = membersSection(view, next, roster.element);
        assignment.updateMembers(next.members);
      } else assignment.updateAccess();
      if (next.ephemerals.length) {
        if (profiles) profiles.update(next.ephemerals);
        else {
          profiles = ephemeralsSection(next);
          workflows.element.before(profiles.element);
        }
      } else if (profiles) {
        profiles.element.remove();
        profiles = undefined;
      }
      workflows.update(next.workflows);
      designer.hidden = !view.ctx.host.connection.canWrite;
    },
    updateAccess() {
      assignment.updateAccess();
      workflows.updateAccess();
      designer.hidden = !view.ctx.host.connection.canWrite;
    },
  };
}

export function mountSquadPanel(container: HTMLElement, initialCtx: SquadViewContext, activation = initialCtx.host) {
  let ctx = initialCtx;
  let activeSquadId: string | null = null;
  let runSeq = 0;
  let disposed = false;
  let pendingChange: WorkboardChange | undefined;
  let needsRefresh = false;
  let displayedRequests = new Set<string>();
  let lastChange: WorkboardChange | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshing = false;
  let lastSquad: SquadPayload | undefined;
  let forms: ReturnType<typeof squadForms> | undefined;
  let switcher: ReturnType<typeof squadSwitcher> | undefined;

  const root = el("section", "cs-native-root cs-native-panel");
  const body = el("div", "cs-native-stack");
  let workFeedback = createWorkFeedback();
  let approvalFeedback = createWorkFeedback();
  const liveRegion = el("div", "cs-native-stack");
  root.append(body);
  container.append(root);
  const isCurrent = (seq: number) => !disposed && seq === runSeq && !ctx.signal.aborted;

  const renderMessage = (text: string, isError = false) => {
    body.replaceChildren(el("p", isError ? "cs-native-status cs-native-status--error" : "cs-native-muted", text));
  };

  const view: SquadPanelView = { get ctx() { return ctx; }, get runSeq() { return runSeq; }, get activeSquadId() { return activeSquadId; }, isCurrent, load: (squadId, status) => load(squadId, status) };

  const renderSquad = (squad: SquadPayload, squads: SquadListItem[], workflowStatus?: HTMLElement) => {
    activeSquadId = squad.id;
    lastSquad = squad;
    applyThemeTokens(root, squad.skin);

    const header = headerSection(view, squad);
    const pieces: HTMLElement[] = [header];
    if (workflowStatus) pieces.push(workflowStatus);

    if (squads.length > 1) {
      switcher = squadSwitcher(view, squad, squads);
      pieces.push(switcher.element);
    }

    renderLive(squad);
    pieces.push(workFeedback, approvalFeedback, liveRegion);
    forms = squadForms(view, squad, requestRefresh);
    body.replaceChildren(...pieces, ...forms.elements);
  };

  // Workboard events must leave in-progress assignment, rating and dashboard forms intact.
  let liveKey: string | undefined;
  const renderLive = (squad: SquadPayload) => {
    // Workboard revisions are global. Keep focus and pending buttons when this preview did not change.
    const key = JSON.stringify([runSeq, squad.live, squad.pendingApprovals, squad.approvalError, squad.sandbox?.backend,
      squad.members.map(m => [m.id, m.name]), ctx.host.connection.canGrant, ctx.host.connection.canWrite]);
    if (key === liveKey) return;
    const pieces: HTMLElement[] = [];
    displayedRequests = new Set((squad.pendingApprovals ?? []).flatMap((item) => item.approvalId ? [item.approvalId] : []));
    const kpis = liveKpis(squad);
    if (kpis) pieces.push(kpis);
    const pendingApprovals = squad.pendingApprovals ?? [];
    if (pendingApprovals.length || squad.approvalError) pieces.push(approvalsSection(view, squad, pendingApprovals, requestRefresh, approvalFeedback));
    const work = workSection(view.ctx.host, squad, requestRefresh, workFeedback);
    if (work) pieces.push(work);
    replaceLiveRegion(liveRegion, pieces, work);
    liveKey = key;
  };

  const scheduleRefresh = () => {
    if (disposed || !activeSquadId || refreshing || (!pendingChange && !needsRefresh) || refreshTimer !== undefined) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      void refreshLive();
    }, 150);
  };

  const refreshLive = async () => {
    const squadId = activeSquadId;
    if (!squadId || !isCurrent(runSeq)) return;
    const seq = runSeq;
    const workboardChange = pendingChange;
    pendingChange = undefined;
    needsRefresh = false;
    refreshing = true;
    try {
      const result = await ctx.host.request<SquadStatusResponse>("clawsquads.squad.status", {
        squadId,
        ...(workboardChange ? { workboardChange } : {}),
      });
      if (isCurrent(seq) && result?.squad?.id === squadId) {
        lastSquad = result.squad;
        forms?.update(result.squad);
        renderLive(result.squad);
      }
    } catch {
      // Keep the previous live snapshot and leave manual refresh available.
      if (lastChange === workboardChange) lastChange = undefined;
    } finally {
      if (isCurrent(seq)) {
        refreshing = false;
        scheduleRefresh();
      }
    }
  };

  const onChange = (payload: unknown) => {
    const change = payload as Partial<WorkboardChange> | null;
    if (disposed || typeof change?.epoch !== "string" || !change.epoch || change.epoch.length > 128 ||
        typeof change.cardsRevision !== "number" || !Number.isSafeInteger(change.cardsRevision) || change.cardsRevision < 0) return;
    if (lastChange?.epoch === change.epoch && change.cardsRevision <= lastChange.cardsRevision) return;
    lastChange = pendingChange = { epoch: change.epoch, cardsRevision: change.cardsRevision };
    scheduleRefresh();
  };

  const load = async (explicitSquadId?: string, workflowStatus?: HTMLElement) => {
    const seq = ++runSeq;
    switcher?.dispose();
    switcher = undefined;
    forms = undefined;
    activeSquadId = null;
    lastSquad = undefined;
    workFeedback = createWorkFeedback();
    approvalFeedback = createWorkFeedback();
    refreshing = false;
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
    renderMessage("Loading squad…");
    try {
      const result = await ctx.host.request<ForSessionResponse>("clawsquads.squad.forSession", {
        ...(ctx.props.agentId ? { agentId: ctx.props.agentId } : {}),
        ...(ctx.props.sessionKey ? { sessionKey: ctx.props.sessionKey } : {}),
        ...(explicitSquadId ? { squadId: explicitSquadId } : {}),
        ...(!explicitSquadId ? { preferCachedLive: true } : {}),
      });
      if (!isCurrent(seq)) return;
      if (explicitSquadId && result?.squad?.id !== explicitSquadId) {
        renderMessage("This squad is unavailable.", true);
        return;
      }
      if (!result?.squad) {
        activeSquadId = null;
        renderMessage("No ClawSquad configured yet.");
        return;
      }
      renderSquad(result.squad, result.squads ?? [], workflowStatus);
      if (!explicitSquadId && !result.squad.live) await refreshLive();
      else scheduleRefresh();
    } catch (error) {
      if (!isCurrent(seq)) return;
      renderMessage(errorText(error, "Unable to load squad."), true);
    }
  };

  const unsubscribe = ctx.host.onEvent("plugin.workboard.changed", onChange);
  const requestRefresh = () => {
    needsRefresh = true;
    scheduleRefresh();
  };
  const unsubscribeSquad = subscribeToSquadChanges(view, () => displayedRequests, requestRefresh);
  const unsubscribeTargets = observeNoticeTargets(activation, () => {
    const target = takeNoticeTarget(activation, ctx.props);
    if (target && target !== activeSquadId) void load(target);
  });
  const onAbort = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(refreshTimer);
    unsubscribe();
    unsubscribeSquad();
    unsubscribeTargets();
    switcher?.dispose();
    root.remove();
  };
  let boundSignal = ctx.signal;
  boundSignal.addEventListener("abort", onAbort, { once: true });
  void load(takeNoticeTarget(activation, ctx.props));

  return {
    update(nextCtx: SquadViewContext) {
      const changed =
        nextCtx.props.sessionKey !== ctx.props.sessionKey || nextCtx.props.agentId !== ctx.props.agentId;
      ctx = nextCtx;
      if (nextCtx.signal !== boundSignal) {
        boundSignal.removeEventListener("abort", onAbort);
        boundSignal = nextCtx.signal;
        boundSignal.addEventListener("abort", onAbort, { once: true });
      }
      forms?.updateAccess();
      if (changed) void load(takeNoticeTarget(activation, ctx.props));
      else if (lastSquad) renderLive(lastSquad);
    },
    dispose() {
      boundSignal.removeEventListener("abort", onAbort);
      onAbort();
    },
  };
}
