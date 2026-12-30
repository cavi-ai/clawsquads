// The squad brief: what a standing member knows about its squad at the start of every session. One
// schema, built from the manifest, read by the prompt hook, the squad_roster tool and
// `clawsquads brief`.
import { z } from "zod";
import { listFirstClassMembers, listWorkflows, type SquadFirstClassMember, type SquadManifest, type SquadWorkflow } from "../../manifest/squad-manifest.js";
import { resolveWorkflowDir } from "../../workflow/workflow-dirs.js";
import { PROFILE_LABEL_PREFIX } from "../../profiles/ephemeral/ephemeral-spawn-hook.js";
import { profilesForCaller } from "../../profiles/ephemeral/ephemeral-profile.js";
import { computeWaves } from "../squad-workflow.js";

export const SQUAD_BRIEF_SCHEMA_VERSION = 1;

const briefRuntimeSchema = z
  .object({
    type: z.enum(["native", "acp"]),
    agent: z.string().min(1).optional(),
    backend: z.string().min(1).optional(),
    swarm: z.boolean().optional(),
  })
  .strict();

const briefMemberSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().optional(),
    tier: z.enum(["coordinator", "specialist"]),
    role: z.string().optional(),
    domain: z.string().optional(),
    delegates: z.array(z.string()).optional(),
    runtime: briefRuntimeSchema.optional(),
  })
  .strict();

const briefProfileSchema = z.object({ id: z.string().min(1), purpose: z.string(), spawn: z.string().min(1) }).strict();

const briefStepSchema = z
  .object({
    id: z.string().min(1),
    title: z.string(),
    runner: z.string().min(1),
    needs: z.array(z.string()).optional(),
    profile: z.string().optional(),
    ephemeralMode: z.literal("context").optional(),
    approval: z.boolean().optional(),
  })
  .strict();

const briefWorkflowSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().optional(),
    goal: z.string().optional(),
    project: z.string().optional(),
    dir: z.string().min(1).optional(),
    /** Who runs the steps, in the order the steps need. */
    runners: z.array(z.string()),
    steps: z.array(briefStepSchema),
  })
  .strict();

/** One row of the routing matrix: work of this kind goes to this owner, this way. */
const briefRouteSchema = z
  .object({
    work: z.string(),
    kind: z.enum(["member", "workflow", "profile"]),
    to: z.string().min(1),
    how: z.string().min(1),
  })
  .strict();

export const squadBriefSchema = z
  .object({
    schemaVersion: z.literal(SQUAD_BRIEF_SCHEMA_VERSION),
    squad: z.object({ id: z.string().min(1), name: z.string().optional(), version: z.string() }).strict(),
    self: briefMemberSchema,
    /** The other standing members. */
    members: z.array(briefMemberSchema),
    /** The ephemeral profiles a member can spawn. */
    profiles: z.array(briefProfileSchema),
    workflows: z.array(briefWorkflowSchema),
    routing: z.array(briefRouteSchema),
  })
  .strict();

export type SquadBrief = z.infer<typeof squadBriefSchema>;

const HOW_MEMBER = "squad_assign with member and task";
const HOW_WORKFLOW = "squad_workflow_run with workflowId (coordinator starts; sessions_spawn for profile runners)";

/** One line of prompt text: whitespace and control characters folded, cut at `max`. */
function oneLine(value: string, max: number): string {
  const text = value.replace(/[\s\x00-\x1f\x7f-\x9f]+/g, " ").trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const last = cut.charCodeAt(cut.length - 1);
  // A cut between the halves of a surrogate pair would leave half a character in the prompt.
  return `${(last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut).trimEnd()}…`;
}

function briefMember(member: SquadFirstClassMember): SquadBrief["self"] {
  const name = member.identity?.name ? oneLine(member.identity.name, 80) : "";
  const role = member.role ? oneLine(member.role, 120) : "";
  const runtime = member.runtime
    ? {
        type: member.runtime.type,
        ...(member.runtime.acp?.agent ? { agent: oneLine(member.runtime.acp.agent, 64) } : {}),
        ...(member.runtime.acp?.backend ? { backend: oneLine(member.runtime.acp.backend, 64) } : {}),
        ...(member.runtime.acp?.swarm ? { swarm: true } : {}),
      }
    : undefined;
  return {
    id: member.id,
    ...(name ? { name } : {}),
    tier: member.tier,
    ...(role ? { role } : {}),
    ...(member.domain ? { domain: oneLine(member.domain, 80) } : {}),
    ...(member.delegates ? { delegates: member.delegates } : {}),
    ...(runtime ? { runtime } : {}),
  };
}

function briefWorkflow(manifest: SquadManifest, workflow: SquadWorkflow): SquadBrief["workflows"][number] {
  let order = workflow.steps.map((step) => step.id);
  try {
    order = computeWaves(workflow.steps).flat();
  } catch {
    // A graph that cannot be layered keeps the manifest's order; the doctor reports the graph.
  }
  const byId = new Map(workflow.steps.map((step) => [step.id, step]));
  const steps = order.flatMap((id) => {
    const step = byId.get(id);
    if (!step) return [];
    return [{
      id: step.id,
      title: oneLine(step.title, 120),
      runner: step.runner,
      ...(step.needs?.length ? { needs: [...step.needs] } : {}),
      ...(step.ephemeral ? { profile: step.ephemeral } : {}),
      ...(step.ephemeralMode ? { ephemeralMode: step.ephemeralMode } : {}),
      ...(step.approval ? { approval: true } : {}),
    }];
  });
  const goal = workflow.goal ? oneLine(workflow.goal, 200) : "";
  return {
    id: workflow.id,
    ...(workflow.name ? { name: oneLine(workflow.name, 120) } : {}),
    ...(goal ? { goal } : {}),
    ...(workflow.project ? { project: workflow.project } : {}),
    dir: resolveWorkflowDir(manifest, workflow),
    runners: steps.map((step) => step.runner).filter((runner, index, all) => index === 0 || all[index - 1] !== runner),
    steps,
  };
}

/** The brief of one standing member; undefined for an agent the squad does not list. */
export function buildSquadBrief(manifest: SquadManifest, selfId: string): SquadBrief | undefined {
  const standing = listFirstClassMembers(manifest);
  const self = standing.find((member) => member.id === selfId);
  if (!self) return undefined;
  const members = standing.filter((member) => member.id !== selfId).map(briefMember);
  const profiles = profilesForCaller(manifest, self.id).map((profile) => ({
    id: profile.id,
    purpose: oneLine(profile.purpose, 280),
    spawn: `${PROFILE_LABEL_PREFIX}${profile.id}`,
  }));
  const workflows = listWorkflows(manifest).map((workflow) => briefWorkflow(manifest, workflow));
  const routing: SquadBrief["routing"] = [
    ...members.flatMap((member) => {
      const work = member.domain ?? member.role;
      const how = self.delegates?.includes(member.id) ? `sessions_spawn with agentId "${member.id}"` : HOW_MEMBER;
      return work ? [{ work, kind: "member" as const, to: member.id, how }] : [];
    }),
    ...workflows.map((workflow) => ({ work: workflow.goal ?? workflow.name ?? workflow.id, kind: "workflow" as const, to: workflow.id, how: HOW_WORKFLOW })),
    ...profiles.map((profile) => ({ work: profile.purpose, kind: "profile" as const, to: profile.id, how: `sessions_spawn with label "${profile.spawn}"` })),
  ];
  return squadBriefSchema.parse({
    schemaVersion: SQUAD_BRIEF_SCHEMA_VERSION,
    squad: { id: manifest.id, ...(manifest.name ? { name: oneLine(manifest.name, 120) } : {}), version: manifest.version },
    self: briefMember(self),
    members,
    profiles,
    workflows,
    routing,
  });
}

const ROUTING_LEAD = "Use the squad in every session: hand work that matches a line below to its owner, and do the rest yourself.";
const ROUTING_TAIL = "squad_roster gives each one's detail; squad_board shows the cards in flight.";
const moreLine = (count: number): string => `- (+${count} more in squad_roster)`;

/** Concise ACP runtime + Swarm sync routing line for a brief member, or "" for native members. */
export function formatAcpSwarmLine(
  runtime: SquadBrief["self"]["runtime"],
  swarmDir = "<sharedDir>/swarms/",
): string {
  if (runtime?.type !== "acp") return "";
  const agent = runtime.agent ? oneLine(runtime.agent, 64) : "acp";
  const normalizedDir = swarmDir.endsWith("/") ? swarmDir : `${swarmDir}/`;
  if (runtime.swarm) {
    return `ACP runtime (\`${agent}\`): Swarm files are under \`${normalizedDir}\`.`;
  }
  return `ACP runtime (\`${agent}\`).`;
}

/**
 * The routing block of a member's prompt: the other members, the workflows and the profiles, one
 * line each, within `budget` characters. Lines are taken from every list in turn, so a long list
 * never crowds another one out, and a list that is cut says how many lines it left out. Empty when
 * the squad has no one and nothing to route to, or when no line fits.
 */
export function renderSquadRouting(
  brief: SquadBrief,
  budget: number,
  options?: { swarmDir?: string },
): string {
  const acpLine = formatAcpSwarmLine(brief.self.runtime, options?.swarmDir);
  const sections = [
    {
      head: "Members, by squad_assign (member, task):",
      lines: brief.members.map((member) => {
        const acpTag = member.runtime?.type === "acp" ? `ACP ${member.runtime.agent ?? "agent"}${member.runtime.swarm ? ", swarm" : ""}` : "";
        const desc = [member.role, member.domain ? `owns ${member.domain}` : "", acpTag].filter(Boolean).join("; ");
        return `- \`${member.id}\`: ${desc || member.tier}`;
      }),
    },
    {
      head: "Workflows, by squad_workflow_run (workflowId; coordinator starts):",
      lines: brief.workflows.map((workflow) => {
        const about = oneLine(workflow.goal ?? workflow.name ?? "", 100);
        const runners = oneLine(workflow.runners.join(" → "), 180);
        return `- \`${workflow.id}\`${about ? `: ${about}` : ""}${runners ? ` (${runners})` : ""}`;
      }),
    },
    {
      head: `Profiles, by sessions_spawn label "${PROFILE_LABEL_PREFIX}<id>":`,
      lines: brief.profiles.map((profile) => `- \`${profile.id}\`: ${oneLine(profile.purpose, 100)}`),
    },
  ].filter((section) => section.lines.length > 0);
  if (!sections.length) {
    return acpLine && acpLine.length <= budget ? acpLine : "";
  }

  const kept = sections.map(() => 0);
  let used = ROUTING_LEAD.length + 1 + ROUTING_TAIL.length;
  for (const section of sections) used += section.head.length + 1 + moreLine(section.lines.length).length + 1;
  const includeAcp = acpLine.length > 0 && used + acpLine.length + 1 <= budget;
  if (includeAcp) used += acpLine.length + 1;
  for (let row = 0, added = true; added; row += 1) {
    added = false;
    sections.forEach((section, index) => {
      const line = section.lines[row];
      if (line === undefined || kept[index] !== row || used + line.length + 1 > budget) return;
      kept[index] = row + 1;
      used += line.length + 1;
      added = true;
    });
  }
  if (kept.every((count) => count === 0)) {
    return acpLine && acpLine.length <= budget ? acpLine : "";
  }

  const out = [ROUTING_LEAD];
  if (includeAcp) out.push(acpLine);
  sections.forEach((section, index) => {
    const count = kept[index] ?? 0;
    out.push(section.head, ...section.lines.slice(0, count));
    if (count < section.lines.length) out.push(moreLine(section.lines.length - count));
  });
  out.push(ROUTING_TAIL);
  return out.join("\n");
}

/** Every workflow's steps and every routing row, for a member that asks for the detail. */
export function formatSquadBriefDetail(brief: SquadBrief): string {
  const lines: string[] = [];
  if (brief.workflows.length) {
    lines.push("Workflows:");
    for (const workflow of brief.workflows) {
      lines.push(`- ${workflow.id}${workflow.name ? ` (${workflow.name})` : ""}${workflow.goal ? `: ${workflow.goal}` : ""}${workflow.dir ? ` [folder: ${workflow.dir}]` : ""}`);
      workflow.steps.forEach((step, index) => {
        const extras = [
          step.needs?.length ? `needs ${step.needs.join(", ")}` : "",
          step.profile ? `${step.ephemeralMode === "context" ? "private notes from" : "profile"} ${step.profile}` : "",
          step.approval ? "waits for approval" : "",
        ].filter(Boolean);
        lines.push(`  ${index + 1}. ${step.id}, run by ${step.runner}: ${step.title}${extras.length ? ` (${extras.join("; ")})` : ""}`);
      });
    }
  }
  if (brief.routing.length) {
    if (lines.length) lines.push("");
    lines.push("Routing:");
    for (const route of brief.routing) lines.push(`- ${route.work}: ${route.kind} ${route.to}, by ${route.how}`);
  }
  return lines.join("\n");
}
