import { listManifestHistory, readManifestRevision, type ManifestRevisionMeta } from "../../../manifest/squad-history.js";
import { unifiedDiff } from "../../../manifest/text-diff.js";
import { fail, type Failure } from "../../../values.js";

const HISTORY_ROWS = 20;

export type ManifestHistoryView =
  | { ok: true; current?: ManifestRevisionMeta; revisions: ManifestRevisionMeta[] }
  | { ok: true; rev: number; from?: number; diff: string[] }
  | Failure;

/** The manifest's revisions newest first; with `rev`, what that revision changed from the one kept before it. */
export async function manifestHistoryView(manifestPath: string, rev: string | null): Promise<ManifestHistoryView> {
  const { current, revisions } = await listManifestHistory(manifestPath);
  if (rev === null) return { ok: true, ...(current ? { current } : {}), revisions: revisions.slice(0, HISTORY_ROWS) };
  const all = [...(current ? [current] : []), ...revisions];
  const at = all.findIndex((meta) => String(meta.rev) === rev);
  const after = at < 0 ? undefined : await readManifestRevision(manifestPath, all[at]!.rev);
  if (!after) return fail(`revision ${rev} is not kept`);
  const earlier = all[at + 1];
  const before = earlier ? await readManifestRevision(manifestPath, earlier.rev) : undefined;
  return {
    ok: true,
    rev: after.rev,
    ...(before ? { from: before.rev } : {}),
    diff: before ? unifiedDiff(before.text, after.text, { from: `revision ${before.rev}`, to: `revision ${after.rev}` }) : [],
  };
}
