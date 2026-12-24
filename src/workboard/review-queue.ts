// The review queue the tab shows: every card branch that is neither merged nor discarded, the most important first.
import { REVIEW_PRIORITIES, type BranchReviewComment, type CardBranchState, type LedgerCardBranch, type ReviewPriority } from "../ledger/ports/card-branches.js";

export type PanelReviewItem = {
  cardId: string;
  title: string;
  member: string;
  project: string;
  branch: string;
  state: Exclude<CardBranchState, "merged" | "discarded">;
  priority?: ReviewPriority;
  /** One or two sentences: what the change is about and why. */
  summary?: string;
  comments: BranchReviewComment[];
  files: number;
  reviewer?: string;
  error?: string;
  updatedAt: number;
};

/** P0 first, a branch with no verdict after every ranked one, and the longest wait first within a rank. */
export function reviewQueue(rows: readonly LedgerCardBranch[]): PanelReviewItem[] {
  const rank = (priority: ReviewPriority | undefined): number => (priority ? REVIEW_PRIORITIES.indexOf(priority) : REVIEW_PRIORITIES.length);
  return rows
    .flatMap((row): PanelReviewItem[] =>
      row.state === "merged" || row.state === "discarded"
        ? []
        : [
            {
              cardId: row.cardId,
              title: row.title,
              member: row.member,
              project: row.project,
              branch: row.branch,
              state: row.state,
              ...(row.priority ? { priority: row.priority } : {}),
              ...(row.summary ? { summary: row.summary } : {}),
              comments: row.comments,
              files: row.files.length,
              ...(row.reviewer ? { reviewer: row.reviewer } : {}),
              ...(row.error ? { error: row.error } : {}),
              updatedAt: row.updatedAt,
            },
          ],
    )
    .sort((a, b) => rank(a.priority) - rank(b.priority) || a.updatedAt - b.updatedAt || a.cardId.localeCompare(b.cardId));
}
