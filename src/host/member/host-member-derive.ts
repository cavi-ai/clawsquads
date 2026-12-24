// Deriving a squad member straight from the host roster: no form, nothing typed. A host agent
// already carries an id, a workspace, a model, and an identity — this module turns those into the
// two fields the manifest still needs (`role`, `domain`) so "create a squad from my existing
// agents" never asks the operator anything the host already knows.
import { deriveDomain } from "../../tab-rules/edit-model.js";
import type { HostAgent } from "../host-roster.js";

export { deriveDomain };

export type DerivedHostCoordinator = { id: string; source: "host"; role: "planner" };
export type DerivedHostSpecialist = { id: string; source: "host"; role: "member"; domain: string };
export type DerivedHostMember = DerivedHostCoordinator | DerivedHostSpecialist;

export type DeriveHostMemberOptions = {
  coordinator: boolean;
  /** Domains already claimed by earlier specialists in this squad; a collision falls back to the agent id. */
  takenDomains: ReadonlySet<string>;
};

/**
 * The manifest entry for one host agent. The coordinator gets `role: "planner"` and no domain (leaders
 * do not own one); every specialist gets `role: "member"` and a domain — `deriveDomain(agent)` unless
 * another specialist already claimed it, in which case the agent's own id breaks the tie (also always
 * `domainSchema`-legal).
 */
export function deriveHostMember(agent: HostAgent, opts: DeriveHostMemberOptions): DerivedHostMember {
  if (opts.coordinator) {
    return { id: agent.id, source: "host", role: "planner" };
  }
  const domain = deriveDomain(agent);
  return {
    id: agent.id,
    source: "host",
    role: "member",
    domain: opts.takenDomains.has(domain) ? agent.id : domain,
  };
}
