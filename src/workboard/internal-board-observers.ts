import type { WorkboardCardRecord } from "../host/host-port.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";

// Ports are short-lived. The runner is shared by all ports of one plugin registration.
type BoardListener = (boardId: string, cards: WorkboardCardRecord[], changed: WorkboardCardRecord[]) => void;
const listeners = new WeakMap<ClawCommandRunner, BoardListener>();

export function onInternalBoardWrite(run: ClawCommandRunner, listener: BoardListener) {
  listeners.set(run, listener);
  return () => {
    if (listeners.get(run) === listener) listeners.delete(run);
  };
}

export function signalWrite(run: ClawCommandRunner, id: string, before: WorkboardCardRecord[], saved: WorkboardCardRecord[]) {
  const listener = listeners.get(run);
  if (!listener) return;
  try {
    // Mutations replace card objects or append new ones. Diff by id so deletions/reorders never replay unchanged cards.
    const previous = new Map<string, WorkboardCardRecord>();
    for (const card of before) {
      if (typeof card.id === "string") previous.set(card.id, card);
    }
    listener(id, saved, saved.filter((card) => typeof card.id !== "string" || previous.get(card.id) !== card));
  } catch {
    // A failed notification cannot turn a committed write into a failed assignment.
  }
}
