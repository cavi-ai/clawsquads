// squad_apply: the system agent's tool for a squad plan another agent filed. The operator's approval
// prompt is the gate; the squad is created through the tab's approve path once the agent's turn ends.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { createHash } from "node:crypto";
import path from "node:path";
import { Type } from "typebox";

import type { OpenClawPluginApi } from "../../../api.js";
import { runSquadProposalAction } from "../../actions/squad-actions.js";
import type { PanelActionResult, SquadProposalActionDeps } from "../../actions/types.js";
import { liveSwapRefusal } from "../../host/gateway-active-work.js";
import { agentSandboxMode, hostSandboxFacts } from "../../host/host-sandbox.js";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import type { SquadNotifications } from "../../notifications.js";
import { hasEphemeralBacking } from "../../profiles/ephemeral/ephemeral-backing.js";
import { commandErrorMessage } from "../../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../../runners/gateway-rpc.js";
import { SquadToolError } from "../../workboard/squad-tool-context.js";
import { resolveProvisioning } from "./squad-provisioning.js";
import { buildSquadPlan } from "./squad-plan.js";
import { evaluateProposal, proposalReviewDigest, squadManifestPathFor, type ProposalSquad, type SquadProposal, type SquadProposalMode } from "../proposals/squad-proposals.js";
import { applySkillInstalled, systemAgentAccess, systemAgentId, systemAgentTurn } from "../system-agent.js";
import { clipText } from "../../values.js";

const TOOL = "squad_apply";
/** How long the prompt stays open, and how long its approval is good for. */
const APPROVAL_MS = 600_000;
/** Kept under the host's 15 second limit on an awaited before_tool_call hook. */
const PLAN_READ_LIMIT_MS = 10_000;
const IDLE_CHECKS = 5;
const IDLE_WAIT_MS = 3_000;
/** The host refuses a longer approval title or description. */
const TITLE_MAX = 80;
const DESCRIPTION_MAX = 512;
const GOAL_MAX = 120;
const GOAL_RESERVE = 24;
const WARNING_HEAD = "Template warnings: ";

export type SquadApplyDeps = {
  /** What the tab's approve action runs with. */
  proposals: SquadProposalActionDeps;
  readHostConfig: () => unknown;
  callGateway?: GatewayRpcCaller;
  /** The system agent's workspace, where its operator skills live. */
  workspaceFor: (agentId: string) => string | undefined;
  notifications?: Pick<SquadNotifications, "proposal" | "outcome">;
  logger?: { warn?: (message: string) => void };
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export type ProposalHandoff = { proposalId: string; squadId: string; proposedBy: string; sessionKey?: string; sessionId?: string };

export type SquadApply = {
  /** Starts the system agent's turn for a proposal another agent filed; resolves that agent's id when one started. */
  handOff: (input: ProposalHandoff) => Promise<string | undefined>;
  /** Settles when every turn and apply started so far has ended. */
  idle: () => Promise<void>;
};

type Approval = {
  agentId: string;
  sessionKey: string;
  runId?: string;
  proposalId: string;
  squadId: string;
  mode: SquadProposalMode;
  review: string;
  isolationDigest: string;
  templateWarnings?: string[];
  expiresAt: number;
};

/** Agent-written text on one line, so it cannot pass for a section of the prompt. */
const oneLine = (text: string, max: number): string => text.replace(/\s+/g, " ").trim().slice(0, max);

type Member = ReturnType<typeof listFirstClassMembers>[number];

function memberField(member: Member, key: string): string | undefined {
  const value = (member as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? oneLine(value, 80) : undefined;
}

const memberRole = (member: Member): string => memberField(member, "role") ?? member.tier;

function memberText(member: Member): string {
  const source = memberField(member, "source");
  const how = source === "host" ? "existing agent" : source === "template" ? `Template ${memberField(member, "template") ?? ""}`.trim() : "new agent";
  return `${member.id} (${memberRole(member)}): ${how}`;
}

/** Each member with how it is added when that fits `room`, else each id with its role, else the ids. */
function membersLine(members: Member[], room: number): string {
  const head = `Members (${members.length}): `;
  const forms = [
    members.map(memberText).join("; "),
    members.map((member) => `${member.id} (${memberRole(member)})`).join(", "),
    members.map((member) => member.id).join(", "),
  ];
  return head + (forms.find((form) => head.length + form.length <= room) ?? clipText(forms[2]!, room - head.length));
}

/** Bind the approval to the same isolation settings that the native writer will use. */
function configReview(manifest: SquadManifest, manifestPath: string, hostConfig: unknown) {
  const plan = buildSquadPlan(manifest, { manifestDir: path.dirname(manifestPath) });
  const { patch, backings, attachedIds, defaultBackend, baseline, image, plugin } = resolveProvisioning(manifest, plan, hostConfig);
  const entries = Object.values(patch.agents.entries);
  const keys = [...new Set(entries.flatMap((entry) => Object.keys(entry)))].filter((key) => key !== "sandbox");
  const attachments = [...attachedIds].map((id) => ({ id, mode: agentSandboxMode(hostConfig, id), ...hostSandboxFacts(hostConfig, id) }));
  const backend = manifest.sandbox.enabled ? manifest.sandbox.backend ?? defaultBackend : "off";
  const labels: string[] = [];
  if (entries.length > attachments.length || backings.length) {
    labels.push(backend === "openshell" ? "OpenShell" : backend === "docker" ? "Docker" : "sandbox off");
  }
  if (backings.length) labels.push(`${backings.length} backing agents`);
  if (attachments.length) {
    const exposed = attachments.filter((a) => a.mode !== "all").length;
    labels.push(exposed ? `${exposed} attached agents with unsandboxed sessions` : "attached agents keep isolation");
  }
  if (baseline && !plugin.policy) labels.push("set no-network creation policy for all new Gateway OpenShell sandboxes");
  if (image && !plugin.from) labels.push("pin the Gateway OpenShell image");
  const text = `Config changes: agents.entries for ${entries.length} ${entries.length === 1 ? "member" : "members"} (${[...labels, ...keys].join(", ")}).`;
  const digest = createHash("sha256").update(JSON.stringify([backend, attachments, baseline, image, baseline ? plugin : null])).digest("hex");
  return { text, digest };
}

function closingLine(warnings: string[] | undefined, mode: SquadProposalMode): string {
  const verb = mode === "upgrade" ? "upgrades" : "creates";
  if (!warnings) return `Allowing ${verb} the squad unless a Template needs review; that keeps it pending for the ClawSquads tab.`;
  if (!warnings.length) return `Allowing ${verb} the squad. Full plan: ClawSquads tab.`;
  const accepted = warnings.length === 1 ? "the Template warning" : `all ${warnings.length} Template warnings`;
  return `Allowing ${verb} the squad and accepts ${accepted}. Full plan: ClawSquads tab.`;
}

/** The prompt inside the host's 512 characters: the member list is placed first, then the goal, then the warnings. */
function promptText(
  proposal: SquadProposal,
  manifest: SquadManifest,
  configText: string,
  warnings: string[] | undefined,
  mode: SquadProposalMode,
): { description: string; templateWarnings?: string[] } {
  const base = `${oneLine(proposal.proposedBy, 80)} ${mode === "upgrade" ? "planned upgrade for squad" : "planned squad"} ${manifest.id}`;
  const tail = [configText, closingLine(warnings?.length ? undefined : warnings, mode)];
  const used = (lines: string[]): number => lines.reduce((sum, line) => sum + line.length + 1, 0);
  const members = membersLine(listFirstClassMembers(manifest), DESCRIPTION_MAX - used([base, ...tail]) - GOAL_RESERVE);
  const goalRoom = Math.min(GOAL_MAX, DESCRIPTION_MAX - used([base, members, ...tail]) - 2);
  const head = goalRoom > 1 ? `${base}: ${clipText(oneLine(proposal.goal, 2000), goalRoom)}` : base;
  if (warnings?.length) {
    const full = [head, members, tail[0]!, WARNING_HEAD + warnings.join("; ").replace(/\s+/g, " "), closingLine(warnings, mode)].join("\n");
    if (full.length <= DESCRIPTION_MAX) return { description: full, templateWarnings: warnings };
  }
  return { description: clipText([head, members, ...tail].join("\n"), DESCRIPTION_MAX) };
}

function handoffMessage(input: ProposalHandoff): string {
  return [
    `ClawSquads: ${input.proposedBy} planned a squad with the user and cannot create it.`,
    `Proposal ${input.proposalId} for squad ${input.squadId} is pending.`,
    `Follow the apply-squad skill: call squad_apply with proposalId "${input.proposalId}". The operator gets an approval prompt; nothing changes before they allow it.`,
  ].join("\n");
}

function resultMessage(proposalId: string, squadId: string, result: PanelActionResult, mode: SquadProposalMode): string {
  if (!result.ok && result.missing) {
    return [
      `ClawSquads: proposal ${proposalId} for squad ${squadId} is no longer pending: it was approved or rejected in the ClawSquads tab after the operator allowed your prompt.`,
      "Nothing was applied from here. Follow the Prove step of the apply-squad skill to see whether the squad exists, then report that.",
    ].join("\n");
  }
  if (!result.ok) {
    return [
      `ClawSquads: proposal ${proposalId} for squad ${squadId} was approved but not applied:`,
      ...result.errors.map((error) => `- ${error}`),
      "The proposal is still pending. Tell the operator what stopped it; they can approve it in the ClawSquads tab.",
    ].join("\n");
  }
  const ids = (key: string): string => (Array.isArray(result[key]) ? (result[key] as unknown[]).map(String).join(", ") : "");
  return [
    `ClawSquads: squad ${squadId} was ${mode === "upgrade" ? "upgraded" : "created"} from proposal ${proposalId}.`,
    ...(ids("installed") ? [`Installed: ${ids("installed")}.`] : []),
    ...(ids("attached") ? [`Attached: ${ids("attached")}.`] : []),
    "Follow the Prove and Report steps of the apply-squad skill.",
  ].join("\n");
}

const blockToolCall = (blockReason: string) => ({ block: true, blockReason });
const applyCallKey = (agentId: string, sessionKey: string, toolCallId: string): string => JSON.stringify([agentId, sessionKey, toolCallId]);

function systemCallerRefusal(hostConfig: unknown, agentId: string | undefined): string | undefined {
  const system = systemAgentId(hostConfig);
  if (!system) return "No system agent is set on this gateway, so squad_apply is unavailable. The proposal waits in the ClawSquads tab.";
  if (agentId !== system) return `squad_apply runs only for this gateway's system agent (${system}). The proposal waits in the ClawSquads tab.`;
  return undefined;
}

function isLocalProposal(squad: Pick<ProposalSquad, "modelRouting">, installed?: SquadManifest | null): boolean {
  return installed?.modelRouting === "local-only" || squad.modelRouting === "local-only";
}

function panelOnlyRefusal(squad: Pick<ProposalSquad, "modelRouting" | "ephemerals"> | SquadManifest, installed?: SquadManifest | null): string | undefined {
  if (isLocalProposal(squad, installed)) {
    return "Approve local-only squad proposals directly in the ClawSquads tab.";
  }
  if ((squad.ephemerals ?? installed?.ephemerals)?.some((profile) => hasEphemeralBacking(profile as SquadManifest["ephemerals"][number]))) {
    return "Review and approve persistent backing agent IDs directly in the ClawSquads tab.";
  }
  return undefined;
}

async function readTemplateWarnings(deps: SquadApplyDeps, manifestPath: string, manifest: SquadManifest): Promise<string[] | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), PLAN_READ_LIMIT_MS);
  });
  try {
    const plan = await Promise.race([deps.proposals.squadUp.plan(manifestPath, manifest), limit]);
    return plan ? (plan.templateRisk?.warnings ?? []) : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function prepareApplyApproval(
  deps: SquadApplyDeps,
  approved: Map<string, Approval>,
  track: (work: Promise<void>) => void,
  now: () => number,
  event: { toolName: string; toolCallId?: string; params?: unknown },
  ctx: { agentId?: string; sessionKey?: string; toolCallId?: string; runId?: string } | undefined,
) {
  const agentId = ctx?.agentId;
  const hostConfig = deps.readHostConfig();
  const refusal = systemCallerRefusal(hostConfig, agentId);
  if (refusal || !agentId) return blockToolCall(refusal ?? "squad_apply needs a calling agent");
  const sessionKey = ctx.sessionKey;
  const toolCallId = event.toolCallId ?? ctx.toolCallId;
  if (!sessionKey || !toolCallId) return blockToolCall("squad_apply needs an identifiable tool call and session.");
  const key = applyCallKey(agentId, sessionKey, toolCallId);
  const raw = (event.params as { proposalId?: unknown } | undefined)?.proposalId;
  const id = typeof raw === "string" ? raw.trim() : "";
  if (!id) return blockToolCall("squad_apply needs proposalId");
  const proposal = await deps.proposals.proposals.get(id);
  if (!proposal) return blockToolCall(`No pending squad proposal ${JSON.stringify(id.slice(0, 80))}.`);
  const evaluation = await evaluateProposal(proposal.squad, {
    registry: deps.proposals.registry,
    allowResume: true,
    hostConfig,
  });
  const manifest = evaluation.manifest;
  const restriction = panelOnlyRefusal(manifest ?? proposal.squad, evaluation.existing?.manifest);
  if (restriction) return blockToolCall(restriction);
  if (evaluation.errors.length || !manifest) {
    return blockToolCall(
      [`Proposal ${id} cannot be applied until these errors are fixed:`, ...evaluation.errors.map((issue) => `- ${issue.code}: ${issue.message}`)].join("\n"),
    );
  }
  const manifestPath = evaluation.existing?.path ?? squadManifestPathFor(deps.proposals.registry, proposal.squad.id);
  const review = configReview(manifest, manifestPath, hostConfig);
  const warnings = await readTemplateWarnings(deps, manifestPath, manifest);
  const prompt = promptText(proposal, manifest, review.text, warnings, evaluation.mode);
  const titleText = evaluation.mode === "upgrade"
    ? `Upgrade squad ${proposal.squad.name} (${proposal.squad.id})`
    : `Create squad ${proposal.squad.name}`;
  return {
    requireApproval: {
      title: clipText(oneLine(titleText, 400), TITLE_MAX),
      description: prompt.description,
      severity: "warning" as const,
      timeoutMs: APPROVAL_MS,
      allowedDecisions: ["allow-once" as const, "deny" as const],
      onResolution: (decision: string) => {
        if (decision !== "allow-once") {
          approved.delete(key);
          if (deps.notifications) track(deps.notifications.outcome(id,
            `Squad ${proposal.squad.id} was not approved. The proposal remains in ClawSquads.`, false, "pending-review"));
          return;
        }
        for (const [previous, approval] of approved) if (approval.expiresAt <= now()) approved.delete(previous);
        approved.set(key, {
          agentId,
          sessionKey,
          ...(ctx.runId ? { runId: ctx.runId } : {}),
          proposalId: id,
          squadId: proposal.squad.id,
          mode: evaluation.mode,
          review: proposalReviewDigest(proposal, evaluation, manifestPath),
          isolationDigest: review.digest,
          ...(prompt.templateWarnings ? { templateWarnings: prompt.templateWarnings } : {}),
          expiresAt: now() + APPROVAL_MS,
        });
      },
    },
  };
}

async function applyApprovedProposal(
  deps: SquadApplyDeps,
  now: () => number,
  sleep: (ms: number) => Promise<void>,
  id: string,
  approval: Approval,
): Promise<PanelActionResult> {
  const { run } = deps.proposals;
  const busy = deps.proposals.liveSwapRefusal ?? (() => liveSwapRefusal(run));
  for (let check = 1; check < IDLE_CHECKS && (await busy()); check += 1) await sleep(IDLE_WAIT_MS);
  const refusal = systemCallerRefusal(deps.readHostConfig(), approval.agentId);
  if (refusal || approval.expiresAt <= now()) return { ok: false, errors: [refusal ?? "The approval expired before the gateway became idle."] };
  return runSquadProposalAction({
    ...deps.proposals, hostConfig: deps.readHostConfig, proposalOutcome: deps.notifications?.outcome ?? deps.proposals.proposalOutcome,
  }, "squad-proposal-approve", { id, confirm: true }, {
    review: approval.review,
    refusal: (manifest, manifestPath, current) => {
      if (approval.expiresAt <= now()) return "The approval expired before provisioning.";
      const restriction = panelOnlyRefusal(manifest, current);
      if (restriction) return restriction;
      const hostConfig = deps.readHostConfig();
      if (configReview(manifest, manifestPath, hostConfig).digest !== approval.isolationDigest) {
        return "Gateway isolation settings changed after approval. Review the plan again.";
      }
      return systemCallerRefusal(hostConfig, approval.agentId);
    },
    templateWarnings: approval.templateWarnings,
  });
}

export function registerSquadApplyTool(api: OpenClawPluginApi, deps: SquadApplyDeps): SquadApply {
  const { run } = deps.proposals;
  const store = deps.proposals.proposals;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const approved = new Map<string, Approval>();
  const queued = new Map<string, Approval>();
  const running = new Set<Promise<void>>();

  const track = (work: Promise<void>): void => {
    const guarded = work.catch((error: unknown) => {
      deps.logger?.warn?.(`clawsquads: squad_apply follow-up failed: ${formatErrorMessage(error)}`);
    });
    running.add(guarded);
    void guarded.finally(() => running.delete(guarded));
  };

  api.on("before_tool_call", async (event, ctx) => {
    if (event.toolName !== TOOL) return undefined;
    try {
      return await prepareApplyApproval(deps, approved, track, now, event, ctx);
    } catch (error) {
      return blockToolCall(`Could not prepare this approval: ${formatErrorMessage(error)}`);
    }
  });

  api.registerTool(
    (ctx) => ({
      name: TOOL,
      label: "Squad apply",
      description:
        "System agent only. Asks the operator to approve a pending squad proposal; the prompt lists the members and the config changes. Once they allow it, ClawSquads creates the squad when your turn ends and sends you the result. Nothing changes without the approval.",
      parameters: Type.Object({
        proposalId: Type.String({ description: "The pending proposal's id, as the handoff message gives it." }),
      }),
      async execute(toolCallId, params) {
        const refusal = systemCallerRefusal(deps.readHostConfig(), ctx.agentId);
        if (refusal) throw new SquadToolError(refusal);
        const id = String((params as { proposalId?: unknown }).proposalId ?? "").trim();
        const key = ctx.agentId && ctx.sessionKey ? applyCallKey(ctx.agentId, ctx.sessionKey, toolCallId) : undefined;
        const approval = key ? approved.get(key) : undefined;
        if (key) approved.delete(key);
        if (!approval || approval.proposalId !== id || (approval.runId && approval.runId !== ctx.runId) || approval.expiresAt <= now()) {
          throw new SquadToolError("squad_apply changes nothing until the operator allows its prompt, and no approval is on record for this call.");
        }
        queued.set(id, approval);
        return {
          content: [{ type: "text", text: [`Approved. ClawSquads ${approval.mode === "upgrade" ? "upgrades" : "creates"} squad ${approval.squadId} when this turn ends and sends you the result.`, "End your turn now; do not call squad_apply again."].join("\n") }],
          details: { ok: true, proposalId: id, squad: approval.squadId, ...(approval.mode === "upgrade" ? { mode: "upgrade" } : {}), state: "approved" },
        };
      },
    }),
    { name: TOOL },
  );

  async function finish(id: string, approval: Approval): Promise<void> {
    const result = await applyApprovedProposal(deps, now, sleep, id, approval).catch((error: unknown): PanelActionResult => ({ ok: false, errors: [formatErrorMessage(error)] }));
    if (!result.ok && !result.missing) {
      await deps.notifications?.outcome(id, `Squad ${approval.squadId} could not be ${approval.mode === "upgrade" ? "upgraded" : "created"}. Review the proposal in ClawSquads.`, false, "apply-failed");
    }
    const turn = await systemAgentTurn(run, { agentId: approval.agentId, squadId: approval.squadId, message: resultMessage(id, approval.squadId, result, approval.mode), callGateway: deps.callGateway });
    if (turn.code !== 0) {
      deps.logger?.warn?.(`clawsquads: the system agent's report turn for ${approval.squadId} failed: ${commandErrorMessage(turn)}`);
    }
  }

  api.on("agent_end", (_event, ctx) => {
    const agentId = ctx?.agentId;
    if (!agentId) return;
    for (const [id, approval] of [...queued]) {
      if (approval.agentId !== agentId) continue;
      if (approval.sessionKey !== ctx.sessionKey || (approval.runId && approval.runId !== ctx.runId)) continue;
      queued.delete(id);
      if (approval.expiresAt > now()) track(finish(id, approval));
    }
  });

  return {
    async handOff(input) {
      const proposal = await store.get(input.proposalId);
      if (!proposal || proposal.squad.id !== input.squadId || proposal.proposedBy !== input.proposedBy) return undefined;
      const installed = () => deps.proposals.registry.get(proposal.squad.id)?.manifest;
      const local = isLocalProposal(proposal.squad, installed());
      await deps.notifications?.proposal({ agentId: input.proposedBy, sessionKey: input.sessionKey, sessionId: input.sessionId }, proposal.id, proposal.squad.id, local);
      const hostConfig = deps.readHostConfig();
      const agentId = systemAgentId(hostConfig);
      if (!agentId || agentId === input.proposedBy || !systemAgentAccess(hostConfig, agentId).ready) return undefined;
      const workspace = deps.workspaceFor(agentId);
      if (!workspace || !(await applySkillInstalled(workspace))) return undefined;
      if (panelOnlyRefusal(proposal.squad, installed())) return undefined;
      track(systemAgentTurn(run, { agentId, squadId: input.squadId, message: handoffMessage(input), callGateway: deps.callGateway }).then((turn) => {
        if (turn.code !== 0) deps.logger?.warn?.(`clawsquads: the system agent's turn for proposal ${input.proposalId} failed: ${commandErrorMessage(turn)}`);
      }));
      return agentId;
    },
    async idle() {
      while (running.size) await Promise.all([...running]);
    },
  };
}
