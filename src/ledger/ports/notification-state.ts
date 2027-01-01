import type { DatabaseSync } from "node:sqlite";
import type { OpenClawPluginApi } from "../../../api.js";
import type { buildSquadNotice } from "../../workboard/notice-format.js";
import { withImmediateTx } from "../sqlite-tx.js";

export type NoticeGeneration = NonNullable<Awaited<ReturnType<OpenClawPluginApi["runtime"]["system"]["captureSessionGeneration"]>>>;
// The host always resolves the current store. Never pass a persisted file path back to it.
export type NoticeTarget = Omit<NoticeGeneration, "storePath"> & { localOnly?: boolean };
export type PendingNotice = ReturnType<typeof buildSquadNotice> & {
  target: NoticeTarget;
  local: boolean;
  squad?: string;
  systemEvent?: string;
};
export type NoticeDelivery = "channel" | "transcript" | "skipped" | "superseded";
export type NotificationState = ReturnType<typeof openNotificationState>;

const DAY_MS = 86_400_000;

/** Routing and delivery receipts only. Workboard owns the events and OpenClaw owns the decisions. */
export function openNotificationState(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notice_targets (
      ref TEXT PRIMARY KEY, board TEXT, target TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS notice_targets_board ON notice_targets(board);
    CREATE TABLE IF NOT EXISTS session_notices (
      id TEXT PRIMARY KEY, pending TEXT, created INTEGER NOT NULL, delivery TEXT
    );
    CREATE TABLE IF NOT EXISTS gate_prompts (
      binding TEXT PRIMARY KEY, approval TEXT, expires INTEGER NOT NULL, attempts INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gate_prompt_requests (
      binding TEXT PRIMARY KEY REFERENCES gate_prompts(binding) ON DELETE CASCADE,
      requested_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS active_gate_prompts ON gate_prompts(json_extract(binding, '$[0]'), expires)
      WHERE approval IS NOT NULL AND json_valid(binding);
  `);
  const existing = db.prepare("SELECT target, created, board FROM notice_targets WHERE ref = ?");
  const receipt = db.prepare(`
    SELECT prompt.approval, prompt.expires, prompt.attempts, request.requested_at
    FROM gate_prompts AS prompt LEFT JOIN gate_prompt_requests AS request USING (binding)
    WHERE prompt.binding = ?
  `);
  const active = db.prepare(`
    SELECT prompt.binding, prompt.approval, request.requested_at
    FROM gate_prompts AS prompt LEFT JOIN gate_prompt_requests AS request USING (binding)
    WHERE prompt.approval IS NOT NULL AND prompt.expires > ?
      AND json_valid(prompt.binding) AND json_extract(prompt.binding, '$[0]') = ?
  `);
  const registering = new Map<string, Promise<void>>();
  const posted = db.prepare("SELECT delivery FROM session_notices WHERE id = ?");
  const watch = db.prepare("SELECT 1 FROM notice_targets WHERE board = ? AND ref GLOB 'card:*' LIMIT 1");
  const watchDirect = db.prepare("SELECT 1 FROM notice_targets WHERE board = ? AND ref GLOB 'direct:*' LIMIT 1");
  function remember(ref: string, board: string | null, target: NoticeTarget, now: number) {
    // An idempotent re-assignment cannot redirect an existing card's updates to another chat.
    return db.prepare("INSERT OR IGNORE INTO notice_targets VALUES (?, ?, ?, ?)").run(ref, board, JSON.stringify(target), now).changes === 1;
  }
  function target(ref: string, board?: string) {
    const row = existing.get(ref);
    if (board !== undefined && row?.board !== board) return undefined;
    return row && { target: JSON.parse(String(row.target)) as NoticeTarget, created: Number(row.created) };
  }
  const directRouteRef = (squad: string, runId: string) => `direct:${squad}:${runId}`;
  return {
    prune(now: number) {
      withImmediateTx(db, () => {
        db.prepare("UPDATE session_notices SET pending = NULL WHERE pending IS NOT NULL AND delivery = 'transcript' AND created < ?").run(now - DAY_MS);
        db.prepare("DELETE FROM session_notices WHERE created < ?").run(now - 30 * DAY_MS);
        db.prepare("DELETE FROM notice_targets WHERE created < ? AND ref NOT LIKE 'squad:%'").run(now - 30 * DAY_MS);
        db.prepare("DELETE FROM gate_prompts WHERE expires < ?").run(now - 30 * DAY_MS);
      });
    },
    remember,
    rememberAssignment(squad: string, cardId: string, target: NoticeTarget, localOnly: boolean, assignedAt: number) {
      return remember(`card:${cardId}`, squad, { ...target, localOnly }, assignedAt);
    },
    rememberDirectRunRoute(squad: string, runId: string, target: NoticeTarget, localOnly: boolean, now: number) {
      return remember(directRouteRef(squad, runId), squad, { ...target, localOnly }, now);
    },
    directRunTarget(squad: string, runId: string) {
      return target(directRouteRef(squad, runId), squad)?.target;
    },
    rememberSquadRoute(squad: string, target: NoticeTarget, localOnly: boolean, now: number) {
      return db.prepare(`INSERT INTO notice_targets (ref, board, target, created) VALUES (?, ?, ?, ?)
        ON CONFLICT(ref) DO UPDATE SET board = excluded.board, target = excluded.target`)
        .run(`squad:${squad}`, squad, JSON.stringify({ ...target, localOnly }), now).changes === 1;
    },
    target,
    watching(board: string) {
      return !!watch.get(board);
    },
    watchingDirect(board: string) {
      return !!watchDirect.get(board);
    },
    queue(id: string, notice: PendingNotice, now: number) {
      return db.prepare("INSERT OR IGNORE INTO session_notices (id, pending, created) VALUES (?, ?, ?)").run(id, JSON.stringify(notice), now).changes === 1;
    },
    hasNotice(id: string) {
      return !!posted.get(id);
    },
    included(id: string, now: number) {
      db.prepare("INSERT OR IGNORE INTO session_notices (id, created, delivery) VALUES (?, ?, 'superseded')").run(id, now);
    },
    delivery(id: string) {
      return posted.get(id)?.delivery as NoticeDelivery | null | undefined;
    },
    pending(now = Date.now()) {
      return db.prepare("SELECT id, pending, created FROM session_notices WHERE pending IS NOT NULL").all().map((row) => {
        const notice = JSON.parse(String(row.pending)) as PendingNotice;
        // Recover an interrupted transcript write without replaying an old channel message.
        if (Number(row.created) < now - DAY_MS) notice.local = true;
        return { id: String(row.id), notice };
      });
    },
    transcript(id: string) {
      // Keep the channel retry pending until OpenClaw confirms its delivery.
      db.prepare("UPDATE session_notices SET delivery = 'transcript' WHERE id = ? AND delivery IS NULL").run(id);
    },
    complete(id: string, delivery: NoticeDelivery) {
      db.prepare(`UPDATE session_notices SET pending = NULL,
        delivery = CASE WHEN ? IN ('skipped', 'superseded') THEN COALESCE(delivery, ?) ELSE ? END
        WHERE id = ? AND pending IS NOT NULL`).run(delivery, delivery, delivery, id);
    },
    prompt(binding: string) {
      const row = receipt.get(binding);
      return row && {
        id: row.approval as string | null, expires: Number(row.expires), attempts: Number(row.attempts),
        ...(typeof row.requested_at === "number" ? { requestedAt: row.requested_at } : {}),
      };
    },
    activePrompts(squad: string, now: number) {
      const byBinding = new Map<string, { approvalId: string; requestedAt?: number }>();
      for (const row of active.iterate(now, squad)) {
        byBinding.set(String(row.binding), { approvalId: String(row.approval),
          ...(typeof row.requested_at === "number" ? { requestedAt: row.requested_at } : {}) });
      }
      return { byBinding, taskIds: new Set<string>() };
    },
    async waitForPromptRegistrations(bindings: string[]) {
      await Promise.all(bindings.map((binding) => registering.get(binding)));
    },
    async registerPrompt<T>(binding: string, register: () => Promise<T>): Promise<T> {
      const request = Promise.resolve().then(register);
      registering.set(binding, request.then(() => undefined, () => undefined));
      try {
        return await request;
      } finally {
        registering.delete(binding);
      }
    },
    reserve(binding: string, expires: number, now: number) {
      // An interrupted request may have reached the host. Allow a single retry only after it expires.
      return db.prepare(`INSERT INTO gate_prompts (binding, approval, expires, attempts) VALUES (?, NULL, ?, 1)
        ON CONFLICT(binding) DO UPDATE SET expires = excluded.expires, attempts = 2
        WHERE approval IS NULL AND attempts = 1 AND expires <= ?`).run(binding, expires, now).changes === 1;
    },
    accepted(binding: string, id: string, requestedAt?: number, expiresAt?: number) {
      withImmediateTx(db, () => {
        const { changes } = db.prepare("UPDATE gate_prompts SET approval = ?, expires = COALESCE(?, expires) WHERE binding = ?")
          .run(id, expiresAt ?? null, binding);
        if (!changes) return;
        if (requestedAt === undefined) {
          db.prepare("DELETE FROM gate_prompt_requests WHERE binding = ?").run(binding);
        } else {
          db.prepare(`INSERT INTO gate_prompt_requests (binding, requested_at) VALUES (?, ?)
            ON CONFLICT(binding) DO UPDATE SET requested_at = excluded.requested_at`).run(binding, requestedAt);
        }
      });
    },
    settled(binding: string) {
      db.prepare("UPDATE gate_prompts SET approval = NULL, attempts = 0 WHERE binding = ?").run(binding);
    },
    reopen(binding: string, now: number) {
      // Only an explicit request in the original conversation may renew an expired prompt.
      db.prepare("DELETE FROM gate_prompts WHERE binding = ? AND expires <= ?").run(binding, now);
    },
  };
}
