import type { NodeForm } from "./edit-model.js";

/** A host read that arrived, or one that did not. */
type HostRead<T> = { ok: true; data: T } | { ok: false };
/** What the forms read of the host catalog: its agents and the workspace skills it scanned. */
export type HostCatalog = {
  agents: HostRead<{ id: string; workspace?: string; inSquad?: string; identityName?: string; name?: string; role?: string; description?: string }[]>;
  scanWorkspaceSkills?: HostRead<unknown[]>;
};

/**
 * A member's domain, derived from its workspace directory: the kebab of the workspace's basename
 * with a leading "workspace-" segment stripped (".../workspace-marketing" gives "marketing",
 * ".../support-desk" gives "support-desk"). Falls back to the agent's id when there is no workspace, or
 * the derived slug is empty, so it always satisfies the domain schema because a host agent id does.
 */
export function deriveDomain(agent: { id: string; workspace?: string }): string {
  if (!agent.workspace) return agent.id;
  const trimmed = String(agent.workspace).replace(/\/+$/, "");
  const base = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  const slug = base.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const stripped = slug.startsWith("workspace-") ? slug.slice("workspace-".length).replace(/^-+/, "") : slug;
  return stripped || agent.id;
}

/**
 * Infers a meaningful squad role for a host agent from explicit `?role=`, its own metadata,
 * identity name, workspace basename, or agent id before falling back to `"member"`.
 */
export function inferHostRole(
  agent: { id: string; workspace?: string; identityName?: string; name?: string; role?: string; description?: string },
  explicitRole?: string,
): string {
  const explicit = typeof explicitRole === "string" ? explicitRole.trim() : "";
  if (explicit) return explicit;
  const ownRole = typeof agent.role === "string" ? agent.role.trim() : "";
  if (ownRole && ownRole.toLowerCase() !== "member") return ownRole;
  const hints = [agent.identityName, agent.name, agent.description, agent.workspace, agent.id]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" ");
  const patterns = [
    { role: "librarian", re: /\b(librarian|library|archivist|archive|curator|wiki|knowledge|sage)\b/i },
    { role: "researcher", re: /\b(researcher|research|scout|investigator|analyst)\b/i },
    { role: "reviewer", re: /\b(reviewer|review|qa|critic|auditor|audit|verify|security)\b/i },
    { role: "copywriter", re: /\b(copywriter|copy|writer|editor|content|journalist)\b/i },
    { role: "strategist", re: /\b(strategist|strategy|marketing|growth|campaign)\b/i },
    { role: "designer", re: /\b(designer|design|visual|creative|ux|ui)\b/i },
    { role: "builder", re: /\b(builder|build|developer|dev|engineer|engineering|coder|frontend|backend|fullstack|architect|ops|devops)\b/i },
  ];
  for (let i = 0; i < patterns.length; i++) {
    const entry = patterns[i];
    if (entry && entry.re.test(hints)) return entry.role;
  }
  return "member";
}

/**
 * The Existing-agent form: a specialist attached from the host roster instead of created by up.
 * hostAgent defaults to the first squad-eligible agent the catalog reports. There is no model field:
 * a host specialist never overrides the host's own model choice. `role` honors `explicitRole`
 * (`?role=<slot>`) or infers from host metadata before falling back to `"member"`. `domain` is
 * `deriveDomain(agent)` unless `takenDomains` already claims it, in which case the agent's own id
 * breaks the tie. `pick` names the agent to start on instead of the first.
 */
export function formForHostAgent(catalog: HostCatalog, takenDomains?: ReadonlySet<string>, pick?: string, explicitRole?: string): NodeForm {
  const available = catalog.agents.ok ? catalog.agents.data.filter((agent) => !agent.inSquad) : [];
  const first = pick ? available.find((agent) => agent.id === pick) : available[0];
  let domain = "";
  let role = typeof explicitRole === "string" && explicitRole.trim() ? explicitRole.trim() : "member";
  if (first) {
    const derived = deriveDomain(first);
    domain = takenDomains && takenDomains.has(derived) ? first.id : derived;
    role = inferHostRole(first, explicitRole);
  }
  return {
    kind: "member",
    id: first ? first.id : "",
    isNew: true,
    fields: { source: "host", hostAgent: first ? first.id : "", role, domain },
  };
}
