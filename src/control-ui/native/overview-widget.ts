import type { ControlUiViewContext } from "openclaw/plugin-sdk/control-ui";

import type { ForSessionResponse, SquadPayload, SquadStatusResponse } from "./payloads.js";
import { el, errorText, applyThemeTokens, sandboxBadgeText } from "./dom.js";
import { mountDashboardDesigner } from "./dashboard-designer.js";

type WorkboardChange = { epoch: string; cardsRevision: number };

function renderMemberMatrix(squad: SquadPayload) {
  if (!squad.matrix) {
    const pills = el("div", "cs-native-pills");
    for (const member of squad.members) pills.append(el("span", "cs-native-chip", member.name));
    return pills;
  }
  const region = el("div", "cs-native-matrix");
  region.tabIndex = 0;
  const table = el("table");
  table.setAttribute("aria-label", "Member matrix");
  const head = table.createTHead().insertRow();
  for (const name of squad.matrix.columns) head.append(el("th", "", name));
  const body = table.createTBody();
  for (const [index, values] of squad.matrix.rows.entries()) {
    const tr = body.insertRow();
    for (const [i, value] of values.entries()) tr.append(el(i ? "td" : "th", "", value));
    const lastCell = tr.cells[tr.cells.length - 1];
    if (lastCell) {
      for (const change of squad.matrix.evidence[index]?.changes ?? []) {
        const link = el("a", "", change.text);
        link.href = squad.panelUrl + "#workflows&wf=" + encodeURIComponent(change.workflow);
        link.target = "_blank";
        link.rel = "noopener";
        lastCell.append(el("br"), link);
      }
    }
  }
  region.append(table);
  return region;
}

export function mountOverviewWidget(
  container: HTMLElement,
  initialCtx: ControlUiViewContext<{
    agentId?: string;
    sessionKey?: string;
    widget: { name: string; props?: Readonly<Record<string, unknown>> };
  }>,
) {
  let ctx = initialCtx;
  let activeSquadId: string | null = null;
  let runSeq = 0;
  let disposed = false;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshing = false;
  let needsRefresh = false;
  let pendingChange: WorkboardChange | undefined;
  let lastChange: WorkboardChange | undefined;
  let liveWrap: HTMLElement | undefined;
  let designerEl: HTMLElement | undefined;
  const root = el("section", "cs-native-root cs-native-widget");
  container.append(root);

  const buildLive = (squad: SquadPayload): HTMLElement => {
    const wrap = el("div", "cs-native-stack");
    const header = el("header", "cs-native-header");
    header.append(el("h3", "cs-native-title", squad.name), el("span", "cs-native-chip", sandboxBadgeText(squad.sandbox)));
    const kpis = el("div", "cs-native-kpis");
    for (const [label, value] of [
      ["Members", String(squad.members.length)],
      ["Workflows", String(squad.workflows.length)],
      ["Running", String(squad.live?.cardsRunning ?? 0)],
      ["Queued", String(squad.live?.cardsQueued ?? 0)],
      ["Done", String(squad.live?.cardsDone ?? 0)],
    ] as const) {
      const box = el("div", "cs-native-kpi");
      box.append(el("strong", "cs-native-kpi__val", value), el("span", "cs-native-kpi__lbl", label));
      kpis.append(box);
    }
    wrap.append(header, kpis, renderMemberMatrix(squad));
    return wrap;
  };

  const renderSquad = (squad: SquadPayload) => {
    const nextLive = buildLive(squad);
    if (activeSquadId === squad.id && liveWrap && designerEl) {
      liveWrap.replaceChildren(...nextLive.children);
      designerEl.hidden = !ctx.host.connection.canWrite;
      return;
    }
    activeSquadId = squad.id;
    applyThemeTokens(root, squad.skin);
    liveWrap = nextLive;
    designerEl = mountDashboardDesigner(
      () => ctx.host,
      () => activeSquadId,
      () => ctx.props.sessionKey,
      () => ctx.props.agentId,
    );
    root.replaceChildren(liveWrap, designerEl);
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
    if (!squadId || disposed || ctx.signal.aborted) return;
    const seq = runSeq;
    const workboardChange = pendingChange;
    pendingChange = undefined;
    needsRefresh = false;
    refreshing = true;
    try {
      const res = await ctx.host.request<SquadStatusResponse>("clawsquads.squad.status", {
        squadId,
        ...(workboardChange ? { workboardChange } : {}),
      });
      if (!disposed && seq === runSeq && !ctx.signal.aborted && res?.squad?.id === squadId) {
        renderSquad(res.squad);
      }
    } catch {
      if (lastChange === workboardChange) lastChange = undefined;
    } finally {
      if (!disposed && seq === runSeq && !ctx.signal.aborted) {
        refreshing = false;
        scheduleRefresh();
      }
    }
  };

  const load = async () => {
    const seq = ++runSeq;
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
    refreshing = false;
    pendingChange = undefined;
    needsRefresh = false;
    const requestedSquadId =
      typeof ctx.props.widget?.props?.squadId === "string" ? ctx.props.widget.props.squadId : undefined;
    try {
      const res = requestedSquadId
        ? await ctx.host.request<SquadStatusResponse>("clawsquads.squad.status", { squadId: requestedSquadId })
        : await ctx.host.request<ForSessionResponse>("clawsquads.squad.forSession", {
            ...(ctx.props.agentId ? { agentId: ctx.props.agentId } : {}),
            ...(ctx.props.sessionKey ? { sessionKey: ctx.props.sessionKey } : {}),
          });
      if (disposed || seq !== runSeq || ctx.signal.aborted) return;
      const squad = res?.squad;
      if (!squad) {
        activeSquadId = null;
        liveWrap = undefined;
        designerEl = undefined;
        root.replaceChildren(el("p", "cs-native-muted", "No ClawSquad configured."));
        return;
      }
      renderSquad(squad);
      scheduleRefresh();
    } catch (error) {
      if (disposed || seq !== runSeq || ctx.signal.aborted) return;
      activeSquadId = null;
      liveWrap = undefined;
      designerEl = undefined;
      root.replaceChildren(
        el("p", "cs-native-status cs-native-status--error", errorText(error, "Failed to load squad.")),
      );
    }
  };

  const onBoardChanged = (payload: unknown) => {
    const change = payload as Partial<WorkboardChange> | null;
    if (disposed || typeof change?.epoch !== "string" || !change.epoch || change.epoch.length > 128 ||
        typeof change.cardsRevision !== "number" || !Number.isSafeInteger(change.cardsRevision) || change.cardsRevision < 0) return;
    if (lastChange?.epoch === change.epoch && change.cardsRevision <= lastChange.cardsRevision) return;
    lastChange = pendingChange = { epoch: change.epoch, cardsRevision: change.cardsRevision };
    scheduleRefresh();
  };
  const onSquadEvent = (payload: unknown) => {
    if (!disposed && activeSquadId && (payload as { squadId?: string } | null)?.squadId === activeSquadId) {
      needsRefresh = true;
      scheduleRefresh();
    }
  };
  const offWorkboard = ctx.host.onEvent("plugin.workboard.changed", onBoardChanged);
  const offBoard = ctx.host.onEvent("plugin.clawsquads.board-changed", onSquadEvent);
  const offSettled = ctx.host.onEvent("plugin.clawsquads.approval-settled", onSquadEvent);

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(refreshTimer);
    offWorkboard();
    offBoard();
    offSettled();
    root.remove();
  };
  let boundSignal = ctx.signal;
  boundSignal.addEventListener("abort", cleanup, { once: true });

  void load();
  return {
    update(nextCtx: typeof initialCtx) {
      const prevSquad = typeof ctx.props.widget?.props?.squadId === "string" ? ctx.props.widget.props.squadId : undefined;
      const nextSquad = typeof nextCtx.props.widget?.props?.squadId === "string" ? nextCtx.props.widget.props.squadId : undefined;
      const changed =
        nextCtx.props.agentId !== ctx.props.agentId ||
        nextCtx.props.sessionKey !== ctx.props.sessionKey ||
        nextSquad !== prevSquad;
      ctx = nextCtx;
      if (nextCtx.signal !== boundSignal) {
        boundSignal.removeEventListener("abort", cleanup);
        boundSignal = nextCtx.signal;
        boundSignal.addEventListener("abort", cleanup, { once: true });
      }
      if (designerEl) designerEl.hidden = !ctx.host.connection.canWrite;
      if (changed) {
        activeSquadId = null;
        liveWrap = undefined;
        designerEl = undefined;
        root.replaceChildren(el("p", "cs-native-muted", "Loading squad…"));
        void load();
      }
    },
    dispose() {
      boundSignal.removeEventListener("abort", cleanup);
      cleanup();
    },
  };
}
