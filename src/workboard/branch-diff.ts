// What a card's branch changed, read for the review queue when the operator opens it.
import type { GitFileDiff, GitPort } from "../host/git-port.js";
import type { HostReply } from "../host/host-port.js";
import type { LedgerCardBranch } from "../ledger/ports/card-branches.js";

export const BRANCH_DIFF_MAX_FILES = 40;
export const BRANCH_DIFF_FILE_MAX_BYTES = 32_768;

/** `more`: changed files past the first ones read. `uncommitted`: the worktree holds work the next review commits. */
export type BranchDiff = {
  cardId: string;
  base: string;
  branch: string;
  files: GitFileDiff[];
  more: number;
  fileMaxBytes: number;
  uncommitted: boolean;
  revision: string;
};

export async function branchDiffRevision(git: GitPort, row: LedgerCardBranch) {
  const at = await git.card(row).revision();
  if (!at.ok) return at;
  const { base, head } = at.value;
  return { ok: true as const, value: { base, branch: head, revision: `${base}/${head}` } };
}

/** The committed changes of a card's branch against the branch it left. */
export async function readBranchDiff(git: GitPort, row: LedgerCardBranch): Promise<HostReply<BranchDiff>> {
  const source = await branchDiffRevision(git, row);
  if (!source.ok) return source;
  const { base, branch, revision } = source.value;
  const card = git.card(row);
  const read = await card.fileDiffs({ revision: { base, head: branch }, maxFiles: BRANCH_DIFF_MAX_FILES, maxBytesPerFile: BRANCH_DIFF_FILE_MAX_BYTES });
  if (!read.ok) return read;
  const clean = await card.isClean();
  return {
    ok: true,
    value: { cardId: row.cardId, base: row.base, branch: row.branch, revision, ...read.value, fileMaxBytes: BRANCH_DIFF_FILE_MAX_BYTES, uncommitted: clean.ok && !clean.value },
  };
}
