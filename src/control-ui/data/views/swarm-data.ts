// Reads synced Swarm runs from `<sharedDir>/swarms/<runId>/` and serves path-jailed screenshots.
// Exposes only safe captions and run-bound references to validated screenshots.
import { createHmac, randomBytes } from "node:crypto";
import path from "node:path";
import { safeEqualSecret } from "openclaw/plugin-sdk/security-runtime";
import { memberFolder, type MemberFolder } from "../../../host/member/member-folder.js";
import type { SquadManifest } from "../../../manifest/squad-manifest.js";
import { hasSecretSegment, isInside } from "../../../swarm/swarm-paths.js";
import type { SwarmStatus } from "../../../swarm/swarm-board.js";
import { SWARM_PLAN_SCHEMA } from "../../../swarm/swarm-plan.js";
import { readSquadSwarmState, swarmSyncIssue, SWARM_FILES, SWARM_STATE_SCHEMA, type SwarmRunState } from "../../../swarm/swarm-sync.js";
import { fail, type Failure } from "../../../values.js";

export type { SwarmStatus };

export type SwarmTask = {
  id: string;
  title: string;
  thread?: string;
  owner?: string;
  status: SwarmStatus;
};

export type SwarmThread = {
  id: string;
  title: string;
  summary?: string;
  owner?: string;
  status: SwarmStatus;
  totalTasks: number;
  doneTasks: number;
  blockedTasks: number;
  workingTasks: number;
  progress: number;
  tasks: SwarmTask[];
};

export type SwarmWorker = {
  name: string;
  role?: string;
  model?: string;
  workspace: string;
  status: SwarmStatus;
  lastSeq?: number;
  lastActiveAt?: string;
};

export type SwarmShotRef = {
  id: string;
  file: string;
  caption: string;
  url: string;
  seq: number;
  agent: string;
  time?: string;
  available: boolean;
};

export type SwarmBoardEvent = {
  seq: number;
  agent: string;
  text: string;
  kind?: "initialization";
  time?: string;
  mentions: string[];
  statusTag: "done" | "blocked" | null;
  shots: Array<{ id: string; caption: string; url: string; available: boolean }>;
};

export type SwarmRunSummary = {
  runId: string;
  goal: string;
  createdAt?: string;
  updatedAt: number;
};

export type SwarmRunDetail = {
  runId: string;
  canSync: boolean;
  syncIssue?: string;
  schema?: typeof SWARM_PLAN_SCHEMA;
  goal: string;
  engine: string;
  lead?: string;
  createdAt?: string;
  syncedAt?: string;
  threads: SwarmThread[];
  workers: SwarmWorker[];
  events: SwarmBoardEvent[];
  screenshots: SwarmShotRef[];
  summary: {
    threadsTotal: number;
    threadsDone: number;
    threadsBlocked: number;
    workersWorking: number;
    workersDone: number;
    workersBlocked: number;
    eventCount: number;
    shotCount: number;
  };
};

export type SwarmOverview = {
  ok: true;
  runs: SwarmRunSummary[];
  active: SwarmRunDetail | null;
  issue?: string;
};

export type SwarmShotReadResult =
  | { ok: true; mime: string; body: Buffer }
  | (Failure & { status: 400 | 404 });

export const SWARM_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export const SWARM_MAX_SHOT_BYTES = 8 * 1024 * 1024;
const SWARM_MAX_JSON_BYTES = 1024 * 1024;
const SWARM_SEGMENT_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const SWARM_SHOT_FILE_RE = /^[a-z0-9][a-z0-9._-]{0,191}\.(png|jpe?g|webp|gif)$/i;
const MENTION_RE = /@([a-z0-9][a-z0-9_-]{0,47})/gi;
const SCREENSHOT_LINE_RE = /^\s*(?:[-*]\s*)?Screenshot:\s*([^|\r\n]+?)(?:\s*\|\s*([^\r\n]+))?\s*$/gim;
const HOST_PATH_RE = /(?:^|\s)((?:\/[a-zA-Z0-9._-]+){2,}|[A-Za-z]:\\[^\s]+)/g;

export function isValidSwarmSegment(value: string): boolean {
  if (!value || value.includes("..") || value.includes("/") || value.includes("\\") || value.includes("\0")) {
    return false;
  }
  return SWARM_SEGMENT_RE.test(value);
}

export function isValidSwarmShotFile(file: string): boolean {
  if (!file || file.includes("..") || file.includes("/") || file.includes("\\") || file.includes("\0")) {
    return false;
  }
  if (!SWARM_SHOT_FILE_RE.test(file)) return false;
  return Object.prototype.hasOwnProperty.call(SWARM_MIME_BY_EXT, path.extname(file).toLowerCase());
}

// Authenticate the exact relative path from a checked board entry. This avoids
// replaying the transcript on every image request, and gives no browsing access
// to other files under the shared mount. The panel read token is still required.
const shotKey = randomBytes(32);
function shotSignature(sharedDir: string, runId: string, encoded: string) {
  return createHmac("sha256", shotKey).update(JSON.stringify([sharedDir, runId, encoded])).digest("base64url");
}

export function parseSwarmShotParam(raw: string, sharedDir: string): { runId: string; file: string } | null {
  const match = /^([^/]+)\/([\w-]{1,5500})\.([\w-]{43})$/.exec(raw);
  if (!match || !isValidSwarmSegment(match[1]!)) return null;
  const runId = match[1]!, encoded = match[2]!, signature = match[3]!;
  if (!safeEqualSecret(signature, shotSignature(sharedDir, runId, encoded))) return null;
  return { runId, file: Buffer.from(encoded, "base64url").toString("utf8") };
}

export function normalizeSwarmStatus(raw: unknown): SwarmStatus {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (value === "done" || value === "completed" || value === "complete" || value === "finished") return "done";
  if (value === "blocked" || value === "failed" || value === "error" || value === "stalled") return "blocked";
  if (value === "working" || value === "running" || value === "active" || value === "in_progress" || value === "in-progress") {
    return "working";
  }
  return "waiting";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** Strips absolute host paths from display prose so raw filesystem locations never leak onto primary surfaces. */
export function sanitizeSwarmText(text: string): string {
  return text.replace(HOST_PATH_RE, (match, candidate: string) => {
    const leading = match.startsWith(" ") ? " " : "";
    if (candidate.startsWith("/")) {
      const base = path.posix.basename(candidate);
      return leading + (base && base !== "/" ? base : "file");
    }
    const base = path.win32.basename(candidate);
    return leading + (base || "file");
  }).replace(/\s{2,}/g, " ").trim();
}

function extractMentions(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  MENTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_RE.exec(text)) !== null) {
    const name = match[1]!;
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

function extractStatusTag(text: string): "done" | "blocked" | null {
  if (/\[blocked\]/i.test(text)) return "blocked";
  if (/\[done\]/i.test(text)) return "done";
  return null;
}

function stripStatusTag(text: string): string {
  return text.replace(/^\s*(?:\[(?:done|blocked)\]\s*)+/i, "").trim();
}

function captionFromFile(file: string): string {
  const stem = file.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim();
  return stem ? stem.charAt(0).toUpperCase() + stem.slice(1) : "Captured view";
}

export type ParsedScreenshotLine = {
  file: string;
  caption: string;
};

export function extractScreenshotLines(text: string): { cleanText: string; shots: ParsedScreenshotLine[] } {
  const shots: ParsedScreenshotLine[] = [];
  SCREENSHOT_LINE_RE.lastIndex = 0;
  const stripped = text.replace(SCREENSHOT_LINE_RE, (_full, rawPath: string, rawCaption?: string) => {
    const trimmedPath = rawPath.trim();
    const segments = trimmedPath.split("/");
    const base = segments.pop()!;
    if (isValidSwarmShotFile(base) && segments.every(isValidSwarmSegment) && !hasSecretSegment(trimmedPath)) {
      const caption = rawCaption ? sanitizeSwarmText(rawCaption) : captionFromFile(base);
      shots.push({ file: trimmedPath, caption: caption || captionFromFile(base) });
    }
    return "";
  });
  return { cleanText: sanitizeSwarmText(stripped), shots };
}

function shortModelLabel(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const slash = raw.lastIndexOf("/");
  return slash >= 0 ? raw.slice(slash + 1) : raw;
}

async function readSwarmJson(folder: MemberFolder, relativePath: string): Promise<Record<string, unknown> | null> {
  try {
    return asRecord(JSON.parse(await folder.readText(relativePath, { maxBytes: SWARM_MAX_JSON_BYTES })));
  } catch {
    return null;
  }
}

async function availableShot(folder: MemberFolder, file: string): Promise<boolean> {
  const stat = await folder.stat(file).catch(() => undefined);
  return Boolean(stat?.isFile && !stat.isSymbolicLink && stat.nlink === 1 && stat.size <= SWARM_MAX_SHOT_BYTES);
}

function buildSwarmShotUrl(sharedDir: string, runId: string, file: string): string {
  const encoded = Buffer.from(file).toString("base64url");
  return `?swarmShot=${runId}/${encoded}.${shotSignature(sharedDir, runId, encoded)}`;
}

function projectSwarmState(state: SwarmRunState): { workers: SwarmWorker[]; threads: SwarmThread[] } {
  const roster = new Map(state.rosterWorkers.map((worker) => [worker.name, worker]));
  const times = new Map(state.feed.filter((entry) => entry.kind !== "initialization" && entry.time).map((entry) => [entry.agent, entry.time]));
  const workers = state.workers.map((worker): SwarmWorker => {
    const details = roster.get(worker.name);
    const role = details?.role && sanitizeSwarmText(details.role);
    const model = shortModelLabel(details?.model);
    const lastActiveAt = times.get(worker.name);
    return {
      name: worker.name,
      ...(role ? { role } : {}),
      ...(model ? { model } : {}),
      workspace: details?.workspace ?? "inherit",
      status: worker.status,
      ...(worker.lastSeq !== undefined ? { lastSeq: worker.lastSeq } : {}),
      ...(lastActiveAt ? { lastActiveAt } : {}),
    };
  });
  const threads = state.threads.map((thread): SwarmThread => {
    const tasks = state.steps.filter((step) => step.thread === thread.id).map((step) => ({
      id: step.id,
      title: sanitizeSwarmText(step.title),
      thread: step.thread,
      owner: step.worker,
      status: step.status,
    }));
    return {
      id: thread.id,
      title: sanitizeSwarmText(thread.title),
      summary: sanitizeSwarmText(thread.goal),
      status: thread.status,
      totalTasks: thread.total,
      doneTasks: thread.done,
      blockedTasks: tasks.filter((task) => task.status === "blocked").length,
      workingTasks: tasks.filter((task) => task.status === "working").length,
      progress: thread.total ? Math.round((thread.done / thread.total) * 100) : 0,
      tasks,
    };
  });
  return { workers, threads };
}

async function readSingleRun(folder: MemberFolder, manifest: SquadManifest, runId: string, synced?: SwarmRunState): Promise<SwarmRunDetail | undefined> {
  const runDir = `swarms/${runId}`;
  const canonical = synced?.runId === runId ? { ok: true as const, state: synced } : await readSquadSwarmState(manifest, runId);
  if (!canonical.ok) return;
  const state = canonical.state;

  // Canonical captures come from the validated, full transcript. The compact
  // feed is only the most recent window, and sequence numbers can repeat.
  const events: SwarmBoardEvent[] = state.feed.map(entry => {
    const cleanText = sanitizeSwarmText(entry.text.replace(SCREENSHOT_LINE_RE, ""));
    return {
      seq: entry.seq,
      agent: entry.agent,
      text: stripStatusTag(cleanText),
      ...(entry.kind ? { kind: entry.kind } : {}),
      ...(entry.time ? { time: entry.time } : {}),
      mentions: extractMentions(cleanText),
      statusTag: extractStatusTag(cleanText),
      shots: [],
    };
  });
  const eventCount = state.eventCount;
  const screenshots: SwarmShotRef[] = [];
  const availability = new Map<string, boolean>();
  for (const capture of state.screenshots) {
    const target = path.resolve(manifest.sharedDir, runDir, capture.path);
    if (!isInside(manifest.sharedDir, target)) continue;
    const file = path.relative(manifest.sharedDir, target);
    if (hasSecretSegment(file) || !Object.hasOwn(SWARM_MIME_BY_EXT, path.extname(file).toLowerCase())) continue;
    if (!availability.has(file)) availability.set(file, await availableShot(folder, file));
    const available = availability.get(file)!;
    const event = events[capture.eventIndex - (eventCount - events.length)];
    const id = `shot-${capture.eventIndex + 1}-${event ? event.shots.length + 1 : screenshots.length + 1}`;
    const caption = sanitizeSwarmText(capture.caption);
    const url = available ? buildSwarmShotUrl(manifest.sharedDir, runId, file) : "";
    screenshots.push({ id, file: path.basename(file), caption, url, seq: capture.seq, agent: capture.agent, time: capture.time, available });
    event?.shots.push({ id, caption, url, available });
  }

  const syncIssue = swarmSyncIssue(manifest, state.plan);
  const details = await canonicalRunDetail(folder, runDir, state);
  const { workers, threads } = details;

  return {
    runId,
    ...details,
    canSync: !syncIssue,
    ...(syncIssue ? { syncIssue } : {}),
    events,
    screenshots,
    summary: {
      threadsTotal: threads.length,
      threadsDone: threads.filter((t) => t.status === "done").length,
      threadsBlocked: threads.filter((t) => t.status === "blocked").length,
      workersWorking: workers.filter((w) => w.status === "working").length,
      workersDone: workers.filter((w) => w.status === "done").length,
      workersBlocked: workers.filter((w) => w.status === "blocked").length,
      eventCount,
      shotCount: screenshots.length,
    },
  };
}

async function canonicalRunDetail(folder: MemberFolder, runDir: string, state: SwarmRunState) {
  const saved = await readSwarmJson(folder, `${runDir}/${SWARM_FILES.state}`);
  return {
    schema: SWARM_PLAN_SCHEMA,
    goal: sanitizeSwarmText(state.goal.line || state.goal.title),
    engine: "acp-swarm",
    lead: state.lead,
    createdAt: state.plan.createdAt,
    syncedAt: saved?.schema === SWARM_STATE_SCHEMA && saved.runId === state.runId ? asString(saved.syncedAt) : undefined,
    ...projectSwarmState(state),
  };
}

async function readRunSummary(folder: MemberFolder, runId: string): Promise<SwarmRunSummary | undefined> {
  const runDir = `swarms/${runId}`;
  const plan = await readSwarmJson(folder, `${runDir}/${SWARM_FILES.plan}`);
  if (!plan || plan.schema !== SWARM_PLAN_SCHEMA || plan.runId !== runId) return;
  const goal = asRecord(plan.goal);
  const name = asString(goal?.line) ?? asString(goal?.title);
  const saved = await folder.stat(`${runDir}/${SWARM_FILES.state}`).catch(() => undefined);
  return {
    runId,
    goal: sanitizeSwarmText(name ?? captionFromFile(runId)),
    createdAt: asString(plan.createdAt),
    updatedAt: saved?.isFile && !saved.isSymbolicLink ? saved.mtimeMs : Date.parse(asString(plan.createdAt) ?? "") || 0,
  };
}

export async function readSwarmOverview(manifest: SquadManifest, requestedRunId?: string | null, synced?: SwarmRunState): Promise<SwarmOverview> {
  let folder: MemberFolder;
  try {
    folder = await memberFolder(manifest.sharedDir);
  } catch {
    return { ok: true, runs: [], active: null };
  }

  const entries = await folder.list("swarms", { withFileTypes: true }).catch(() => []);
  const runs: SwarmRunSummary[] = [];
  const eligible = entries.filter(entry => entry.isDirectory && !entry.isSymbolicLink && isValidSwarmSegment(entry.name));
  // Bound simultaneous plan reads. The picker never needs another run's
  // transcript, workers, screenshot stats or folded state.
  for (let i = 0; i < eligible.length; i += 4) {
    const batch = await Promise.all(eligible.slice(i, i + 4).map(entry => readRunSummary(folder, entry.name)));
    for (const summary of batch) if (summary) runs.push(summary);
  }
  runs.sort((a, b) => b.updatedAt - a.updatedAt || b.runId.localeCompare(a.runId));
  const selected = requestedRunId ? runs.find(r => r.runId === requestedRunId) : runs[0];
  const active = selected ? await readSingleRun(folder, manifest, selected.runId, synced) ?? null : null;
  if (!active && (requestedRunId || selected)) return { ok: true, runs, active, issue: "Could not read the selected Swarm run." };
  return { ok: true, runs, active };
}

export async function readSwarmScreenshot(sharedDir: string, rawShotParam: string): Promise<SwarmShotReadResult> {
  const parsed = parseSwarmShotParam(rawShotParam, sharedDir);
  if (!parsed) return { ...fail("invalid screenshot path"), status: 400 };
  try {
    const folder = await memberFolder(sharedDir);
    const file = parsed.file;
    const body = await folder.readBytes(file, { maxBytes: SWARM_MAX_SHOT_BYTES });
    return { ok: true, mime: SWARM_MIME_BY_EXT[path.extname(file).toLowerCase()]!, body };
  } catch {
    return { ...fail("screenshot not found"), status: 404 };
  }
}
