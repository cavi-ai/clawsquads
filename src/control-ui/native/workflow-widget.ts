import type { ControlUiViewContext } from "openclaw/plugin-sdk/control-ui";

import type { ForSessionResponse, SquadStatusResponse, WorkflowsListResponse, WorkflowStartResponse } from "./payloads.js";
import { showWorkflowStart, el, errorText, applyThemeTokens } from "./dom.js";

export function mountWorkflowWidget(
  container: HTMLElement,
  initialCtx: ControlUiViewContext<{
    agentId?: string;
    sessionKey?: string;
    widget: { name: string; props?: Readonly<Record<string, unknown>> };
  }>,
) {
  let ctx = initialCtx;
  let runSeq = 0;
  let disposed = false;
  let selection: { squadId: string; requestedId?: string; workflowId: string } | undefined;
  const root = el("section", "cs-native-root cs-native-widget");
  container.append(root);

  const load = async () => {
    const seq = ++runSeq;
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
        root.replaceChildren(el("p", "cs-native-muted", "No ClawSquad configured."));
        return;
      }
      applyThemeTokens(root, squad.skin);
      const wfRes = await ctx.host.request<WorkflowsListResponse>("clawsquads.workflows.list", { squadId: squad.id });
      if (disposed || seq !== runSeq || ctx.signal.aborted) return;
      const workflows = wfRes?.workflows ?? [];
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
        const wf = workflows.find((item) => item.id === active.workflowId) ?? workflows[0];
        const cached = views.get(wf.id);
        if (cached) {
          body.replaceChildren(cached);
          return;
        }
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
        const note = el("p", "cs-native-status");
        startBtn.addEventListener("click", async () => {
          startBtn.disabled = true;
          note.classList.remove("cs-native-status--error");
          note.textContent = `Starting ${wf.name}…`;
          try {
            const result = await ctx.host.request<WorkflowStartResponse>("clawsquads.workflow.start", { squadId: squad.id, workflowId: wf.id });
            if (disposed || seq !== runSeq || ctx.signal.aborted) return;
            showWorkflowStart(note, result);
          } catch (error) {
            if (disposed || seq !== runSeq || ctx.signal.aborted) return;
            note.classList.add("cs-native-status--error");
            note.textContent = errorText(error, "Could not start workflow.");
          } finally {
            if (!disposed && seq === runSeq && !ctx.signal.aborted) startBtn.disabled = false;
          }
        });
        const footer = el("div", "cs-native-row");
        footer.append(startBtn, note);
        view.append(el("p", "cs-native-muted", wf.goal ?? wf.name), wavesWrap, footer);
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
    update(nextCtx: typeof initialCtx) {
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
      if (changed) root.replaceChildren(el("p", "cs-native-muted", "Loading workflows…"));
      void load();
    },
    dispose() {
      disposed = true;
      root.remove();
    },
  };
}
