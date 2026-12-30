// Element, theme and status helpers the native views share.
import type { SquadSkinPayload, SquadPayload, WorkflowStartResponse } from "./payloads.js";

export function showWorkflowStart(status: HTMLElement, result: WorkflowStartResponse): void {
  const lines: string[] = [];
  if (result.started?.length) lines.push(`Started ${result.started.length} step(s).`);
  if (result.pendingApprovals?.length) lines.push(`Approval required: ${result.pendingApprovals.map(({ title }) => title).join(", ")}.`);
  if (!lines.length && result.engine && result.engine !== "workboard") {
    const label = result.engine.charAt(0).toUpperCase() + result.engine.slice(1);
    const ref = result.runId ? ` (${result.runId})` : result.threadId ? ` (${result.threadId})` : "";
    const state = result.status === "ok"
      ? "Completed"
      : result.status === "needs_approval"
        ? "Waiting for approval"
        : result.status === "cancelled"
          ? "Cancelled"
          : result.status === "exported"
            ? "Exported"
            : result.status || "Done";
    const count = result.completedSteps?.length ? ` (${result.completedSteps.length} step(s))` : "";
    lines.push(`${label}${ref}: ${state}${count}.`);
    if (result.requiresApproval?.prompt) lines.push(`Approval required: ${result.requiresApproval.prompt}`);
    else if (result.approvals?.length) {
      lines.push(`Approval required: ${result.approvals.map((a) => a.prompt || a.stepId || "step").join(", ")}.`);
    }
    if (result.runDir) lines.push(`Output: ${result.runDir}`);
    if (result.message) lines.push(result.message);
  }
  if (result.startFailures?.length) {
    status.classList.add("cs-native-status--error");
    lines.push(...result.startFailures.map(({ stepId, error }) => `${stepId}: ${error}`));
  }
  status.textContent = lines.join(" ") || "No steps started.";
}

/** The message of a caught error, or `fallback` when what was thrown is not an Error. */
export function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message;
  return fallback;
}

const RADIUS_PX: Record<string, string> = {
  "0": "0px",
  sm: "6px",
  md: "10px",
  lg: "14px",
};

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const HOST_SKIN_ID = "openclaw";
const SKIN_TOKEN_VARS = ["bg", "bg2", "tile", "tile2", "ink", "dim", "gold", "cyan", "lime", "red"];
const SKIN_ON_ACCENT = "#1f1600";

/** A squad's own skin paints the surface; the OpenClaw Native skin sets nothing, so the host theme shows through. */
export function applyThemeTokens(target: HTMLElement, skin: SquadSkinPayload | undefined): void {
  const own = skin && skin.id !== HOST_SKIN_ID ? skin : undefined;
  const setOrClear = (name: string, value: string | undefined) => {
    if (value) target.style.setProperty(name, value);
    else target.style.removeProperty(name);
  };
  for (const token of SKIN_TOKEN_VARS) setOrClear("--cs-" + token, own?.tokens?.[token]);
  setOrClear("--cs-on-accent", own?.tokens?.gold ? SKIN_ON_ACCENT : undefined);
  setOrClear("--cs-radius", own?.shape?.radius ? RADIUS_PX[own.shape.radius] : undefined);
}

export function sandboxBadgeText(sandbox: SquadPayload["sandbox"]): string {
  if (!sandbox || sandbox.enabled === false) return "Host runtime";
  return sandbox.backend === "openshell" ? "OpenShell requested" : sandbox.backend === "docker" ? "Docker requested" : "Gateway defaults";
}
