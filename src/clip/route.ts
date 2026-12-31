// POST/GET /plugins/clawsquads/clip: saves a page clip into a squad's shared folder and, unless
// told not to, hands it to the librarian (else the coordinator) as a Workboard card.

import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { SquadManifest } from "../manifest/squad-manifest.js";
import type { SquadRegistry } from "../squad/squad-registry.js";
import { readClipBody } from "./body-stream.js";
import { CLIP_MAX_FILES, CLIP_MAX_FILE_BYTES, CLIP_MAX_MARKDOWN_BYTES, parseClipBody } from "./markdown.js";
import { suggestClipRouting } from "./sanitize-and-route.js";
import { ClipDocumentTooLargeError, saveClip, type ClipAssign } from "./storage.js";
import { fail, handlerError } from "../values.js";

export const CLIP_PATH = "/plugins/clawsquads/clip";

/** Room for every allowed file as base64, the markdown and the JSON around them. */
export const CLIP_MAX_BODY_BYTES = CLIP_MAX_FILES * Math.ceil((CLIP_MAX_FILE_BYTES * 4) / 3) + 2 * CLIP_MAX_MARKDOWN_BYTES + 262_144;
/** Room for the text around the files: the markdown and the selection with every character escaped, and the other fields. */
export const CLIP_MAX_TEXT_BYTES = 6 * 2 * CLIP_MAX_MARKDOWN_BYTES + 262_144;

export type ClipRouteDeps = {
  registry: SquadRegistry;
  assign: ClipAssign;
  onWritten?: (manifest: SquadManifest) => void;
  /** Receives the raw message of a save that threw; the reply carries one plain sentence. */
  warn?: (message: string) => void;
  now?: () => Date;
};

function send(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
  return true;
}

export function createClipHandler(deps: ClipRouteDeps) {
  const now = deps.now ?? (() => new Date());
  return async (req: IncomingMessage, res: ServerResponse): Promise<true> => {
    if (req.method === "GET") {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.searchParams.get("squads") !== "1") return send(res, 400, fail("GET needs squads=1"));
      const squads = deps.registry.list().filter((e) => e.manifest).map((e) => ({ id: e.id, name: e.manifest!.name }));
      return send(res, 200, squads);
    }
    if (req.method !== "POST") return send(res, 405, fail("POST only"));

    // A body declared over the limit is refused before any of it is read.
    if (Number(req.headers["content-length"]) > CLIP_MAX_BODY_BYTES) {
      res.shouldKeepAlive = false;
      return send(res, 413, fail("body is over the size limit"));
    }
    const read = await readClipBody(req.iterator({ destroyOnReturn: false }), { maxBodyBytes: CLIP_MAX_BODY_BYTES, maxFileBytes: CLIP_MAX_FILE_BYTES, maxFiles: CLIP_MAX_FILES, maxTextBytes: CLIP_MAX_TEXT_BYTES });
    if (!read.ok) {
      // At the total limit the reader stops before the request ends. Close after flushing the 413.
      if (!req.readableEnded) res.shouldKeepAlive = false;
      return send(res, read.status, fail(...read.errors));
    }
    const { body } = read;
    const request = body as { squad?: unknown; autoRoute?: unknown } | null;
    const squadId = typeof request?.squad === "string" ? request.squad.trim() : "";
    const entry = squadId ? deps.registry.get(squadId) : undefined;
    const autoRoute = squadId === "auto" && (request?.autoRoute === true || !entry);
    if (squadId && !autoRoute && !entry?.manifest) return send(res, 404, fail(`unknown squad ${squadId}`));
    const parsed = parseClipBody(body);
    if (!parsed.ok) return send(res, parsed.status, fail(...parsed.errors));
    const { clip } = parsed;
    const allManifests = deps.registry.list().flatMap((item) => (item.manifest ? [item.manifest] : []));
    const routing = suggestClipRouting(
      allManifests,
      { title: clip.title, url: clip.url, tags: clip.tags, markdown: clip.markdown, sourceKind: clip.sourceKind ?? "web" },
      autoRoute ? undefined : { explicitIngestSquadId: entry!.manifest!.id },
    );
    const manifest = autoRoute
      ? (routing ? deps.registry.get(routing.ingestSquadId)?.manifest : undefined)
      : entry!.manifest!;
    if (!manifest) return send(res, 404, fail("no squads available for clip routing"));

    try {
      const written = await saveClip(manifest, clip, now(), deps.assign, deps.onWritten, routing?.suggestedTarget);
      if (written.existing) return send(res, 200, {
        ok: true, existing: true, path: written.path, relPath: written.relPath,
        ...(written.card ? { card: written.card } : {}),
        ...(written.cardReason ? { cardReason: written.cardReason } : {}),
      });
      return send(res, 200, {
        ok: true,
        path: written.path,
        relPath: written.relPath,
        mediaSaved: written.mediaSaved,
        card: written.card,
        ...(written.cardReason ? { cardReason: written.cardReason } : {}),
        ...(clip.sourceKind ? { sourceKind: clip.sourceKind } : {}),
        canonicalUrl: clip.url,
        routedSquad: manifest.id,
        ...(routing?.suggestedTarget ? { suggestedTarget: routing.suggestedTarget } : {}),
      });
    } catch (error) {
      if (error instanceof ClipDocumentTooLargeError) return send(res, 413, fail(error.message));
      deps.warn?.(`clawsquads: The clip was not saved: ${formatErrorMessage(error)}`);
      return send(res, 500, fail(handlerError("The clip was not saved", error)));
    }
  };
}
