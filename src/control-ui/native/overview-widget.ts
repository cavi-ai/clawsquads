import type { ControlUiViewContext } from "openclaw/plugin-sdk/control-ui";

import type { ForSessionResponse, SquadPayload, SquadStatusResponse } from "./payloads.js";
import { el, errorText, applyThemeTokens, sandboxBadgeText } from "./dom.js";
import { mountDashboardDesigner } from "./dashboard-designer.js";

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
    for (const change of squad.matrix.evidence[index]?.changes ?? []) {
      const link = el("a", "", change.text);
      link.href = squad.panelUrl + "#workflows&wf=" + encodeURIComponent(change.workflow);
      link.target = "_blank";
      link.rel = "noopener";
      tr.cells[tr.cells.length - 1].append(el("br"), link);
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
  const root = el("section", "cs-native-root cs-native-widget");
  container.append(root);

  const load = async () => {
    const seq = ++runSeq;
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
        root.replaceChildren(el("p", "cs-native-muted", "No ClawSquad configured."));
        return;
      }
      activeSquadId = squad.id;
      applyThemeTokens(root, squad.skin);
      const header = el("header", "cs-native-header");
      header.append(el("h3", "cs-native-title", squad.name), el("span", "cs-native-chip", sandboxBadgeText(squad.sandbox)));

      const kpis = el("div", "cs-native-kpis");
      for (const [label, value] of [
        ["Members", String(squad.members.length)],
        ["Workflows", String(squad.workflows.length)],
        ["Running", String(squad.live?.cardsRunning ?? squad.live?.cardsInFlight ?? 0)],
        ["Queued", String(squad.live?.cardsQueued ?? 0)],
        ["Done", String(squad.live?.cardsDone ?? 0)],
      ] as const) {
        const box = el("div", "cs-native-kpi");
        box.append(el("strong", "cs-native-kpi__val", value), el("span", "cs-native-kpi__lbl", label));
        kpis.append(box);
      }

      root.replaceChildren(
        header,
        kpis,
        renderMemberMatrix(squad),
        mountDashboardDesigner(
          ctx.host,
          () => activeSquadId,
          () => ctx.props.sessionKey,
        ),
      );
    } catch (error) {
      if (disposed || seq !== runSeq || ctx.signal.aborted) return;
      root.replaceChildren(
        el("p", "cs-native-status cs-native-status--error", errorText(error, "Failed to load squad.")),
      );
    }
  };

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
      if (changed) {
        activeSquadId = null;
        root.replaceChildren(el("p", "cs-native-muted", "Loading squad…"));
      }
      void load();
    },
    dispose() {
      disposed = true;
      root.remove();
    },
  };
}
