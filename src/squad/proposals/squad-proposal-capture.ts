// Files a squad proposal an agent wrote as a fenced block in its reply: the route for an agent whose
// tool policy keeps squad_propose out of reach.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";

import type { OpenClawPluginApi } from "../../../api.js";
import { proposalDenied, toolAccess } from "../../host/member/proposer-access.js";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import type { SquadApply } from "../lifecycle/squad-apply-tool.js";
import { evaluateProposal, parseSquadProposalInput, type ProposalIssue, type SquadProposalStore } from "./squad-proposals.js";
import { findNativeAgentClaim, type SquadRegistry } from "../squad-registry.js";
import { systemAgentId } from "../system-agent.js";

export const PROPOSAL_FENCE = "clawsquads-proposal";
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?$/gm;
const NOTICE_HEADING = "## ClawSquads";
const MAX_NOTICE_ISSUES = 12;
const MAX_NOTICES = 200;

export type SquadProposalCaptureDeps = {
  registry: SquadRegistry;
  store: SquadProposalStore;
  readHostConfig: () => unknown;
  /** Host CLI runner for the live doctor checks, as squad_propose has it. */
  run?: ClawCommandRunner;
  /** Starts the system agent's turn for a filed proposal; resolves that agent's id when one started. */
  handOff?: SquadApply["handOff"];
};

export type CaptureResult =
  | { status: "none" }
  | { status: "denied" }
  | { status: "invalid"; errors: string[] }
  | { status: "filed"; proposalId: string; squadId: string; errors: ProposalIssue[]; warnings: ProposalIssue[]; handedTo?: string };

type TurnContext = { agentId?: string; sessionKey?: string; sessionId?: string; sandboxed?: boolean };
type AgentEnd = { messages?: readonly unknown[]; success?: boolean };

function assistantText(message: unknown): string | undefined {
  if (!message || typeof message !== "object") return undefined;
  const { role, content } = message as { role?: unknown; content?: unknown };
  if (role !== "assistant") return undefined;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) => {
      const text = (part as { text?: unknown } | null)?.text;
      return typeof text === "string" ? [text] : [];
    })
    .join("\n");
}

/** The text of the run's final assistant message. */
export function lastAssistantText(messages: readonly unknown[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if ((message as { role?: unknown } | null)?.role === "user") break;
    const text = assistantText(message);
    if (text !== undefined) return text;
  }
  return "";
}

/** The reply's last proposal block that is not inside another fenced block. */
function lastProposalBlock(text: string): string | undefined {
  let open: { marker: string; label: string; end: number } | undefined;
  let found: string | undefined;
  for (const line of text.matchAll(FENCE_LINE)) {
    const marker = line[1]!;
    const label = line[2]!.trim();
    const end = line.index + line[0].length;
    if (!open) {
      open = { marker, label, end };
    } else if (marker[0] === open.marker[0] && marker.length >= open.marker.length && !label) {
      if (open.marker[0] === "`" && open.label === PROPOSAL_FENCE) found = text.slice(open.end, line.index).trim();
      open = undefined;
    }
  }
  return found;
}

/** Checks the reply's last proposal block as squad_propose would and stores it pending. An agent the host's deny list blocks files nothing. */
export async function captureSquadProposal(
  deps: SquadProposalCaptureDeps,
  input: { agentId: string; messages: readonly unknown[]; sandboxed?: boolean },
): Promise<CaptureResult> {
  const block = lastProposalBlock(lastAssistantText(input.messages));
  if (block === undefined) return { status: "none" };
  const hostConfig = deps.readHostConfig();
  if (!hostConfig || typeof hostConfig !== "object" || Array.isArray(hostConfig)) {
    return { status: "invalid", errors: ["Gateway settings could not be read. Check the Gateway before proposing a squad."] };
  }
  if (proposalDenied(hostConfig, input.agentId, input.sandboxed)) return { status: "denied" };
  let raw: unknown;
  try {
    raw = JSON.parse(block);
  } catch (error) {
    return { status: "invalid", errors: [`the block is not valid JSON: ${formatErrorMessage(error)}`] };
  }
  const parsed = parseSquadProposalInput(raw);
  if (!parsed.ok) return { status: "invalid", errors: parsed.errors };
  // Stored first: the host checks below can take seconds, and the agent has already said it is filed.
  const stored = await deps.store.put({ goal: parsed.goal, squad: parsed.squad }, input.agentId);
  const { errors, warnings } = await evaluateProposal(parsed.squad, {
    registry: deps.registry,
    draft: true,
    ...(deps.run ? { run: deps.run } : {}),
    proposedBy: input.agentId,
    agentId: input.agentId,
    hostConfig,
  });
  return { status: "filed", proposalId: stored.id, squadId: parsed.squad.id, errors, warnings };
}

/** What an agent with no squad_propose is told in its system prompt, with a block it can adapt. */
export function chatProposalGuideText(agentId: string): string {
  const example = {
    goal: "<what the squad is for>",
    squad: {
      id: "docs-crew",
      name: "Docs Crew",
      coordinator: { id: agentId, role: "coordinator", source: "host", why: "<why>" },
      specialists: [{ id: "docs-crew-writer", name: "Writer", role: "builder", domain: "docs", template: "stock:builder", why: "<why>" }],
    },
  };
  return [
    NOTICE_HEADING,
    "ClawSquads runs on this gateway. A squad is a coordinator and specialists with roles, workflows and a shared board. You cannot call `squad_propose` in this session.",
    `When the user asks for a squad or a team of agents, agree the members and roles in chat, then put one fenced block labelled \`${PROPOSAL_FENCE}\` in your reply. The reply's last such block is filed for the operator's approval; the squad does not exist until then.`,
    "```" + PROPOSAL_FENCE,
    JSON.stringify(example),
    "```",
    'Ids are lower-kebab. A member is an agent of this host (`"source":"host"` and its own id) or a new one with a `name` and a `template`. The only templates are `stock:coordinator`, `stock:builder`, `stock:reviewer`, `stock:researcher` and `stock:librarian`.',
  ].join("\n");
}

/** The guide for an agent that cannot call squad_propose, is not denied it, is not the system agent and works for no squad. */
export function chatProposalGuide(
  deps: Pick<SquadProposalCaptureDeps, "registry" | "readHostConfig">,
  input: { agentId: string; sandboxed?: boolean },
): string | undefined {
  const hostConfig = deps.readHostConfig();
  if (!hostConfig || typeof hostConfig !== "object" || Array.isArray(hostConfig)) return undefined;
  if (toolAccess(hostConfig, input.agentId, ["squad_propose"], input.sandboxed).ready) return undefined;
  if (proposalDenied(hostConfig, input.agentId, input.sandboxed)) return undefined;
  if (systemAgentId(hostConfig) === input.agentId) return undefined;
  const manifests = deps.registry.list().flatMap((entry) => (entry.manifest ? [entry.manifest] : []));
  if (findNativeAgentClaim(manifests, input.agentId)) return undefined;
  return chatProposalGuideText(input.agentId);
}

const issueLines = (kind: string, issues: readonly ProposalIssue[]): string[] =>
  issues.map((issue) => `- ${kind} ${issue.code}: ${issue.message}`);

/** What the agent is told at the start of its next turn. */
export function captureNotice(result: CaptureResult): string | undefined {
  if (result.status === "none") return undefined;
  if (result.status === "denied") {
    return [
      NOTICE_HEADING,
      "Your last reply held a `clawsquads-proposal` block, but this host's tool policy denies squad tools to you, so nothing was filed.",
      "Tell the user an operator has to lift the deny or build the squad in the ClawSquads tab.",
    ].join("\n");
  }
  if (result.status === "invalid") {
    return [
      NOTICE_HEADING,
      "Your `clawsquads-proposal` block was not filed:",
      ...result.errors.slice(0, MAX_NOTICE_ISSUES).map((error) => `- ${error}`),
      "Send the whole corrected block again.",
    ].join("\n");
  }
  const issues = [...issueLines("error", result.errors), ...issueLines("warning", result.warnings)].slice(0, MAX_NOTICE_ISSUES);
  const headline = result.errors.length
    ? `Proposal ${result.proposalId} for squad ${result.squadId} is stored but cannot be approved until these errors are fixed. Send the whole corrected \`clawsquads-proposal\` block again:`
    : result.handedTo
      ? `Proposal ${result.proposalId} for squad ${result.squadId} is with this gateway's system agent (${result.handedTo}). Tell the user an approval prompt lists the members and config changes. The system agent reports whether the squad was created after approval.`
      : `Proposal ${result.proposalId} for squad ${result.squadId} is pending. Tell the user to open the ClawSquads tab to approve it; the squad does not exist yet.`;
  return [NOTICE_HEADING, headline, ...issues].join("\n");
}

export type SquadProposalCapture = {
  onAgentEnd: (event: AgentEnd, ctx: TurnContext) => Promise<CaptureResult>;
  /** The result of the agent's last block, for every prompt of its next run in the same session. */
  noticeFor: (ctx: TurnContext) => string | undefined;
  /** How this agent files a squad plan from chat, when it has no squad_propose. */
  guideFor: (ctx: TurnContext) => string | undefined;
};

export function createSquadProposalCapture(deps: SquadProposalCaptureDeps): SquadProposalCapture {
  const notices = new Map<string, string>();
  const keyOf = (ctx: TurnContext): string | undefined => (ctx.agentId && ctx.sessionKey ? `${ctx.agentId}\n${ctx.sessionKey}` : undefined);
  return {
    async onAgentEnd(event, ctx) {
      const key = keyOf(ctx);
      if (key !== undefined) notices.delete(key);
      if (!ctx.agentId || event.success === false || !event.messages?.length) return { status: "none" };
      const captured = await captureSquadProposal(deps, { agentId: ctx.agentId, messages: event.messages, sandboxed: ctx.sandboxed });
      const handedTo =
        captured.status === "filed" && captured.errors.length === 0 && !captured.warnings.some((issue) => ["persistent-backings", "proposal-policy", "reserved-lane-model"].includes(issue.code))
          ? await deps.handOff?.({
              proposalId: captured.proposalId, squadId: captured.squadId, proposedBy: ctx.agentId,
              sessionKey: ctx.sessionKey, sessionId: ctx.sessionId,
            }).catch(() => undefined)
          : undefined;
      const result: CaptureResult = captured.status === "filed" && handedTo ? { ...captured, handedTo } : captured;
      const notice = captureNotice(result);
      if (key !== undefined && notice !== undefined) {
        notices.set(key, notice);
        for (const oldest of notices.keys()) {
          if (notices.size <= MAX_NOTICES) break;
          notices.delete(oldest);
        }
      }
      return result;
    },
    noticeFor(ctx) {
      const key = keyOf(ctx);
      return key === undefined ? undefined : notices.get(key);
    },
    guideFor(ctx) {
      return ctx.agentId ? chatProposalGuide(deps, { agentId: ctx.agentId, sandboxed: ctx.sandboxed }) : undefined;
    },
  };
}

export function registerSquadProposalCapture(api: OpenClawPluginApi, capture: SquadProposalCapture): void {
  api.on("agent_end", async (event, ctx) => {
    try {
      await capture.onAgentEnd(event, ctx);
    } catch (error) {
      api.logger.warn(`clawsquads: squad proposal capture failed: ${formatErrorMessage(error)}`);
    }
  });
}
