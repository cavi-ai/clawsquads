// The gateway's system agent as ClawSquads uses it: the one agent that may ask the operator to approve
// a squad plan another agent filed.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import fs from "node:fs/promises";
import path from "node:path";

import { listHostAgents } from "../host/host-roster.js";
import { grantTools, toolAccess, type ProposerAccess } from "../host/member/proposer-access.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { ensureVisibleRunSession } from "../runners/run-session.js";
import { scopedSquadSessionKey, squadSessionKey } from "../host/session-key.js";
import { atomicWrite } from "../memory/fact-file.js";
import { resolvePackageDir } from "../package-dir.js";
import type { ClawCommandResult, ClawCommandRunner } from "../runners/claws-add-runner.js";
import { SYSTEM_AGENT_TOOLS } from "./squad-tools.js";
import { asRecord } from "../values.js";

export const APPLY_SKILL = "apply-squad";
export const NO_SYSTEM_AGENT = "No system agent is set on this gateway. Set agents.defaults.systemAgent.agentId, then run this again.";
/** Covers the wait on the operator's approval prompt. */
export const SYSTEM_AGENT_TURN_TIMEOUT_SECONDS = 900;

/** The agent the host names in `agents.defaults.systemAgent.agentId`. */
export function systemAgentId(hostConfig: unknown): string | undefined {
  const id = asRecord(asRecord(asRecord(asRecord(hostConfig)?.agents)?.defaults)?.systemAgent)?.agentId;
  return typeof id === "string" && id.trim() ? id.trim() : undefined;
}

export function systemAgentAccess(hostConfig: unknown, agentId: string): ProposerAccess {
  return toolAccess(hostConfig, agentId, SYSTEM_AGENT_TOOLS);
}

/** <packageRoot>/skills-operator, the folder of operator skills the plugin ships. */
export function resolveOperatorSkillsDir(startDir?: string): string {
  return resolvePackageDir("skills-operator", startDir);
}

/** Where the host loads an operator skill from: the system agent's own workspace. */
export function applySkillPath(workspace: string): string {
  return path.join(workspace, "skills", APPLY_SKILL, "SKILL.md");
}

const packagedApplySkill = (): string => path.join(resolveOperatorSkillsDir(), APPLY_SKILL, "SKILL.md");
const readText = (file: string): Promise<string | undefined> => fs.readFile(file, "utf8").catch(() => undefined);

/** Whether the workspace holds this build's apply-squad skill. */
export async function applySkillInstalled(workspace: string): Promise<boolean> {
  const installed = await readText(applySkillPath(workspace));
  if (installed === undefined) return false;
  try {
    return installed === (await readText(packagedApplySkill()));
  } catch {
    return false;
  }
}

export async function installApplySkill(workspace: string): Promise<{ path: string; state: "written" | "kept" }> {
  const target = applySkillPath(workspace);
  if (await applySkillInstalled(workspace)) return { path: target, state: "kept" };
  await atomicWrite(target, await fs.readFile(packagedApplySkill(), "utf8"));
  return { path: target, state: "written" };
}

export type SystemAgentSetupDeps = {
  run: ClawCommandRunner;
  readHostConfig: () => unknown;
  mutateConfig: (params: { mutate: (draft: Record<string, unknown>) => void }) => Promise<unknown>;
  /** One line when the gateway has work in flight; asked before a config write. */
  liveSwapRefusal?: () => Promise<string | undefined>;
};

export type SystemAgentSetupResult =
  | { ok: true; agentId: string; granted: boolean; skill: { path: string; state: "written" | "kept" } }
  | { ok: false; errors: string[] };

/** Gives the gateway's system agent the squad_apply tool, when its policy leaves it out, and the apply-squad skill. */
export async function setupSystemAgent(deps: SystemAgentSetupDeps): Promise<SystemAgentSetupResult> {
  const hostConfig = deps.readHostConfig();
  const agentId = systemAgentId(hostConfig);
  if (!agentId) return { ok: false, errors: [NO_SYSTEM_AGENT] };
  const agent = (await listHostAgents(deps.run)).find((entry) => entry.id === agentId);
  if (!agent) return { ok: false, errors: [`system agent ${JSON.stringify(agentId.slice(0, 80))} is not on this gateway`] };
  if (!agent.workspace) return { ok: false, errors: [`system agent ${agent.id} has no workspace on this gateway`] };
  const access = systemAgentAccess(hostConfig, agentId);
  if (access.blockedByDeny) return { ok: false, errors: [`A deny rule blocks squad_apply for ${agent.identityName ?? agent.id}.`] };
  if (access.blockedByGlobal) return { ok: false, errors: ["The gateway's global tool list blocks squad_apply."] };
  await fs.access(packagedApplySkill());
  let granted = false;
  if (!access.ready) {
    const busy = await deps.liveSwapRefusal?.();
    if (busy) return { ok: false, errors: [busy] };
    try {
      await deps.mutateConfig({
        mutate: (draft) => {
          if (systemAgentId(draft) !== agentId) throw new Error("The system agent changed during setup. Run setup again for the current system agent.");
          const current = systemAgentAccess(draft, agentId);
          if (current.blockedByDeny || current.blockedByGlobal) throw new Error("The current tool policy blocks squad_apply.");
          if (!current.ready) granted = grantTools(draft, agentId, SYSTEM_AGENT_TOOLS).changed;
        },
      });
    } catch (error) {
      return { ok: false, errors: [formatErrorMessage(error)] };
    }
  }
  return { ok: true, agentId, granted, skill: await installApplySkill(agent.workspace) };
}

/** One turn of the system agent in the squad's own apply session, never its main chat. */
export async function systemAgentTurn(
  run: ClawCommandRunner,
  input: { agentId: string; squadId: string; message: string; callGateway?: GatewayRpcCaller },
): Promise<ClawCommandResult> {
  await ensureVisibleRunSession(input.callGateway, {
    sessionKey: scopedSquadSessionKey(input.agentId, input.squadId, "apply"),
    agentId: input.agentId,
    prefix: input.squadId,
    title: "apply",
  });
  return run([
    "agent",
    "--agent", input.agentId,
    "--session-key", squadSessionKey(input.squadId, "apply"),
    "--message", input.message,
    "--json",
    "--timeout", String(SYSTEM_AGENT_TURN_TIMEOUT_SECONDS),
  ]);
}
