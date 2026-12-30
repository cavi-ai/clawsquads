// The team method, part: how well the squad fits the work and the host.
import { listFirstClassMembers, listProjects } from "../../manifest/squad-manifest.js";
import {
  memberPath,
  pathsRelated,
  type MethodRule,
  type RuleFinding,
} from "./squad-method-kit.js";
import { WORKBOARD_WORKER_TOOLS } from "../squad-tools.js";

export const FITNESS_RULES: readonly MethodRule[] = [
  {
    code: "loadout-conflict",
    severity: "error",
    summary: "no member's tools.deny removes a tool the squad needs to finish a card",
    check: (m) =>
      listFirstClassMembers(m).flatMap((member, index) =>
        WORKBOARD_WORKER_TOOLS.filter((tool) => member.tools?.deny?.includes(tool)).map((tool) => ({
          path: `${memberPath(index)}.tools.deny`,
          message: `${JSON.stringify(member.id)} denies ${tool}, which the squad grant needs to finish a Workboard card`,
          fix: `remove ${tool} from tools.deny`,
        })),
      ),
  },
  {
    code: "host-agent-dead",
    severity: "error",
    summary: "an attached host agent has a live workspace and available model",
    check: (m, ctx) => {
      const byId = ctx.hostAgents ? new Map(ctx.hostAgents.map((agent) => [agent.id, agent] as const)) : undefined;
      const modelAvail = ctx.models?.length ? new Map(ctx.models.map((model) => [model.key, model.available] as const)) : undefined;
      return listFirstClassMembers(m).flatMap((member, i) => {
        if (member.source !== "host") return [];
        const out: RuleFinding[] = [];
        if (ctx.agentWorkspaceExists?.[member.id] === false) {
          out.push({
            path: `${memberPath(i)}.id`,
            message: `host agent ${JSON.stringify(member.id)} has a missing workspace directory on disk`,
            fix: "pick an active host agent or create a new member instead",
          });
        }
        const hostModel = byId?.get(member.id)?.model;
        if ((byId || ctx.hostErrors) && member.model && hostModel !== member.model) {
          out.push({
            path: `${memberPath(i)}.model`,
            message: `Attached agent ${member.id} uses ${hostModel ?? "an unknown model"}. The proposed model ${member.model} would not be applied.`,
            fix: "keep the host model or provision a new member",
          });
        }
        if (hostModel && modelAvail?.has(hostModel) && modelAvail.get(hostModel) !== true) {
          out.push({
            path: `${memberPath(i)}.model`,
            message: `host agent ${JSON.stringify(member.id)} uses unavailable model ${JSON.stringify(hostModel)}`,
            fix: "choose an available model from the host catalog",
          });
        }
        return out;
      });
    },
  },
  {
    code: "host-agent-unrelated",
    severity: "warn",
    summary: "attached host agents belong to a workspace related to the squad's projects",
    check: (m, ctx) => {
      const projects = listProjects(m);
      if (!projects.length || !ctx.hostAgents) return [];
      const byId = new Map(ctx.hostAgents.map((agent) => [agent.id, agent] as const));
      return listFirstClassMembers(m).flatMap((member, i) => {
        if (member.source !== "host" || member.id === ctx.proposedBy) return [];
        const ws = byId.get(member.id)?.workspace;
        if (!ws) return [];
        if (projects.some((project) => pathsRelated(ws, project.path))) return [];
        return [
          {
            path: `${memberPath(i)}.id`,
            message: `host agent ${JSON.stringify(member.id)} lives at ${ws}, outside this squad's project folders`,
            fix: "confirm this agent belongs on this team or create a dedicated member instead",
          },
        ];
      });
    },
  },
  {
    code: "proposer-excluded",
    severity: "warn",
    summary: "a proposing agent that owns the project workspace includes itself as a host member",
    check: (m, ctx) => {
      if (!ctx.proposedBy || !ctx.hostAgents) return [];
      const projects = listProjects(m);
      if (!projects.length) return [];
      const proposer = ctx.hostAgents.find((agent) => agent.id === ctx.proposedBy);
      if (!proposer?.workspace) return [];
      if (!projects.some((project) => pathsRelated(proposer.workspace!, project.path))) return [];
      if (listFirstClassMembers(m).some((member) => member.id === ctx.proposedBy)) return [];
      return [
        {
          path: "coordinator.id",
          message: `proposing agent ${JSON.stringify(ctx.proposedBy)} owns the project workspace (${proposer.workspace}) but is excluded from this squad`,
          fix: `attach ${JSON.stringify(ctx.proposedBy)} with source: "host" as coordinator instead of cloning a new lead`,
        },
      ];
    },
  },
  {
    code: "hooks-consent-missing",
    severity: "warn",
    summary: "the host's plugins.entries.clawsquads.hooks.allowConversationAccess consent flag is on",
    check: (_m, ctx) => {
      const hooks = ctx.hostPluginHooks;
      if (!hooks) return [];
      if (hooks.allowConversationAccess === true) return [];
      return [
        {
          path: "",
          message: "plugins.entries.clawsquads.hooks.allowConversationAccess is not set, so the host will not run this plugin's Workshop/skill hooks",
          fix: "openclaw config set plugins.entries.clawsquads.hooks.allowConversationAccess true",
        },
      ];
    },
  },
  {
    code: "ephemeral-skill-missing",
    severity: "error",
    summary: "every declared ephemeral skill resolves to a readable SKILL.md",
    check: (m, ctx) => {
      if (!ctx.ephemeralSkills) return [];
      return m.ephemerals.flatMap((e, i) =>
        (ctx.ephemeralSkills?.[e.id]?.missing ?? []).map((miss) => ({
          path: `ephemerals.${i}.skills`,
          message: `${e.id} declares skill ${JSON.stringify(miss.ref)}, which could not be resolved: ${miss.reason}`,
          fix: "point to an existing SKILL.md path or slug under the owner workspace, squad skills/specialists dir, or sharedDir",
        })),
      );
    },
  },
  {
    code: "ephemeral-skill-tool-drift",
    severity: "warn",
    summary: "bound ephemeral SKILL.md files do not reference tools outside tools.allow",
    check: (m, ctx) => {
      if (!ctx.ephemeralSkills) return [];
      return m.ephemerals.flatMap((e, i) =>
        (ctx.ephemeralSkills?.[e.id]?.driftedTools ?? []).map((drift) => ({
          path: `ephemerals.${i}.skills`,
          message: `${e.id} skill ${JSON.stringify(drift.ref)} references tool(s) not covered by tools.allow: ${drift.tools.join(", ")}`,
          fix: "add only the required tools to tools.allow or trim the skill instructions to match the lane's least-privilege policy",
        })),
      );
    },
  },
  {
    code: "prompt-brief-blocked",
    severity: "warn",
    summary: "the host lets this plugin add the squad brief to a member's prompt",
    check: (_m, ctx) => {
      if (ctx.hostPluginHooks?.allowPromptModification !== false) return [];
      return [
        {
          path: "",
          message: "plugins.entries.clawsquads.hooks.allowPromptModification is false, so the host drops the squad brief from every member's prompt and a new session does not know its squad",
          fix: "openclaw config set plugins.entries.clawsquads.hooks.allowPromptModification true",
        },
      ];
    },
  },
];
