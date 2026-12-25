// The team method, part: how well the squad fits the work and the host.
import { listFirstClassMembers, listProjects } from "../../manifest/squad-manifest.js";
import {
  HEAVY_MODEL_RE,
  hostIds,
  LIGHT_MODEL_RE,
  memberPath,
  pathsRelated,
  ROUTINE_ROLE,
  type MethodRule,
  type RuleFinding,
} from "./squad-method-kit.js";
import { WORKBOARD_WORKER_TOOLS } from "../squad-tools.js";
import { modelProvider } from "../../values.js";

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
    code: "provider-monoculture",
    severity: "warn",
    summary: "multi-member squads diversify across available providers or local models",
    check: (m, ctx) => {
      const members = listFirstClassMembers(m).filter((member) => typeof member.model === "string" && member.model.trim());
      if (members.length < 3) return [];
      const catalog = ctx.modelsFull?.length
        ? ctx.modelsFull
        : (ctx.models ?? []).map((model) => ({ ...model, local: null as boolean | null }));
      if (!catalog.length) return [];
      const localKeys = new Set(catalog.filter((model) => model.local === true).map((model) => model.key));
      const chosenProviders = new Set(members.map((member) => modelProvider(member.model!)));
      if (chosenProviders.size !== 1) return [];
      const onlyProvider = [...chosenProviders][0]!;
      const allLocal = members.every((member) => localKeys.has(member.model!));
      if (allLocal) return [];
      const availableCatalog = catalog.filter((model) => model.available === true);
      const availableProviders = new Set(availableCatalog.map((model) => modelProvider(model.key)));
      const hasLocalAlt = availableCatalog.some((model) => model.local === true);
      if (availableProviders.size < 2 && !hasLocalAlt) return [];
      return [
        {
          path: "specialists",
          message: `all ${members.length} members with explicit models use provider ${JSON.stringify(onlyProvider)} while other providers/local models are available`,
          fix: "assign the best-fit model per role across available providers and local models instead of defaulting to one vendor",
        },
      ];
    },
  },
  {
    code: "model-tier-waste",
    severity: "warn",
    summary: "routine roles use lighter or local models when available",
    check: (m, ctx) => {
      const catalog = ctx.modelsFull?.length ? ctx.modelsFull : undefined;
      if (!catalog) return [];
      const lighter = catalog.filter(
        (model) => model.available === true && (model.local === true || LIGHT_MODEL_RE.test(model.key)),
      );
      if (!lighter.length) return [];
      const suggestions = lighter.slice(0, 3).map((model) => model.key).join(", ");
      return listFirstClassMembers(m).flatMap((member, i) => {
        if (!member.model || !HEAVY_MODEL_RE.test(member.model)) return [];
        const label = [member.role ?? "", member.domain ?? ""].join(" ");
        if (!ROUTINE_ROLE.test(label)) return [];
        return [
          {
            path: `${memberPath(i)}.model`,
            message: `${JSON.stringify(member.id)} handles a routine role (${member.role ?? member.domain}) on heavyweight model ${JSON.stringify(member.model)}`,
            fix: `consider a lighter or local model such as ${suggestions}`,
          },
        ];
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
    code: "first-class-bloat",
    severity: "warn",
    summary: "new first-class agents justify persistent memory and global agent picker cost",
    check: (m, ctx) => {
      const registered = hostIds(ctx);
      const newStanding = listFirstClassMembers(m)
        .map((member, index) => ({ member, index }))
        .filter(({ member }) => member.source !== "host" && !registered?.has(member.id));
      if (!newStanding.length) return [];
      const out: RuleFinding[] = [];
      if (registered?.size) {
        const nextTotal = registered.size + newStanding.length;
        if (nextTotal > 10) {
          out.push({
            path: newStanding.some(({ member }) => member.tier === "specialist") ? "specialists" : "coordinator",
            message: `creating ${newStanding.length} new first-class agent(s) grows the host agent picker from ${registered.size} to ${nextTotal} entries`,
            fix: "promote only roles that genuinely need persistent memory, a dedicated workspace, or direct chat presence; keep isolated/task-scoped lanes in ephemerals",
          });
        } else if (newStanding.length > 2 && m.ephemerals.length === 0) {
          out.push({
            path: "specialists",
            message: `proposing ${newStanding.length} new first-class agents with no ephemerals adds permanent picker entries and workspaces`,
            fix: "move task-scoped or sub-team lanes to ephemerals unless each role genuinely requires persistent memory or direct chat",
          });
        }
      }
      for (const { member, index } of newStanding) {
        if (member.tier !== "specialist") continue;
        const label = [member.role ?? "", member.domain ?? ""].join(" ");
        if (!ROUTINE_ROLE.test(label)) continue;
        out.push({
          path: memberPath(index),
          message: `${JSON.stringify(member.id)} (${member.role ?? member.domain}) is a routine/task-scoped role promoted to a first-class agent`,
          fix: "define it as an ephemeral profile instead unless it genuinely requires persistent cross-session memory or independent chat presence",
        });
      }
      return out;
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
