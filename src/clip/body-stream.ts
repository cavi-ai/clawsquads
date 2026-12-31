// Reads a clip request piece by piece: each file's data is decoded as it arrives, and the text around the files is parsed at the end.

import type { Failure } from "../values.js";

export type ClipBodyLimits = { maxBodyBytes: number; maxFileBytes: number; maxFiles: number; maxTextBytes: number };
export type ClipBodyRead = { ok: true; body: unknown } | (Failure & { status: 400 | 413 });

type Refusal = Extract<ClipBodyRead, { ok: false }>;
type Frame = { object: boolean; files: boolean; key: string | undefined; expectKey: boolean; index: number };
type FileData = { index: number; bytes: ClipBytes; carry: string; padding: number; escape: number; hex: string };

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const KEY_MAX_BYTES = 48;
const NOT_BASE64_RE = /[^A-Za-z0-9+/]/;
const HEX4_RE = /^[0-9A-Fa-f]{4}$/;
const TOO_LARGE: Refusal = { ok: false, status: 413, errors: ["body is over the size limit"] };

const notBase64 = (file: FileData): Refusal => ({ ok: false, status: 400, errors: [`files[${file.index}].base64 is not valid base64`] });

/** Retain fixed-size chunks even when the sender splits the request into tiny pieces. */
class ClipBytes {
  private readonly full: Buffer[] = [];
  private tail: Buffer | undefined;
  private used = 0;
  length = 0;

  append(bytes: Buffer): void {
    this.length += bytes.length;
    let offset = 0;
    while (offset < bytes.length) {
      this.tail ??= Buffer.allocUnsafe(64 * 1024);
      const copied = bytes.copy(this.tail, this.used, offset);
      offset += copied;
      this.used += copied;
      if (this.used === this.tail.length) {
        this.full.push(this.tail);
        this.tail = undefined;
        this.used = 0;
      }
    }
  }

  toBuffer(): Buffer {
    const chunks = this.tail ? [...this.full, this.tail.subarray(0, this.used)] : this.full;
    return Buffer.concat(chunks, this.length);
  }
}

/** Follows the JSON far enough to tell the base64 string of each entry of the top-level files array from every other string. */
function clipBodyScan(limits: ClipBodyLimits) {
  let mode: "out" | "key" | "text" | "data" = "out";
  let escaped = false;
  let depth = 0;
  const frames: Frame[] = [];
  let keyBytes: number[] = [];
  const text = new ClipBytes();
  let decoded = new Map<number, Buffer>();
  let file: FileData | undefined;

  const frame = (): Frame | undefined => (depth >= 1 && depth <= 3 ? frames[depth - 1] : undefined);

  function keep(chunk: Buffer, from: number, to: number): Refusal | undefined {
    if (to <= from) return undefined;
    if (text.length + to - from > limits.maxTextBytes) return TOO_LARGE;
    text.append(chunk.subarray(from, to));
    return undefined;
  }

  function add(current: FileData, bytes: Buffer): Refusal | undefined {
    if (current.bytes.length + bytes.length > limits.maxFileBytes) {
      return { ok: false, status: 413, errors: [`files[${current.index}] is over the ${Math.round(limits.maxFileBytes / 1_048_576)} MB limit`] };
    }
    current.bytes.append(bytes);
    return undefined;
  }

  function decode(current: FileData, chars: string): Refusal | undefined {
    const all = current.carry + chars;
    const whole = all.length - (all.length % 4);
    current.carry = all.slice(whole);
    return whole ? add(current, Buffer.from(all.slice(0, whole), "base64")) : undefined;
  }

  /** One run of a file's data: plain base64 goes straight to the decoder, an escape or padding is read a character at a time. */
  function data(current: FileData, run: string): Refusal | undefined {
    let rest = run;
    if (current.escape === 0 && current.padding === 0) {
      const odd = run.search(NOT_BASE64_RE);
      const refused = decode(current, odd === -1 ? run : run.slice(0, odd));
      if (refused || odd === -1) return refused;
      rest = run.slice(odd);
    }
    let plain = "";
    for (const sent of rest) {
      let char = sent;
      if (current.escape === 1) {
        if (sent === "u") {
          current.escape = 2;
          current.hex = "";
          continue;
        }
        if (sent !== "/") return notBase64(current);
        current.escape = 0;
      } else if (current.escape > 1) {
        current.hex += sent;
        current.escape += 1;
        if (current.escape < 6) continue;
        if (!HEX4_RE.test(current.hex)) return notBase64(current);
        current.escape = 0;
        char = String.fromCharCode(Number.parseInt(current.hex, 16));
      } else if (sent === "\\") {
        current.escape = 1;
        continue;
      }
      if (char === "=") {
        current.padding += 1;
        if (current.padding > 2) return notBase64(current);
      } else if (current.padding > 0 || NOT_BASE64_RE.test(char)) return notBase64(current);
      else plain += char;
    }
    return decode(current, plain);
  }

  function endFile(current: FileData): Refusal | undefined {
    if (current.escape !== 0 || (current.padding > 0 && (current.carry.length + current.padding) % 4 !== 0)) {
      return notBase64(current);
    }
    const refused = current.carry ? add(current, Buffer.from(current.carry, "base64")) : undefined;
    if (refused) return refused;
    decoded.set(current.index, current.bytes.toBuffer());
    file = undefined;
    return undefined;
  }

  function endKey(): void {
    const top = frame();
    if (!top) return;
    top.key = undefined;
    if (keyBytes.length > KEY_MAX_BYTES) return;
    try {
      const key: unknown = JSON.parse(`"${Buffer.from(keyBytes).toString("utf8")}"`);
      if (typeof key === "string") top.key = key;
    } catch {
      // Not a JSON string: the whole text fails the same way at the end.
      return;
    }
    // A repeated files key replaces the earlier one, as it does in JSON.parse.
    if (depth === 1 && top.key === "files") decoded = new Map();
  }

  function open(object: boolean): void {
    depth += 1;
    if (depth > 3) return;
    const parent = depth === 2 ? frames[0] : undefined;
    const files = !object && parent !== undefined && parent.object && !parent.expectKey && parent.key === "files";
    frames[depth - 1] = { object, files, key: undefined, expectKey: object, index: 0 };
  }

  function take(chunk: Buffer): Refusal | undefined {
    let from = 0;
    let at = 0;
    while (at < chunk.length) {
      if (mode === "data" && file) {
        const quote = chunk.indexOf(QUOTE, at);
        const end = quote === -1 ? chunk.length : quote;
        const refused = data(file, chunk.toString("latin1", at, end)) ?? (quote === -1 ? undefined : endFile(file));
        if (refused) return refused;
        from = end;
        at = end;
        if (quote !== -1) {
          mode = "out";
          at += 1;
        }
        continue;
      }
      const byte = chunk[at]!;
      at += 1;
      if (mode !== "out") {
        if (mode === "key" && keyBytes.length <= KEY_MAX_BYTES && (escaped || byte !== QUOTE)) keyBytes.push(byte);
        if (escaped) escaped = false;
        else if (byte === BACKSLASH) escaped = true;
        else if (byte === QUOTE) {
          if (mode === "key") endKey();
          mode = "out";
        }
        continue;
      }
      const top = frame();
      if (byte === QUOTE) {
        if (top?.object && top.expectKey) {
          mode = "key";
          keyBytes = [];
        } else if (depth === 3 && top?.object && top.key === "base64" && frames[1]!.files) {
          // The text keeps an empty string where the data was.
          const refused = keep(chunk, from, at);
          if (refused) return refused;
          from = at;
          mode = "data";
          file = { index: frames[1]!.index, bytes: new ClipBytes(), carry: "", padding: 0, escape: 0, hex: "" };
        } else mode = "text";
      } else if (byte === 0x7b || byte === 0x5b) open(byte === 0x7b);
      else if (byte === 0x7d || byte === 0x5d) depth = Math.max(0, depth - 1);
      else if (byte === 0x3a && top?.object) top.expectKey = false;
      else if (byte === 0x2c && top?.object) top.expectKey = true;
      else if (byte === 0x2c && top) {
        top.index += 1;
        if (top.files && top.index >= limits.maxFiles) return { ok: false, status: 413, errors: [`files allows at most ${limits.maxFiles} files`] };
      }
    }
    return keep(chunk, from, chunk.length);
  }

  function finish(): ClipBodyRead {
    let body: unknown;
    try {
      body = JSON.parse(text.toBuffer().toString("utf8"));
    } catch {
      // The text around the files is not JSON.
      return { ok: false, status: 400, errors: ["body is not JSON"] };
    }
    const files = body && typeof body === "object" && !Array.isArray(body) ? (body as { files?: unknown }).files : undefined;
    if (Array.isArray(files)) {
      for (const [index, bytes] of decoded) {
        const entry = files[index] as { base64?: unknown } | null;
        if (entry && typeof entry === "object" && entry.base64 === "") entry.base64 = bytes;
      }
    }
    return { ok: true, body };
  }

  return { take, finish };
}

/** Each files[n].base64 of the body comes back as the decoded bytes; every other value is what JSON.parse gives. */
export async function readClipBody(pieces: AsyncIterable<Buffer | Uint8Array | string>, limits: ClipBodyLimits): Promise<ClipBodyRead> {
  let scan: ReturnType<typeof clipBodyScan> | undefined = clipBodyScan(limits);
  let size = 0;
  let refused: Refusal | undefined;
  for await (const piece of pieces) {
    const chunk = Buffer.isBuffer(piece) ? piece : Buffer.from(piece);
    size += chunk.length;
    if (size > limits.maxBodyBytes) return refused ?? TOO_LARGE;
    // After a refusal the rest is taken off the connection and dropped, so the answer still reaches the sender.
    if (scan) {
      refused = scan.take(chunk);
      if (refused) scan = undefined;
    }
  }
  return scan?.finish() ?? refused!;
}
