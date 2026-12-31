// The team method, part: folders, ids and the host the squad runs on.
import path from "node:path";
import { DEFAULT_PROVIDER, resolveAgentConfig, resolveAllowedModelRef } from "openclaw/plugin-sdk/agent-runtime";
import { normalizeAgentId } from "openclaw/plugin-sdk/routing";

import { configuredAgentModel } from "../../host/catalog/model-catalog.js";
import { agentEntry } from "../../host/host-sandbox.js";
import { resolveHostSwarmConfig } from "../../host/swarm-config.js";
import { asRecord, recordOrEmpty } from "../../values.js";
import { isSharedWithSquad, listFirstClassMembers, listSharedMembers } from "../../manifest/squad-manifest.js";
import { listEphemeralBackings } from "../../profiles/ephemeral/ephemeral-backing.js";
import type { SharedMemberDoctorContext } from "../squad-registry.js";
import {
  allHost,
  inside,
  memberPath,
  type MethodRule,
} from "./squad-method-kit.js";

export const HOST_RULES: readonly MethodRule[] = [
  {
    code: "dirs-nested",
    severity: "error",
    summary: "shared and private roots are disjoint",
    check: (m) =>
      inside(m.privateRoot, m.sharedDir) || inside(m.sharedDir, m.privateRoot)
        ? [{ path: "privateRoot", message: "sharedDir and privateRoot overlap; a shared root must never contain a private workspace" }]
        : [],
  },
  {
    code: "dirs-outside-home",
    severity: "warn",
    summary: "directories live under the squads home",
    check: (m, ctx) => {
      if (!ctx.squadsDir) return [];
      const home = path.join(ctx.squadsDir, m.id);
      return (["sharedDir", "privateRoot"] as const).flatMap((key) =>
        inside(m[key], home)
          ? []
          : [{
              path: key,
              message: `${key} is outside ${home}`,
              fix: `not served by the gateway: move it under ${ctx.squadsDir} or set plugins.entries.clawsquads.config.manifestPath`,
            }],
      );
    },
  },
  {
    code: "squad-id-taken",
    severity: "error",
    summary: "the squad id is free",
    check: (m, ctx) =>
      ctx.otherSquadIds?.includes(m.id) ? [{ path: "id", message: `a squad ${JSON.stringify(m.id)} already exists` }] : [],
  },
  {
    code: "member-taken-by-squad",
    severity: "error",
    summary: "a member belongs to one squad",
    check: (m, ctx) => {
      const owners = ctx.otherSquadMembers;
      if (!owners) return [];
      return listFirstClassMembers(m).flatMap((member, i) => {
        const owner = owners[member.id];
        return owner
          ? [{ path: `${memberPath(i)}.id`, message: `OpenClaw agent ${JSON.stringify(member.id)} is already claimed by squad ${JSON.stringify(owner)}` }]
          : [];
      });
    },
  },
  {
    code: "shared-ref-missing",
    severity: "error",
    summary: "every sharedMembers entry resolves to a standing member in its declared homeSquad",
    check: (m, ctx) => {
      const refs = listSharedMembers(m);
      if (!refs.length) return [];
      const catalog = (ctx as typeof ctx & SharedMemberDoctorContext).sharedMemberCatalog;
      const owners = ctx.otherSquadMembers;
      if (!catalog && !owners) return [];
      return refs.flatMap((ref, i) => {
        if (ref.homeSquad === m.id) {
          return [{
            path: `sharedMembers.${i}.homeSquad`,
            message: `shared member ${JSON.stringify(ref.id)} cannot reference its own squad ${JSON.stringify(m.id)} as homeSquad`,
          }];
        }
        const entry = catalog?.[ref.id];
        if (catalog) {
          if (!entry || entry.homeSquad !== ref.homeSquad) {
            return [{
              path: `sharedMembers.${i}`,
              message: `shared member ${JSON.stringify(ref.id)} was not found as a standing member of home squad ${JSON.stringify(ref.homeSquad)}`,
              fix: `ensure ${ref.homeSquad} exists and owns standing member ${ref.id}`,
            }];
          }
          return [];
        }
        const owner = owners?.[ref.id];
        if (owner !== ref.homeSquad) {
          return [{
            path: `sharedMembers.${i}`,
            message: `shared member ${JSON.stringify(ref.id)} was not found in home squad ${JSON.stringify(ref.homeSquad)}`,
            fix: `ensure ${ref.homeSquad} exists and owns standing member ${ref.id}`,
          }];
        }
        return [];
      });
    },
  },
  {
    code: "shared-ref-unauthorized",
    severity: "error",
    summary: "every sharedMembers entry is authorized by the home member's sharedWith list",
    check: (m, ctx) => {
      const refs = listSharedMembers(m);
      if (!refs.length) return [];
      const catalog = (ctx as typeof ctx & SharedMemberDoctorContext).sharedMemberCatalog;
      if (!catalog) return [];
      return refs.flatMap((ref, i) => {
        const entry = catalog[ref.id];
        if (!entry || entry.homeSquad !== ref.homeSquad) return [];
        if (isSharedWithSquad(entry, m.id)) return [];
        return [{
          path: `sharedMembers.${i}`,
          message: `home member ${JSON.stringify(ref.id)} in squad ${JSON.stringify(ref.homeSquad)} does not authorize squad ${JSON.stringify(m.id)} in sharedWith`,
          fix: `add ${JSON.stringify(m.id)} (or "*") to ${ref.id}.sharedWith in squad ${ref.homeSquad}`,
        }];
      });
    },
  },
  {
    code: "identity-missing",
    severity: "warn",
    summary: "members have a face; a host member's face is the host's (its roster identity when the roster is in context)",
    check: (m, ctx) => {
      const roster = ctx.hostAgents ? new Map(ctx.hostAgents.map((agent) => [agent.id, agent] as const)) : undefined;
      return listFirstClassMembers(m).flatMap((member, i) => {
        if (member.identity?.name || member.identity?.emoji) return [];
        if (member.source === "host") {
          // The host owns a host member's identity: with the roster in context it is checked there;
          // without it (every panel snapshot) there is nothing this plugin could be asked to add.
          if (!roster) return [];
          const hostAgent = roster.get(member.id);
          if (hostAgent?.identityName || hostAgent?.identityEmoji) return [];
        }
        return [{ path: `${memberPath(i)}.identity`, message: `${JSON.stringify(member.id)} has no name or emoji` }];
      });
    },
  },
  {
    code: "no-profile",
    severity: "warn",
    summary: "at least one ephemeral profile, skipped for an all-host squad",
    check: (m) =>
      allHost(m) || m.ephemerals.length
        ? []
        : [{ path: "ephemerals", message: "no ephemeral profile: labelled spawns are refused and unlabelled ones run unbounded" }],
  },
  {
    code: "swarm-disabled",
    severity: "warn",
    summary: "tools.swarm is enabled when the squad declares ephemeral lanes",
    check: (m, ctx) => {
      if (ctx.hostConfig === undefined || !m.ephemerals.length) return [];
      return resolveHostSwarmConfig(ctx.hostConfig, m.coordinator.id).enabled
        ? []
        : [{
            path: "",
            message: `OpenClaw tools.swarm is disabled for coordinator ${JSON.stringify(m.coordinator.id)}, so collector fan-out (collect: true, agents.run, agents_wait) is unavailable`,
            fix: "enable tools.swarm globally or on the coordinator in openclaw.json",
          }];
    },
  },
  {
    code: "swarm-default-agent-invalid",
    severity: "warn",
    summary: "tools.swarm.defaultAgentId is not a backing agent and is allowed by the coordinator",
    check: (m, ctx) => {
      if (ctx.hostConfig === undefined) return [];
      const def = resolveHostSwarmConfig(ctx.hostConfig, m.coordinator.id).defaultAgentId;
      if (!def) return [];
      const defId = normalizeAgentId(def);
      if (defId !== def.toLowerCase()) {
        return [{ path: "", message: `OpenClaw tools.swarm.defaultAgentId (${JSON.stringify(def)}) is not a valid agent ID` }];
      }
      if (defId.includes("-eph-") || listEphemeralBackings(m).some((b) => b.agentId === defId)) {
        return [{
          path: "",
          message: `OpenClaw tools.swarm.defaultAgentId (${JSON.stringify(def)}) points to a backing agent; collectors omitting agentId will target that backing`,
          fix: "set tools.swarm.defaultAgentId to a dedicated non-backing worker agent or clear it",
        }];
      }
      const coordinator = m.coordinator.id;
      const defaults = recordOrEmpty(recordOrEmpty(recordOrEmpty(ctx.hostConfig).agents).defaults);
      const rawAllow = ctx.hostDelegation?.[coordinator] ?? recordOrEmpty(agentEntry(ctx.hostConfig, coordinator)?.subagents).allowAgents
        ?? recordOrEmpty(defaults.subagents).allowAgents;
      const allow = Array.isArray(rawAllow)
        ? rawAllow.flatMap((id) => typeof id === "string" && id.trim() ? [id.trim()] : [])
        : [coordinator];
      if (!allow.includes("*") && !allow.some((id) => normalizeAgentId(id) === defId)) {
        return [{
          path: "",
          message: `OpenClaw tools.swarm.defaultAgentId (${JSON.stringify(def)}) is not permitted by coordinator ${JSON.stringify(coordinator)}'s subagents.allowAgents, so collector spawns omitting agentId will fail`,
          fix: `add ${JSON.stringify(def)} to agents.entries.${coordinator}.subagents.allowAgents or clear tools.swarm.defaultAgentId`,
        }];
      }
      if (defId !== normalizeAgentId(coordinator) && ctx.hostAgents && !ctx.hostAgents.some(({ id }) => normalizeAgentId(id) === defId)) {
        return [{
          path: "",
          message: `OpenClaw tools.swarm.defaultAgentId (${JSON.stringify(def)}) is missing from the OpenClaw agent registry`,
          fix: "set tools.swarm.defaultAgentId to a configured worker or clear it",
        }];
      }
      return [];
    },
  },
  {
    code: "swarm-spawn-depth",
    severity: "warn",
    summary: "maxSpawnDepth stays at 2 or below for flat collector groups",
    check: (m, ctx) => {
      if (ctx.hostConfig === undefined || !m.ephemerals.length) return [];
      const depth = resolveHostSwarmConfig(ctx.hostConfig, m.coordinator.id).maxSpawnDepth;
      return depth !== undefined && depth > 2
        ? [{
            path: "",
            message: `OpenClaw maxSpawnDepth is ${depth} (agents.defaults.subagents.maxSpawnDepth); deep nesting weakens Swarm group caps and observability`,
            fix: "set agents.defaults.subagents.maxSpawnDepth to 1 (or 2 for coordinator -> director -> lane squads)",
          }]
        : [];
    },
  },
  {
    code: "host-model-restricted",
    severity: "error",
    summary: "each standing member's configured model is permitted by OpenClaw modelPolicy.allow",
    check: (m, ctx) => {
      const hostConfig = asRecord(ctx.hostConfig);
      if (!hostConfig) return [];
      const cfg = hostConfig as Parameters<typeof resolveAllowedModelRef>[0]["cfg"];
      return listFirstClassMembers(m).flatMap((member, i) => {
        const entry = resolveAgentConfig(cfg, member.id);
        if (!entry) return [];
        const memberAllow = entry.modelPolicy?.allow;
        const allow = memberAllow ?? cfg.agents?.defaults?.modelPolicy?.allow;
        if (!Array.isArray(allow) || !allow.length) return [];
        const primary = configuredAgentModel(cfg, member.id);
        if (!primary) return [];
        const resolved = resolveAllowedModelRef({
          cfg, agentId: member.id, raw: primary, defaultProvider: DEFAULT_PROVIDER, catalog: [],
        });
        if (!("error" in resolved)) return [];
        const policyPath = memberAllow
          ? `agents.entries.${member.id}.modelPolicy.allow`
          : "agents.defaults.modelPolicy.allow";
        return [{
          path: `${memberPath(i)}.model`,
          message: `${member.id} uses model "${primary}", which is blocked by OpenClaw modelPolicy.allow (OpenClaw shows Model as "Not set" and locks selection).`,
          fix: `Add "${primary}" to ${policyPath} or switch ${member.id} to an allowed model.`,
        }];
      });
    },
  },
  {
    code: "host-unreachable",
    severity: "warn",
    summary: "the host answered",
    check: (_m, ctx) => (ctx.hostErrors ?? []).map((error) => ({ path: "", message: `host rules skipped: ${error}` })),
  },
];
