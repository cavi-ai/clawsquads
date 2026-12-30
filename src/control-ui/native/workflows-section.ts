import { el, errorText, showWorkflowStart } from "./dom.js";
import type { SquadPayload, WorkflowStartResponse } from "./payloads.js";
import { assignmentSession } from "./session-work.js";
import type { SquadPanelView } from "./squad-panel.js";

type Workflow = SquadPayload["workflows"][number];
type Grade = NonNullable<Workflow["latestGrade"]>;
type WorkflowView = Pick<SquadPanelView, "ctx" | "runSeq" | "isCurrent">;

function workflowRating(view: WorkflowView, squadId: string, gradeId: string, status: HTMLElement, refresh: () => void) {
  const form = el("form", "cs-native-rate-form");
  const score = el("input", "cs-native-input cs-native-rate-score");
  score.type = "number";
  score.min = "0";
  score.max = "100";
  score.step = "0.1";
  score.placeholder = "Your score (0-100)";
  const comment = el("input", "cs-native-input");
  comment.type = "text";
  comment.placeholder = "Optional note for future audits…";
  const save = el("button", "cs-native-btn cs-native-btn--sm", "Save");
  save.type = "submit";
  let name = "";
  let savedScore = "";
  let savedComment = "";
  form.append(score, comment, save);
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (save.disabled || !view.ctx.host.connection.canWrite) return;
    const seq = view.runSeq;
    const submittedScore = score.value;
    const submittedComment = comment.value;
    const rawScore = submittedScore.trim();
    save.disabled = true;
    status.classList.remove("cs-native-status--error");
    try {
      await view.ctx.host.request("clawsquads.workflow.rate", {
        squadId, gradeId, score: rawScore ? Number(rawScore) : null, comment: submittedComment.trim() || null,
      });
      if (!view.isCurrent(seq)) return;
      savedScore = submittedScore;
      savedComment = submittedComment;
      status.textContent = `Saved rating for ${name}.`;
      refresh();
    } catch (error) {
      if (!view.isCurrent(seq)) return;
      status.classList.add("cs-native-status--error");
      status.textContent = errorText(error, "Could not save rating.");
    } finally {
      save.disabled = false;
    }
  });
  return {
    form, gradeId,
    updateAccess(canWrite: boolean) {
      score.disabled = comment.disabled = !canWrite;
      save.hidden = !canWrite;
    },
    update(workflowName: string, grade: Grade) {
      if (name !== workflowName) {
        name = workflowName;
        score.setAttribute("aria-label", `Your optional score for ${name}`);
        comment.setAttribute("aria-label", `Optional comment for ${name}`);
      }
      const nextScore = grade.userScore?.toString() ?? "";
      const nextComment = grade.userComment ?? "";
      if (score.value === savedScore && savedScore !== nextScore) score.value = nextScore;
      if (comment.value === savedComment && savedComment !== nextComment) comment.value = nextComment;
      savedScore = nextScore;
      savedComment = nextComment;
    },
  };
}

function workflowRow(view: WorkflowView, squadId: string, workflowId: string, status: HTMLElement, refresh: () => void) {
  const row = el("li", "cs-native-list-item");
  const meta = el("div", "cs-native-wf-info");
  const name = el("strong", "cs-native-member-name");
  const details = el("span", "cs-native-muted");
  const chip = el("span", "cs-native-chip cs-native-chip--accent");
  meta.append(name, details, chip);
  const actions = el("div", "cs-native-member-actions");
  const gradeBtn = el("button", "cs-native-btn cs-native-btn--sm", "Grade");
  gradeBtn.type = "button";
  gradeBtn.addEventListener("click", async () => {
    if (gradeBtn.disabled || !view.ctx.host.connection.canWrite) return;
    const seq = view.runSeq;
    const title = name.textContent;
    gradeBtn.disabled = true;
    status.classList.remove("cs-native-status--error");
    status.textContent = `Auditing ${title} with elite impartial model…`;
    try {
      await view.ctx.host.request("clawsquads.workflow.grade", { squadId, workflowId });
      if (!view.isCurrent(seq)) return;
      status.textContent = `Graded ${title}.`;
      refresh();
    } catch (error) {
      if (!view.isCurrent(seq)) return;
      status.classList.add("cs-native-status--error");
      status.textContent = errorText(error, "Could not grade workflow.");
    } finally {
      gradeBtn.disabled = false;
    }
  });
  const runBtn = el("button", "cs-native-btn cs-native-btn--sm cs-native-btn--primary", "Run");
  runBtn.type = "button";
  runBtn.addEventListener("click", async () => {
    if (runBtn.disabled || !view.ctx.host.connection.canWrite) return;
    const seq = view.runSeq;
    runBtn.disabled = true;
    status.classList.remove("cs-native-status--error");
    status.textContent = `Starting ${name.textContent}…`;
    try {
      const origin = await assignmentSession(view.ctx.host, view.ctx.props);
      if (!view.isCurrent(seq)) return;
      if (!view.ctx.host.connection.canWrite) throw new Error("You no longer have access to start workflows.");
      const result = await view.ctx.host.request<WorkflowStartResponse>("clawsquads.workflow.start", { squadId, workflowId, ...origin });
      if (!view.isCurrent(seq)) return;
      showWorkflowStart(status, result);
      refresh();
    } catch (error) {
      if (!view.isCurrent(seq)) return;
      status.classList.add("cs-native-status--error");
      status.textContent = errorText(error, "Could not start workflow.");
    } finally {
      runBtn.disabled = false;
    }
  });
  actions.append(gradeBtn, runBtn);
  row.append(meta, actions);
  const rateSlot = el("div");
  let rating: ReturnType<typeof workflowRating> | undefined;
  return {
    row, rateSlot,
    updateAccess(canWrite: boolean) {
      gradeBtn.hidden = runBtn.hidden = !canWrite;
      rating?.updateAccess(canWrite);
    },
    update(wf: Workflow) {
      name.textContent = wf.name;
      const count = wf.stepCount ?? wf.waves.reduce((sum, wave) => sum + wave.length, 0);
      details.textContent = `${count} step${count === 1 ? "" : "s"}${wf.hasApproval ? " · approval gate" : ""}`;
      const grade = wf.latestGrade;
      chip.hidden = !grade;
      chip.textContent = grade ? `Audit ${grade.overallScore}/100${grade.userScore !== undefined ? ` · You ${grade.userScore}/100` : ""}` : "";
      if (!grade) {
        if (rating) rateSlot.replaceChildren();
        rating = undefined;
        return;
      }
      if (rating?.gradeId !== grade.id) {
        rating = workflowRating(view, squadId, grade.id, status, refresh);
        rateSlot.replaceChildren(rating.form);
      }
      rating.update(wf.name, grade);
    },
  };
}

export function workflowsSection(view: WorkflowView, squad: SquadPayload, refresh: () => void) {
  const element = el("section", "cs-native-card");
  element.hidden = true;
  const heading = el("h3", "cs-native-section-title", "Workflows");
  const list = el("ul", "cs-native-list");
  const status = el("p", "cs-native-status");
  status.setAttribute("role", "status");
  const rows = new Map<string, ReturnType<typeof workflowRow>>();
  const updateAccess = () => {
    const canWrite = view.ctx.host.connection.canWrite;
    for (const row of rows.values()) row.updateAccess(canWrite);
  };
  const update = (workflows: SquadPayload["workflows"]) => {
    const ids = new Set(workflows.map((wf) => wf.id));
    for (const [id, { row, rateSlot }] of rows) {
      if (ids.has(id)) continue;
      row.remove();
      rateSlot.remove();
      rows.delete(id);
    }
    let anchor = list.firstChild;
    for (const wf of workflows) {
      let item = rows.get(wf.id);
      if (!item) {
        item = workflowRow(view, squad.id, wf.id, status, refresh);
        rows.set(wf.id, item);
      }
      item.update(wf);
      if (item.row !== anchor) {
        list.insertBefore(item.row, anchor);
        list.insertBefore(item.rateSlot, anchor);
      }
      anchor = item.rateSlot.nextSibling;
    }
    if (!workflows.length) element.replaceChildren();
    else if (element.hidden) element.append(heading, list, status);
    element.hidden = !workflows.length;
    updateAccess();
  };
  update(squad.workflows);
  return { element, update, updateAccess };
}
