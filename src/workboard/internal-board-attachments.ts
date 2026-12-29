// Durable, owner-only attachment storage and validation for ClawSquads' internal board adapter.
// Enforces the same path, UTF-8, size (256 KiB), and SHA-256 invariants as OpenClaw Workboard handoffs.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import type { BoardAttachmentContent, BoardAttachmentRecord, WorkboardCardRecord } from "../host/host-port.js";
import { atomicWrite } from "../memory/fact-file.js";
import { asRecord } from "../values.js";

export const MAX_ATTACHMENT_BYTES = 256 * 1024;
export const MAX_FILE_NAME_CHARS = 240;
export const SAFE_ATTACHMENT_ID_RE = /^att_[a-f0-9]{16,32}$/;

const OWNER_ONLY = { mode: 0o600, dirMode: 0o700 } as const;
const ATTACHMENTS_DIR = "attachments";

function attachmentsDir(boardsDir: string): string {
  return path.join(boardsDir, ATTACHMENTS_DIR);
}

function attachmentFilePath(boardsDir: string, id: string): string {
  return path.join(attachmentsDir(boardsDir), `${id}.json`);
}

export function validateAttachmentFileName(fileName: string): string | undefined {
  if (!fileName || fileName.length > MAX_FILE_NAME_CHARS) {
    return `Attachment fileName must be between 1 and ${MAX_FILE_NAME_CHARS} characters.`;
  }
  if (/[:\\\u0000-\u001f\u007f]/.test(fileName)) {
    return `Attachment fileName ${JSON.stringify(fileName)} contains invalid characters.`;
  }
  if (fileName.startsWith("/") || fileName.endsWith("/")) {
    return `Attachment fileName ${JSON.stringify(fileName)} must be a relative path without leading or trailing slashes.`;
  }
  if (fileName.split("/").some((part) => !part || part.startsWith("."))) {
    return `Attachment fileName ${JSON.stringify(fileName)} must not contain empty or dot-prefixed path segments.`;
  }
  return undefined;
}

export function validateTextAttachmentBase64(
  contentBase64: string,
): { ok: true; byteSize: number; sha256: string } | { ok: false; error: string } {
  if (typeof contentBase64 !== "string" || !contentBase64.length) {
    return { ok: false, error: "Expected a non-empty text attachment." };
  }
  const bytes = Buffer.from(contentBase64, "base64");
  if (!bytes.length || bytes.length > MAX_ATTACHMENT_BYTES) {
    return { ok: false, error: `Text attachment must be between 1 and ${MAX_ATTACHMENT_BYTES} bytes.` };
  }
  if (bytes.toString("base64") !== contentBase64 || bytes.includes(0)) {
    return { ok: false, error: "Expected a valid base64-encoded UTF-8 text attachment." };
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, error: "Expected a valid UTF-8 text attachment." };
  }
  return {
    ok: true,
    byteSize: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

export async function saveInternalAttachment(
  boardsDir: string,
  attachment: BoardAttachmentRecord,
  contentBase64: string,
): Promise<void> {
  if (!SAFE_ATTACHMENT_ID_RE.test(attachment.id)) {
    throw new Error(`Invalid internal attachment id: ${JSON.stringify(attachment.id)}`);
  }
  const payload: BoardAttachmentContent = { attachment, contentBase64 };
  await atomicWrite(attachmentFilePath(boardsDir, attachment.id), `${JSON.stringify(payload)}\n`, OWNER_ONLY);
}

export async function removeInternalAttachment(boardsDir: string, id: string): Promise<void> {
  if (!SAFE_ATTACHMENT_ID_RE.test(id)) return;
  await fs.rm(attachmentFilePath(boardsDir, id), { force: true }).catch(() => undefined);
}

export async function loadInternalAttachment(
  boardsDir: string,
  id: string,
): Promise<BoardAttachmentContent | undefined> {
  if (!SAFE_ATTACHMENT_ID_RE.test(id)) return undefined;
  try {
    const raw = JSON.parse(await fs.readFile(attachmentFilePath(boardsDir, id), "utf8")) as BoardAttachmentContent;
    return raw?.attachment?.id === id && typeof raw.contentBase64 === "string" ? raw : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function validateHttpsArtifactUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) {
      return { ok: false, error: "Artifact reference url must be an https URL with no user name or password." };
    }
    return { ok: true, url: url.href };
  } catch {
    return { ok: false, error: "Artifact reference url must be a valid https URL." };
  }
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0) : [];
}

/** Checks required handoff outputs recorded on `card.metadata.automation` against fresh attachments/artifacts. */
export function missingRequiredOutputs(card: WorkboardCardRecord, attemptStartedAt: number): string[] {
  const meta = asRecord(card.metadata);
  const automation = asRecord(meta?.automation);
  const requiredText = stringArray(automation?.requiredOutputs);
  const requiredRefs = stringArray(automation?.requiredReferences);
  if (!requiredText.length && !requiredRefs.length) return [];

  const attachments = Array.isArray(meta?.attachments) ? meta.attachments : [];
  const artifacts = Array.isArray(meta?.artifacts) ? meta.artifacts : [];
  const missing: string[] = [];

  for (const name of requiredText) {
    const found = attachments.some((entry) => {
      const a = asRecord(entry);
      return a?.cardId === card.id && a?.fileName === name && typeof a?.id === "string" && a.id.length > 0 &&
        typeof a.createdAt === "number" && Number.isSafeInteger(a.createdAt) && a.createdAt >= attemptStartedAt;
    });
    if (!found) missing.push(name);
  }
  for (const name of requiredRefs) {
    const found = artifacts.some((entry) => {
      const r = asRecord(entry);
      return r?.path === name && typeof r.url === "string" && validateHttpsArtifactUrl(r.url).ok &&
        typeof r.createdAt === "number" && Number.isSafeInteger(r.createdAt) && r.createdAt >= attemptStartedAt;
    });
    if (!found) missing.push(name);
  }
  return missing;
}
