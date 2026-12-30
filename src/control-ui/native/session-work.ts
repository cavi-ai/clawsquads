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

/** The same results and decisions the operator gets in the conversation. */
export function workSection(host: ControlUiHost, squad: SquadPayload, onDecided?: () => void, feedback?: HTMLElement): HTMLElement | undefined {
  const gates = new Set(squad.pendingApprovals?.map((gate) => "cardId" in gate ? gate.cardId : undefined));
  const activeCards = (squad.live?.activeCards ?? []).filter((item) => !gates.has(item.id));
  const recent = squad.live?.recent ?? [];
  if (!activeCards.length && !recent.length) return undefined;
  const card = el("section", "cs-native-card");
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
    const info = el("div", "cs-native-wf-info");
    const { label, modifier } = cardStatusDisplay(item);
    const pill = el("span", `cs-native-status-pill cs-native-status-pill--${modifier}`, label);
    const assignee = item.agentId ? (memberNames.get(item.agentId) ?? item.agentId) : null;
    const titleRow = el("div", "cs-native-member-info");
    titleRow.append(pill, el("strong", "cs-native-member-name", item.title));
    info.append(titleRow);
    const at = item.eventAt ?? item.updatedAt;
    const stamp = at ? new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : null;
    if (assignee || stamp) info.append(el("span", "cs-native-muted", [assignee, stamp].filter(Boolean).join(" · ")));
    if (item.result) info.append(el("span", "cs-native-result", item.result));
    if (item.update) info.append(el("span", "cs-native-result", `Latest update — ${item.update}`));
    const isReview = item.status === "review" && !item.awaitingApproval;
    const isBlocked = item.status === "blocked" && !item.awaitingApproval;
    if ((isReview || isBlocked) && host.connection.canWrite) {
      const method = isReview ? "clawsquads.card.approve" : "clawsquads.card.retry";
      const button = el("button", "cs-native-btn cs-native-btn--sm", isReview ? "Accept result" : "Retry once");
      button.type = "button";
      const status = el("span", "cs-native-muted");
      status.setAttribute("role", "status");
      button.addEventListener("click", async () => {
        if (button.disabled || !host.connection.canWrite) return;
        button.disabled = true;
        try {
          const result = await host.request<{ started?: boolean; startError?: string }>(method, {
            squadId: squad.id,
            cardId: item.id,
            ...(Number.isSafeInteger(item.updatedAt) ? { expectedUpdatedAt: item.updatedAt } : {}),
          });
          const requeued = !isReview && result?.started === false;
          status.textContent = requeued
            ? `Task requeued. ${result.startError || "Could not start."}`
            : isReview ? "Accepted" : "Retrying";
          button.remove();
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
      info.append(button, status);
    }
    li.append(info);
    list.append(li);
  }
  card.append(head, list);
  return card;
}
