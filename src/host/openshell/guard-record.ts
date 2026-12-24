// Blocked actions kept in the ledger, so they outlive OpenShell's in-memory log.
import type { Ledger, LedgerGuardDenial } from "../../ledger/store.js";
import { buildOpenShellAllowArgs, httpDenialReason, httpRequestOf, type GuardData, type GuardEvent } from "./openshell-guard.js";

const RECORD_WINDOW_MS = 24 * 60 * 60 * 1000;
const RECORD_LIMIT = 50;

/** Stores what `read` finds and serves the stored rows, which remain when `read` fails. */
export function createRecordingGuard(deps: {
  read: (memberIds: string[]) => Promise<GuardData>;
  ledger: Ledger;
  now?: () => number;
  retryStatus?: (denial: LedgerGuardDenial) => GuardEvent["retry"];
}): (memberIds: string[]) => Promise<GuardData> {
  return async (memberIds) => {
    if (deps.ledger.unavailable) return deps.read(memberIds);
    let live: GuardData = { events: [], sandboxes: 0 };
    try {
      live = await deps.read(memberIds);
    } catch {
      // An unreadable log leaves the stored rows as the answer.
    }
    deps.ledger.recordGuardDenials(live.events);
    const since = (deps.now ?? Date.now)() - RECORD_WINDOW_MS;
    const events = deps.ledger.listGuardDenials(memberIds, since, RECORD_LIMIT).map((denial) => {
      const { id, ...row } = denial;
      const request = row.binary ? undefined : httpRequestOf(row.reason);
      const allowable = buildOpenShellAllowArgs(row, { command: "openshell" }) !== null;
      const retry = allowable && !row.decision ? deps.retryStatus?.(denial) : undefined;
      return {
        ...row,
        ...(retry ? { denialId: id, retry } : {}),
        ...(row.binary ? {} : { ...request, reason: request ? httpDenialReason(row.host, row.port, request) : "" }),
        allowable,
      };
    });
    return { events, sandboxes: live.sandboxes };
  };
}
