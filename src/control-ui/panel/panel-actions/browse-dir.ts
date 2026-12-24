import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import path from "node:path";
import type { ListDir } from "../../../host/dir-listing.js";
import type { PanelActionResult } from "../../../actions/types.js";

const BROWSE_PATH_MAX = 2000;
/** The fs failures that mean "that folder is not there": Node's ENOENT/ENOTDIR codes and messages.
 * Anything else (EACCES, an I/O error) is an error, not a missing folder. */
const BROWSE_MISSING_RE = /\b(ENOENT|ENOTDIR)\b|no such file or directory|not a directory/i;

/**
 * `browse-dir`: one directory listing (folders only) for the panel's Browse buttons. Read-only: it
 * lists folder names and writes nothing. Needs no squad, so the CREATE form can browse before a squad
 * exists. The listing runs in this process (see dir-listing.ts for why not `gateway call fs.listDir`).
 */
export async function browseDir(listDir: ListDir, args: unknown): Promise<PanelActionResult> {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const requested = a.path;
  if (requested !== undefined && typeof requested !== "string") {
    return { ok: false, errors: ["browse-dir path must be a string"] };
  }
  const dir = requested ?? "";
  if (dir.length > BROWSE_PATH_MAX) {
    return { ok: false, errors: [`browse-dir path is longer than ${BROWSE_PATH_MAX} characters`] };
  }
  if (dir !== "" && (dir.includes("\0") || !path.isAbsolute(dir))) {
    return { ok: false, errors: ["browse-dir path must be absolute"] };
  }
  try {
    const listing = await listDir(dir);
    return {
      ok: true,
      path: listing.path,
      ...(listing.parent ? { parent: listing.parent } : {}),
      home: listing.home,
      entries: listing.entries,
    };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    const message = formatErrorMessage(error);
    return code === "ENOENT" || code === "ENOTDIR" || BROWSE_MISSING_RE.test(message)
      ? { ok: false, errors: [message], missing: true }
      : { ok: false, errors: [message] };
  }
}
