import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";

import { el, errorText } from "./dom.js";
import { assignmentSession } from "./session-work.js";

export function mountDashboardDesigner(
  getHost: () => ControlUiHost,
  getSquadId: () => string | null,
  getSessionKey: () => string | undefined,
  getAgentId?: () => string | undefined,
): HTMLElement {
  const wrap = el("form", "cs-native-designer");
  wrap.hidden = !getHost().connection.canWrite;
  const label = el("label", "cs-native-designer__label", "Want a different dashboard?");
  const row = el("div", "cs-native-designer__row");
  const input = el("input", "cs-native-input");
  input.type = "text";
  input.placeholder = "Unleash your creativity and design your ideal dashboard";
  input.setAttribute("aria-label", "Want a different dashboard?");
  const submit = el("button", "cs-native-btn cs-native-btn--primary", "Design dashboard");
  submit.type = "submit";
  const status = el("p", "cs-native-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  row.append(input, submit);
  wrap.append(label, row, status);

  wrap.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const initialHost = getHost();
    if (submit.disabled || !initialHost.connection.canWrite) return;
    const squadId = getSquadId();
    const prompt = input.value.trim();
    if (!squadId) {
      status.textContent = "Select a squad first.";
      status.classList.add("cs-native-status--error");
      return;
    }
    if (!prompt) {
      input.focus();
      return;
    }
    submit.disabled = true;
    status.classList.remove("cs-native-status--error");
    status.textContent = "Sending design brief to the coordinator…";
    try {
      const origin = await assignmentSession(initialHost, {
        ...(getSessionKey() ? { sessionKey: getSessionKey() } : {}),
        ...(getAgentId?.() ? { agentId: getAgentId() } : {}),
      });
      const liveHost = getHost();
      if (!liveHost.connection.canWrite) throw new Error("You no longer have access to design dashboards.");
      const result = await liveHost.request<{ coordinatorId?: string; started?: boolean; startError?: string }>("clawsquads.dashboard.design", {
        squadId,
        prompt,
        ...origin,
      });
      input.value = "";
      if (result.started === false) {
        status.textContent = result.startError ? `Design card saved. Could not start: ${result.startError}` : "Design card saved. It has not started.";
      } else {
        status.textContent = `Design card started for ${result.coordinatorId ?? "the squad coordinator"}.`;
      }
    } catch (error) {
      status.classList.add("cs-native-status--error");
      status.textContent = errorText(error, "Could not dispatch dashboard request.");
    } finally {
      submit.disabled = false;
    }
  });

  return wrap;
}
