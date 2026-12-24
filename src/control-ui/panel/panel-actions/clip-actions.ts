// Panel action for creating a quick/test ClawClip directly from the Library view. Reuses the exact
// same parser and atomic storage writer as POST /plugins/clawsquads/clip, hands the ingest card to
// the squad's librarian (falling back to the coordinator), and still keeps the clip if Workboard is
// unavailable.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { parseClipBody } from "../../../clip/markdown.js";
import { saveClip } from "../../../clip/storage.js";
import type { SquadManifest } from "../../../manifest/squad-manifest.js";
import { runAssign } from "./board-actions.js";
import type { PanelActionDeps, PanelActionResult } from "../../../actions/types.js";
import { fail } from "../../../values.js";

export async function runClipCreate(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const parsed = parseClipBody({
    ...args,
    squad: manifest.id,
    ingest: args.ingest !== false,
  });
  if (!parsed.ok) {
    return { ok: false, errors: parsed.errors };
  }
  const now = new Date(deps.now ? deps.now() : Date.now());
  try {
    const written = await saveClip(manifest, parsed.clip, now, async (squad, member, task, notes, idempotencyKey, reconcile) => {
      const assigned = await runAssign({ ...deps, clipIngest: { idempotencyKey, reconcile } }, squad, { member, task, notes, labels: ["clip"] });
      return assigned.ok ? { ok: true, cardId: String(assigned.cardId) } : fail(...assigned.errors);
    });
    return { ok: true, ...written, fileKey: `file:${written.relPath}` };
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
}
