import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { IncomingMessage, ServerResponse } from "node:http";

import { asRecord, fail, handlerError } from "../../values.js";

/** What a refusal says when the page's read token or nonce is no longer valid. */
export const SESSION_EXPIRED = "session expired, reload the tab";

export function corsFor(req: IncomingMessage): Record<string, string> {
  return req.headers.origin === "null"
    ? {
        "access-control-allow-origin": "null",
        vary: "Origin",
        "access-control-allow-methods": "POST, OPTIONS",
        "access-control-allow-headers": "content-type",
      }
    : {};
}

/** The headers a GET answer needs for the plugin frame (opaque `Origin: null`) to be allowed to read it.
 * Every answer the panel itself produces for a read, success or refusal, carries them: a response
 * without them reaches the page as an opaque network failure instead of a status it can render. */
export function readCorsFor(req: IncomingMessage): Record<string, string> {
  return req.headers.origin === "null"
    ? { "access-control-allow-origin": "null", "access-control-allow-credentials": "true", vary: "Origin" }
    : {};
}

/** The refusal for a read whose token is missing or no longer valid. Carries the CORS headers so the
 * frame sees `401 {code:"token"}` and can tell the operator to reload; the body holds no data. */
export function denyRead(req: IncomingMessage, res: ServerResponse): true {
  res.writeHead(401, { ...readCorsFor(req), "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify({ ...fail(SESSION_EXPIRED), code: "token" }));
  return true;
}

/** The refusal for a POST whose nonce is missing, spent or expired. Fresh nonces are only minted
 * by a gateway-authenticated GET (`?snapshot=1&token=...`), which `post()` triggers once on 401. */
export function denyNonce(res: ServerResponse, cors: Record<string, string>): true {
  json(res, 401, cors, { ...fail(SESSION_EXPIRED), code: "nonce" });
  return true;
}

/** Reads the body, refusing (returning `undefined`) once it exceeds `max` bytes. */
export async function readBody(req: IncomingMessage, max: number): Promise<string | undefined> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const b = Buffer.from(chunk as Buffer);
    size += b.length;
    if (size > max) return undefined;
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function json(res: ServerResponse, status: number, headers: Record<string, string>, body: unknown): void {
  res.writeHead(status, { ...headers, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** Answers 500 with one plain sentence for the tab and sends the raw failure to the log; `extra` rides in the body. */
export function answerFailure(
  res: ServerResponse,
  cors: Record<string, string>,
  warn: (message: string) => void,
  what: string,
  error: unknown,
  extra: Record<string, unknown> = {},
): true {
  warn(`clawsquads: ${what}: ${formatErrorMessage(error)}`);
  json(res, 500, cors, { ...fail(handlerError(what, error)), ...extra });
  return true;
}

/**
 * What every panel POST route does before its own work: answers the CORS preflight, and refuses a
 * method other than POST, a body over `max` bytes and a body that is not a JSON object. Returns the
 * body with the CORS headers the route's own answers carry, or undefined once it has answered. It
 * never reads the nonce, so a refusal here spends nothing.
 */
export async function readPanelPost<T extends Record<string, unknown>>(
  req: IncomingMessage,
  res: ServerResponse,
  max: number,
): Promise<{ cors: Record<string, string>; body: T } | undefined> {
  const cors = corsFor(req);
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return undefined;
  }
  if (req.method !== "POST") {
    json(res, 405, cors, fail("POST only"));
    return undefined;
  }
  const raw = await readBody(req, max);
  if (raw === undefined) {
    json(res, 413, cors, fail("body too large"));
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    json(res, 400, cors, fail("body is not JSON"));
    return undefined;
  }
  const body = asRecord(parsed);
  if (!body) {
    json(res, 400, cors, fail("body is not a JSON object"));
    return undefined;
  }
  return { cors, body: body as T };
}
