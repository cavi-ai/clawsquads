// The squad ledger: a SQLite store of per-card run outcomes and per-member version stamps.
//
// Same shape as src/memory/sqlite-memory-store.ts — node:sqlite's DatabaseSync, a lazy `ensureDb()`
// opened on first use, idempotent `CREATE TABLE IF NOT EXISTS`, WAL journal mode — but the ledger
// has no markdown source of truth to rebuild from, so a failed open is permanent rather than just
// stale. The failure is logged once and every method then degrades to a no-op instead of throwing,
// because this store is opened from plugin registration and must never be why the plugin fails to
// start.

import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveStateDir } from "../../api.js";
import type { ClawsquadsPluginConfig } from "../config.js";
import { AGENT_RUNS_DDL, agentRunPort, ensureAgentRunAttribution } from "./ports/agent-runs.js";
import { CARD_BRANCHES_DDL, cardBranchPort } from "./ports/card-branches.js";
import { GUARD_DENIALS_DDL, guardDenialPort } from "./ports/guard-denials.js";
import type { Ledger, OpenLedgerOptions } from "./ledger-types.js";
import { openNotificationState, type NotificationState } from "./ports/notification-state.js";
import { REVIEW_OUTCOMES_DDL, reviewOutcomePort } from "./ports/review-outcomes.js";
import { RUNS_DDL, runPort } from "./ports/runs.js";
import { SKILL_CHANGES_DDL, skillChangePort } from "./ports/skill-changes.js";
import { withImmediateTx, withLedger } from "./sqlite-tx.js";
import { stampPort, STAMPS_DDL } from "./ports/stamps.js";
import { WORKFLOW_APPROVALS_DDL, workflowApprovalPort } from "./ports/workflow-approvals.js";
import { WORKFLOW_GRADES_DDL, workflowGradePort } from "./ports/workflow-grades.js";

export type {
  AgentUsageByMember,
  Ledger,
  LedgerAgentRun,
  LedgerGuardDenial,
  LedgerRun,
  LedgerSkillChange,
  LedgerStamp,
  LedgerStampInput,
  LedgerWorkflowApproval,
  ListAgentRunsFilter,
  ListRunsFilter,
  OpenLedgerOptions,
  SkillStamp,
  SquadStamp,
} from "./ledger-types.js";

/**
 * Opens (creating if needed) the ledger database at `path`. Opening is lazy — no disk access
 * happens until the first call — and never throws: a failure is logged once and every method
 * degrades to a safe no-op (or, for `recordStamp`, a computed-but-unpersisted stamp) instead.
 */
export function openLedger(path: string, options: OpenLedgerOptions = {}): Ledger {
  let db: DatabaseSync | undefined;
  let notifications: NotificationState | undefined;
  let failed = false;
  let unavailableReason: string | undefined;

  const ensureDb = (): DatabaseSync | undefined => {
    if (db) {
      return db;
    }
    if (failed) {
      return undefined;
    }
    let opened: DatabaseSync | undefined;
    try {
      mkdirSync(dirname(path), { recursive: true });
      opened = new DatabaseSync(path);
      opened.exec("PRAGMA journal_mode = WAL");
      opened.exec("PRAGMA busy_timeout = 5000");
      opened.exec("PRAGMA synchronous = NORMAL");
      opened.exec("PRAGMA foreign_keys = ON");
      opened.exec(RUNS_DDL);
      opened.exec(AGENT_RUNS_DDL);
      ensureAgentRunAttribution(opened);
      opened.exec(SKILL_CHANGES_DDL);
      opened.exec(GUARD_DENIALS_DDL);
      opened.exec(WORKFLOW_APPROVALS_DDL);
      const hasBinding = opened.prepare("SELECT 1 FROM pragma_table_info('workflow_approvals') WHERE name = 'binding'");
      if (!hasBinding.get()) {
        const handle = opened;
        withImmediateTx(handle, () => {
          if (!hasBinding.get()) handle.exec("ALTER TABLE workflow_approvals ADD COLUMN binding TEXT");
        });
      }
      opened.exec(STAMPS_DDL);
      opened.exec(REVIEW_OUTCOMES_DDL);
      opened.exec(CARD_BRANCHES_DDL);
      opened.exec(WORKFLOW_GRADES_DDL);
      db = opened;
      return db;
    } catch (error) {
      failed = true;
      unavailableReason = formatErrorMessage(error);
      (options.logger ?? console).error(
        `clawsquads ledger: failed to open ${path}: ${unavailableReason}`,
      );
      try {
        opened?.close();
      } catch {
        // Already broken; nothing more to release.
      }
      return undefined;
    }
  };

  return {
    ...runPort(ensureDb),
    ...stampPort(ensureDb),
    ...agentRunPort(ensureDb),
    ...skillChangePort(ensureDb),
    ...guardDenialPort(ensureDb),
    ...workflowApprovalPort(ensureDb),
    ...reviewOutcomePort(ensureDb),
    ...cardBranchPort(ensureDb),
    ...workflowGradePort(ensureDb),
    notificationState: () => withLedger(ensureDb, undefined, (handle) => (notifications ??= openNotificationState(handle))),
    close() {
      db?.close();
      db = undefined;
      notifications = undefined;
    },
    get unavailable(): string | undefined {
      ensureDb();
      return unavailableReason;
    },
  };
}

/** Operator override, or `<state dir>/clawsquads/ledger.sqlite` when none is configured. */
export function resolveLedgerPath(config: Pick<ClawsquadsPluginConfig, "ledgerPath">): string {
  return config.ledgerPath ?? join(resolveStateDir(), "clawsquads", "ledger.sqlite");
}
