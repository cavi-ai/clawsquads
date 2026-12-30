import { stat } from "node:fs/promises";
import type { WorkboardCardRecord } from "../host/host-port.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";

// Ports are short-lived. The runner is shared by all ports of one plugin registration.
type BoardListener = (boardId: string, cards: WorkboardCardRecord[], changed: WorkboardCardRecord[]) => void;
const listeners = new WeakMap<ClawCommandRunner, BoardListener>();

type Snapshot = { revision: string; cards: WorkboardCardRecord[] };
const snapshots = new Map<string, Snapshot>();

/** Shared reads keep object identity until an atomic replacement, including writes by another process. */
export async function sharedBoardCards(file: string, read: () => Promise<WorkboardCardRecord[]>) {
  const revision = await stat(file, { bigint: true }).then(
    s => `${s.ino}:${s.mtimeNs}:${s.ctimeNs}:${s.size}`,
    error => {
      if (error.code === "ENOENT") return "absent";
      throw error;
    },
  );
  const previous = snapshots.get(file);
  if (previous?.revision === revision) return previous.cards;
  const cards = await read();
  if (snapshots.get(file) !== previous) return cards;
  if (!previous && snapshots.size >= 64) snapshots.delete(snapshots.keys().next().value!);
  snapshots.set(file, { revision, cards });
  return cards;
}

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
