// Version stamps: a member's installed skill state at a point in time, and the squad it was taken in.
import type { DatabaseSync } from "node:sqlite";

import { canonicalSkillsJson, rowToStamp, sha256, stampId, type StampRow } from "../ledger-rows.js";
import type { LedgerStamp, LedgerStampInput, SkillStamp, StampPort } from "../ledger-types.js";
import { withImmediateTx, withLedger, type LedgerConnection } from "../sqlite-tx.js";

export const STAMPS_DDL = `
  CREATE TABLE IF NOT EXISTS stamps (
    id TEXT PRIMARY KEY,
    member TEXT NOT NULL,
    at INTEGER NOT NULL,
    skills_json TEXT NOT NULL,
    skills_digest TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_stamps_member_at ON stamps(member, at);
  CREATE TABLE IF NOT EXISTS stamp_squads (
    stamp_id TEXT PRIMARY KEY,
    version TEXT NOT NULL,
    digest TEXT NOT NULL,
    rev INTEGER NOT NULL
  );
`;

const STAMP_SELECT =
  "SELECT s.*, q.version AS squad_version, q.digest AS squad_digest, q.rev AS squad_rev FROM stamps s LEFT JOIN stamp_squads q ON q.stamp_id = s.id";

/**
 * Records the stamp and returns the stored row. A state recorded again while it is the member's
 * latest returns that stamp with its first `at`. A state that comes back after another one is a new
 * stamp, so the runs after its return are counted apart from the ones before it left. Without a
 * database the stamp is only computed.
 */
export function insertStamp(db: DatabaseSync | undefined, stamp: LedgerStampInput): LedgerStamp {
  const skillsJson = canonicalSkillsJson(stamp.skills);
  const skillsDigest = sha256(skillsJson);
  const stateId = stampId(stamp.member, skillsDigest, stamp.squad);
  if (!db) {
    return {
      id: stateId,
      member: stamp.member,
      at: stamp.at,
      skills: JSON.parse(skillsJson) as SkillStamp[],
      skillsDigest,
      ...(stamp.squad ? { squad: { ...stamp.squad } } : {}),
    };
  }
  return withImmediateTx(db, () => {
    const latest = selectLatestStamp(db, stamp.member);
    if (latest && latest.skillsDigest === skillsDigest && latest.squad?.digest === stamp.squad?.digest && latest.squad?.rev === stamp.squad?.rev) {
      return latest;
    }
    const known = db.prepare("SELECT 1 FROM stamps WHERE id = ?").get(stateId);
    const id = known ? sha256(`${stateId}:${latest?.id ?? ""}:${stamp.at}`) : stateId;
    db.prepare("INSERT INTO stamps (id, member, at, skills_json, skills_digest) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING").run(
      id,
      stamp.member,
      stamp.at,
      skillsJson,
      skillsDigest,
    );
    if (stamp.squad) {
      db.prepare("INSERT INTO stamp_squads (stamp_id, version, digest, rev) VALUES (?, ?, ?, ?) ON CONFLICT(stamp_id) DO NOTHING").run(
        id,
        stamp.squad.version,
        stamp.squad.digest,
        stamp.squad.rev,
      );
    }
    return rowToStamp(db.prepare(`${STAMP_SELECT} WHERE s.id = ?`).get(id) as StampRow);
  });
}

export function selectLatestStamp(db: DatabaseSync, member: string, at?: number): LedgerStamp | undefined {
  const cutoff = at === undefined ? "" : " AND s.at <= ?";
  const params = at === undefined ? [member] : [member, at];
  const row = db.prepare(`${STAMP_SELECT} WHERE s.member = ?${cutoff} ORDER BY s.at DESC, s.rowid DESC LIMIT 1`).get(...params) as StampRow | undefined;
  return row ? rowToStamp(row) : undefined;
}

/** Oldest first; every member's without `member`. */
export function selectStamps(db: DatabaseSync, member?: string | { ids: readonly string[] }, limit?: number): LedgerStamp[] {
  if (typeof member === "object") {
    if (!member.ids.length) return [];
    const rows = db.prepare(`${STAMP_SELECT} WHERE s.id IN (SELECT value FROM json_each(?)) ORDER BY s.at, s.rowid`)
      .all(JSON.stringify(member.ids)) as StampRow[];
    return rows.map(rowToStamp);
  }
  if (member !== undefined && limit !== undefined) {
    const rows = db.prepare(`${STAMP_SELECT} WHERE s.member = ? ORDER BY s.at DESC, s.rowid DESC LIMIT ?`).all(member, limit);
    return (rows as StampRow[]).reverse().map(rowToStamp);
  }
  const rows = (
    member !== undefined
      ? db.prepare(`${STAMP_SELECT} WHERE s.member = ? ORDER BY s.at ASC, s.rowid ASC`).all(member)
      : db.prepare(`${STAMP_SELECT} ORDER BY s.at ASC, s.rowid ASC`).all()
  ) as StampRow[];
  return rows.map(rowToStamp);
}

export function stampPort(connect: LedgerConnection): StampPort {
  const recordStamp = (stamp: LedgerStampInput): LedgerStamp => insertStamp(connect(), stamp);

  const latestStamp = (member: string, at?: number): LedgerStamp | undefined =>
    withLedger(connect, undefined, (handle) => selectLatestStamp(handle, member, at));

  const listStamps: StampPort["listStamps"] = (member, limit) =>
    withLedger(connect, [], (handle) => selectStamps(handle, member, limit));

  return { recordStamp, latestStamp, listStamps };
}
