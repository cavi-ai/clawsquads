import type { ControlUiHost, ControlUiSession } from "openclaw/plugin-sdk/control-ui";
import type { SquadLiveCardPayload, SquadPayload, WorkflowStartResponse } from "./payloads.js";
import { el, errorText } from "./dom.js";

/** Pin the panel's own conversation, even if a different chat is selected elsewhere. */
export async function assignmentSession(host: ControlUiHost, props: { sessionKey?: string; agentId?: string }) {
  const { sessionKey, agentId } = props;
  if (!sessionKey) return {};
  const key = host.sessions.normalizeKey(sessionKey);
  const matches = (row: ControlUiSession) => host.sessions.normalizeKey(row.key) === key &&
    (!agentId || !row.agentId || agentId === row.agentId);
  let row = host.sessions.rows.find(matches);
  if (!row?.sessionId) {
    const result = await host.request<{ session: ControlUiSession | null }>("sessions.describe", {
      key: sessionKey, ...(agentId ? { agentId } : {}),
    });
    row = result.session ?? undefined;
  }
  if (!row?.sessionId || !matches(row)) throw new Error("OpenClaw could not find this conversation. No task was created.");
  return { session: {
    sessionKey: row.key, agentId: row.agentId ?? agentId, sessionId: row.sessionId, lifecycleRevision: row.lifecycleRevision,
  } };
}

export async function startSessionWorkflow(
  { host, props }: { host: ControlUiHost; props: { sessionKey?: string; agentId?: string } },
  squadId: string, workflowId: string, current: () => boolean,
) {
  const origin = await assignmentSession(host, props);
  if (!current()) return;
  if (!host.connection.canWrite) throw new Error("You no longer have access to start workflows.");
  return host.request<WorkflowStartResponse>("clawsquads.workflow.start", { squadId, workflowId, ...origin });
}

function cardStatusDisplay(card: SquadLiveCardPayload): { label: string; modifier: string } {
  if (card.status === "done") return { label: "Done", modifier: "done" };
  if (card.status === "running") return { label: "Running", modifier: "running" };
  if (card.awaitingApproval) return { label: "Approval", modifier: "review" };
  if (card.status === "blocked") return { label: "Blocked", modifier: "blocked" };
  if (card.status === "review") return { label: "Review", modifier: "review" };
  return { label: "Queued", modifier: "queued" };
}

export function acceptRequest(host: ControlUiHost, id: string) {
  return host.request("approval.resolve", { id, kind: "plugin", decision: "allow-once" });
}

export function createWorkFeedback(): HTMLElement {
  const feedback = el("div");
  feedback.hidden = true;
  return feedback;
}

function formatStamp(at: number | undefined): string | null {
  return at ? new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : null;
}

function cardDetailsMarkup(item: SquadLiveCardPayload, label: string, assignee: string | null): HTMLElement {
  const details = el("details", "cs-native-board-card");
  const summary = el("summary", "cs-native-board-summary");
  const top = el("div", "cs-native-member-info");
  top.append(el("span", `cs-native-status-pill cs-native-status-pill--${cardStatusDisplay(item).modifier}`, label), el("strong", "cs-native-member-name", item.title));
  summary.append(top);
  const stamp = formatStamp(item.eventAt ?? item.updatedAt);
  if (assignee || stamp) summary.append(el("span", "cs-native-muted", [assignee, stamp].filter(Boolean).join(" · ")));
  const body = el("div", "cs-native-board-detail");
  const metaParts: string[] = [];
  if (item.startedAt) metaParts.push(`Started ${formatStamp(item.startedAt)}`);
  if (item.priority) metaParts.push(`${item.priority} priority`);
  if (item.attempts && item.attempts > 1) metaParts.push(`Try ${item.attempts}`);
  if (item.workflowId && item.stepId) metaParts.push(`${item.workflowId} · ${item.stepId}`);
  if (metaParts.length) body.append(el("span", "cs-native-muted", metaParts.join(" · ")));
  if (item.sessionKey) {
    body.append(el("code", "cs-native-session-code", item.sessionKey));
  } else if (item.status === "running") {
    body.append(el("span", "cs-native-muted", "Waiting for session…"));
  }
  details.append(summary, body);
  return details;
}

export function preserveWorkState(previous: HTMLElement, next: HTMLElement): HTMLElement | undefined {
  const cards = new Map([...previous.querySelectorAll<HTMLElement>("[data-board-card]")].map((card) => [card.dataset.boardCard, card]));
  const root = previous.getRootNode() as Document | ShadowRoot;
  const active = root.activeElement ?? previous.ownerDocument.activeElement;
  const focusedCard = active?.closest("[data-board-card]");
  const focusedAction = active?.closest<HTMLElement>("[data-card-action]")?.dataset.cardAction;
  let focus: HTMLElement | undefined;
  for (const card of next.querySelectorAll<HTMLElement>("[data-board-card]")) {
    const prior = cards.get(card.dataset.boardCard);
    if (!prior) continue;
    const details = card.querySelector("details")!;
    details.toggleAttribute("open", prior.querySelector("details")!.hasAttribute("open"));
    if (prior !== focusedCard) continue;
    const action = focusedAction ? [...card.querySelectorAll<HTMLElement>("[data-card-action]:not(:disabled)")]
      .find((element) => element.dataset.cardAction === focusedAction) : undefined;
    focus = action ?? details.querySelector("summary") ?? undefined;
  }
  return focus;
}

function appendCardDecisionButtons(
  host: ControlUiHost,
  squadId: string,
  item: SquadLiveCardPayload,
  actions: HTMLElement,
  status: HTMLElement,
  onDecided?: () => void,
  feedback?: HTMLElement,
): void {
  if (!host.connection.canWrite || item.awaitingApproval || item.status === "done") return;
  const isReview = item.status === "review";
  const isBlocked = item.status === "blocked";
  const decisionButtons: HTMLButtonElement[] = [];
  if (isReview || isBlocked) {
    const method = isReview ? "clawsquads.card.approve" : "clawsquads.card.retry";
    const button = el("button", "cs-native-btn cs-native-btn--sm", isReview ? "Accept result" : "Retry once");
    button.type = "button";
    button.dataset.cardAction = isReview ? "approve" : "retry";
    button.addEventListener("click", async () => {
      if (button.disabled || !host.connection.canWrite) return;
      button.disabled = true;
      try {
        const result = await host.request<{ started?: boolean; startError?: string }>(method, {
          squadId,
          cardId: item.id,
          ...(Number.isSafeInteger(item.updatedAt) ? { expectedUpdatedAt: item.updatedAt } : {}),
        });
        const requeued = !isReview && result?.started === false;
        status.textContent = requeued
          ? `Task requeued. ${result.startError || "Could not start."}`
          : isReview ? "Accepted" : "Retrying";
        for (const btn of decisionButtons) btn.remove();
        if (feedback) {
          // Keep the start error visible when the board refreshes past the blocked card.
          feedback.replaceChildren(...(requeued ? [status] : []));
          feedback.hidden = !requeued;
        }
        onDecided?.();
      } catch (error) {
        status.textContent = errorText(error, isReview ? "Could not accept this result." : "Could not retry this card.");
        button.disabled = false;
      }
    });
    decisionButtons.push(button);
    actions.append(button);
  }
  if (item.workflowManaged) return;
  const running = item.status === "running";
  const cancelBtn = el("button", "cs-native-btn cs-native-btn--sm", running ? "Archive" : "Cancel");
  cancelBtn.type = "button";
  cancelBtn.dataset.cardAction = "cancel";
  cancelBtn.addEventListener("click", async () => {
    if (cancelBtn.disabled || !host.connection.canWrite) return;
    cancelBtn.disabled = true;
    try {
      const result = await host.request<{ archivedRunning?: boolean }>("clawsquads.card.cancel", {
        squadId,
        cardId: item.id,
        ...(Number.isSafeInteger(item.updatedAt) ? { expectedUpdatedAt: item.updatedAt } : {}),
        ...(running ? { archiveRunning: true } : {}),
      });
      status.textContent = result.archivedRunning ? "Card archived. Its run may continue." : "Cancelled";
      for (const btn of decisionButtons) btn.remove();
      if (feedback) {
        feedback.replaceChildren(...(result.archivedRunning ? [status] : []));
        feedback.hidden = !result.archivedRunning;
      }
      onDecided?.();
    } catch (error) {
      status.textContent = errorText(error, running ? "Could not archive this card." : "Could not cancel this card.");
      cancelBtn.disabled = false;
    }
  });
  decisionButtons.push(cancelBtn);
  actions.append(cancelBtn);
}

/** The same results and decisions the operator gets in the conversation. */
export function workSection(host: ControlUiHost, squad: SquadPayload, onDecided?: () => void, feedback?: HTMLElement): HTMLElement | undefined {
  const gates = new Set(squad.pendingApprovals?.map((gate) => "cardId" in gate ? gate.cardId : undefined));
  const activeCards = (squad.live?.activeCards ?? []).filter((item) => !gates.has(item.id));
  const recent = squad.live?.recent ?? [];
  if (!activeCards.length && !recent.length) return undefined;
  const card = el("section", "cs-native-card");
  card.dataset.workBoard = squad.id;
  const head = el("div", "cs-native-section-head");
  const boardLink = el("a", "cs-native-link", "View board");
  boardLink.href = `${squad.panelUrl}#cabinet`;
  boardLink.target = "_blank";
  boardLink.rel = "noopener";
  head.append(el("h3", "cs-native-section-title", "Board"), boardLink);
  const memberNames = new Map(squad.members.map((m) => [m.id, m.name]));
  const list = el("ul", "cs-native-list");
  for (const item of [...activeCards, ...recent]) {
    const li = el("li", "cs-native-list-item");
    li.dataset.boardCard = item.id;
    const info = el("div", "cs-native-wf-info");
    const { label } = cardStatusDisplay(item);
    const assignee = item.agentId ? (memberNames.get(item.agentId) ?? item.agentId) : null;
    info.append(cardDetailsMarkup(item, label, assignee));
    if (item.result) info.append(el("span", "cs-native-result", item.result));
    if (item.update) info.append(el("span", "cs-native-result", `Latest update — ${item.update}`));
    const actions = el("div", "cs-native-card-actions");
    if (item.sessionKey) {
      const openSession = el("button", `cs-native-btn cs-native-btn--sm${item.status === "running" ? " cs-native-btn--primary" : ""}`, "Open session");
      openSession.type = "button";
      openSession.dataset.cardAction = "session";
      openSession.addEventListener("click", () => {
        host.sessions.open({ sessionKey: item.sessionKey!, ...(item.agentId ? { agentId: item.agentId } : {}) });
      });
      actions.append(openSession);
    } else if (item.agentId && item.status === "running") {
      const openChat = el("button", "cs-native-btn cs-native-btn--sm", "Open chat");
      openChat.type = "button";
      openChat.dataset.cardAction = "chat";
      openChat.addEventListener("click", () => {
        host.sessions.open({ sessionKey: `agent:${item.agentId}:main`, agentId: item.agentId! });
      });
      actions.append(openChat);
    }
    const openCardLink = el("a", "cs-native-btn cs-native-btn--sm", "Open card");
    openCardLink.dataset.cardAction = "card";
    openCardLink.href = `${squad.panelUrl}#cabinet/card=${encodeURIComponent(item.id)}`;
    openCardLink.target = "_blank";
    openCardLink.rel = "noopener";
    actions.append(openCardLink);
    const status = el("span", "cs-native-muted");
    status.setAttribute("role", "status");
    appendCardDecisionButtons(host, squad.id, item, actions, status, onDecided, feedback);
    info.append(actions, status);
    li.append(info);
    list.append(li);
  }
  card.append(head, list);
  return card;
}
