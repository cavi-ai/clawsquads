// Squad tools. Every call answers from the caller's own squad, found via `ctx.agentId` — the host's
// identity for the agent making the tool call — so a member never sees, or can ask for, another
// squad's roster or profiles.
import { Type } from "typebox";
import type { OpenClawPluginApi } from "../api.js";
import {
  profilesForCaller,
  PROFILE_SUPPORT_NOTE,
  resolveEphemeralProfile,
} from "./profiles/ephemeral/ephemeral-profile.js";
import { PROFILE_LABEL_PREFIX } from "./profiles/ephemeral/ephemeral-spawn-hook.js";
import { clusterMcpTools, MAX_PROFILE_TOOLS, toProposalEphemerals } from "./profiles/mcp-profiler.js";
import { MAX_PROPOSAL_EPHEMERALS } from "./squad/proposals/squad-proposals.js";
import { authorizedSharedHome, notAMemberMessage, resolveCaller, type SquadRegistry, type SquadRouter } from "./squad/squad-registry.js";
import { buildSquadBrief, formatSquadBriefDetail } from "./squad/health/squad-brief.js";
import { buildSquadRoster, formatSquadRoster } from "./squad/squad-roster.js";
import { registerSwarmTools } from "./swarm/swarm-tools.js";
import { failureText } from "./values.js";

export type SquadToolDeps = {
  /** The caller's squad, by the agent id the host reports for the tool call. */
  router: SquadRouter;
  registry?: Pick<SquadRegistry, "byMember">;
};

export function registerSquadTools(api: OpenClawPluginApi, deps: SquadToolDeps): void {
  const { router } = deps;

  api.registerTool(
    (ctx) => ({
      name: "squad_roster",
      label: "Squad roster",
      description:
        "List the agents in your squad with their roles, the container path of the shared squad directory, every workflow's steps, and which work goes to which member, workflow or profile. Use before handing work to a teammate.",
      parameters: Type.Object({
        agentId: Type.Optional(
          Type.String({ description: "Your own agent id; only needed when the host does not identify you." }),
        ),
      }),
      async execute(_toolCallId, params) {
        const { agentId: claimed } = params as { agentId?: string };
        const caller = resolveCaller(ctx.agentId, claimed);
        if (!caller.ok) {
          return { content: [{ type: "text", text: `No roster: ${failureText(caller)}` }], details: { squad: null } };
        }
        const manifest = router.squadFor(caller.agentId);
        if (!manifest) {
          const squads = router.squadIds();
          return { content: [{ type: "text", text: notAMemberMessage(caller.agentId, squads) }], details: { squad: null, squads } };
        }
        const rosterManifest = manifest.sharedMembers?.length
          ? { ...manifest, sharedMembers: manifest.sharedMembers.filter((ref) => authorizedSharedHome(deps.registry, manifest, ref.id)) }
          : manifest;
        const roster = buildSquadRoster(rosterManifest, caller.agentId);
        const brief = caller.agentId ? buildSquadBrief(rosterManifest, caller.agentId) : undefined;
        const detail = brief ? formatSquadBriefDetail(brief) : "";
        return {
          content: [{ type: "text", text: formatSquadRoster(roster) + (detail ? "\n\n" + detail : "") }],
          details: { ...roster, ...(brief ? { brief } : {}) },
        };
      },
    }),
    { name: "squad_roster" },
  );

  api.registerTool(
    (ctx) => ({
      name: "squad_ephemeral_profile",
      label: "Squad ephemeral profile",
      description:
        'Look up an on-demand profile available to you in squad_roster. To run it, call sessions_spawn with label "eph:<profile-id>". A hybrid profile keeps private notes for its owner between runs.',
      parameters: Type.Object({
        profile: Type.String({ description: "Ephemeral profile id from squad_roster." }),
      }),
      async execute(_toolCallId, params) {
        const manifest = router.squadFor(ctx.agentId);
        if (!manifest) {
          const squads = router.squadIds();
          return { content: [{ type: "text", text: notAMemberMessage(ctx.agentId, squads) }], details: { profile: null, squads } };
        }
        const { profile: profileId } = params as { profile: string };
        const available = profilesForCaller(manifest, ctx.agentId);
        const profile = available.find((entry) => entry.id === profileId.trim());
        if (!profile) {
          const known = available.map((entry) => entry.id);
          return {
            content: [
              {
                type: "text",
                text: known.length
                  ? `Profile ${JSON.stringify(profileId)} is unavailable. Choose from ${known.join(", ")}.`
                  : `There are no ephemeral profiles available to you in ${manifest.id}.`,
              },
            ],
            details: { profile: null, known },
          };
        }
        const resolved = resolveEphemeralProfile(manifest, profile);
        const applied = Object.entries(resolved.applied)
          .map(([key, value]) => `${key}=${String(value)}`)
          .join(", ");
        const pendingKeys = Object.keys(resolved.requiresProfileSupport);
        const lines = [
          `Profile ${resolved.id}: ${resolved.purpose}`,
          ...(resolved.memory ? [`Private workspace memory for ${resolved.owner} persists across runs.`] : []),
          `Spawn it: sessions_spawn with label "${PROFILE_LABEL_PREFIX}${resolved.id}".`,
          applied
            ? `Applied to that spawn automatically: ${applied}`
            : "This profile declares no spawn overrides.",
        ];
        if (resolved.workspaceSkills?.length) {
          lines.push(`Workspace skills configured for up: ${resolved.workspaceSkills.join(", ")}`);
        }
        if (pendingKeys.length) {
          lines.push(
            `Declared but not enforceable by this runtime (${pendingKeys.join(", ")}). ${PROFILE_SUPPORT_NOTE}`,
          );
        }
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: resolved,
        };
      },
    }),
    { name: "squad_ephemeral_profile" },
  );

  api.registerTool(
    () => ({
      name: "squad_profile_mcp",
      label: "Squad profile MCP tools",
      description:
        "Partition a large MCP tool catalog (e.g. 350+ tools) into focused ephemeral profiles (<=maxPerProfile tools each) with per-turn token reduction estimates, ready to pass into squad_propose.ephemerals.",
      parameters: Type.Object({
        tools: Type.Array(Type.String(), {
          description: "List of MCP tool names to partition.",
        }),
        maxPerProfile: Type.Optional(
          Type.Integer({ minimum: 1, maximum: MAX_PROFILE_TOOLS, description: "Maximum number of tools per generated profile (default 20)." }),
        ),
        maxProfiles: Type.Optional(
          Type.Integer({ minimum: 1, maximum: 64, description: `Cap on total generated profiles (default ${MAX_PROPOSAL_EPHEMERALS}, matching squad_propose).` }),
        ),
        prefix: Type.Optional(
          Type.String({ description: "Optional id prefix for generated profiles." }),
        ),
        model: Type.Optional(
          Type.String({ description: "Optional model key applied to generated profiles." }),
        ),
        modelWhy: Type.Optional(
          Type.String({ description: "Optional rationale for the chosen model." }),
        ),
      }),
      async execute(_toolCallId, params) {
        const input = params as {
          tools: string[];
          maxPerProfile?: number;
          maxProfiles?: number;
          prefix?: string;
          model?: string;
          modelWhy?: string;
        };
        const plan = clusterMcpTools(input.tools ?? [], {
          ...(input.maxPerProfile !== undefined ? { maxPerProfile: input.maxPerProfile } : {}),
          maxProfiles: input.maxProfiles ?? MAX_PROPOSAL_EPHEMERALS,
          ...(input.prefix ? { prefix: input.prefix } : {}),
        });
        const ephemerals = toProposalEphemerals(plan.profiles, {
          ...(input.model ? { model: input.model } : {}),
          ...(input.modelWhy ? { modelWhy: input.modelWhy } : {}),
        });
        const s = plan.summary;
        const lines = [
          `Partitioned ${s.totalTools} tool(s) into ${s.profileCount} profile(s) (max ${s.maxToolsPerProfile}/profile, ~${s.reductionPct}% fewer tool tokens/turn: ${s.baselineTokensPerTurn} -> ${s.peakProfileTokensPerTurn}).`,
          ...plan.profiles.map((p) => `- ${p.id} (${p.toolCount}): ${p.allowPatterns.join(", ")}`),
        ];
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { summary: s, profiles: plan.profiles, ephemerals },
        };
      },
    }),
    { name: "squad_profile_mcp" },
  );

  registerSwarmTools(api, { router });
}
