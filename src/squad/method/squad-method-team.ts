// The team method, part: who is in the squad and how the team is shaped.
import path from "node:path";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";

import { listFirstClassMembers, listSharedMembers, listWorkflows } from "../../manifest/squad-manifest.js";
import { parseRoleRef } from "../../manifest/role-source.js";
import { agentSandboxMode, hostDefaultBackend } from "../../host/host-sandbox.js";
import {
  DIRECTOR_ORCHESTRATOR_TOOLS,
  isDirectorRole,
  isOverbroadDirectorAllowlist,
  isUnboundedDirector,
} from "../../profiles/director-profiles.js";
import { assertBackingMemoryScope, backingCollision, hasEphemeralBacking, isOwnedBackingWorkspace, listEphemeralBackings } from "../../profiles/ephemeral/ephemeral-backing.js";
import { toolPatternsOverlap } from "../../profiles/ephemeral/lane-runtime-enforce.js";
import { exactLaneModel } from "../routing/lane-model-policy.js";
import {
  allHost,
  hostIds,
  memberPath,
  REVIEW_ROLE,
  REVIEW_STEP,
  type MethodRule,
  type RuleFinding,
} from "./squad-method-kit.js";
import { resolveMemberWorkspace } from "../../host/member/member-folder.js";

const PROSE_SKILL_REF_RE = /(?:SKILL\.md|\bskills\/|\bskill\s+file\b|\b[\w./-]+\.skill\b)/i;
const EPHEMERAL_ROSTER_BLOAT_THRESHOLD = 8;

export const TEAM_RULES: readonly MethodRule[] = [
  {
    code: "coordinator-role",
    severity: "error",
    summary: "the coordinator has a role, set or from its role Template",
    check: (m) =>
      m.coordinator.role || parseRoleRef(m.coordinator.template ?? "")
        ? []
        : [{ path: "coordinator.role", message: "the coordinator has no role", fix: 'set coordinator.role, e.g. "planner"' }],
  },
  {
    code: "specialist-domain",
    severity: "error",
    summary: "every specialist owns a domain",
    check: (m) =>
      m.specialists.flatMap((specialist, i) =>
        specialist.domain
          ? []
          : [{ path: `specialists.${i}.domain`, message: `specialist ${JSON.stringify(specialist.id)} has no domain`, fix: 'set a lower-kebab domain, e.g. "delivery"' }],
      ),
  },
  {
    code: "specialist-count",
    severity: "warn",
    summary: "two to five specialists, skipped for an all-host squad",
    check: (m) =>
      allHost(m) || (m.specialists.length >= 2 && m.specialists.length <= 5)
        ? []
        : [{ path: "specialists", message: `${m.specialists.length} specialist(s); the method wants two to five` }],
  },
  {
    code: "domain-unique",
    severity: "warn",
    summary: "specialists do not share a domain",
    check: (m) => {
      const first = new Map<string, string>();
      const out: RuleFinding[] = [];
      m.specialists.forEach((specialist, i) => {
        if (!specialist.domain) return;
        const owner = first.get(specialist.domain);
        if (owner === undefined) {
          first.set(specialist.domain, specialist.id);
          return;
        }
        out.push({
          path: `specialists.${i}.domain`,
          message: `domain ${JSON.stringify(specialist.domain)} is also owned by specialist ${JSON.stringify(owner)}; they share one memory scope`,
        });
      });
      return out;
    },
  },
  {
    code: "review-role",
    severity: "warn",
    summary: "someone reviews (or a workflow has a check/approval gate), skipped for an all-host squad",
    check: (m) => {
      if (allHost(m)) return [];
      if (listFirstClassMembers(m).some((member) => member.role !== undefined && REVIEW_ROLE.test(member.role))) return [];
      const hasWorkflowGateOrCheck = listWorkflows(m).some((wf) =>
        wf.steps.some((step) => Boolean(step.approval?.prompt) || REVIEW_STEP.test(step.id) || REVIEW_STEP.test(step.title)),
      );
      return hasWorkflowGateOrCheck
        ? []
        : [{ path: "specialists", message: "no member has a review, QA, critic, or audit role", fix: 'add a specialist with role "reviewer"' }];
    },
  },
  {
    code: "id-collision",
    severity: "error",
    summary: "a new member id is free on the host, or is this squad's own member",
    check: (m, ctx) => {
      if (!ctx.hostAgents) return [];
      const byId = new Map(ctx.hostAgents.map((agent) => [agent.id, agent] as const));
      return listFirstClassMembers(m).flatMap((member, i) => {
        if (member.source === "host") return [];
        const hostAgent = byId.get(member.id);
        if (!hostAgent) return [];
        // The squad's own provisioned member is a host agent too (this plugin created it via
        // `agents add`); only a host agent living somewhere else is an actual collision.
        const ownWorkspace = resolveMemberWorkspace(m, member.id);
        if (hostAgent.workspace !== undefined && path.resolve(hostAgent.workspace) === ownWorkspace) {
          return [];
        }
        // `templates add` places template members in OpenClaw's own workspace directory rather
        // than `<privateRoot>/<id>`. For an already-installed squad (not create/proposal) whose
        // template member is not claimed by another squad, that host agent belongs to this squad.
        if (member.source === "template" && !ctx.pendingProvisioning && member.template &&
          ctx.registeredTemplates?.[member.id] === member.template && !ctx.otherSquadMembers?.[member.id]) {
          return [];
        }
        const at = hostAgent.workspace ? ` at ${hostAgent.workspace}` : "";
        return [{ path: `${memberPath(i)}.id`, message: `the host already has an agent ${JSON.stringify(member.id)}${at}`, fix: 'pick another id, or set source: "host" to attach that agent' }];
      });
    },
  },
  {
    code: "backing-conflict",
    severity: "error",
    summary: "every backing agent belongs to its profile",
    check: (m, ctx) => {
      const standing = listFirstClassMembers(m);
      const members = new Set(standing.map((member) => member.id));
      const owned = new Set(ctx.hostAgents?.filter((agent) => isOwnedBackingWorkspace(agent.id, agent.workspace)).map((agent) => agent.id));
      const attachments = standing.flatMap((member, index) => member.source === "host" && owned.has(member.id)
        ? [{ path: `${memberPath(index)}.id`, message: `${member.id} is a profile backing and cannot be attached as a standing member.` }]
        : []);
      return [...attachments, ...listEphemeralBackings(m).flatMap((backing) => {
        const agent = ctx.hostAgents?.find((a) => a.id === backing.agentId);
        const owner = ctx.otherSquadMembers?.[backing.agentId];
        const problem = members.has(backing.agentId) || owner
          ? `Backing agent ${backing.agentId} is already claimed by squad ${owner ?? m.id}.`
          : agent && backingCollision(backing, agent.workspace);
        members.add(backing.agentId);
        return problem ? [{ path: "ephemerals", message: problem }] : [];
      })];
    },
  },
  {
    code: "profile-memory",
    severity: "error",
    summary: "private profile memory has a dedicated sandbox and search index",
    check: (m, ctx) => {
      if (!m.ephemerals.some((e) => e.memory)) return [];
      try {
        assertBackingMemoryScope(listEphemeralBackings(m), ctx.hostConfig, m.sandbox);
        return [];
      } catch (error) {
        return [{ path: "ephemerals", message: formatErrorMessage(error) }];
      }
    },
  },
  {
    code: "broad-lead-tools",
    severity: "warn",
    summary: "managed directors with ephemerals use a lean orchestration tool allowlist",
    check: (m) => listFirstClassMembers(m).flatMap((member, i) => {
      if (member.source === "host") return [];
      if (isUnboundedDirector(m, member)) {
        return [{
          path: `${memberPath(i)}.tools.allow`,
          message: `${JSON.stringify(member.id)} directs ephemerals without a tool allowlist and can inherit broad host or MCP tool catalogs`,
          fix: `set tools.allow to the orchestration tools (${DIRECTOR_ORCHESTRATOR_TOOLS.join(", ")})`,
        }];
      }
      if (isOverbroadDirectorAllowlist(m, member)) {
        return [{
          path: `${memberPath(i)}.tools.allow`,
          message: `${JSON.stringify(member.id)} carries MCP wildcards or execution tools directly instead of delegating them to scoped ephemeral lanes`,
          fix: `keep tools.allow on orchestration tools (${DIRECTOR_ORCHESTRATOR_TOOLS.join(", ")}) and move execution/MCP tools onto ephemeral profiles`,
        }];
      }
      return [];
    }),
  },
  {
    code: "tool-deny-overlaps-wildcard",
    severity: "warn",
    summary: "denied tools can remain visible in the prompt if an allow wildcard covers them",
    check: (m) => {
      const policies = [
        ...listFirstClassMembers(m).map(({ tools }, index) => ({ tools, path: memberPath(index) })),
        ...m.ephemerals.map(({ tools }, index) => ({ tools, path: `ephemerals.${index}` })),
      ];
      return policies.flatMap(({ tools, path }) => {
        const wildcards = tools?.allow?.filter((allow) => allow.includes("*"));
        if (!wildcards?.length || !tools?.deny) return [];
        return tools.deny.flatMap((deny, index) => {
          const wildcard = wildcards.find((allow) => toolPatternsOverlap(allow, deny));
          return wildcard ? [{
            path: `${path}.tools.deny.${index}`,
            message: `${JSON.stringify(deny)} overlaps allow wildcard ${JSON.stringify(wildcard)}. Denied tools can still appear in the prompt.`,
            fix: "Use explicit tools.allow entries or generate them with clawsquads profile-mcp.",
          }] : [];
        });
      });
    },
  },
  {
    code: "director-missing-lanes",
    severity: "warn",
    summary: "a specialist domain director owns at least one domain or owned ephemeral lane",
    check: (m) => m.specialists.flatMap((member, i) => {
      if (!member.domain || !isDirectorRole(member.role)) return [];
      const hasLane = m.ephemerals.some((e) => e.owner === member.id || e.domain === member.domain);
      return hasLane ? [] : [{
        path: `specialists.${i}`,
        message: `director ${JSON.stringify(member.id)} (domain ${JSON.stringify(member.domain)}) has no owned or domain-matched ephemeral lanes`,
        fix: `add ephemeral profiles with domain "${member.domain}" and owner "${member.id}"`,
      }];
    }),
  },
  {
    code: "ephemeral-missing-model",
    severity: "warn",
    summary: "every ephemeral declares an explicit provider/model key so spawns are not blocked",
    check: (m) => m.ephemerals.flatMap((e, i) =>
      exactLaneModel(e.model) ? [] : [{
        path: `ephemerals.${i}.model`,
        message: `${e.id} has no explicit provider/model key; sessions_spawn(label="eph:${e.id}") will be blocked at runtime`,
        fix: "set an explicit provider/model key on this ephemeral profile",
      }],
    ),
  },
  {
    code: "ephemeral-missing-tools",
    severity: "warn",
    summary: "every ephemeral declares an explicit tools.allow or tools.deny policy",
    check: (m) => m.ephemerals.flatMap((e, i) =>
      (e.tools?.allow?.length || e.tools?.deny?.length) ? [] : [{
        path: `ephemerals.${i}.tools`,
        message: `${JSON.stringify(e.id)} declares neither tools.allow nor tools.deny; unscoped ephemerals risk inheriting overbroad host or plugin catalogs`,
        fix: "Set a least-privilege role-specific tools.allow list (or split large plugin/MCP catalogs with clawsquads profile-mcp).",
      }],
    ),
  },
  {
    code: "ephemeral-missing-timeout",
    severity: "warn",
    summary: "every ephemeral declares a positive runTimeoutSeconds",
    check: (m) => m.ephemerals.flatMap((e, i) =>
      typeof e.runTimeoutSeconds === "number" && e.runTimeoutSeconds > 0 ? [] : [{
        path: `ephemerals.${i}.runTimeoutSeconds`,
        message: `${JSON.stringify(e.id)} omits a positive runTimeoutSeconds; spawned runs can hang or consume unbounded budget`,
        fix: "Set an explicit positive runTimeoutSeconds matched to the role's workload.",
      }],
    ),
  },
  {
    code: "ephemeral-prose-skill-unbound",
    severity: "warn",
    summary: "ephemerals that mention skills in prose bind them explicitly in skills[]",
    check: (m) => m.ephemerals.flatMap((e, i) => {
      const prose = [e.purpose, e.persona].filter(Boolean).join("\n");
      if (!PROSE_SKILL_REF_RE.test(prose)) return [];
      const normalize = (ref: string) => ref.replace(/^\.\//, "");
      const bound = new Set(e.skills?.map(normalize));
      const refs = new Set((prose.match(/[\w./@-]+\/SKILL\.md\b|[\w./@-]+\.skill\b/gi) ?? []).map(normalize));
      const missing = [...refs].filter((ref) => !bound.has(ref));
      if (bound.size && !missing.length) return [];
      return [{
        path: `ephemerals.${i}.skills`,
        message: missing.length
          ? `${JSON.stringify(e.id)} references unbound skills in prose: ${missing.join(", ")}`
          : `${JSON.stringify(e.id)} references a skill in prose (purpose/persona) without binding it in skills[]`,
        fix: "Bind the referenced skill path or ref explicitly in skills[] so it is loaded and verifiable at runtime.",
      }];
    }),
  },
  {
    code: "ephemeral-roster-bloat",
    severity: "warn",
    summary: "large ephemeral rosters (>8) are reviewed for overlapping roles",
    check: (m) => m.ephemerals.length > EPHEMERAL_ROSTER_BLOAT_THRESHOLD ? [{
      path: "ephemerals",
      message: `${m.ephemerals.length} ephemeral profiles declared; rosters above ${EPHEMERAL_ROSTER_BLOAT_THRESHOLD} should be audited for overlapping roles and consolidated`,
      fix: "Evaluate overlapping responsibilities and merge redundant profiles to optimize for effective coverage rather than headcount.",
    }] : [],
  },
  {
    code: "ephemeral-unenforced",
    severity: "error",
    summary: "every independent profile boundary has enforceable permissions",
    check: (m, ctx) => m.ephemerals.flatMap((e, i) => {
      const findings: RuleFinding[] = [];
      if (e.sharedRoots?.length) findings.push({ path: `ephemerals.${i}.sharedRoots`, message: "Ephemeral shared roots cannot be mounted. Pass a scoped artifact instead." });
      if (!hasEphemeralBacking(e) && e.openshellPolicy) {
        findings.push({ path: `ephemerals.${i}.tools.allow`, message: `${e.id} needs an explicit tool allowlist and backing isolation for its own OpenShell policy.` });
      } else if (e.openshellPolicy && (!m.sandbox.enabled || (m.sandbox.backend ?? (ctx.hostConfig !== undefined ? hostDefaultBackend(ctx.hostConfig) : "openshell")) !== "openshell")) {
        findings.push({ path: `ephemerals.${i}.openshellPolicy`, message: `${e.id} requires an OpenShell sandbox.` });
      }
      return findings;
    }),
  },
  {
    code: "ephemeral-id-collision",
    severity: "warn",
    summary: "an ephemeral id is not a host agent",
    check: (m, ctx) => {
      const ids = hostIds(ctx);
      if (!ids) return [];
      return m.ephemerals.flatMap((ephemeral, i) =>
        ids.has(ephemeral.id)
          ? [{ path: `ephemerals.${i}.id`, message: `the host has an agent ${JSON.stringify(ephemeral.id)}; "eph:${ephemeral.id}" reads as that agent` }]
          : [],
      );
    },
  },
  {
    code: "shared-ref-collision",
    severity: "error",
    summary: "sharedMembers ids do not collide with local members, ephemerals, or other shared refs",
    check: (m) => {
      const refs = listSharedMembers(m);
      if (!refs.length) return [];
      const local = new Map<string, string>();
      for (const member of listFirstClassMembers(m)) local.set(member.id, member.tier);
      for (const eph of m.ephemerals) local.set(eph.id, "ephemeral");
      const seen = new Set<string>();
      return refs.flatMap((ref, i) => {
        const collision = local.get(ref.id);
        if (collision) {
          return [{
            path: `sharedMembers.${i}.id`,
            message: `shared member ${JSON.stringify(ref.id)} collides with local ${collision} ${JSON.stringify(ref.id)}`,
          }];
        }
        if (seen.has(ref.id)) {
          return [{
            path: `sharedMembers.${i}.id`,
            message: `shared member ${JSON.stringify(ref.id)} is listed more than once`,
          }];
        }
        seen.add(ref.id);
        return [];
      });
    },
  },
  {
    code: "host-member-missing",
    severity: "error",
    summary: "a host member exists on the host",
    check: (m, ctx) => {
      const ids = hostIds(ctx);
      if (!ids) return [];
      return listFirstClassMembers(m).flatMap((member, i) =>
        member.source === "host" && !ids.has(member.id)
          ? [{ path: `${memberPath(i)}.id`, message: `no host agent ${JSON.stringify(member.id)} to attach` }]
          : [],
      );
    },
  },
  {
    code: "host-unsandboxed",
    severity: "warn",
    summary: "a host member can mount the shared dir",
    check: (m, ctx) => {
      const modes = ctx.hostSandboxModes;
      if (!modes && ctx.hostConfig === undefined) return [];
      return listFirstClassMembers(m).flatMap((member, i) => {
        if (member.source !== "host") return [];
        const mode = modes?.[member.id] ?? (ctx.hostConfig !== undefined ? agentSandboxMode(ctx.hostConfig, member.id) : undefined);
        if (mode !== "off" && mode !== "non-main") return [];
        return [{ path: `${memberPath(i)}.id`, message: `host agent ${JSON.stringify(member.id)} is unsandboxed${mode === "non-main" ? " in its main session" : ""}. Adoption preserves the host setting.` }];
      });
    },
  },
  {
    code: "delegation-depth",
    severity: "warn",
    summary: "the host allows the planned delegation depth",
    check: (m, ctx) => {
      const cfg = ctx.hostConfig as { agents?: { defaults?: { subagents?: { maxSpawnDepth?: number } } } } | undefined;
      const cap = cfg?.agents?.defaults?.subagents?.maxSpawnDepth;
      if (typeof cap !== "number") return [];
      const depth = new Map<string, number>();
      const targets = new Map(m.specialists.map(s => [s.id, s.delegates ?? []]));
      const owners = new Set(m.ephemerals.map(p => p.owner));
      function levels(id: string): number {
        if (!depth.has(id)) {
          const children = (targets.get(id) ?? []).map(target => 1 + levels(target));
          depth.set(id, Math.max(owners.has(id) ? 1 : 0, ...children));
        }
        return depth.get(id)!;
      }
      const needed = Math.max(0, ...m.specialists.map(s => 1 + levels(s.id)));
      return needed > cap ? [{
        path: "specialists",
        message: `Delegation from the coordinator needs depth ${needed}. OpenClaw maxSpawnDepth is ${cap}.`,
        fix: "Assign a Workboard card directly to the director or shorten the delegation chain.",
      }] : [];
    },
  },
  {
    code: "coordinator-undelegated",
    severity: "warn",
    summary: "the installed coordinator may spawn its own squad",
    check: (m, ctx) => {
      // An unset allowlist is self-spawn only upstream, so a coordinator without one cannot reach the
      // teammates it was provisioned with. A provisioned coordinator gets its allowlist from this
      // plugin's own config patch, which a squad installed before that patch existed has never
      // had; a host-source coordinator's subagent policy is the host's — the same boundary its sandbox
      // setting sits behind — and is reported, never written.
      const delegation = ctx.hostDelegation;
      const installed = hostIds(ctx);
      if (!delegation || !installed) return [];
      const members = listFirstClassMembers(m);
      const coordinator = members[0];
      if (!coordinator || members.length < 2 || !installed.has(coordinator.id)) return [];
      const allowed = delegation[coordinator.id];
      // `*` is the whole roster (`agents/subagents/spawn/subagent-target-policy.ts`).
      if (allowed?.includes("*")) return [];
      const targets = [...members.slice(1).map((member) => member.id), ...listSharedMembers(m).map((ref) => ref.id)];
      const missing = targets.filter((id) => !allowed?.includes(id));
      if (!missing.length) return [];
      return [
        {
          path: "coordinator.id",
          message: `coordinator ${JSON.stringify(coordinator.id)} is installed but may not spawn ${missing.map((id) => JSON.stringify(id)).join(", ")}`,
          fix:
            coordinator.source === "host"
              ? `on the host, set agents.entries.${coordinator.id}.subagents.allowAgents to ${JSON.stringify(targets)} and delegationMode to "prefer"`
              : "re-run clawsquads apply: the per-member config patch writes the coordinator's allowlist",
        },
      ];
    },
  },
];
