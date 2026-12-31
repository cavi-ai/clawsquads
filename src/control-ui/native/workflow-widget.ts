import type { ControlUiViewContext } from "openclaw/plugin-sdk/control-ui";

import type {
  ForSessionResponse,
  SquadStatusResponse,
  SquadWorkflowPayload,
  WorkflowGradesResponse,
  WorkflowsListResponse,
} from "./payloads.js";
import { showWorkflowStart, el, errorText, applyThemeTokens } from "./dom.js";
import { startSessionWorkflow } from "./session-work.js";

type WorkflowWidgetContext = ControlUiViewContext<{
  agentId?: string;
  sessionKey?: string;
  widget: { name: string; props?: Readonly<Record<string, unknown>> };
}>;

type WorkflowStartFeedback = {
  pending: boolean;
  note: HTMLParagraphElement;
  button?: HTMLButtonElement;
};

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function formatScore(value: number): string {
  const rounded = round1(value) || 0;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function formatSignedDelta(delta: number): string {
  const rounded = round1(delta) || 0;
  if (rounded > 0) return `(+${formatScore(rounded)})`;
  if (rounded < 0) return `(${formatScore(rounded)})`;
  return "(0)";
}

function workflowGradeBadge(
  wfId: string,
  score: number,
  delta: number | null = null,
): HTMLSpanElement {
  const deltaText = delta === null ? "" : ` ${formatSignedDelta(delta)}`;
  const badge = el("span", "cs-native-chip", `Grade ${formatScore(score)}/100${deltaText}`);
  badge.dataset.workflowGradeBadge = wfId;
  return badge;
}

function renderWorkflowWaveView(
  wf: SquadWorkflowPayload,
  squadId: string,
  start: WorkflowStartFeedback,
  getCtx: () => WorkflowWidgetContext,
  isCurrent: () => boolean,
  ownsFeedback: () => boolean,
) {
  const ctx = getCtx();
  const view = el("div", "cs-native-wf-view");
  const stepById = new Map((wf.steps ?? []).map((s) => [s.id, s]));
  const wavesWrap = el("div", "cs-native-waves");
  wf.waves.forEach((wave, waveIndex) => {
    const col = el("div", "cs-native-wave");
    col.append(el("span", "cs-native-label", `Wave ${waveIndex + 1}`));
    for (const stepId of wave) {
      const step = stepById.get(stepId);
      const card = el("div", "cs-native-step");
      card.append(
        el("strong", "cs-native-member-name", step?.title ?? stepId),
        el("span", "cs-native-muted", step?.runner ?? stepId),
      );
      if (step?.approval) {
        card.append(el("span", "cs-native-chip cs-native-chip--accent", "Approval gate"));
      }
      col.append(card);
    }
    wavesWrap.append(col);
  });
  const startBtn = el("button", "cs-native-btn cs-native-btn--sm cs-native-btn--primary", `Start ${wf.name}`);
  startBtn.type = "button";
  start.button = startBtn;
  startBtn.disabled = start.pending;
  startBtn.hidden = !ctx.host.connection.canWrite;
  const { note } = start;
  startBtn.addEventListener("click", async () => {
    const currentCtx = getCtx();
    if (!isCurrent() || start.pending || !currentCtx.host.connection.canWrite) return;
    start.pending = true;
    startBtn.disabled = true;
    note.classList.remove("cs-native-status--error");
    note.textContent = `Starting ${wf.name}…`;
    try {
      const result = await startSessionWorkflow(currentCtx, squadId, wf.id, isCurrent);
      if (!ownsFeedback()) return;
      if (result) showWorkflowStart(note, result);
      else note.textContent = "";
    } catch (error) {
      if (!ownsFeedback()) return;
      note.classList.add("cs-native-status--error");
      note.textContent = errorText(error, "Could not start workflow.");
    } finally {
      start.pending = false;
      if (ownsFeedback() && start.button) start.button.disabled = false;
    }
  });
  const summaryRow = el("div", "cs-native-row");
  summaryRow.append(el("p", "cs-native-muted", wf.goal ?? wf.name));
  const footer = el("div", "cs-native-row");
  footer.append(startBtn, note);
  view.append(summaryRow, wavesWrap, footer);
  return { view, summaryRow };
}

export function mountWorkflowWidget(container: HTMLElement, initialCtx: WorkflowWidgetContext) {
  let ctx = initialCtx;
  let runSeq = 0;
  let disposed = false;
  let selection: { squadId: string; requestedId?: string; workflowId: string } | undefined;
  const feedback = new Map<string, WorkflowStartFeedback>();
  const root = el("section", "cs-native-root cs-native-widget");
  container.append(root);

  const load = async () => {
    const seq = ++runSeq;
    for (const start of feedback.values()) {
      if (start.button) start.button.disabled = true;
      start.button = undefined;
    }
    const requestedSquadId =
      typeof ctx.props.widget?.props?.squadId === "string" ? ctx.props.widget.props.squadId : undefined;
    try {
      const status = requestedSquadId
        ? await ctx.host.request<SquadStatusResponse>("clawsquads.squad.status", { squadId: requestedSquadId })
        : await ctx.host.request<ForSessionResponse>("clawsquads.squad.forSession", {
            ...(ctx.props.agentId ? { agentId: ctx.props.agentId } : {}),
            ...(ctx.props.sessionKey ? { sessionKey: ctx.props.sessionKey } : {}),
          });
      if (disposed || seq !== runSeq || ctx.signal.aborted) return;
      const squad = status?.squad;
      if (!squad) {
        feedback.clear();
        root.replaceChildren(el("p", "cs-native-muted", "No ClawSquad configured."));
        return;
      }
      applyThemeTokens(root, squad.skin);
      const wfRes = await ctx.host.request<WorkflowsListResponse>("clawsquads.workflows.list", { squadId: squad.id });
      if (disposed || seq !== runSeq || ctx.signal.aborted) return;
      const workflows = wfRes?.workflows ?? [];
      if (selection?.squadId !== squad.id) feedback.clear();
      for (const id of feedback.keys()) {
        if (!workflows.some((workflow) => workflow.id === id)) feedback.delete(id);
      }
      const header = el("header", "cs-native-header");
      header.append(el("h3", "cs-native-title", `${squad.name} workflows`));
      if (!workflows.length) {
        root.replaceChildren(header, el("p", "cs-native-muted", "No workflows declared yet."));
        return;
      }
      const requestedWorkflowId =
        typeof ctx.props.widget?.props?.workflowId === "string" ? ctx.props.widget.props.workflowId : undefined;
      const selectedId = selection?.squadId === squad.id && selection.requestedId === requestedWorkflowId
        ? selection.workflowId
        : requestedWorkflowId;
      const active = {
        squadId: squad.id,
        requestedId: requestedWorkflowId,
        workflowId: workflows.find((item) => item.id === selectedId)?.id ?? workflows[0].id,
      };
      selection = active;
      const body = el("div", "cs-native-wf-body");
      const views = new Map<string, HTMLElement>();
      const renderSelected = () => {
        if (disposed || seq !== runSeq || ctx.signal.aborted) return;
        const wf = workflows.find((item) => item.id === active.workflowId) ?? workflows[0];
        const cached = views.get(wf.id);
        if (cached) {
          body.replaceChildren(cached);
          return;
        }
        const start = feedback.get(wf.id) ?? { pending: false, note: el("p", "cs-native-status") };
        feedback.set(wf.id, start);
        const ownsFeedback = () => !disposed && !ctx.signal.aborted && selection?.squadId === squad.id && feedback.get(wf.id) === start;
        const isCurrent = () => seq === runSeq && ownsFeedback();
        const { view, summaryRow } = renderWorkflowWaveView(
          wf,
          squad.id,
          start,
          () => ctx,
          isCurrent,
          ownsFeedback,
        );
        const latestGrade = squad.workflows.find((w) => w.id === wf.id)?.latestGrade;
        const badge = latestGrade ? workflowGradeBadge(wf.id, latestGrade.overallScore) : undefined;
        if (badge) summaryRow.append(badge);
        void ctx.host.request<WorkflowGradesResponse>("clawsquads.workflow.grades", { squadId: squad.id, workflowId: wf.id, limit: 50 })
          .then((result) => {
            const trend = result?.trend;
            if (!isCurrent() || trend?.workflow !== wf.id) return;
            const graded = workflowGradeBadge(wf.id, trend.latestScore, trend.scoreDelta);
            if (badge) badge.replaceWith(graded);
            else summaryRow.append(graded);
          })
          .catch(() => {});
        views.set(wf.id, view);
        body.replaceChildren(view);
      };
      if (workflows.length > 1) {
        const picker = el("select", "cs-native-select");
        picker.setAttribute("aria-label", "Select workflow");
        for (const item of workflows) {
          const opt = el("option");
          opt.value = item.id;
          opt.textContent = item.name;
          if (item.id === active.workflowId) opt.selected = true;
          picker.append(opt);
        }
        picker.addEventListener("change", () => {
          active.workflowId = picker.value;
          renderSelected();
        });
        header.append(picker);
      }
      renderSelected();
      root.replaceChildren(header, body);
    } catch (error) {
      if (disposed || seq !== runSeq || ctx.signal.aborted) return;
      root.replaceChildren(
        el("p", "cs-native-status cs-native-status--error", errorText(error, "Failed to load workflows.")),
      );
    }
  };

  void load();
  return {
    update(nextCtx: WorkflowWidgetContext) {
      const prevSquad = typeof ctx.props.widget?.props?.squadId === "string" ? ctx.props.widget.props.squadId : undefined;
      const nextSquad = typeof nextCtx.props.widget?.props?.squadId === "string" ? nextCtx.props.widget.props.squadId : undefined;
      const prevWf = typeof ctx.props.widget?.props?.workflowId === "string" ? ctx.props.widget.props.workflowId : undefined;
      const nextWf = typeof nextCtx.props.widget?.props?.workflowId === "string" ? nextCtx.props.widget.props.workflowId : undefined;
      const changed =
        nextCtx.props.agentId !== ctx.props.agentId ||
        nextCtx.props.sessionKey !== ctx.props.sessionKey ||
        nextSquad !== prevSquad ||
        nextWf !== prevWf;
      ctx = nextCtx;
      for (const start of feedback.values()) {
        if (start.button) start.button.hidden = !ctx.host.connection.canWrite;
      }
      if (changed) {
        root.replaceChildren(el("p", "cs-native-muted", "Loading workflows…"));
        void load();
      }
    },
    dispose() {
      disposed = true;
      root.remove();
    },
  };
}
