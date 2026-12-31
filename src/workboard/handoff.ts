import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { createHash } from "node:crypto";
import { Type } from "typebox";
import type { OpenClawPluginApi } from "../../api.js";
import type { WorkboardPort, WorkboardSessionBoardLookup } from "../host/host-port.js";
import type { AgentRunPort, LedgerStatus } from "../ledger/ledger-types.js";
import { usesOpenShellHandoff } from "../host/host-sandbox.js";
import { listWorkflows, type SquadManifest } from "../manifest/squad-manifest.js";
import { lookupNativeWorkboardBoard, memberSessionSquad } from "../squad/squad-registry.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { referenceArtifacts, textArtifacts, transferNames } from "../workflow/artifacts.js";
import { workflowHandoffLink, type WorkflowBoardCard } from "../workflow/workflow-card-link.js";
import { recordedWorkflowRevision, workflowRevision } from "../workflow/workflow-run.js";
import { listBoardCards, workboardExecution } from "../host/host-port.js";
import { resolveBoardAdapterId, resolveBoardPort } from "./adapters/index.js";
import { validateHttpsArtifactUrl, validateTextAttachmentBase64 } from "./internal-board-attachments.js";
import { failureText } from "../values.js";
import { handoffAttemptStart as attemptStart, recordHandoffRead } from "./handoff-receipts.js";
import { SquadToolError } from "./squad-tool-context.js";

type Attachment = { id: string; cardId: string; fileName: string; byteSize: number; createdAt: number };
type Metadata = {
  attachments?: Attachment[];
  attempts?: { startedAt: number }[];
  claim?: { claimedAt: number };
  artifacts?: unknown;
  links?: { type: string; targetCardId: string }[];
  automation?: { boardId?: string };
  archivedAt?: number;
};
type Worker = { agentId?: string; sessionKey?: string };

function artifactLink(artifacts: unknown, name: string, since?: number): { url: string; createdAt?: number } {
  const result = Array.isArray(artifacts) && artifacts.slice().reverse().find(entry =>
    entry?.path === name && (since === undefined || (Number.isSafeInteger(entry.createdAt) && entry.createdAt >= since)));
  if (typeof result?.url === "string") {
    try {
      const url = new URL(result.url);
      if (url.protocol === "https:" && !url.username && !url.password) return { url: url.href, createdAt: result.createdAt };
    } catch {
      // Fall through to the explicit validation error below.
    }
  }
  throw new Error("Pass workboard_complete an artifact with path " + name + " and an https URL that carries no user name or password.");
}

function attachment(card: WorkflowBoardCard, name: string) {
  const attachments = (card.metadata as Metadata | undefined)?.attachments;
  const since = attemptStart(card);
  return attachments?.slice().reverse().find((a) => a.cardId === card.id && a.fileName === name && a.id &&
    Number.isSafeInteger(a.createdAt) && a.createdAt >= since);
}

/** Bind the caller to its dispatched card and the exact upstream run, never to a supplied attachment ID. */
export function handoffFor(manifest: SquadManifest, cards: WorkflowBoardCard[], cardId: string, worker: Worker, review = false, hostConfig?: unknown) {
  const card = cards.find((entry) => entry.id === cardId);
  if (!card) throw new Error("Card missing from this squad's Workboard.");
  const link = workflowHandoffLink(card);
  if (!link || link.squadId !== manifest.id) return undefined;
  const metadata = card.metadata as Metadata | undefined;
  const workflow = listWorkflows(manifest).find((entry) => entry.id === link.workflowId);
  if (workflow && !usesOpenShellHandoff(manifest, hostConfig, workflow)) return undefined;
  const step = workflow?.steps.find((entry) => entry.id === link.stepId);
  const { sessionKey: session, runId } = workboardExecution(card);
  if (card.status !== (review ? "review" : "running") ||
      (!review && (!worker.agentId || !worker.sessionKey || card.agentId !== worker.agentId || session !== worker.sessionKey)) ||
      metadata?.archivedAt !== undefined || metadata?.automation?.boardId !== manifest.id ||
      !workflow || !step || step.runner !== card.agentId) {
    throw new Error("This session does not own the active workflow card.");
  }
  if (!transferNames(manifest, [...(step.inputs ?? []), ...(step.outputs ?? [])]).length) return undefined;
  const revision = workflowRevision(workflow);
  if (recordedWorkflowRevision([card]) !== revision) throw new Error("The workflow changed. Start a new run for this handoff.");
  const parents = new Set(metadata.links?.filter((l) => l.type === "parent").map((l) => l.targetCardId));
  const inputs = new Map<string, Attachment | { cardId: string; id: string; fileName: string; url: string }>();
  const references = new Set(referenceArtifacts(manifest, step.inputs));
  for (const name of [...textArtifacts(manifest, step.inputs), ...references]) {
    const names = references.has(name) ? referenceArtifacts : textArtifacts;
    const sources = workflow.steps.filter((s) => step.needs?.includes(s.id) && names(manifest, s.outputs).includes(name));
    if (sources.length !== 1) throw new Error("Expected one direct producer for " + name);
    const candidates = cards.filter((c) => {
      if (typeof c.id !== "string" || !parents.has(c.id) || c.status !== "done") return false;
      const parent = workflowHandoffLink(c);
      const meta = c.metadata as Metadata | undefined;
      return parent?.squadId === manifest.id && parent.workflowId === link.workflowId && parent.runKey === link.runKey && meta?.automation?.boardId === manifest.id &&
        meta.archivedAt === undefined && recordedWorkflowRevision([c]) === revision &&
        sources.some((s) => s.id === parent.stepId && s.runner === c.agentId);
    });
    if (references.has(name) && candidates.length === 1) {
      const source = candidates[0]!;
      const { url, createdAt } = artifactLink((source.metadata as Metadata).artifacts, name, attemptStart(source));
      const id = createHash("sha256").update(JSON.stringify([source.id, name, url, createdAt])).digest("hex");
      inputs.set(name, { cardId: String(source.id), id, fileName: name, url });
      continue;
    }
    const input = candidates.length === 1 && attachment(candidates[0]!, name);
    if (!input) throw new Error("Missing or ambiguous parent attachment: " + name);
    inputs.set(name, input);
  }
  const outputs = textArtifacts(manifest, step.outputs).map((name) => ({ name, file: attachment(card, name) }));
  const since = attemptStart(card);
  return { inputs, outputs, attempt: [runId, since], reviewSince: review ? since : undefined, references: referenceArtifacts(manifest, step.outputs) };
}

export function verifyAttachment(expected: Attachment, result: unknown) {
  const value = result as { attachment?: Attachment; contentBase64?: unknown } | null;
  const meta = value?.attachment;
  if (meta?.id !== expected.id || meta.cardId !== expected.cardId || meta.fileName !== expected.fileName ||
      meta.createdAt !== expected.createdAt || meta.byteSize !== expected.byteSize || typeof value?.contentBase64 !== "string") {
    throw new Error("Workboard returned different attachment metadata.");
  }
  const bytes = Buffer.from(value.contentBase64, "base64");
  if (!bytes.length || bytes.length > 256 * 1024 || bytes.length !== expected.byteSize || bytes.toString("base64") !== value.contentBase64 || bytes.includes(0)) {
    throw new Error("Expected a non-empty text attachment.");
  }
  return { ...expected, sha256: createHash("sha256").update(bytes).digest("hex"), text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
}

export async function readAttachment(call: GatewayRpcCaller, file: Attachment, port?: WorkboardPort) {
  const result = port?.getAttachment
    ? await port.getAttachment(file.id).then((res) => {
        if (!res.ok) throw new Error("Could not retrieve the Workboard attachment: " + file.fileName);
        return res.value;
      })
    : await call("workboard.cards.attachments.get", { id: file.id }, { timeoutMs: 3000 })
        .catch(() => { throw new Error("Could not retrieve the Workboard attachment: " + file.fileName); });
  return verifyAttachment(file, result);
}

type Transfer = NonNullable<ReturnType<typeof handoffFor>>;

export async function verifyOutputs(call: GatewayRpcCaller, transfer: Transfer, artifacts: unknown, port?: WorkboardPort) {
  const proof = transfer.references.map(name => {
    artifactLink(artifacts, name, transfer.reviewSince);
    return "Referenced " + name;
  });
  for (const { name, file } of transfer.outputs) {
    if (!file) throw new Error("Attach the required result with workboard_attachment_add: " + name);
  }
  // Bound concurrent reads even on a workflow with many outputs.
  for (let i = 0; i < transfer.outputs.length; i += 2) {
    proof.push(...await Promise.all(transfer.outputs.slice(i, i + 2).map(async ({ name, file }) =>
      "Published " + name + " (" + file!.id + ", SHA256 " + (await readAttachment(call, file!, port)).sha256 + ")")));
  }
  return proof;
}

async function writeHandoffOutput(
  port: WorkboardPort | undefined,
  card: WorkflowBoardCard,
  transfer: Transfer,
  params: { cardId: string; fileName: string; content?: string; contentBase64?: string; url?: string },
  refresh: () => Promise<{ card?: WorkflowBoardCard; transfer?: Transfer }>,
) {
  const isText = transfer.outputs.some((output) => output.name === params.fileName);
  const isRef = transfer.references.includes(params.fileName);
  if (!isText && !isRef) {
    throw new SquadToolError(`This card has no declared output named ${params.fileName}.`);
  }
  if (!port) throw new Error("Board adapter does not support writing handoff outputs.");
  if (isRef) {
    if (typeof params.url !== "string" || !params.url.trim()) {
      throw new SquadToolError(`Output ${params.fileName} is a reference artifact; pass an https url.`);
    }
    const checked = validateHttpsArtifactUrl(params.url.trim());
    if (!checked.ok) throw new SquadToolError(checked.error);
    const entry = { path: params.fileName, url: checked.url, createdAt: Date.now() };
    const runKey = workflowHandoffLink(card)?.runKey;
    const revision = recordedWorkflowRevision([card]);
    const MAX_CAS_RETRIES = 5;
    let current = card;
    let lastErrors: string[] = [];
    for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
      if (typeof current.updatedAt !== "number") throw new Error("Workboard did not report the handoff card's revision.");
      const meta = (current.metadata as Metadata | undefined) ?? {};
      const existing = Array.isArray(meta.artifacts) ? meta.artifacts : [];
      const updated = await port.updateCard({
        id: params.cardId,
        expectedUpdatedAt: current.updatedAt,
        patch: { metadata: { artifacts: [...existing, entry] } },
      });
      if (updated.ok) {
        return { text: `Recorded reference ${params.fileName} -> ${checked.url}`, details: { cardId: params.cardId, fileName: params.fileName, url: checked.url } };
      }
      lastErrors = updated.errors;
      if (attempt === MAX_CAS_RETRIES - 1) break;
      const { card: refreshed, transfer: active } = await refresh();
      if (!refreshed || refreshed.updatedAt === current.updatedAt) break;
      if (!active?.references.includes(params.fileName) || active.attempt.some((value, i) => value !== transfer.attempt[i]) ||
          workflowHandoffLink(refreshed)?.runKey !== runKey || recordedWorkflowRevision([refreshed]) !== revision) {
        throw new SquadToolError("The workflow handoff attempt changed. This output was not recorded.");
      }
      current = refreshed;
    }
    throw new Error(`Could not record artifact reference ${params.fileName}: ${failureText({ errors: lastErrors })}`);
  }
  if (!port.putAttachment) {
    throw new Error("This board adapter does not support writing text attachments via squad_handoff.");
  }
  const encoded = typeof params.contentBase64 === "string" && params.contentBase64.length > 0
    ? params.contentBase64
    : typeof params.content === "string"
      ? Buffer.from(params.content, "utf8").toString("base64")
      : "";
  const checked = validateTextAttachmentBase64(encoded);
  if (!checked.ok) throw new SquadToolError(checked.error);
  const saved = await port.putAttachment({ cardId: params.cardId, fileName: params.fileName, contentBase64: encoded });
  if (!saved.ok) throw new Error(`Could not store output ${params.fileName}: ${failureText(saved)}`);
  return {
    text: `Published ${params.fileName} (${saved.value.id}, ${saved.value.byteSize} bytes, SHA256 ${checked.sha256})`,
    details: { cardId: params.cardId, fileName: params.fileName, id: saved.value.id, byteSize: saved.value.byteSize, sha256: checked.sha256 },
  };
}

export function registerHandoff(api: OpenClawPluginApi, deps: {
  call: GatewayRpcCaller;
  run?: ClawCommandRunner;
  ledger?: AgentRunPort & LedgerStatus;
  squadForMember: (id: string) => SquadManifest | undefined;
  workboardSessionBoard?: WorkboardSessionBoardLookup;
  /** Optional lookup by squad id for cross-squad shared service card sessions. */
  squadForId?: (id: string) => SquadManifest | undefined;
  squadIds?: () => string[];
  readHostConfig: () => unknown;
}) {
  const activeSquad = (ctx: Worker, nativeBoard?: string | null): SquadManifest | undefined => {
    const home = ctx.agentId ? deps.squadForMember(ctx.agentId) : undefined;
    if (!home || !ctx.agentId) return undefined;
    return memberSessionSquad(home, ctx.agentId, ctx.sessionKey, deps, nativeBoard) ?? undefined;
  };
  // No contents are cached. A restarted worker reads its inputs again before completion.
  const received = new Map<string, Map<string, string>>();
  const key = (session: string, card: string, attempt: unknown) => JSON.stringify([session, card, attempt]);
  async function resolveBoardAndCards(manifest: SquadManifest) {
    const hostConfig = deps.readHostConfig();
    if (!deps.run) {
      const cards = await listBoardCards(deps.call, manifest.id)
        .catch(() => { throw new Error("Could not verify the squad's Workboard handoff."); });
      return { hostConfig, port: undefined, cards };
    }
    const { port } = resolveBoardPort(manifest, {
      run: deps.run,
      callGateway: deps.call,
      hostConfig,
      readHostConfig: deps.readHostConfig,
      squadForMember: deps.squadForMember,
      ...(deps.ledger ? { ledger: deps.ledger } : {}),
    });
    const listed = await port.listCards(manifest.id, { share: true });
    if (!listed.ok) throw new Error("Could not verify the squad's Workboard handoff.");
    return { hostConfig, port, cards: listed.value };
  }
  async function resolve(manifest: SquadManifest, id: string, worker: Worker) {
    const { hostConfig, port, cards } = await resolveBoardAndCards(manifest);
    const transfer = handoffFor(manifest, cards, id, worker, false, hostConfig);
    return { port, cards, transfer, hostConfig };
  }
  api.registerTool((ctx) => ({
    name: "squad_handoff",
    label: "Read or write workflow handoff",
    description: "Read a declared parent input (default action=\"read\") or publish a declared output (action=\"write\") for the workflow card you are running. Use content (UTF-8 text up to 256 KiB) or url (https media/folder reference) when writing. Read every listed input before finishing.",
    parameters: Type.Object({
      cardId: Type.String({ minLength: 1, description: "The full id of your own workflow card (the card this session is running), not a parent's." }),
      fileName: Type.String({ minLength: 1, maxLength: 240, description: "The input or output name exactly as your card lists it: a relative path such as \"spec.md\", with no leading or trailing slash." }),
      action: Type.Optional(Type.Union([Type.Literal("read"), Type.Literal("write")], { description: "Whether to read a parent input (default) or publish a declared output." })),
      content: Type.Optional(Type.String({ description: "UTF-8 text content for action=\"write\" on a text output (up to 256 KiB)." })),
      contentBase64: Type.Optional(Type.String({ description: "Base64-encoded UTF-8 text content alternative for action=\"write\"." })),
      url: Type.Optional(Type.String({ description: "HTTPS URL for action=\"write\" on a media or folder reference output." })),
    }),
    async execute(_callId, params) {
      const inputParams = params as { cardId: string; fileName: string; action?: "read" | "write"; content?: string; contentBase64?: string; url?: string };
      const { cardId, fileName } = inputParams;
      const nativeBoard = await lookupNativeWorkboardBoard(ctx.sessionKey, deps.workboardSessionBoard);
      const manifest = activeSquad(ctx, nativeBoard);
      if (!manifest || !ctx.sessionKey) throw new SquadToolError("A squad worker session is required.");
      const { port, cards, transfer, hostConfig } = await resolve(manifest, cardId, ctx);
      const card = cards.find((entry) => entry.id === cardId);
      if (inputParams.action === "write") {
        if (!transfer || !card) throw new SquadToolError("This card has no declared outputs for handoff.");
        const written = await writeHandoffOutput(port, card, transfer, inputParams, async () => {
          const latestBoard = await lookupNativeWorkboardBoard(ctx.sessionKey, deps.workboardSessionBoard);
          const latest = activeSquad(ctx, latestBoard);
          if (latest?.id !== manifest.id) throw new SquadToolError("This session does not own the active workflow card.");
          const refreshed = await resolve(latest, cardId, ctx);
          return { card: refreshed.cards.find((entry) => entry.id === cardId), transfer: refreshed.transfer };
        });
        return { content: [{ type: "text" as const, text: written.text }], details: written.details };
      }
      const input = transfer?.inputs.get(fileName);
      if (!input) throw new SquadToolError("This card has no declared parent input named " + fileName + ". If the card has no handoff line, read the file from the folder the card names.");
      const { text, ...receipt } = "url" in input
        ? { text: input.url, fileName, cardId: input.cardId, sha256: input.id }
        : await readAttachment(deps.call, input, port);
      if (port && card && resolveBoardAdapterId(manifest, hostConfig) !== "openclaw") {
        await recordHandoffRead(port, card, fileName);
        return { content: [{ type: "text" as const, text }], details: receipt };
      }
      const workerKey = key(ctx.sessionKey, cardId, transfer?.attempt);
      const reads = received.get(workerKey) ?? new Map<string, string>();
      reads.set(input.id, receipt.sha256);
      received.set(workerKey, reads);
      if (received.size > 256) received.delete(received.keys().next().value!);
      return { content: [{ type: "text" as const, text }], details: receipt };
    },
  }), { name: "squad_handoff" });

  api.on("before_tool_call", async (event, ctx) => {
    const otherCompletion = (["workboard_release", "workboard_move"].includes(event.toolName) && event.params.status === "done") ||
      (event.toolName === "workboard_decompose" && event.params.completeParent !== false);
    if ((!otherCompletion && event.toolName !== "workboard_complete") || !ctx.agentId) return;
    const lookup = lookupNativeWorkboardBoard(ctx.sessionKey, deps.workboardSessionBoard);
    const nativeBoard = await lookup;
    const manifest = activeSquad(ctx, nativeBoard);
    if (!manifest) {
      // A native card session that resolves to no squad stays blocked even when its board could not be read.
      if (lookup && deps.squadForMember(ctx.agentId)) {
        return { block: true, blockReason: "This session is not authorized to complete a squad card." };
      }
      return;
    }
    const hostConfig = deps.readHostConfig();
    if (resolveBoardAdapterId(manifest, hostConfig) !== "openclaw") return;
    if (!listWorkflows(manifest).some((wf) =>
      usesOpenShellHandoff(manifest, hostConfig, wf) &&
      wf.steps.some((s) => s.runner === ctx.agentId && (s.inputs?.length || s.outputs?.length)))) return;
    const cardId = event.params.id;
    if (typeof cardId !== "string") return { block: true, blockReason: "Missing Workboard card ID." };
    const check = async () => {
      const { port, cards, transfer } = await resolve(manifest, cardId, ctx);
      if (!transfer) return;
      if (otherCompletion) throw new Error("Use workboard_complete with the handoff evidence.");
      const proof: string[] = [];
      for (const input of transfer.inputs.values()) {
        const digest = received.get(key(ctx.sessionKey!, cardId, transfer.attempt))?.get(input.id);
        if (!digest) throw new Error("Call squad_handoff before completing this card: " + input.fileName);
        proof.push("Received " + input.fileName + " from " + input.cardId + ("url" in input ? " (reference)" : " (" + input.id + ", SHA256 " + digest + ")"));
      }
      const card = cards.find((entry) => entry.id === cardId);
      const since = typeof transfer.attempt[1] === "number" ? transfer.attempt[1] : 0;
      const recordedArtifacts = Array.isArray((card?.metadata as Metadata | undefined)?.artifacts)
        ? ((card!.metadata as Metadata).artifacts as unknown[]).filter((entry) => {
            const createdAt = (entry as { createdAt?: unknown } | null)?.createdAt;
            return typeof createdAt === "number" && Number.isSafeInteger(createdAt) && createdAt >= since;
          })
        : [];
      const paramArtifacts = Array.isArray(event.params.artifacts) ? event.params.artifacts : [];
      proof.push(...await verifyOutputs(deps.call, transfer, [...recordedArtifacts, ...paramArtifacts], port));
      if (proof.length) {
        const summary = [event.params.summary, ...proof].filter(Boolean).join("\n");
        return { params: { ...event.params, summary: summary.slice(-2000) } };
      }
    };
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([check(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Workboard handoff verification timed out. Retry completion.")), 10_000);
      })]);
    } catch (error) {
      return { block: true, blockReason: formatErrorMessage(error) };
    } finally {
      clearTimeout(timer);
    }
  });
}
