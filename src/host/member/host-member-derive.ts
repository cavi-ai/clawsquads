// Deriving a squad member straight from the host roster: no form, nothing typed. A host agent
// already carries an id, a workspace, a model, and an identity — this module turns those into the
// two fields the manifest still needs (`role`, `domain`) so "create a squad from my existing
// agents" never asks the operator anything the host already knows.
import { deriveDomain, inferHostRole } from "../../tab-rules/edit-model.js";
import type { HostAgent } from "../host-roster.js";

export { deriveDomain, inferHostRole };

export type DerivedHostCoordinator = { id: string; source: "host"; role: string };
export type DerivedHostSpecialist = { id: string; source: "host"; role: string; domain: string };
export type DerivedHostMember = DerivedHostCoordinator | DerivedHostSpecialist;

export type DeriveHostMemberOptions = {
  coordinator: boolean;
  /** Domains already claimed by earlier specialists in this squad; a collision falls back to the agent id. */
  takenDomains: ReadonlySet<string>;
  /** Explicit role requested by caller or `?role=<slot>`. */
  explicitRole?: string;
};

/**
 * The manifest entry for one host agent. The coordinator defaults to `role: "planner"` (unless an
 * explicit role is provided) and has no domain; every specialist infers its role from explicit
 * role, identity name, or workspace metadata before falling back to `"member"`, and gets a domain
 * derived from its workspace (or its id on collision).
 */
export function deriveHostMember(agent: HostAgent, opts: DeriveHostMemberOptions): DerivedHostMember {
  if (opts.coordinator) {
    const role = opts.explicitRole?.trim() || "planner";
    return { id: agent.id, source: "host", role };
  }
  const domain = deriveDomain(agent);
  const role = inferHostRole(agent, opts.explicitRole);
  return {
    id: agent.id,
    source: "host",
    role,
    domain: opts.takenDomains.has(domain) ? agent.id : domain,
  };
}
