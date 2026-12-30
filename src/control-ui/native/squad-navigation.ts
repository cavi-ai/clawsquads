import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";

type Session = { agentId?: string; sessionKey?: string };
type Target = Session & { sessionKey: string; squadId: string };

// openPanel carries only session identity. Keep the one-shot selection local to this
// activation, whether OpenClaw mounts a view or reveals one that's already open.
const pending = new WeakMap<ControlUiHost, Target>();
const panels = new WeakMap<ControlUiHost, Set<() => void>>();

export function openSquadNotice(host: ControlUiHost, { agentId, sessionKey }: Required<Session>, squadId?: string) {
  pending.delete(host);
  if (typeof squadId === "string" && squadId.trim()) pending.set(host, { agentId, sessionKey, squadId });
  try {
    host.ui.openPanel("squad", { agentId, sessionKey });
  } catch (error) {
    pending.delete(host);
    throw error;
  }
  for (const select of panels.get(host) ?? []) select();
}

export function takeNoticeTarget(host: ControlUiHost, session: Session) {
  const target = pending.get(host);
  if (!target || target.sessionKey !== session.sessionKey || target.agentId !== session.agentId) return;
  pending.delete(host);
  return target.squadId;
}

export function observeNoticeTargets(host: ControlUiHost, select: () => void) {
  const views = panels.get(host) ?? new Set();
  panels.set(host, views);
  views.add(select);
  return () => views.delete(select);
}
