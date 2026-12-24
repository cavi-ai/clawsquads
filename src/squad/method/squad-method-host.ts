// The team method, part: folders, ids and the host the squad runs on.
import path from "node:path";

import { listFirstClassMembers } from "../../manifest/squad-manifest.js";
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
    code: "host-unreachable",
    severity: "warn",
    summary: "the host answered",
    check: (_m, ctx) => (ctx.hostErrors ?? []).map((error) => ({ path: "", message: `host rules skipped: ${error}` })),
  },
];
