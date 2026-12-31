// Folds a Swarm board transcript into per-step, per-thread and per-worker status plus the screenshot
// timeline. Pure apart from screenshot path checks, which consult the run directory on disk.
import { failureText } from "../values.js";
import { checkArtifactPath } from "./swarm-paths.js";
import type { SwarmPlan, SwarmWorker } from "./swarm-plan.js";

export type SwarmStatus = "working" | "waiting" | "done" | "blocked";
export type BoardTag = "done" | "blocked";

export type BoardMessage = {
  seq: number;
  agent: string;
  text: string;
  time?: string;
  mentions: string[];
  tag?: BoardTag;
  kind?: "initialization";
};

export type SwarmStepState = {
  id: string;
  title: string;
  worker: string;
  thread: string;
  status: SwarmStatus;
  awaitingVerification: boolean;
  awaitingApproval: boolean;
};
export type SwarmThreadState = { id: string; title: string; goal: string; status: SwarmStatus; done: number; total: number; workers: string[] };
export type SwarmWorkerState = { name: string; kind: string; status: SwarmStatus; steps: string[]; messages: number; lastSeq?: number };
export type SwarmScreenshot = { eventIndex: number; seq: number; agent: string; time?: string; caption: string; path: string };
export type SwarmFeedEntry = BoardMessage;

export type SwarmBoardState = {
  status: SwarmStatus;
  progress: { done: number; total: number };
  threads: SwarmThreadState[];
  workers: SwarmWorkerState[];
  steps: SwarmStepState[];
  feed: SwarmFeedEntry[];
  eventCount: number;
  screenshots: SwarmScreenshot[];
  rejected: { seq: number; line: string; reason: string }[];
  warnings: string[];
};

const MENTION_RE = /(^|[^a-z0-9_-])@([a-z0-9][a-z0-9_-]*)/gi;
const TAG_RE = /\[(done|blocked)\]/i;
const SCREENSHOT_RE = /^\s*Screenshot:\s*(.+?)\s*(?:\|\s*(.*?))?\s*$/i;
const FEED_LIMIT = 200;
const TEXT_LIMIT = 4000;

export function extractMentions(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(MENTION_RE)) found.add(match[2]!.toLowerCase());
  return [...found];
}

function normalizeMessage(raw: unknown, fallbackSeq: number): BoardMessage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  const agentRaw = record.agent ?? record.from ?? record.author ?? record.sender;
  const textRaw = record.text ?? record.message ?? record.content;
  if (typeof agentRaw !== "string" || typeof textRaw !== "string") return undefined;
  const agent = agentRaw.trim().replace(/^@/, "").toLowerCase();
  if (!agent) return undefined;
  const text = textRaw.slice(0, TEXT_LIMIT);
  const seqRaw = record.seq;
  const seq = typeof seqRaw === "number" && Number.isFinite(seqRaw) ? seqRaw : typeof seqRaw === "string" && /^\d+$/.test(seqRaw) ? Number(seqRaw) : fallbackSeq;
  const timeRaw = record.time ?? record.timestamp ?? record.ts;
  const tag = TAG_RE.exec(text)?.[1]?.toLowerCase() as BoardTag | undefined;
  return {
    seq, agent, text,
    ...(typeof timeRaw === "string" && timeRaw ? { time: timeRaw } : {}),
    mentions: extractMentions(text),
    ...(tag ? { tag } : {}),
    ...(record.kind === "initialization" ? { kind: "initialization" } : {}),
  };
}

function flatten(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (value && typeof value === "object" && Array.isArray((value as { messages?: unknown }).messages)) return flatten((value as { messages: unknown[] }).messages);
  return [value];
}

/** Reads `events.jsonl` text: one JSON message, array of messages, or `{messages: [...]}` per line. */
export function parseBoardTranscript(raw: string): { messages: BoardMessage[]; skipped: number } {
  const messages: BoardMessage[] = [];
  let skipped = 0;
  let index = 0;
  const pushAll = (value: unknown) => {
    for (const entry of flatten(value)) {
      index += 1;
      const message = normalizeMessage(entry, index);
      if (message) messages.push(message);
      else skipped += 1;
    }
  };
  const text = raw.trim();
  if (text.startsWith("[") || (text.startsWith("{") && !text.includes("\n"))) {
    try {
      pushAll(JSON.parse(text));
      return { messages: sortMessages(messages), skipped };
    } catch {
      // Not one JSON document; read it line by line instead.
    }
  }
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      pushAll(JSON.parse(line));
    } catch {
      skipped += 1;
    }
  }
  return { messages: sortMessages(messages), skipped };
}

function sortMessages(messages: BoardMessage[]): BoardMessage[] {
  return messages.map((message, order) => ({ message, order })).sort((a, b) => a.message.seq - b.message.seq || a.order - b.order).map((entry) => entry.message);
}

function mentionsStep(text: string, stepId: string): boolean {
  const escaped = stepId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9-])${escaped}([^a-z0-9-]|$)`, "i").test(text);
}

type StepFlags = { explicit: Map<string, SwarmStatus>; workerDone: Set<string>; verified: Set<string> };

function verdictTargets(plan: SwarmPlan, message: BoardMessage, verifier: boolean): string[] {
  const tag = TAG_RE.exec(message.text);
  if (!tag) return [];
  const after = message.text.slice(tag.index + tag[0].length);
  if (TAG_RE.test(after)) return [];
  if (!after.trim() && !verifier) {
    const owned = plan.steps.filter((step) => step.worker === message.agent);
    return owned.length === 1 ? [owned[0]!.id] : [];
  }
  if (message.text.slice(0, tag.index).trim() || !/^[ \t]/.test(after)) return [];
  const body = after.trimStart();
  const target = /^([a-z0-9][a-z0-9-]*)(?=[.,:;!?]?(?:\s|$))/i.exec(body)?.[1]?.toLowerCase();
  const namedStep = target && plan.steps.some((step) => step.id === target);
  // A worker can explicitly report a list of its own completed steps in one handoff.
  // A verifier must address one check at a time, regardless of who owns the other steps.
  const list = !namedStep && !verifier && message.tag === "done"
    ? /^completed ([a-z0-9-]+(?: and [a-z0-9-]+)+)(?: @[a-z0-9_-]+)*[.!]?\s*$/i.exec(body.split("\n", 1)[0]!)?.[1]
    : undefined;
  const ids = list ? list.toLowerCase().split(" and ") : target ? [target] : [];
  const eligible = ids.every((id) => plan.steps.some((step) => {
    if (step.id !== id) return false;
    if (verifier) return Boolean(step.check);
    return step.worker === message.agent || (message.tag === "blocked" && step.launchedBy === `@${message.agent}`);
  }));
  return eligible ? ids : [];
}

function applyVerdict(plan: SwarmPlan, message: BoardMessage, flags: StepFlags, verifier: boolean): void {
  for (const id of verdictTargets(plan, message, verifier)) {
    if (message.tag === "blocked") {
      flags.workerDone.delete(id);
      flags.verified.delete(id);
      flags.explicit.set(id, "blocked");
    } else if (verifier) {
      if (flags.workerDone.has(id)) flags.verified.add(id);
    } else {
      flags.workerDone.add(id);
      flags.verified.delete(id);
      flags.explicit.set(id, "done");
    }
  }
}

function applyProgress(plan: SwarmPlan, message: BoardMessage, flags: StepFlags): void {
  const mine = plan.steps.filter((step) => step.worker === message.agent);
  if (!mine.length) return;
  const named = plan.steps.filter((step) => mentionsStep(message.text, step.id));
  const own = named.filter((step) => step.worker === message.agent);
  for (const step of named.length ? own : mine) {
    if (flags.explicit.get(step.id) === "blocked") {
      flags.explicit.set(step.id, "working");
      flags.workerDone.delete(step.id);
    } else if (!flags.explicit.has(step.id) && (step.needs.every((need) => flags.explicit.get(need) === "done") || own.length)) {
      flags.explicit.set(step.id, "working");
    }
  }
}

function aggregate(statuses: readonly SwarmStatus[]): SwarmStatus {
  if (statuses.includes("blocked")) return "blocked";
  if (statuses.length > 0 && statuses.every((status) => status === "done")) return "done";
  if (statuses.includes("working") || statuses.includes("done")) return "working";
  return "waiting";
}

export function approvalRestrictedSteps(
  steps: readonly { id: string; needs?: readonly string[]; approval?: unknown }[],
): Set<string> {
  const restricted = new Set(steps.filter((step) => Boolean(step.approval)).map((step) => step.id));
  const dependents = new Map<string, string[]>();
  for (const step of steps) {
    for (const need of step.needs ?? []) {
      const downstream = dependents.get(need) ?? [];
      downstream.push(step.id);
      dependents.set(need, downstream);
    }
  }
  for (const id of restricted) {
    for (const downstream of dependents.get(id) ?? []) restricted.add(downstream);
  }
  return restricted;
}

/** An approval is actionable only after every direct and indirect prerequisite is complete. */
export function swarmPrerequisitesComplete(
  steps: readonly { id: string; needs?: readonly string[] }[],
  completed: ReadonlySet<string>,
): (id: string) => boolean {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const readiness = new Map<string, boolean>();
  function ready(id: string): boolean {
    const known = readiness.get(id);
    if (known !== undefined) return known;
    const step = byId.get(id);
    if (!step) return false;
    readiness.set(id, false); // A dependency cycle cannot be ready.
    const result = (step.needs ?? []).every((need) => completed.has(need) && ready(need));
    readiness.set(id, result);
    return result;
  }
  return ready;
}

export type FoldOptions = {
  runDir: string;
  artifactRoots: readonly string[];
  /** Container-visible prefixes a worker may report (`/squad/shot.png`) and the host directory each maps to. */
  mounts?: readonly { from: string; to: string }[];
};

function mapMount(raw: string, mounts: FoldOptions["mounts"]): string {
  const value = raw.trim();
  for (const mount of mounts ?? []) {
    const prefix = mount.from.replace(/\/+$/, "");
    if (value === prefix || value.startsWith(`${prefix}/`)) return `${mount.to.replace(/\/+$/, "")}${value.slice(prefix.length)}`;
  }
  return value;
}

/** The status of every step, thread and worker after replaying the transcript in `seq` order. */
export function foldSwarmBoard(plan: SwarmPlan, workers: readonly Pick<SwarmWorker, "name" | "kind">[], messages: readonly BoardMessage[], options: FoldOptions): SwarmBoardState {
  const gated = new Set(plan.steps.filter((step) => step.check).map((step) => step.id));
  const approvalRestricted = approvalRestrictedSteps(plan.steps);
  const verifierNames = new Set(workers.filter((worker) => worker.kind === "verifier").map((worker) => worker.name));
  const flags: StepFlags = { explicit: new Map(), workerDone: new Set(), verified: new Set() };
  const posted = new Set<string>();
  const counts = new Map<string, { messages: number; lastSeq?: number; tag?: BoardTag }>();
  const warnings: string[] = [];
  const known = new Set([plan.lead, ...workers.map((worker) => worker.name), ...plan.steps.map((step) => step.worker)]);
  const unknown = new Set<string>();
  const screenshots: SwarmScreenshot[] = [];
  const rejected: SwarmBoardState["rejected"] = [];

  for (const [eventIndex, message] of messages.entries()) {
    if (message.kind === "initialization") continue;
    if (!known.has(message.agent)) unknown.add(message.agent);
    const seen = counts.get(message.agent) ?? { messages: 0 };
    counts.set(message.agent, { messages: seen.messages + 1, lastSeq: message.seq, ...(message.tag ? { tag: message.tag } : seen.tag ? { tag: seen.tag } : {}) });
    posted.add(message.agent);
    const verifier = verifierNames.has(message.agent);
    if (message.tag) applyVerdict(plan, message, flags, verifier);
    else if (!verifier) applyProgress(plan, message, flags);
    for (const line of message.text.split("\n")) {
      const match = SCREENSHOT_RE.exec(line);
      if (!match) continue;
      const checked = checkArtifactPath(mapMount(match[1]!, options.mounts), options.runDir, options.artifactRoots);
      if (checked.ok) screenshots.push({ eventIndex, seq: message.seq, agent: message.agent, ...(message.time ? { time: message.time } : {}), caption: match[2]?.trim() || "Screenshot", path: checked.path });
      else rejected.push({ seq: message.seq, line: line.trim().slice(0, 200), reason: failureText(checked) });
    }
  }
  for (const name of unknown) warnings.push(`board message from unknown worker ${JSON.stringify(name)}`);

  const completed = new Set(plan.steps.filter(({ id }) => !approvalRestricted.has(id) &&
    flags.explicit.get(id) === "done" && (!gated.has(id) || flags.verified.has(id))).map(({ id }) => id));
  const prerequisitesComplete = swarmPrerequisitesComplete(plan.steps, completed);
  const steps: SwarmStepState[] = plan.steps.map((step) => {
    const raw = flags.explicit.get(step.id);
    const beyondApproval = step.needs.some((need) => approvalRestricted.has(need));
    const ready = prerequisitesComplete(step.id);
    const awaitingVerification = ready && gated.has(step.id) && raw === "done" && !flags.verified.has(step.id);
    const approvalReady = Boolean(step.approval) && ready;
    const awaitingApproval = approvalReady && raw !== "blocked";
    let status = raw ?? (posted.has(step.worker) && ready ? "working" : "waiting");
    if (beyondApproval) status = raw === "blocked" ? "blocked" : "waiting";
    else if (!ready && raw === "done") status = "waiting";
    else if (awaitingVerification || (step.approval && raw === "done")) status = "working";
    return { id: step.id, title: step.title, worker: step.worker, thread: step.thread, status, awaitingVerification, awaitingApproval };
  });
  const threads: SwarmThreadState[] = plan.threads.map((thread) => {
    const members = steps.filter((step) => step.thread === thread.id);
    return {
      id: thread.id, title: thread.title, goal: thread.goal, status: aggregate(members.map((step) => step.status)),
      done: members.filter((step) => step.status === "done").length, total: members.length, workers: [...thread.tasks],
    };
  });
  const workerStates: SwarmWorkerState[] = workers.map((worker) => {
    const mine = steps.filter((step) => step.worker === worker.name);
    const seen = counts.get(worker.name);
    let status: SwarmStatus;
    if (mine.length) status = aggregate(mine.map((step) => step.status));
    else if (worker.kind === "verifier") status = verifierStatus(steps, gated, flags, seen?.tag, posted.has(worker.name));
    else status = seen?.tag ?? (seen ? "working" : "waiting");
    return { name: worker.name, kind: worker.kind, status, steps: mine.map((step) => step.id), messages: seen?.messages ?? 0, ...(seen?.lastSeq !== undefined ? { lastSeq: seen.lastSeq } : {}) };
  });
  const feed = messages.slice(-FEED_LIMIT);
  return {
    status: aggregate(threads.map((thread) => thread.status)),
    progress: { done: steps.filter((step) => step.status === "done").length, total: steps.length },
    threads, workers: workerStates, steps, feed, eventCount: messages.length, screenshots, rejected, warnings,
  };
}

function verifierStatus(steps: readonly SwarmStepState[], gated: ReadonlySet<string>, flags: StepFlags, tag: BoardTag | undefined, posted: boolean): SwarmStatus {
  const mine = steps.filter((step) => gated.has(step.id));
  if (mine.some((step) => step.status === "blocked")) return "blocked";
  if (mine.length > 0 && mine.every((step) => flags.verified.has(step.id))) return "done";
  if (mine.some((step) => step.awaitingVerification) || posted || tag) return "working";
  return "waiting";
}
