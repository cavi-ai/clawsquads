import type { ControlUiViewContext } from "openclaw/plugin-sdk/control-ui";

import type { SquadPayload, SquadListItem, ForSessionResponse, SquadStatusResponse, WorkflowStartResponse } from "./payloads.js";
import { showWorkflowStart, el, errorText, applyThemeTokens, sandboxBadgeText } from "./dom.js";
import { mountDashboardDesigner } from "./dashboard-designer.js";

type WorkboardChange = { epoch: string; cardsRevision: number };

type SquadViewContext = ControlUiViewContext<{ agentId?: string; sessionKey?: string }>;

/** What a section of the panel reads from the mounted view. */
type SquadPanelView = {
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

/** The squad's title, sandbox badge and header buttons, with the line the Seed button reports to. */
function headerSection(view: SquadPanelView, squad: SquadPayload) {
  const header = el("header", "cs-native-header");
  const titleWrap = el("div", "cs-native-title-wrap");
  titleWrap.append(
    el("h2", "cs-native-title", squad.name),
    el("span", "cs-native-chip", sandboxBadgeText(squad.sandbox)),
  );
  const actions = el("div", "cs-native-header-actions");
  const refreshBtn = el("button", "cs-native-btn cs-native-btn--sm", "Refresh");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", () => {
    void view.load(view.activeSquadId ?? undefined);
  });
  const seedBtn = el("button", "cs-native-btn cs-native-btn--sm", "Seed dashboard");
  seedBtn.type = "button";
  const seedStatus = el("p", "cs-native-status");
  seedStatus.setAttribute("role", "status");
  seedStatus.setAttribute("aria-live", "polite");
  seedBtn.addEventListener("click", async () => {
    const seq = view.runSeq;
    seedBtn.disabled = true;
    seedStatus.classList.remove("cs-native-status--error");
    seedStatus.textContent = "Preparing themed dashboard…";
    try {
      const res = await view.ctx.host.request<{ skipped?: boolean; tabId?: string }>("clawsquads.dashboard.seed", {
        squadId: squad.id,
        ...(view.ctx.props.sessionKey ? { sessionKey: view.ctx.props.sessionKey } : {}),
      });
      if (!view.isCurrent(seq)) return;
      const tabName = res?.tabId ?? "squad";
      seedStatus.textContent = res?.skipped
        ? `Themed dashboard already exists on tab '${tabName}'.`
        : `Themed dashboard ready on tab '${tabName}'.`;
    } catch (error) {
      if (!view.isCurrent(seq)) return;
      seedStatus.classList.add("cs-native-status--error");
      seedStatus.textContent = errorText(error, "Could not seed dashboard.");
    } finally {
      seedBtn.disabled = false;
    }
  });
  const openLink = el("a", "cs-native-btn cs-native-btn--sm", "Open full tab");
  openLink.href = squad.panelUrl;
  openLink.target = "_blank";
  openLink.rel = "noopener";
  actions.append(refreshBtn, seedBtn, openLink);
  header.append(titleWrap, actions);
  return { header, seedStatus };
}

/** The squad picker, shown when there is more than one squad. */
function squadSwitcher(view: SquadPanelView, squad: SquadPayload, squads: SquadListItem[]): HTMLElement {
  const switchRow = el("div", "cs-native-row");
  const pick = el("select", "cs-native-select");
  pick.setAttribute("aria-label", "Switch squad");
  for (const item of squads) {
    const opt = el("option", undefined, item.name);
    opt.value = item.id;
    opt.selected = item.id === squad.id;
    pick.append(opt);
  }
  pick.addEventListener("change", () => {
    void view.load(pick.value);
  });
  switchRow.append(el("span", "cs-native-label", "Squad"), pick);
  return switchRow;
}

/** The live counts, once the squad's live data has loaded. */
function liveKpis(squad: SquadPayload): HTMLElement | undefined {
  if (!squad.live) return undefined;
  const kpis = el("div", "cs-native-kpis");
  for (const [label, value] of [
    ["Members", String(squad.members.length)],
    ["In flight", String(squad.live.cardsInFlight)],
    ["Done", String(squad.live.cardsDone)],
    ["Guard", squad.live.guardBlocked > 0 ? `${squad.live.guardBlocked} blocked` : "OK"],
  ] as const) {
    const kpi = el("div", "cs-native-kpi");
    kpi.append(el("strong", "cs-native-kpi__val", value), el("span", "cs-native-kpi__lbl", label));
    kpis.append(kpi);
  }
  return kpis;
}

/** The approval gates waiting on the operator, each with its Approve button. */
function approvalsSection(view: SquadPanelView, squad: SquadPayload, pendingApprovals: NonNullable<SquadPayload["pendingApprovals"]>): HTMLElement {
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
    const approveBtn = el("button", "cs-native-btn cs-native-btn--sm cs-native-btn--primary", "Approve");
    approveBtn.type = "button";
    approveBtn.setAttribute("aria-label", `Approve ${gate.title}`);
    approveBtn.addEventListener("click", async () => {
      const seq = view.runSeq;
      approveBtn.disabled = true;
      apprStatus.classList.remove("cs-native-status--error");
      apprStatus.textContent = `Approving ${gate.title}…`;
      try {
        const result = await view.ctx.host.request<WorkflowStartResponse>("clawsquads.workflow.approve", {
          squadId: squad.id,
          workflowId: gate.workflowId,
          stepId: gate.stepId,
          cardId: gate.cardId,
          run: gate.run,
          revision: gate.revision,
          updatedAt: gate.updatedAt,
        });
        if (!view.isCurrent(seq)) return;
        showWorkflowStart(apprStatus, result);
        apprStatus.textContent = `Approved ${gate.title}. ${apprStatus.textContent}`;
        void view.load(squad.id, apprStatus);
      } catch (error) {
        if (!view.isCurrent(seq)) return;
        apprStatus.classList.add("cs-native-status--error");
        apprStatus.textContent = errorText(error, "Could not approve step.");
        approveBtn.disabled = false;
      }
    });
    li.append(meta, approveBtn);
    apprList.append(li);
  }
  if (pendingApprovals.length) apprCard.append(apprList);
  apprCard.append(apprStatus);
  return apprCard;
}

/** The roster, with Chat and New for each member. */
function membersSection(view: SquadPanelView, squad: SquadPayload): HTMLElement {
  const membersCard = el("section", "cs-native-card");
  membersCard.append(el("h3", "cs-native-section-title", "Members"));
  const membersList = el("ul", "cs-native-list");
  const chatStatus = el("p", "cs-native-status");
  chatStatus.setAttribute("role", "status");
  for (const member of squad.members) {
    const li = el("li", "cs-native-list-item");
    const info = el("div", "cs-native-member-info");
    const dot = el("span", `cs-native-dot${member.known ? " cs-native-dot--ok" : ""}`);
    const nameText = `${member.emoji ? `${member.emoji} ` : ""}${member.name}`;
    info.append(dot, el("strong", "cs-native-member-name", nameText), el("span", "cs-native-muted", member.role));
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
  return membersCard;
}

/** The squad's workflows, each with Grade and Run, and a rating form once it has a grade. */
function workflowsSection(view: SquadPanelView, squad: SquadPayload): HTMLElement {
  const wfCard = el("section", "cs-native-card");
  wfCard.append(el("h3", "cs-native-section-title", "Workflows"));
  const wfList = el("ul", "cs-native-list");
  const wfStatus = el("p", "cs-native-status");
  wfStatus.setAttribute("role", "status");
  for (const wf of squad.workflows) {
    const li = el("li", "cs-native-list-item");
    const meta = el("div", "cs-native-wf-info");
    const count = wf.stepCount ?? wf.waves.reduce((sum, wave) => sum + wave.length, 0);
    const gradeParts: string[] = [];
    if (wf.latestGrade) {
      gradeParts.push(`Audit ${wf.latestGrade.overallScore}/100`);
      if (wf.latestGrade.userScore !== undefined) gradeParts.push(`You ${wf.latestGrade.userScore}/100`);
    }
    meta.append(
      el("strong", "cs-native-member-name", wf.name),
      el("span", "cs-native-muted", `${count} step${count === 1 ? "" : "s"}${wf.hasApproval ? " · approval gate" : ""}`),
      ...(gradeParts.length ? [el("span", "cs-native-chip cs-native-chip--accent", gradeParts.join(" · "))] : []),
    );
    const wfActions = el("div", "cs-native-member-actions");
    const gradeBtn = el("button", "cs-native-btn cs-native-btn--sm", "Grade");
    gradeBtn.type = "button";
    gradeBtn.addEventListener("click", async () => {
      const seq = view.runSeq;
      gradeBtn.disabled = true;
      wfStatus.classList.remove("cs-native-status--error");
      wfStatus.textContent = `Auditing ${wf.name} with elite impartial model…`;
      try {
        await view.ctx.host.request("clawsquads.workflow.grade", { squadId: squad.id, workflowId: wf.id });
        if (!view.isCurrent(seq)) return;
        wfStatus.textContent = `Graded ${wf.name}.`;
        void view.load(squad.id, wfStatus);
      } catch (error) {
        if (!view.isCurrent(seq)) return;
        wfStatus.classList.add("cs-native-status--error");
        wfStatus.textContent = errorText(error, "Could not grade workflow.");
      } finally {
        gradeBtn.disabled = false;
      }
    });
    const runBtn = el("button", "cs-native-btn cs-native-btn--sm cs-native-btn--primary", "Run");
    runBtn.type = "button";
    runBtn.addEventListener("click", async () => {
      const seq = view.runSeq;
      runBtn.disabled = true;
      wfStatus.classList.remove("cs-native-status--error");
      wfStatus.textContent = `Starting ${wf.name}…`;
      try {
        const result = await view.ctx.host.request<WorkflowStartResponse>("clawsquads.workflow.start", { squadId: squad.id, workflowId: wf.id });
        if (!view.isCurrent(seq)) return;
        showWorkflowStart(wfStatus, result);
        void view.load(squad.id, wfStatus);
      } catch (error) {
        if (!view.isCurrent(seq)) return;
        wfStatus.classList.add("cs-native-status--error");
        wfStatus.textContent = errorText(error, "Could not start workflow.");
      } finally {
        runBtn.disabled = false;
      }
    });
    wfActions.append(gradeBtn, runBtn);
    li.append(meta, wfActions);
    wfList.append(li);
    if (wf.latestGrade) {
      const rateForm = el("form", "cs-native-rate-form");
      const scoreInput = el("input", "cs-native-input cs-native-rate-score");
      scoreInput.type = "number";
      scoreInput.min = "0";
      scoreInput.max = "100";
      scoreInput.step = "0.1";
      scoreInput.placeholder = "Your score (0-100)";
      scoreInput.setAttribute("aria-label", `Your optional score for ${wf.name}`);
      if (wf.latestGrade.userScore !== undefined) scoreInput.value = String(wf.latestGrade.userScore);
      const commentInput = el("input", "cs-native-input");
      commentInput.type = "text";
      commentInput.placeholder = "Optional note for future audits…";
      commentInput.setAttribute("aria-label", `Optional comment for ${wf.name}`);
      if (wf.latestGrade.userComment) commentInput.value = wf.latestGrade.userComment;
      const saveRate = el("button", "cs-native-btn cs-native-btn--sm", "Save");
      saveRate.type = "submit";
      rateForm.append(scoreInput, commentInput, saveRate);
      const gradeId = wf.latestGrade.id;
      rateForm.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const seq = view.runSeq;
        saveRate.disabled = true;
        wfStatus.classList.remove("cs-native-status--error");
        try {
          const rawScore = scoreInput.value.trim();
          const score = rawScore ? Number(rawScore) : null;
          const comment = commentInput.value.trim() || null;
          await view.ctx.host.request("clawsquads.workflow.rate", { squadId: squad.id, gradeId, score, comment });
          if (!view.isCurrent(seq)) return;
          wfStatus.textContent = `Saved rating for ${wf.name}.`;
          void view.load(squad.id, wfStatus);
        } catch (error) {
          if (!view.isCurrent(seq)) return;
          wfStatus.classList.add("cs-native-status--error");
          wfStatus.textContent = errorText(error, "Could not save rating.");
        } finally {
          saveRate.disabled = false;
        }
      });
      wfList.append(rateForm);
    }
  }
  wfCard.append(wfList, wfStatus);
  return wfCard;
}

/** The quick-assign form: one task for one member. */
function assignSection(view: SquadPanelView, squad: SquadPayload): HTMLElement {
  const assignForm = el("form", "cs-native-card cs-native-assign");
  assignForm.append(el("h3", "cs-native-section-title", "Quick assign"));
  const assignInput = el("input", "cs-native-input");
  assignInput.type = "text";
  assignInput.placeholder = "Describe a task for the squad";
  assignInput.setAttribute("aria-label", "Task to assign");
  const assignRow = el("div", "cs-native-assign__row");
  const memberSelect = el("select", "cs-native-select");
  memberSelect.setAttribute("aria-label", "Assign to member");
  for (const member of squad.members) {
    const opt = el("option", undefined, member.name);
    opt.value = member.id;
    memberSelect.append(opt);
  }
  const assignBtn = el("button", "cs-native-btn cs-native-btn--sm", "Assign");
  assignBtn.type = "submit";
  const assignStatus = el("p", "cs-native-status");
  assignStatus.setAttribute("role", "status");
  assignRow.append(memberSelect, assignBtn);
  assignForm.append(assignInput, assignRow, assignStatus);
  assignForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const task = assignInput.value.trim();
    if (!task) {
      assignInput.focus();
      return;
    }
    assignBtn.disabled = true;
    const member = memberSelect.value;
    assignStatus.classList.remove("cs-native-status--error");
    assignStatus.textContent = "Assigning…";
    try {
      const result = await view.ctx.host.request<{ started?: boolean; startError?: string }>("clawsquads.card.assign", {
        squadId: squad.id,
        member,
        task,
      });
      assignInput.value = "";
      assignStatus.textContent = result.started === false && result.startError
        ? `Assigned to ${member}. Could not start: ${result.startError}`
        : `Assigned to ${member}.`;
    } catch (error) {
      assignStatus.classList.add("cs-native-status--error");
      assignStatus.textContent = errorText(error, "Could not assign task.");
    } finally {
      assignBtn.disabled = false;
    }
  });
  return assignForm;
}

export function mountSquadPanel(container: HTMLElement, initialCtx: SquadViewContext) {
  let ctx = initialCtx;
  let activeSquadId: string | null = null;
  let runSeq = 0;
  let disposed = false;
  let pendingChange: WorkboardChange | undefined;
  let lastChange: WorkboardChange | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshing = false;

  const root = el("section", "cs-native-root cs-native-panel");
  const body = el("div", "cs-native-stack");
  const liveRegion = el("div", "cs-native-stack");
  root.append(body);
  container.append(root);

  const isCurrent = (seq: number) => !disposed && seq === runSeq && !ctx.signal.aborted;

  const renderMessage = (text: string, isError = false) => {
    body.replaceChildren(el("p", isError ? "cs-native-status cs-native-status--error" : "cs-native-muted", text));
  };

  const view: SquadPanelView = {
    get ctx() {
      return ctx;
    },
    get runSeq() {
      return runSeq;
    },
    get activeSquadId() {
      return activeSquadId;
    },
    isCurrent,
    load: (squadId, status) => load(squadId, status),
  };

  const renderSquad = (squad: SquadPayload, squads: SquadListItem[], workflowStatus?: HTMLElement) => {
    activeSquadId = squad.id;
    applyThemeTokens(root, squad.skin);

    const { header, seedStatus } = headerSection(view, squad);
    const pieces: HTMLElement[] = [header, seedStatus];
    if (workflowStatus) pieces.push(workflowStatus);

    if (squads.length > 1) pieces.push(squadSwitcher(view, squad, squads));

    renderLive(squad);
    pieces.push(liveRegion);
    renderForms(squad, pieces);
    body.replaceChildren(...pieces);
  };

  // Workboard events must leave in-progress assignment, rating and dashboard forms intact.
  const renderLive = (squad: SquadPayload) => {
    const pieces: HTMLElement[] = [];
    const kpis = liveKpis(squad);
    if (kpis) pieces.push(kpis);

    const pendingApprovals = squad.pendingApprovals ?? [];
    if (pendingApprovals.length || squad.approvalError) pieces.push(approvalsSection(view, squad, pendingApprovals));
    liveRegion.replaceChildren(...pieces);
    liveRegion.hidden = !pieces.length;
  };

  const renderForms = (squad: SquadPayload, pieces: HTMLElement[]) => {
    pieces.push(membersSection(view, squad));
    if (squad.workflows.length > 0) pieces.push(workflowsSection(view, squad));
    pieces.push(assignSection(view, squad));
    pieces.push(
      mountDashboardDesigner(
        ctx.host,
        () => activeSquadId,
        () => ctx.props.sessionKey,
      ),
    );
  };

  const scheduleRefresh = () => {
    if (disposed || !activeSquadId || refreshing || !pendingChange || refreshTimer !== undefined) return;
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
    refreshing = true;
    try {
      const result = await ctx.host.request<SquadStatusResponse>("clawsquads.squad.status", {
        squadId,
        ...(workboardChange ? { workboardChange } : {}),
      });
      if (isCurrent(seq) && result?.squad?.id === squadId) renderLive(result.squad);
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
    activeSquadId = null;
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

  const unsubscribe = ctx.host.onEvent?.("plugin.workboard.changed", onChange);
  const onAbort = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(refreshTimer);
    unsubscribe?.();
    root.remove();
  };
  ctx.signal.addEventListener("abort", onAbort, { once: true });
  void load();

  return {
    update(nextCtx: SquadViewContext) {
      const changed =
        nextCtx.props.sessionKey !== ctx.props.sessionKey || nextCtx.props.agentId !== ctx.props.agentId;
      ctx = nextCtx;
      if (changed) void load();
    },
    dispose() {
      ctx.signal.removeEventListener("abort", onAbort);
      onAbort();
    },
  };
}
